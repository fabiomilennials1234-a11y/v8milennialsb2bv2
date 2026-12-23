/**
 * Toth OAuth 2.1 — transporte do servidor único (`/toth/oauth/*` + `/toth/fx/crm/*`).
 *
 * Substitui os dois serviços antigos (`/toth/services` e `/flow/crm`). Contrato
 * do fornecedor (SCL, manual v1.0 de dez/2026):
 *
 *  - authorization code + PKCE S256, cliente confidencial, `scope=flow-api`;
 *  - access token de 900 s, refresh token de 30 dias, deslizante e ROTATIVO;
 *  - `Authorization: Basic urlencode(id):urlencode(secret)` só no endpoint de token;
 *  - API só com `Authorization: Bearer`, nunca token na URL.
 *
 * 🔴 O firewall do ERP bane o IP de origem (30 dias; permanente se houver abuso)
 * por: ferramentas de sondagem, caminho não documentado, falha de autenticação
 * repetida. Daí as quatro regras que este módulo impõe POR CONSTRUÇÃO, não por
 * disciplina de quem chama:
 *
 *  1. **Allowlist de rotas de LEITURA** (`clientes`, `pedidos`). O usuário do
 *     vínculo PODE gravar no ERP (`incluirCliente`), e o CRM não grava. Rota fora
 *     da lista não chega à rede.
 *  2. **User-Agent próprio em toda requisição.**
 *  3. **4xx nunca é repetido.** 5xx e falha de rede têm backoff curto e limitado.
 *     O único 4xx com segunda tentativa é o 401 `invalid_token`, e UMA vez, depois
 *     de renovar.
 *  4. **Token, client_secret e `code` nunca entram em mensagem de erro.** A
 *     mensagem vira `last_error`, que qualquer membro da organização lê.
 *
 * Este arquivo é puro (sem banco): o armazenamento dos tokens e a renovação
 * single-flight ficam em `toth-fx-store.ts`.
 */

import { assertSafeErpBaseUrl, UnsafeErpUrlError } from "./toth-url.ts";
import { TothAuthError, TothRequestError, preview } from "./toth-client.ts";
import { scrubCredentials } from "./toth-flow-client.ts";

export const TOTH_FX_USER_AGENT = "TorqueCRM/1.0";
export const TOTH_FX_SCOPE = "flow-api";
export const TOTH_FX_OAUTH_PATH = "/toth/oauth";
export const TOTH_FX_API_PATH = "/toth/fx/crm";

/**
 * Rotas que o CRM pode chamar. `produtos` existe no ERP mas o produto decidiu não
 * usar; `incluirCliente` GRAVA e fica de fora de propósito.
 */
export const TOTH_FX_READ_PATHS = ["clientes", "pedidos"] as const;
export type TothFxReadPath = (typeof TOTH_FX_READ_PATHS)[number];

/** Margem antes de tratar o access token como vencido (relógio + duração da chamada). */
export const TOTH_FX_EXPIRY_SKEW_MS = 60_000;

// ─────────────────────────────────────────────────────────────────────────────
// Erros
// ─────────────────────────────────────────────────────────────────────────────

export type TothFxAuthCode =
  | "invalid_token"
  | "invalid_client"
  | "invalid_grant"
  | "invalid_request"
  | "forbidden"
  | "link_required";

/**
 * Falha de autorização. Estende `TothAuthError` para que os catch dos syncs que
 * já tratam "credencial" continuem valendo. `code` diz o que fazer a seguir.
 */
export class TothFxAuthError extends TothAuthError {
  readonly code: TothFxAuthCode;
  constructor(message: string, code: TothFxAuthCode) {
    super(message);
    this.name = "TothFxAuthError";
    this.code = code;
  }
}

/** 4xx de negócio/contrato. Não se repete: o firewall conta erro. */
export class TothFxRequestError extends TothRequestError {
  constructor(message: string, status: number | null, bodyPreview = "") {
    super(message, status, bodyPreview);
    this.name = "TothFxRequestError";
  }
}

