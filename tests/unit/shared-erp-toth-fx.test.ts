/**
 * Tests for _shared/erp/toth-fx.ts — transporte do Toth OAuth 2.1.
 *
 * O servidor real NUNCA foi exercitado: o firewall do ERP bane o IP por
 * sondagem, caminho fora do contrato e falha de auth repetida, então estes
 * testes são a única prova do transporte antes do primeiro vínculo. O foco está
 * nas regras que o código impõe por construção: allowlist de leitura, 4xx sem
 * repetição, User-Agent próprio e nenhum segredo em mensagem de erro.
 */
import { describe, it, expect, vi } from "vitest";
import {
  TOTH_FX_USER_AGENT,
  TothFxAuthError,
  TothFxClient,
  TothFxPathNotAllowedError,
  TothFxRequestError,
  TothFxTransientError,
  basicAuthHeader,
  buildAuthorizeUrl,
  createPkce,
  createState,
  exchangeAuthorizationCode,
  fxNeedsHumanAction,
  issuerMatches,
  makeFxFetch,
  normalizeFxOrigin,
  refreshAccessToken,
  s256Challenge,
  sha256Hex,
  type TothFxTokenProvider,
} from "../../supabase/functions/_shared/erp/toth-fx";

const ORIGIN = "https://erp.exemplo.com.br:8443";
const CREDS = { origin: ORIGIN, clientId: "app-id", clientSecret: "s3gredo/com+chars=" };
const SECRET_TOKEN = "eyJhbGciOiJIUzI1NiJ9.payload-secreto.assinatura";

function res(body: unknown, status = 200): Response {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as unknown as Response;
}

