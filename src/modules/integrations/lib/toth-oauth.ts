/**
 * Vínculo OAuth 2.1 com o Toth — regras puras, sem React.
 *
 * ⚠️ Mesma regra do `toth-endpoint.ts`: isto é UX, não é a fronteira. A
 * validação que vale é a das edge functions `toth-fx-configure` e
 * `toth-oauth-start`. Aqui só se diz ao admin, antes do clique, o que o servidor
 * vai recusar — e, principalmente, o que fazer depois que o Toth devolve o
 * navegador para o Torque com `?toth=error&reason=…`.
 */

export type TothAuthMode = "legacy" | "oauth_fx";
export type TothLinkStatus = "unlinked" | "linked" | "link_required";

/** Estado da integração numa linha só — o que a tela mostra no topo do card. */
export type TothOAuthPhase = "unlinked" | "linked" | "link_required" | "paused";

// ─── Origem ────────────────────────────────────────────────────────────────

export interface TothFxOriginReading {
  valid: boolean;
  /** `https://host:porta` normalizado — o que vai para o servidor. */
  origin: string | null;
  /** Mensagem para a tela. Vazia quando válido ou vazio. */
  message: string;
}

/**
 * O servidor aceita só `https://host[:porta]`: sem caminho, sem consulta, sem
 * credencial na URL. Vazio não é erro aqui — é "ainda não preenchido".
 */
export function readTothFxOrigin(raw: string): TothFxOriginReading {
  const value = raw.trim();
  if (value === "") return { valid: false, origin: null, message: "" };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { valid: false, origin: null, message: "Endereço inválido. Use o formato https://host:8443." };
  }
  if (url.protocol !== "https:") {
    return { valid: false, origin: null, message: "O endereço precisa começar com https://." };
  }
  if (url.username || url.password) {
    return { valid: false, origin: null, message: "Tire usuário e senha do endereço." };
  }
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    return { valid: false, origin: null, message: "Informe só o servidor (https://host:porta), sem caminho." };
  }
  return { valid: true, origin: url.origin, message: "" };
}

// ─── Fase ──────────────────────────────────────────────────────────────────

export function isTothBreakerOpen(breakerUntil: string | null, now: number = Date.now()): boolean {
  if (!breakerUntil) return false;
  const t = Date.parse(breakerUntil);
  return Number.isFinite(t) && t > now;
}

export function tothOAuthPhase(input: {
  linkStatus: TothLinkStatus;
  breakerUntil: string | null;
  now?: number;
}): TothOAuthPhase {
  if (isTothBreakerOpen(input.breakerUntil, input.now)) return "paused";
  return input.linkStatus;
}

// ─── Mensagens ─────────────────────────────────────────────────────────────

/** Por que o disjuntor abriu, e o que a pessoa faz a seguir. */
export function tothBreakerMessage(reason: string | null): string {
  switch (reason) {
    case "invalid_grant":
    case "invalid_token":
    case "link_required":
      return "O vínculo caiu. Refaça o vínculo com o usuário do ERP e depois reative.";
    case "invalid_client":
      return "O Toth recusou a credencial do aplicativo. Confira client_id e client_secret, salve e reative.";
    case "forbidden":
      return "O ERP negou o acesso. Fale com a SCL antes de reativar.";
    default:
      return "A integração foi pausada depois de falhas seguidas. Corrija a causa e reative.";
  }
}

/** Rótulo curto do motivo, para a linha de estado. */
export function tothBreakerLabel(reason: string | null): string {
  switch (reason) {
    case "invalid_grant":
    case "invalid_token":
    case "link_required":
      return "o vínculo caiu";
    case "invalid_client":
      return "credencial do aplicativo recusada";
    case "forbidden":
      return "acesso negado pelo ERP";
    default:
      return "falhas seguidas";
  }
}

const AUTH_DENIED_DETAIL: Record<string, string> = {
  access_denied: "O usuário não tem permissão no Toth. Fale com o administrador do ERP.",
  login_required: "O Toth pediu login e ele não foi concluído. Tente vincular de novo.",
  invalid_request: "O Toth recusou o pedido de vínculo. Confira o endereço e a credencial do aplicativo.",
  unauthorized_client: "O aplicativo não está autorizado no Toth. Confira client_id com o administrador do ERP.",
  invalid_scope: "O Toth não aceitou as permissões pedidas. Fale com o administrador do ERP.",
  server_error: "O Toth teve um erro ao autorizar. Tente de novo em alguns minutos.",
  erro: "O Toth devolveu um erro ao autorizar. Tente de novo.",
};

const RETURN_REASON: Record<string, string> = {
  state_invalido: "O pedido de vínculo expirou ou já foi usado. Clique em Vincular de novo.",
  codigo_ausente: "O Toth voltou sem o código de autorização. Tente vincular de novo.",
  sem_permissao: "Só administradores da organização podem vincular o Toth.",
  conexao_invalida: "O endereço salvo não é válido. Corrija o endereço, salve e vincule de novo.",
  servidor_inesperado: "O endereço que respondeu não é o servidor salvo. Confira o endereço e vincule de novo.",
  credencial_ausente: "Falta client_id e client_secret. Preencha, salve e vincule de novo.",
  troca_recusada: "O Toth recusou a credencial do aplicativo. Confira client_id e client_secret.",
  erro_na_integracao: "Não foi possível concluir o vínculo. Tente de novo; se repetir, fale com o suporte.",
};

export type TothOAuthReturn =
  | { kind: "linked"; message: string }
  | { kind: "error"; message: string };

const GENERIC_RETURN_ERROR = "Não foi possível concluir o vínculo. Tente de novo.";

/** Lê o retorno do callback. `null` quando a URL não traz `toth=…`. */
export function readTothOAuthReturn(params: URLSearchParams): TothOAuthReturn | null {
  const result = params.get("toth");
  if (result === "linked") return { kind: "linked", message: "Usuário do ERP vinculado." };
  if (result !== "error") return null;

  const reason = params.get("reason") ?? "";
  if (reason === "autorizacao_recusada") {
    const detail = params.get("detail") ?? "";
    return {
      kind: "error",
      message:
        AUTH_DENIED_DETAIL[detail] ?? "O Toth recusou a autorização. Fale com o administrador do ERP.",
    };
  }
  return { kind: "error", message: RETURN_REASON[reason] ?? GENERIC_RETURN_ERROR };
}

/** Parâmetros que o callback acrescenta — todos saem da URL depois da leitura. */
export const TOTH_OAUTH_RETURN_PARAMS = ["toth", "reason", "detail"] as const;