/** 5xx, timeout ou rede. Única classe que o cliente repete (com backoff). */
export class TothFxTransientError extends TothRequestError {
  /**
   * `true` quando o pedido PODE ter chegado ao servidor (timeout depois de
   * enviar). Na renovação isso importa: o ERP pode ter rotacionado o refresh
   * token sem que a resposta voltasse.
   */
  readonly ambiguous: boolean;
  constructor(message: string, status: number | null, ambiguous = false) {
    super(message, status);
    this.name = "TothFxTransientError";
    this.ambiguous = ambiguous;
  }
}

export class TothFxPathNotAllowedError extends Error {
  constructor(path: string) {
    super(
      `Rota "${path}" fora da allowlist de leitura do Toth (${TOTH_FX_READ_PATHS.join(", ")}). ` +
        "A chamada não foi feita: caminho não documentado leva ao banimento do IP.",
    );
    this.name = "TothFxPathNotAllowedError";
  }
}

/**
 * O erro exige que uma PESSOA aja (revincular, corrigir credencial, falar com a
 * SCL)? Se sim, o chamador abre o disjuntor e para de falar com o ERP.
 */
export function fxNeedsHumanAction(err: unknown): boolean {
  return err instanceof TothFxAuthError;
}

// ─────────────────────────────────────────────────────────────────────────────
// PKCE e utilidades
// ─────────────────────────────────────────────────────────────────────────────

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `n` bytes aleatórios em base64url (alfabeto A-Z a-z 0-9 - _ ). */
export function randomUrlSafe(byteLength: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** `BASE64URL(SHA256(verifier))`, sem `=` — RFC 7636 §4.2. */
export async function s256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** 48 bytes → verifier de 64 caracteres (limite do RFC: 43 a 128). */
export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomUrlSafe(48);
  return { verifier, challenge: await s256Challenge(verifier) };
}

/** ≥ 16 bytes de entropia (manual §3.1); usamos 24. */
export function createState(): string {
  return randomUrlSafe(24);
}

function formEncode(value: string): string {
  return encodeURIComponent(value).replace(/%20/g, "+");
}

/** `Authorization: Basic base64(urlencode(id):urlencode(secret))` — RFC 6749 §2.3.1. */
export function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${btoa(`${formEncode(clientId)}:${formEncode(clientSecret)}`)}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Endereços
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Valida a ORIGEM do Toth (`https://host:porta`). Só HTTPS — sem aceite de
 * `http://` possível, que é o ponto desta integração. Caminho não é permitido:
 * `/toth/oauth` e `/toth/fx/crm` são fixos no código, e colar a URL de uma rota
 * levaria a duplicar o prefixo.
 */
export function normalizeFxOrigin(raw: string, opts: { allowPrivateHosts?: boolean } = {}): string {
  const url = assertSafeErpBaseUrl(raw, {
    allowHttp: false,
    allowPrivateHosts: opts.allowPrivateHosts === true,
    endpointSuffixes: [],
  });
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new UnsafeErpUrlError(
      "Informe só a origem do Toth, sem caminho (ex.: https://host:8443). " +
        "Os caminhos /toth/oauth e /toth/fx/crm já são fixos.",
    );
  }
  return url.origin;
}