describe("PKCE e utilidades", () => {
  it("S256 bate com o vetor do RFC 7636 (apêndice B)", async () => {
    expect(await s256Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("verifier tem 43–128 caracteres do alfabeto permitido e o challenge é o S256 dele", async () => {
    const { verifier, challenge } = await createPkce();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);
    expect(challenge).toBe(await s256Challenge(verifier));
    expect(challenge).not.toContain("=");
  });

  it("não repete verifier nem state entre tentativas", async () => {
    const a = await createPkce();
    const b = await createPkce();
    expect(a.verifier).not.toBe(b.verifier);
    expect(createState()).not.toBe(createState());
    expect(createState().length).toBeGreaterThanOrEqual(22); // ≥ 16 bytes em base64url
  });

  it("sha256Hex é o hash conhecido de 'abc'", async () => {
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("Basic faz urlencode de id e secret antes do base64 (RFC 6749 §2.3.1)", () => {
    const header = basicAuthHeader("app id", "a:b/c+d=");
    expect(header.startsWith("Basic ")).toBe(true);
    expect(atob(header.slice(6))).toBe("app+id:a%3Ab%2Fc%2Bd%3D");
  });

  it("iss precisa ser o servidor esperado (RFC 9207), ignorando barra final e caixa", () => {
    expect(issuerMatches(`${ORIGIN}/`, ORIGIN)).toBe(true);
    expect(issuerMatches("HTTPS://ERP.EXEMPLO.COM.BR:8443", ORIGIN)).toBe(true);
    expect(issuerMatches("https://atacante.exemplo", ORIGIN)).toBe(false);
    expect(issuerMatches(null, ORIGIN)).toBe(false);
  });
});

describe("normalizeFxOrigin", () => {
  it("aceita https com porta e remove a barra final", () => {
    expect(normalizeFxOrigin("https://cafejurere.ddns.net:8443/")).toBe("https://cafejurere.ddns.net:8443");
  });

  it("recusa http — esta integração existe para sair do tráfego em claro", () => {
    expect(() => normalizeFxOrigin("http://cafejurere.ddns.net:8443")).toThrow(/https/);
  });

  it("recusa caminho: /toth/oauth e /toth/fx/crm são fixos no código", () => {
    expect(() => normalizeFxOrigin("https://host:8443/toth/fx/crm")).toThrow(/sem caminho/);
  });

  it("recusa host de rede interna (guarda anti-SSRF)", () => {
    expect(() => normalizeFxOrigin("https://10.0.0.5:8443")).toThrow();
    expect(() => normalizeFxOrigin("https://localhost:8443")).toThrow();
    expect(() => normalizeFxOrigin("https://169.254.169.254")).toThrow();
  });
});

describe("buildAuthorizeUrl", () => {
  it("monta o authorize com PKCE S256 e scope flow-api", () => {
    const url = new URL(
      buildAuthorizeUrl({
        origin: ORIGIN,
        clientId: "app-id",
        redirectUri: "https://x.supabase.co/functions/v1/toth-oauth-callback",
        state: "st",
        challenge: "ch",
      }),
    );
    expect(url.origin + url.pathname).toBe(`${ORIGIN}/toth/oauth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "app-id",
      redirect_uri: "https://x.supabase.co/functions/v1/toth-oauth-callback",
      scope: "flow-api",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });
});

describe("makeFxFetch", () => {
  it("sem certificado devolve o fetch padrão", () => {
    expect(makeFxFetch(null)).toBe(globalThis.fetch);
    expect(makeFxFetch("   ")).toBe(globalThis.fetch);
  });

  it("com certificado num runtime sem Deno.createHttpClient LANÇA — nunca cai em silêncio para o fetch padrão", () => {
    const saved = (globalThis as { Deno?: unknown }).Deno;
    (globalThis as { Deno?: unknown }).Deno = undefined;
    try {
      expect(() => makeFxFetch("-----BEGIN CERTIFICATE-----\nAA\n-----END CERTIFICATE-----")).toThrow(/certificado próprio/);
    } finally {
      (globalThis as { Deno?: unknown }).Deno = saved;
    }
  });
});

describe("endpoint de token", () => {
  const ok = {
    access_token: SECRET_TOKEN,
    refresh_token: "refresh-secreto",
    token_type: "Bearer",
    expires_in: 900,
    scope: "flow-api",
  };

  it("troca o code enviando Basic, PKCE e User-Agent próprio", async () => {
    const fetchImpl = vi.fn(async () => res(ok));
    const set = await exchangeAuthorizationCode(
      CREDS,
      { code: "cod", redirectUri: "https://x/cb", codeVerifier: "ver" },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(set).toEqual({ accessToken: SECRET_TOKEN, refreshToken: "refresh-secreto", expiresInSec: 900, scope: "flow-api" });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${ORIGIN}/toth/oauth/token`);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(basicAuthHeader(CREDS.clientId, CREDS.clientSecret));
    expect(headers["User-Agent"]).toBe(TOTH_FX_USER_AGENT);
    const form = new URLSearchParams(init.body as string);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: "authorization_code",
      code: "cod",
      redirect_uri: "https://x/cb",
      code_verifier: "ver",
    });
  });

  it("renova com grant_type=refresh_token", async () => {
    const fetchImpl = vi.fn(async () => res(ok));
    await refreshAccessToken(CREDS, "r1", { fetchImpl: fetchImpl as unknown as typeof fetch });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "r1",
    });
  });

  it("401 invalid_client → TothFxAuthError(invalid_client): credencial errada, NÃO refazer vínculo", async () => {
    const f = vi.fn(async () => res({ error: "invalid_client" }, 401));
    const err = await refreshAccessToken(CREDS, "r1", { fetchImpl: f as unknown as typeof fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxAuthError);
    expect(err.code).toBe("invalid_client");
    expect(err.message).toMatch(/não refaça o vínculo/);
  });

  it("400 invalid_grant → TothFxAuthError(invalid_grant): vínculo morreu", async () => {
    const f = vi.fn(async () =>
      res({ error: "invalid_grant", error_description: "invalid_grant: refresh_token expirado." }, 400),
    );
    const err = await refreshAccessToken(CREDS, "r1", { fetchImpl: f as unknown as typeof fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxAuthError);
    expect(err.code).toBe("invalid_grant");
    expect(fxNeedsHumanAction(err)).toBe(true);
  });

  it("5xx → transitório, e transitório NÃO exige ação humana", async () => {
    const f = vi.fn(async () => res("falha", 503));
    const err = await refreshAccessToken(CREDS, "r1", { fetchImpl: f as unknown as typeof fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxTransientError);
    expect(err.ambiguous).toBe(false);
    expect(fxNeedsHumanAction(err)).toBe(false);
  });

  it("falha de rede é transitória E ambígua (o ERP pode ter rotacionado o refresh)", async () => {
    const f = vi.fn(async () => {
      throw new Error("connection reset");
    });
    const err = await refreshAccessToken(CREDS, "r1", { fetchImpl: f as unknown as typeof fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxTransientError);
    expect(err.ambiguous).toBe(true);
  });

  it("200 sem os campos obrigatórios é erro de contrato e só cita NOMES de campo", async () => {
    const f = vi.fn(async () => res({ access_token: SECRET_TOKEN }));
    const err = await refreshAccessToken(CREDS, "r1", { fetchImpl: f as unknown as typeof fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxRequestError);
    expect(err.message).toContain("access_token");
    expect(err.message).not.toContain(SECRET_TOKEN);
  });

  it("mensagem de erro nunca carrega client_secret, refresh nem code", async () => {
    const f = vi.fn(async () =>
      res({ error: "invalid_request", error_description: `refresh_token=refresh-secreto Authorization: Bearer ${SECRET_TOKEN}` }, 400),
    );
    const err = await exchangeAuthorizationCode(
      CREDS,
      { code: "code-secreto", redirectUri: "https://x/cb", codeVerifier: "verifier-secreto" },
      { fetchImpl: f as unknown as typeof fetch },
    ).catch((e) => e);
    for (const segredo of [CREDS.clientSecret, "code-secreto", "verifier-secreto", SECRET_TOKEN]) {
      expect(err.message).not.toContain(segredo);
    }
  });
});

describe("TothFxClient", () => {
  function provider(initial = { token: "tok-1", generation: 1 }) {
    const refresh = vi.fn(async () => ({ token: "tok-2", generation: 2 }));
    const p: TothFxTokenProvider = {
      getAccessToken: vi.fn(async () => initial),
      refreshAfterRejection: refresh,
    };
    return { p, refresh };
  }
  const instant = async () => {};

  it("POST com Bearer, JSON e User-Agent próprio em /toth/fx/crm/<rota>", async () => {
    const { p } = provider();
    const f = vi.fn(async () => res({ data: [{ codigoCliente: 1 }], page: 1, hasNext: false }));
    const client = new TothFxClient(`${ORIGIN}/`, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    const out = await client.postEnvelope("pedidos", { dataInicial: "2026-12-01", dataFinal: "2026-12-14", page: 1 });
    expect(out.hasNext).toBe(false);

    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${ORIGIN}/toth/fx/crm/pedidos`);
    expect(init.method).toBe("POST");
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer tok-1");
    expect(h["User-Agent"]).toBe(TOTH_FX_USER_AGENT);
    expect(JSON.parse(init.body as string)).toEqual({ dataInicial: "2026-12-01", dataFinal: "2026-12-14", page: 1 });
  });

  it("ROTA FORA DA ALLOWLIST não chega à rede (incluirCliente grava no ERP; produtos não é usado)", async () => {
    const { p } = provider();
    const f = vi.fn();
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    for (const path of ["incluirCliente", "produtos", "cobrancas", "../oauth/token", "clientes/1"]) {
      await expect(client.postEnvelope(path, {})).rejects.toBeInstanceOf(TothFxPathNotAllowedError);
    }
    expect(f).not.toHaveBeenCalled();
    expect(p.getAccessToken).not.toHaveBeenCalled();
  });

  it("401 invalid_token → renova UMA vez e repete com o token novo", async () => {
    const { p, refresh } = provider();
    const f = vi
      .fn()
      .mockResolvedValueOnce(res({ error: { code: "invalid_token", message: "vencido", status: 401 } }, 401))
      .mockResolvedValueOnce(res({ data: [], hasNext: false }));
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    await client.postEnvelope("clientes", { page: 1 });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith({ token: "tok-1", generation: 1 }); // diz QUAL geração falhou
    expect((f.mock.calls[1][1].headers as Record<string, string>).Authorization).toBe("Bearer tok-2");
  });

  it("segunda 401 depois de renovar NÃO insiste (o firewall conta falha de auth)", async () => {
    const { p, refresh } = provider();
    const f = vi.fn(async () => res({ error: { code: "invalid_token", message: "x", status: 401 } }, 401));
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    const err = await client.postEnvelope("clientes", { page: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxAuthError);
    expect(err.code).toBe("invalid_token");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("401 invalid_client (faltou o Bearer) é bug nosso: nem renova", async () => {
    const { p, refresh } = provider();
    const f = vi.fn(async () => res({ error: { code: "invalid_client", message: "x", status: 401 } }, 401));
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    const err = await client.postEnvelope("clientes", { page: 1 }).catch((e) => e);
    expect(err.code).toBe("invalid_client");
    expect(refresh).not.toHaveBeenCalled();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("403 → exige ação humana, sem renovar e sem repetir", async () => {
    const { p, refresh } = provider();
    const f = vi.fn(async () => res({ error: { code: "insufficient_scope", message: "sem permissão", status: 403 } }, 403));
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    const err = await client.postEnvelope("clientes", { page: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxAuthError);
    expect(err.code).toBe("forbidden");
    expect(refresh).not.toHaveBeenCalled();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("400/404 nunca são repetidos (erro pesa mais que sucesso no firewall)", async () => {
    for (const status of [400, 404, 422]) {
      const { p } = provider();
      const f = vi.fn(async () => res({ error: { message: "dataInicial obrigatória", status } }, status));
      const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
      const err = await client.postEnvelope("pedidos", {}).catch((e) => e);
      expect(err).toBeInstanceOf(TothFxRequestError);
      expect(err.status).toBe(status);
      expect(f).toHaveBeenCalledTimes(1);
    }
  });

  it("5xx tem backoff de 1 s e 2 s e para na terceira tentativa", async () => {
    const { p } = provider();
    const sleep = vi.fn(async () => {});
    const f = vi.fn(async () => res("falha", 502));
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep });
    const err = await client.postEnvelope("clientes", { page: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxTransientError);
    expect(f).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it("5xx seguido de 200 recupera sem erro", async () => {
    const { p } = provider();
    const f = vi
      .fn()
      .mockResolvedValueOnce(res("falha", 503))
      .mockResolvedValueOnce(res({ data: [{ a: 1 }], hasNext: true }));
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    const out = await client.postEnvelope("clientes", { page: 1 });
    expect(out.hasNext).toBe(true);
  });

  it("200 com erro dentro NÃO vira 'zero linhas' (não é sucesso vazio)", async () => {
    const { p } = provider();
    const f = vi.fn(async () => res({ error: { message: "campo desconhecido: limit", status: 400 } }));
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    const err = await client.postEnvelope("clientes", { page: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxRequestError);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("raiz em array é embrulhada no envelope", async () => {
    const { p } = provider();
    const f = vi.fn(async () => res([{ codigoCliente: 1 }]));
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
    expect(await client.postEnvelope("clientes", { page: 1 })).toEqual({ data: [{ codigoCliente: 1 }], hasNext: false });
  });

  it("erro de rede aparece como transitório sem vazar o Bearer", async () => {
    const { p } = provider({ token: SECRET_TOKEN, generation: 1 });
    const f = vi.fn(async () => {
      throw new Error(`falha enviando Authorization: Bearer ${SECRET_TOKEN}`);
    });
    const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant, maxAttempts: 1 });
    const err = await client.postEnvelope("clientes", { page: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(TothFxTransientError);
    expect(err.message).not.toContain(SECRET_TOKEN);
  });

  describe("get() — compatível com o sync de clientes", () => {
    it("só envia `page`: nenhum campo não medido (limit, filtros) chega ao ERP", async () => {
      const { p } = provider();
      const f = vi.fn(async () => res({ data: [], hasNext: false }));
      const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
      await client.get("clientes", { page: "3", limit: "100", marcas: "1,2", diasCompras: "365", cnpj: "123" });
      const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({ page: 3 });
    });

    it("página inválida cai em 1 e outras rotas são recusadas", async () => {
      const { p } = provider();
      const f = vi.fn(async () => res({ data: [], hasNext: false }));
      const client = new TothFxClient(ORIGIN, p, { fetchImpl: f as unknown as typeof fetch, sleep: instant });
      await client.get("clientes", { page: "abc" });
      expect(JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)).toEqual({ page: 1 });
      await expect(client.get("pedidos")).rejects.toBeInstanceOf(TothFxPathNotAllowedError);
    });
  });
});
