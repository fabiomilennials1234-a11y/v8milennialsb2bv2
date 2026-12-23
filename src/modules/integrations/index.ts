/**
 * Module integrations — API pública.
 *
 * Public surface do bounded context. Tudo cross-module passa por aqui.
 * Internals (subpastas) são privados — ESLint `boundaries` impede import direto.
 *
 * Ver `./CLAUDE.md` para escopo (provider adapters: Google Calendar, Meta, TinyERP,
 * Omie, Asaas, SZ.Chat, Cal.com).
 */

// ─── ERP: Omie (camada multi-ERP provider-neutral, ADR-0020) ───────────────
export {
  useOmieStatus,
  useConnectOmie,
  useDisconnectOmie,
  useSyncOmieClientes,
  useSyncOmiePedidos,
  useSyncOmieFinanceiro,
  useNotasFiscais,
  useTitulos,
  useUpdateOmieSyncMode,
  type OmieSyncMode,
  type OmieConnectionStatus,
  type NotaFiscal,
  type Titulo,
  type TituloStatus,
} from "./hooks/useOmie";

// ─── ERP: Toth (on-premise — SCRUM-229, Café Jurerê) ──────────────────────
export {
  useTothStatus,
  useConnectToth,
  useDisconnectToth,
  useSyncTothClientes,
  useSyncTothCobrancas,
  useSyncTothPedidos,
  useSimulateTothClientes,
  useUpdateTothActiveWindow,
  useUpdateTothEmpresa,
  useUpdateTothSyncMode,
  type TothDryRunResult,
  type TothSyncMode,
  type TothTokenTransport,
  type TothConnectionStatus,
  type TothConnectInput,
} from "./hooks/useToth";

export {
  readTothEndpoint,
  canSubmitTothConnection,
  isFlowPartValid,
  type TothEndpointReading,
  type TothEndpointVerdict,
} from "./lib/toth-endpoint";

// Vínculo OAuth 2.1 do Toth (authorization code + PKCE).
export {
  useTothOAuthState,
  useSaveTothFxConfig,
  useStartTothOAuth,
  useResetTothBreaker,
  useUnlinkToth,
  type TothOAuthState,
  type TothFxConfigureInput,
} from "./hooks/useTothOAuth";

export {
  readTothFxOrigin,
  readTothOAuthReturn,
  tothBreakerMessage,
  tothBreakerLabel,
  TOTH_OAUTH_RETURN_PARAMS,
  type TothOAuthPhase,
  type TothOAuthReturn,
  type TothAuthMode,
  type TothLinkStatus,
} from "./lib/toth-oauth";

export { useErpProvider, type UseErpProviderResult } from "./hooks/useErpProvider";
export {
  resolveErpProvider,
  TINY_CAPABILITIES,
  OMIE_CAPABILITIES,
  TOTH_CAPABILITIES,
  type ErpCapabilities,
  type ErpProviderId,
  type ErpProviderManifest,
} from "./lib/erp-provider";