export function buildAuthorizeUrl(params: {
  origin: string;
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const url = new URL(`${params.origin}${TOTH_FX_OAUTH_PATH}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", TOTH_FX_SCOPE);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

/** RFC 9207: o `iss` do retorno tem de ser o servidor para o qual mandamos o usuário. */
export function issuerMatches(iss: string | null, origin: string): boolean {
  if (!iss) return false;
  return iss.trim().replace(/\/+$/, "").toLowerCase() === origin.replace(/\/+$/, "").toLowerCase();
}

// ─────────────────────────────────────────────────────────────────────────────
// fetch com CA própria
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `fetch` que confia numa CA/certificado adicional (TLS autoassinado do ERP).
 *
 * Nunca desliga a validação. Sem `caPem`, vale a cadeia pública do runtime. Se o
 * runtime não suportar CA própria, LANÇA — cair em silêncio para o fetch padrão
 * faria a conexão falhar com "certificado inválido" sem explicar o porquê.
 */
export function makeFxFetch(caPem?: string | null): typeof fetch {
  const pem = caPem?.trim();
  if (!pem) return globalThis.fetch;
  const denoApi = (globalThis as { Deno?: { createHttpClient?: (o: { caCerts: string[] }) => unknown } }).Deno;
  if (typeof denoApi?.createHttpClient !== "function") {
    throw new Error(
      "Este runtime não suporta certificado próprio (Deno.createHttpClient). " +
        "Peça à GON/SCL um certificado de CA pública na frente do Toth.",
    );
  }
  const client = denoApi.createHttpClient({ caCerts: [pem] });
  // `client` é extensão do `fetch` do Deno; não existe em `RequestInit` do lib.dom.
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, { ...init, client } as RequestInit)) as typeof fetch;
}

// ─────────────────────────────────────────────────────────────────────────────
// Endpoint de token
// ─────────────────────────────────────────────────────────────────────────────

export interface TothFxAppCredentials {
  origin: string;
  clientId: string;
  clientSecret: string;
}

export interface TothFxTokenSet {
  accessToken: string;
  refreshToken: string;
  expiresInSec: number;
  scope: string | null;
}

export interface TothFxHttpDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function timedFetch(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  what: string,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Sem URL com query na mensagem: pode carregar `code`/`state`.
    throw new TothFxTransientError(
      `Não foi possível falar com o Toth (${what}): ${scrubCredentials(msg).slice(0, 200)}`,
      null,
      true,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Erro do endpoint de token (RFC 6749 §5.2) → classe certa, sem eco do corpo. */
function tokenEndpointError(status: number, text: string, what: string): Error {
  const parsed = safeJson(text);
  const code = isRecord(parsed) && typeof parsed.error === "string" ? parsed.error : "";
  const desc =
    isRecord(parsed) && typeof parsed.error_description === "string"
      ? scrubCredentials(parsed.error_description).slice(0, 160)
      : "";
  const suffix = desc ? ` — ${desc}` : "";

  if (status >= 500) {
    return new TothFxTransientError(`O Toth falhou ao ${what} (HTTP ${status}).`, status);
  }
  if (status === 401 || code === "invalid_client") {
    return new TothFxAuthError(
      `O Toth recusou o client_id/client_secret ao ${what}${suffix}. Confira a credencial do aplicativo; não refaça o vínculo.`,
      "invalid_client",
    );
  }
  if (code === "invalid_grant") {
    return new TothFxAuthError(
      `O vínculo com o Toth não vale mais (${what})${suffix}. É preciso vincular o usuário do ERP de novo.`,
      "invalid_grant",
    );
  }
  return new TothFxAuthError(
    `O Toth recusou a requisição ao ${what} (${code || `HTTP ${status}`})${suffix}.`,
    "invalid_request",
  );
}

function parseTokenSet(text: string, what: string): TothFxTokenSet {
  const body = safeJson(text);
  if (!isRecord(body)) {
    throw new TothFxRequestError(`Resposta do Toth ao ${what} não é JSON.`, 200);
  }
  const access = typeof body.access_token === "string" ? body.access_token.trim() : "";
  const refresh = typeof body.refresh_token === "string" ? body.refresh_token.trim() : "";
  const expires = typeof body.expires_in === "number" ? body.expires_in : Number(body.expires_in);
  if (!access || !refresh || !Number.isFinite(expires) || expires <= 0) {
    // Só os NOMES dos campos recebidos: o valor pode ser um token.
    throw new TothFxRequestError(
      `Resposta do Toth ao ${what} sem access_token, refresh_token ou expires_in (campos: ${Object.keys(body).join(", ")}).`,
      200,
    );
  }
  return {
    accessToken: access,
    refreshToken: refresh,
    expiresInSec: expires,
    scope: typeof body.scope === "string" ? body.scope : null,
  };
}

async function postToken(
  creds: TothFxAppCredentials,
  form: Record<string, string>,
  what: string,
  deps: TothFxHttpDeps,
): Promise<TothFxTokenSet> {
  const res = await timedFetch(
    deps.fetchImpl ?? globalThis.fetch,
    `${creds.origin}${TOTH_FX_OAUTH_PATH}/token`,
    {
      method: "POST",
      headers: {
        Authorization: basicAuthHeader(creds.clientId, creds.clientSecret),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": TOTH_FX_USER_AGENT,
      },
      body: new URLSearchParams(form).toString(),
    },
    deps.timeoutMs ?? 30_000,
    what,
  );
  const text = await res.text();
  if (!res.ok) throw tokenEndpointError(res.status, text, what);
  return parseTokenSet(text, what);
}

export function exchangeAuthorizationCode(
  creds: TothFxAppCredentials,
  params: { code: string; redirectUri: string; codeVerifier: string },
  deps: TothFxHttpDeps = {},
): Promise<TothFxTokenSet> {
  return postToken(
    creds,
    {
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    },
    "trocar o código de autorização",
    deps,
  );
}

export function refreshAccessToken(
  creds: TothFxAppCredentials,
  refreshToken: string,
  deps: TothFxHttpDeps = {},
): Promise<TothFxTokenSet> {
  return postToken(
    creds,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    "renovar o token",
    deps,
  );
}

/** Desfaz o vínculo (RFC 7009). 200 também para token desconhecido. */
export async function revokeRefreshToken(
  creds: TothFxAppCredentials,
  refreshToken: string,
  deps: TothFxHttpDeps = {},
): Promise<void> {
  const res = await timedFetch(
    deps.fetchImpl ?? globalThis.fetch,
    `${creds.origin}${TOTH_FX_OAUTH_PATH}/revoke`,
    {
      method: "POST",
      headers: {
        Authorization: basicAuthHeader(creds.clientId, creds.clientSecret),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": TOTH_FX_USER_AGENT,
      },
      body: new URLSearchParams({ token: refreshToken }).toString(),
    },
    deps.timeoutMs ?? 30_000,
    "revogar o vínculo",
  );
  await res.text();
  if (!res.ok) throw tokenEndpointError(res.status, "", "revogar o vínculo");
}

// ─────────────────────────────────────────────────────────────────────────────
// Cliente da API de leitura
// ─────────────────────────────────────────────────────────────────────────────

export interface TothFxAccess {
  token: string;
  /** `toth_oauth_tokens.generation` do token — identifica QUAL par falhou. */
  generation: number;
}

export interface TothFxTokenProvider {
  getAccessToken(): Promise<TothFxAccess>;
  /**
   * Chamado após 401 `invalid_token`, com o acesso que foi recusado. A
   * implementação só renova se ninguém renovou antes (compara `generation`).
   */
  refreshAfterRejection(rejected: TothFxAccess): Promise<TothFxAccess>;
}

export interface TothFxClientOptions extends TothFxHttpDeps {
  /** Tentativas para 5xx/rede. Default 3 (espera 1 s, 2 s). 4xx nunca repete. */
  maxAttempts?: number;
  backoffMs?: number[];
  sleep?: (ms: number) => Promise<void>;
}

type FxAttempt =
  | { kind: "ok"; data: Record<string, unknown> }
  | { kind: "unauthorized"; code: string; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "client_error"; status: number; message: string; bodyPreview: string }
  | { kind: "transient"; status: number | null; message: string };

export class TothFxClient {
  private readonly origin: string;
  private readonly tokens: TothFxTokenProvider;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly backoffMs: number[];
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(origin: string, tokens: TothFxTokenProvider, opts: TothFxClientOptions = {}) {
    this.origin = origin.replace(/\/+$/, "");
    this.tokens = tokens;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxAttempts = Math.max(1, opts.maxAttempts ?? 3);
    this.backoffMs = opts.backoffMs ?? [1_000, 2_000];
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** POST autenticado numa rota de leitura. Devolve o envelope `{data, page, hasNext}`. */
  async postEnvelope(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const clean = path.replace(/^\/+/, "");
    if (!(TOTH_FX_READ_PATHS as readonly string[]).includes(clean)) {
      throw new TothFxPathNotAllowedError(clean);
    }

    let access = await this.tokens.getAccessToken();
    let renewed = false;
    let transientAttempts = 0;

    for (;;) {
      const outcome = await this.attempt(clean, body, access);
      switch (outcome.kind) {
        case "ok":
          return outcome.data;

        case "unauthorized":
          // `invalid_client` = faltou o Bearer: bug nosso, renovar não resolve.
          // Segunda 401 depois de renovar: não insiste — o firewall conta.
          if (outcome.code === "invalid_client" || renewed) {
            throw new TothFxAuthError(
              `O Toth recusou o token de acesso${renewed ? " mesmo após renovar" : ""}: ${outcome.message}`,
              outcome.code === "invalid_client" ? "invalid_client" : "invalid_token",
            );
          }
          access = await this.tokens.refreshAfterRejection(access);
          renewed = true;
          continue;

        case "forbidden":
          throw new TothFxAuthError(
            `O Toth negou o acesso (403): ${outcome.message}. Não renovar; falar com a SCL.`,
            "forbidden",
          );

        case "client_error":
          throw new TothFxRequestError(outcome.message, outcome.status, outcome.bodyPreview);

        case "transient":
          transientAttempts++;
          if (transientAttempts >= this.maxAttempts) {
            throw new TothFxTransientError(outcome.message, outcome.status);
          }
          await this.sleep(this.backoffMs[Math.min(transientAttempts - 1, this.backoffMs.length - 1)]);
          continue;
      }
    }
  }

  /**
   * Compatível com o `TothClient.get` que o sync de clientes usa. Só `clientes`,
   * e só a página: o ERP novo pagina (25 por página, `hasNext`) e o corpo desta
   * rota ainda não foi medido com o servidor real — então NENHUM campo além de
   * `page` é enviado (campo desconhecido pode zerar o resultado com HTTP 200, e
   * erro 400 pesa mais no firewall).
   */
  async get(path: string, params: Record<string, string> = {}): Promise<unknown> {
    if (path.replace(/^\/+/, "") !== "clientes") throw new TothFxPathNotAllowedError(path);
    const page = Number.parseInt(params.page ?? "1", 10);
    return this.postEnvelope("clientes", { page: Number.isFinite(page) && page > 0 ? page : 1 });
  }

  private async attempt(
    path: string,
    body: Record<string, unknown>,
    access: TothFxAccess,
  ): Promise<FxAttempt> {
    let res: Response;
    try {
      res = await timedFetch(
        this.fetchImpl,
        `${this.origin}${TOTH_FX_API_PATH}/${path}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${access.token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
            "User-Agent": TOTH_FX_USER_AGENT,
          },
          body: JSON.stringify(body),
        },
        this.timeoutMs,
        `/${path}`,
      );
    } catch (err) {
      if (err instanceof TothFxTransientError) {
        return { kind: "transient", status: null, message: err.message };
      }
      throw err;
    }

    const text = await res.text();
    const parsed = safeJson(text);
    const err = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : null;
    const code = err && typeof err.code === "string" ? err.code : "";
    const errMessage = err && typeof err.message === "string"
      ? scrubCredentials(err.message).slice(0, 200)
      : "";

    if (res.status === 401) {
      return { kind: "unauthorized", code: code || "invalid_token", message: errMessage || "HTTP 401" };
    }
    if (res.status === 403) {
      return { kind: "forbidden", message: errMessage || "HTTP 403" };
    }
    if (res.status >= 500) {
      return { kind: "transient", status: res.status, message: `O Toth respondeu HTTP ${res.status} em /${path}.` };
    }
    if (!res.ok) {
      return {
        kind: "client_error",
        status: res.status,
        message: `O Toth recusou /${path} (HTTP ${res.status})${errMessage ? `: ${errMessage}` : ""}.`,
        bodyPreview: preview(scrubCredentials(text)),
      };
    }

    // 200 com erro dentro: o vício que o ERP antigo já tinha. "Sem linhas" e "não
    // consegui perguntar" não podem virar a mesma frase.
    if (err || (isRecord(parsed) && typeof parsed.error === "string")) {
      const msg = errMessage || (isRecord(parsed) && typeof parsed.error === "string" ? parsed.error : "erro sem descrição");
      if (code === "invalid_token") return { kind: "unauthorized", code, message: msg };
      return {
        kind: "client_error",
        status: res.status,
        message: `O Toth devolveu erro em /${path}: ${scrubCredentials(msg).slice(0, 200)}`,
        bodyPreview: "",
      };
    }

    if (Array.isArray(parsed)) return { kind: "ok", data: { data: parsed, hasNext: false } };
    if (!isRecord(parsed)) {
      return {
        kind: "client_error",
        status: res.status,
        message: `Resposta de /${path} não é um objeto JSON — o envelope {data, page, hasNext} é o contrato.`,
        bodyPreview: preview(scrubCredentials(text)),
      };
    }
    return { kind: "ok", data: parsed };
  }
}
