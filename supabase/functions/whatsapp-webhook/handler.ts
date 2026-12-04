import { applyMessageUpdate, isFileDownloadedNotification, isPureReceiptUpdate, normalizeMessageUpdatePayload, type UnmatchedReceiptOutcome } from "./message-update.ts";
import {
  uazapiEventMessage,
  uazapiMessageEdit,
  uazapiMessageReaction,
  mergeUazapiReaction,
  type UazapiMessageEdit,
} from "../_shared/uazapi-event.ts";
import { scheduleContactAvatarCandidate } from "../_shared/contact-avatar-schedule.ts";
import { storedUazapiConnectionState } from "../_shared/uazapi-connection-state.ts";
import { messageTimestamp } from "./message-timestamp.ts";
import { recordQuotePresentation, completeQuotePresentations } from "../_shared/quotes/presentation.ts";
// deno-lint-ignore-file no-explicit-any
/**
 * whatsapp-webhook — Uazapi provider webhook ingress.
 *
 * URL format (configured in Uazapi via updateWebhook):
 *   https://<supabase-ref>.supabase.co/functions/v1/whatsapp-webhook/<SECRET>
 *
 * With addUrlEvents: true:
 *   .../whatsapp-webhook/<SECRET>/<event>
 *
 * Auth: secret path segment validated with constant-time compare.
 * Tenant resolution: one RPC, resolve_uazapi_instance (uazapi_instance_id,
 * then per-instance token). RPC = POST, so the token never lands in a URL.
 * Idempotency: UPSERT on (message_id, instance_id) — preserves contract from
 * commit 3066b5e. Echo elimination is server-side via excludeMessages filter
 * configured at instance creation (T2.2).
 *
 * Events supported Fase 2: messages, messages_update, connection.
 * Other events: 200 OK + unhandled_event log.
 *
 * verify_jwt = false (configured in config.toml).
 */

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { withErrorBoundary } from "../_shared/error-boundary.ts";
import { withSecurityHeaders } from "../_shared/security-headers.ts";
import { logRuntime } from "../_shared/logger.ts";
import { setorDoNumero } from "../_shared/numero-reservado.ts";
import { upsertPipeEntry } from "../_shared/pipeline-adapter.ts";
import { authorFromWebhookEcho } from "../_shared/message-authorship.ts";
import { logCopilotCancellation } from "../_shared/copilot/cancellation.ts";
import { checkReplyGate, replyTurnFromAgentResponse } from "../_shared/copilot/reply-gate.ts";
import {
  downloadAndPersistMedia,
  enqueueMediaJob,
  isWhatsAppCdnUrl as isWhatsAppCdnUrlShared,
  stampMediaJob,
} from "../_shared/whatsapp-media.ts";
import { shouldPersistMedia } from "./group-media-gate.ts";
import { timingSafeCompare, checkRateLimitPersistent } from "../_shared/auth.ts";
import { extractOwnerNumber } from "../_shared/whatsapp-owner.ts";
import {
  DLQ_REPLAY_MAX_ATTEMPTS,
  makePoisonChecker,
  POISON_DROP_LOG_SAMPLE,
} from "./poison-denylist.ts";
import {
  buildReplyContext,
  extractQuotedMessageId,
  extractQuotedParticipant,
  extractQuotedSnapshotText,
  extractQuotedText,
} from "./quoted-text.ts";
import { echoStatus, statusesBeforeEcho } from "./echo-status.ts";
import { uazapiIngestRpcEnabled } from "./ingest-rpc-flag.ts";
import { extractInteractiveSelection } from "./interactive-reply.ts";
import {
  buildMessageIdCandidates,
} from "./message-id.ts";

// ============================================================================
// Config
// ============================================================================

const BODY_SIZE_LIMIT = 2 * 1024 * 1024; // 2MB
const PROCESSING_TIMEOUT_MS = 12_000;
const RATE_LIMIT_MAX = 1000; // per IP per minute
const RATE_LIMIT_WINDOW_MS = 60_000;
const REPLAY_WINDOW_MS = 5 * 60_000; // 5 minutes

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const UAZAPI_WEBHOOK_SECRET = Deno.env.get("UAZAPI_WEBHOOK_SECRET") ?? "";
const UAZAPI_BASE_URL = Deno.env.get("UAZAPI_BASE_URL") ?? "";

const MEDIA_PERSIST_TIMEOUT_MS = 25_000;

// ============================================================================
// In-memory rate limit (follow-up: KV/Redis before prod volume)
// ============================================================================

const rateLimitState = new Map<string, { count: number; resetAt: number }>();

// ============================================================================
// Poison-token early-drop (ERR-4) — ghost instances still webhook-bound on the
// Uazapi side. Verdict derived from the DLQ itself (see poison-denylist.ts);
// same per-isolate lifetime as rateLimitState above.
// ============================================================================

const isPoisonToken = makePoisonChecker({
  countExhausted: async (token) => {
    try {
      const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      // RPC (POST) so the token travels in the body — a REST filter
      // `payload->>token=eq.<TOKEN>` would land in edge_logs in clear text.
      const { data, error } = await supabase.rpc("count_exhausted_uazapi_dlq_by_token", {
        p_token: token,
        p_min_attempts: DLQ_REPLAY_MAX_ATTEMPTS,
      });
      if (error || data === null || data === undefined) return null;
      const count = Number(data);
      return Number.isFinite(count) ? count : null;
    } catch {
      return null;
    }
  },
});
let poisonDropsSinceBoot = 0;

function checkRateLimit(ip: string): { allowed: boolean; remaining: number } {
  const now = Date.now();
  const rec = rateLimitState.get(ip);
  if (!rec || rec.resetAt <= now) {
    rateLimitState.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true, remaining: RATE_LIMIT_MAX - 1 };
  }
  if (rec.count >= RATE_LIMIT_MAX) return { allowed: false, remaining: 0 };
  rec.count += 1;
  return { allowed: true, remaining: RATE_LIMIT_MAX - rec.count };
}

// ============================================================================
// Constant-time secret comparison — uses shared timingSafeCompare from auth.ts
// (handles length-mismatch without leaking timing info)
// ============================================================================

// ============================================================================
// Interfaces — pipeline types
// ============================================================================

export interface NormalizedMessage {
  organization_id: string;
  instance_id: string;
  message_id: string | null;
  remote_jid: string;
  phone_number: string | null;
  direction: string;
  message_type: string;
  content: string | null;
  condition_text: string | null;
  condition_text_source: "text" | "caption" | "interactive" | "synthetic" | null;
  media_url: string | null;
  push_name: string | null;
  status: string;
  timestamp: string;
  raw_payload: Record<string, unknown>;
  is_group: boolean;
  received_via?: string;
  /**
   * Só a edição cuja original não está gravada (handleMessagesEvent). Vai pelo
   * upsert PostgREST: a RPC `ingest_uazapi_message` recusa chaves fora do
   * c_allowed, e `edited` não está lá.
   */
  edited?: boolean;
}

export interface PersistedMessage {
  button_reply_recognized?: boolean;
  row_id: string;
  organization_id: string;
  instance_id: string;
  message_id: string;
  phone_number: string;
  content: string | null;
  direction: string;
  message_type: string;
  push_name: string | null;
  media_url: string | null;
  provider: string;
}

const COPILOT_MEDIA_TYPES = new Set(["audio", "ptt", "image", "video", "document"]);

export function computeShouldTriggerCopilot(normalized: {
  direction: string;
  content: string | null;
  phone_number: string | null;
  message_type: string;
  media_url: string | null;
}): boolean {
  if (normalized.direction !== "incoming") return false;
  if (!normalized.phone_number) return false;

  const hasTextContent = !!normalized.content && normalized.content.trim().length > 0;
  if (hasTextContent) return true;

  return COPILOT_MEDIA_TYPES.has(normalized.message_type) && !!normalized.media_url;
}


export interface ReactionContext {
  shouldTriggerCopilot: boolean;
  shouldResolveWaitResponse: boolean;
  isGroup: boolean;
  replaySource: string | null;
  conversationId?: string | null;
  /**
   * Setor dono do número que recebeu (`reserved_for`). Os chamadores do webhook
   * já têm a instância resolvida e passam o valor — custo zero por evento.
   * Ausente (`undefined`) = quem chamou não sabe; aí consulta-se com cache.
   */
  numeroReservado?: string | null;
}

// ============================================================================
// Event handlers
// ============================================================================

type ResolvedInstance = {
  id: string;
  organization_id: string;
  instance_name: string;
  /**
   * Número dono da linha. É o prefixo do `message_id` composto que gravamos
   * (`<phone_number>:<ID>`) — bate em 100% das linhas do prod (32.637/32.637 em
   * 24h), enquanto `raw_payload->>'owner'` falta em algumas. Ver
   * `buildMessageIdCandidates`.
   */
  phone_number: string | null;
  provider?: string | null;
  /** Setor dono do número (`'collections'` = cobrança, ADR-0040). Vem do `resolve_uazapi_instance`. */
  reserved_for?: string | null;
};

type InstanceResolution = { instance: ResolvedInstance; via: "instance_id" | "token" };

/**
 * Resolve o tenant do evento numa única RPC (`resolve_uazapi_instance`,
 * service_role only): uazapi_instance_id primeiro, token depois.
 *
 * É RPC — POST — de propósito: o token por instância vai no CORPO. Antes eram
 * três GETs REST, um deles `whatsapp_instance_secrets?uazapi_token=eq.<TOKEN>`,
 * e edge_logs grava a query string em claro (~5,5 mil linhas/h, 90 tokens).
 * Erro ou nenhuma linha → null, como o `.maybeSingle()` antigo.
 */
async function resolveUazapiInstance(
  supabase: SupabaseClient,
  instanceRef: string | null,
  token: string | null,
): Promise<InstanceResolution | null> {
  if (!instanceRef && !token) return null;
  const { data, error } = await supabase.rpc("resolve_uazapi_instance", {
    p_instance_ref: instanceRef,
    p_token: token,
  });
  if (error || !data) return null;
  const row = (Array.isArray(data) ? data[0] : data) as
    | (ResolvedInstance & { via?: string })
    | undefined;
  if (!row?.id || !row.organization_id) return null;
  const { via, ...instance } = row;
  return { instance, via: via === "instance_id" ? "instance_id" : "token" };
}

// Defensive instance-ref picker: tolerates Uazapi V2 schema variations.
// - Treats empty / whitespace strings as missing (?? would let "" through).
// - Tries multiple camel/Pascal/snake aliases observed in V2 payloads.
// Returns the first non-empty candidate and whether it came from a field that
// carries the Uazapi instance id (`r…`). `instanceName` is the DISPLAY NAME
// (whatsapp_instances.instance_name), never the id: it is passed along for
// parity but it can't match uazapi_instance_id, and it is not unique across
// organizations, so it must never resolve a tenant on its own.
function pickInstanceRef(
  payload: Record<string, unknown> | null | undefined,
  pathInstanceId?: string,
): { ref: string | null; explicitId: boolean } {
  const p: Record<string, unknown> = payload ?? {};
  const idCandidates: unknown[] = [
    p.instance,
    p.instance_id,
    p.instanceId,
    p.InstanceId,
    p.InstanceID,
    p.instanceID,
    pathInstanceId,
  ];
  const nameCandidates: unknown[] = [p.instanceName, p.InstanceName];
  const first = (list: unknown[]): string | null => {
    for (const c of list) {
      if (typeof c === "string") {
        const trimmed = c.trim();
        if (trimmed.length > 0) return trimmed;
      }
    }
    return null;
  };
  const id = first(idCandidates);
  if (id) return { ref: id, explicitId: true };
  return { ref: first(nameCandidates), explicitId: false };
}

/** First 12 hex chars of SHA-256(token): correlatable in logs, not reversible. */
async function tokenFingerprint(token: string): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
  } catch {
    return null;
  }
}

/** Path for logs with the global webhook secret segment masked. */
function redactedWebhookPath(pathname: string): string {
  const segments = pathname.split("/");
  const idx = segments.indexOf("whatsapp-webhook");
  if (idx >= 0 && segments[idx + 1]) segments[idx + 1] = "<secret>";
  return segments.join("/");
}

/**
 * Shape-only description of a raw webhook payload for runtime_logs. Never the
 * content: message text, phones and tokens live in VALUES, and redactSecrets
 * only filters by key name.
 */
function payloadShape(payload: Record<string, unknown>): { keys: string[]; payload_bytes: number | null } {
  let bytes: number | null = null;
  try { bytes = JSON.stringify(payload).length; } catch { bytes = null; }
  return { keys: Object.keys(payload).slice(0, 15), payload_bytes: bytes };
}

// Pick a per-instance Uazapi token from payload variants when present.
function pickUazapiToken(payload: Record<string, unknown> | null | undefined): string | null {
  const p: Record<string, unknown> = payload ?? {};
  const candidates: unknown[] = [p.token, p.Token, p.instance_token, p.instanceToken];
  for (const c of candidates) {
    if (typeof c === "string") {
      const trimmed = c.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

/**
 * Guarda na DLQ um evento que não deu para processar. Devolve `true` se a linha
 * foi mesmo gravada.
 *
 * O RETORNO É O PONTO. Antes esta função devolvia `void` e engolia a falha de
 * insert, e quem chamava respondia 200 de qualquer jeito — sob a premissa de que
 * responder não-2xx faria o Uazapi reentregar e amplificar a carga durante um
 * incidente. A premissa está certa; a conclusão, invertida.
 *
 * No incidente de 2026-08-06 o banco saturou: `resolveInstance` não conseguia
 * conexão, o insert na DLQ falhava pelo mesmo motivo, e o webhook respondia 200.
 * O Uazapi tomava aquilo como entrega concluída e nunca reenviava. Resultado: 42
 * minutos de mensagem de cliente perdida em definitivo — e uma DLQ com 2 linhas,
 * porque nem a rede de segurança conseguia escrever.
 *
 * A regra que fica: 200 significa "está guardado". Se a DLQ gravou, o evento
 * está salvo e o cron de replay o recupera — 200 é honesto. Se a DLQ não gravou,
 * nada foi persistido em lugar nenhum, e a única resposta verdadeira é 5xx, para
 * que o provedor reentregue.
 *
 * Sobre a amplificação: ela continua sendo um risco real, mas agora só ocorre no
 * caso raro em que a própria DLQ está fora — e reentrega com backoff custa menos
 * que a conversa perdida de um cliente.
 */
async function enqueueDlq(
  supabase: SupabaseClient,
  input: {
    source_ip: string | null;
    url_path: string;
    event: string;
    reason: string;
    payload: unknown;
    resolved_instance_id?: string;
  },
): Promise<boolean> {
  try {
    const row: Record<string, unknown> = {
      source_ip: input.source_ip,
      url_path: input.url_path,
      event: input.event,
      reason: input.reason,
      payload: input.payload as Record<string, unknown>,
    };
    if (input.resolved_instance_id) row.resolved_instance_id = input.resolved_instance_id;
    const { error } = await supabase.from("whatsapp_webhook_dlq").insert(row);
    if (error) {
      console.error("[whatsapp-webhook] dlq insert failed:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[whatsapp-webhook] dlq insert threw:", err);
    return false;
  }
}

/**
 * Resposta para evento que não pôde ser processado, coerente com o que de fato
 * foi persistido: 200 se a DLQ o guardou, 503 se não guardou nada.
 */
function dlqOutcomeResponse(persisted: boolean, reason: string): Response {
  if (persisted) return genericResponse(200);
  return genericResponse(503, { error: "dlq_unavailable", reason });
}

// Best-effort media persist with DLQ semantics. Always enqueues a
// whatsapp_media_jobs row first (idempotent UPSERT) so a missed inline
// attempt is recoverable by the whatsapp-media-retry cron.
async function persistMediaToStorage(
  sb: SupabaseClient,
  instance: ResolvedInstance,
  messageId: string,
  messageType: string,
  sourceUrl: string,
) {
  if (!UAZAPI_BASE_URL) return;

  await enqueueMediaJob(sb, {
    instanceId: instance.id,
    organizationId: instance.organization_id,
    messageId,
    sourceUrl,
    messageType,
  });

  const result = await downloadAndPersistMedia(
    sb,
    UAZAPI_BASE_URL,
    {
      instanceId: instance.id,
      organizationId: instance.organization_id,
      messageId,
      sourceUrl,
      messageType,
    },
    { timeoutMs: MEDIA_PERSIST_TIMEOUT_MS },
  );

  await stampMediaJob(
    sb,
    null,
    { messageId, instanceId: instance.id },
    result,
  );

  if (!result.ok) {
    console.warn(`[webhook] media persist failed for ${messageId}: ${result.error}`);
  }
}


function messageChatIdentity(data: Record<string, unknown>) {
  // Phone resolution: _phone_jid (injected from webhook envelope) is most reliable.
  // Uazapi V2 may send chatid as LID (@lid suffix) instead of phone JID (@s.whatsapp.net).
  const rawJid = data._phone_jid ?? data.chatid ?? data.remoteJid ?? data.from ?? data.to ?? "";
  const jidStr = String(rawJid);
  const resolvedJid = jidStr.includes("@lid")
    ? String(data._phone_jid ?? data.sender_pn ?? data.from ?? "")
    : jidStr;
  return { resolvedJid, isGroup: jidStr.endsWith("@g.us") || resolvedJid.endsWith("@g.us") };
}

function normalizeMessage(data: any, instance: ResolvedInstance) {
  const fromMe = data.fromMe === true || data.fromme === true;
  const direction = fromMe ? "outgoing" : "incoming";
  const { resolvedJid, isGroup } = messageChatIdentity(data);
  const phoneNumber = resolvedJid.split("@")[0] || null;
  const messageId = data.id ?? data.messageid ?? data.key?.id ?? null;

  let rawType: string =
    data.type ??
    data.messageType ??
    (data.text ? "text" : data.media ? "media" : "unknown");
  // Uazapi sends type:"media" as generic bucket — resolve to actual type
  if (rawType === "media" && (data.mediaType || data.messageType)) {
    rawType = data.mediaType ?? data.messageType;
  }

  const MESSAGE_TYPE_MAP: Record<string, string> = {
    stickerMessage: "sticker",
    StickerMessage: "sticker",
    imageMessage: "image",
    ImageMessage: "image",
    videoMessage: "video",
    VideoMessage: "video",
    audioMessage: "audio",
    AudioMessage: "audio",
    documentMessage: "document",
    DocumentMessage: "document",
    pttMessage: "ptt",
    PttMessage: "ptt",
    conversation: "text",
    Conversation: "text",
    extendedTextMessage: "text",
    ExtendedTextMessage: "text",
    buttonsResponseMessage: "buttonResponse",
    ButtonsResponseMessage: "buttonResponse",
    listResponseMessage: "listResponse",
    ListResponseMessage: "listResponse",
    locationMessage: "location",
    LocationMessage: "location",
    liveLocationMessage: "location",
    LiveLocationMessage: "location",
    livelocation: "location",
    contactMessage: "contact",
    ContactMessage: "contact",
    contactsArrayMessage: "contact",
    ContactsArrayMessage: "contact",
    contact_array: "contact",
    vcard: "contact",
    reactionMessage: "reaction",
    ReactionMessage: "reaction",
    pollCreationMessage: "poll",
    PollCreationMessage: "poll",
    NativeFlowMessage: "interactive",
    ButtonsMessage: "interactive",
    ListMessage: "interactive",
    collection: "interactive",
    list: "interactive",
    AlbumMessage: "album",
    TemplateMessage: "template",
    PinInChatMessage: "system",
    ptv: "video",
    PtvMessage: "video",
    gif: "video",
    motion_video: "video",
    motion_photo: "image",
    "1p_sticker": "sticker",
    user_created_sticker: "sticker",
    avatar_sticker: "sticker",
    url: "text",
    error: "text",
  };
  const messageType = MESSAGE_TYPE_MAP[rawType] ?? rawType;

  // Interactive menu responses — extract selected choice to the content column
  // so downstream (agent-message) sees the choice as if it were a plain text
  // reply. Uazapi manda essa resposta como type:"text" + text:"" com a escolha
  // em content.selectedDisplayText / buttonOrListid — ver extractInteractiveSelection.
  const directText = data.text ?? data.body ?? data.content?.text ?? null;
  const caption = data.caption ?? null;
  const ownDirectText = typeof directText === "string" && directText.trim() ? directText : null;
  const ownCaption = typeof caption === "string" && caption.trim() ? caption : null;
  let content = directText ?? caption;
  let conditionText = ownDirectText ?? ownCaption;
  let conditionTextSource: NormalizedMessage["condition_text_source"] = ownDirectText !== null
    ? "text" : ownCaption !== null ? "caption" : null;
  if (!content || (typeof content === "string" && !content.trim())) {
    const selection = extractInteractiveSelection(data);
    if (selection) { content = selection; conditionText = selection; conditionTextSource = "interactive"; }
  }
  if (messageType === "location" && !content) {
    const lat = data.degreesLatitude ?? data.latitude ?? data.content?.degreesLatitude;
    const lng = data.degreesLongitude ?? data.longitude ?? data.content?.degreesLongitude;
    if (lat != null && lng != null) { content = `📍 ${lat}, ${lng}`; conditionText = content; conditionTextSource = "synthetic"; }
  }
  if (messageType === "contact" && !content) {
    const vcard = data.displayName ?? data.vcard ?? data.content?.displayName ?? data.content?.vcard;
    if (typeof vcard === "string") {
      const fnMatch = vcard.match(/FN:(.+)/);
      content = fnMatch ? `👤 ${fnMatch[1]}` : `👤 Contato compartilhado`;
    } else {
      content = "👤 Contato compartilhado";
    }
    conditionText = content;
    conditionTextSource = "synthetic";
  }

  // Reply/quoted context: fold the quoted message into content so the copilot
  // sees what the lead is pointing at. Without this, a reply like "esse é o
  // valor" (quoting a "500k" bubble) reaches the LLM stripped of the value and
  // the agent answers "o valor não carregou".
  const quotedText = extractQuotedText(data);
  if (quotedText) {
    const quotedLabel =
      quotedText.length > 280 ? `${quotedText.slice(0, 280)}…` : quotedText;
    content = content
      ? `[Em resposta a: "${quotedLabel}"]\n${content}`
      : `[Em resposta a: "${quotedLabel}"]`;
  }

  const mediaUrl =
    data.mediaUrl ??
    data.media?.url ??
    (data.fileURL && data.fileURL !== "" ? data.fileURL : null) ??
    data.content?.URL ??
    data.message?.stickerMessage?.url ??
    data.message?.imageMessage?.url ??
    data.message?.videoMessage?.url ??
    data.message?.audioMessage?.url ??
    data.message?.documentMessage?.url ??
    null;

  const tsRaw =
    data.timestamp ??
    data.messageTimestamp ??
    Date.now();

  return {
    organization_id: instance.organization_id,
    instance_id: instance.id,
    message_id: messageId,
    remote_jid: resolvedJid,
    phone_number: phoneNumber,
    direction,
    message_type: messageType,
    content,
    condition_text: conditionText,
    condition_text_source: conditionTextSource,
    media_url: mediaUrl,
    push_name: data.pushName ?? data.senderName ?? null,
    status: echoStatus(direction, data.status),
    timestamp: messageTimestamp(tsRaw),
    // The saved-name trigger reads wa_contactName. On live group messages,
    // Uazapi sends the subject in groupName; senderName identifies a participant.
    raw_payload: isGroup && typeof data.groupName === "string" && data.groupName.trim()
      ? { ...data, wa_contactName: data.groupName.trim() }
      : data as Record<string, unknown>,
    is_group: isGroup,
    // Autoria (SCRUM-593): quem enviou pela caixa de entrada volta no eco do
    // `track_id`. Robô e envio espelhado do aparelho continuam sem autor.
    sent_by_team_member_id: authorFromWebhookEcho(
      data as Record<string, unknown>,
      direction as "incoming" | "outgoing",
      instance.id,
    ),
  };
}

// ============================================================================
// attachReplyContext — grava o snapshot da mensagem CITADA em reply_context
// ============================================================================

/**
 * Best-effort, depois da persistência: a coluna `reply_context` não passa pela
 * RPC `ingest_uazapi_message` (c_allowed recusa chave desconhecida e mandaria a
 * mensagem inteira para a DLQ), então vai por UPDATE separado na linha já
 * gravada. `reply_context IS NULL` no filtro: o eco de um envio nosso já traz o
 * snapshot do proxy e não é sobrescrito; reentrega é idempotente. O `content`
 * (com o prefixo `[Em resposta a:`) não é tocado. Nunca lança.
 */
export async function attachReplyContext(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
  normalized: NormalizedMessage,
  rowId: string | null | undefined,
): Promise<void> {
  try {
    if (!rowId) return;
    const data = normalized.raw_payload;
    const quotedId = extractQuotedMessageId(data);
    const payloadText = extractQuotedSnapshotText(data);
    if (!quotedId && !payloadText) return;

    let original: { message_id: string; content: string | null; message_type: string | null; direction: string | null } | null = null;
    if (quotedId) {
      const ids = buildMessageIdCandidates(quotedId, instance.phone_number, (data as any).owner);
      const { data: row } = await supabase.from("whatsapp_messages")
        .select("message_id,content,message_type,direction,phone_number,remote_jid")
        .eq("organization_id", instance.organization_id)
        .eq("instance_id", instance.id)
        .in("message_id", ids)
        .is("deleted_at", null)
        .limit(1)
        .maybeSingle();
      const r = row as (typeof original & { phone_number: string | null; remote_jid: string | null }) | null;
      // Mesma conversa: telefone OU jid. Id de outra conversa não vira citação.
      if (r && ((r.phone_number && r.phone_number === normalized.phone_number) || r.remote_jid === normalized.remote_jid)) {
        original = r;
      }
    }

    const participant = extractQuotedParticipant(data);
    const selfDigits = (instance.phone_number ?? "").replace(/\D/g, "");
    const participantDigits = (participant ?? "").split("@")[0].replace(/\D/g, "");
    const snapshot = buildReplyContext({
      quotedId,
      payloadText,
      original,
      citingDirection: normalized.direction,
      participantIsSelf: selfDigits && participantDigits ? participantDigits === selfDigits : null,
    });
    if (!snapshot) return;

    const { error } = await supabase.from("whatsapp_messages")
      .update({ reply_context: snapshot })
      .eq("id", rowId)
      .eq("organization_id", instance.organization_id)
      .eq("instance_id", instance.id)
      .is("reply_context", null);
    if (error) throw error;
  } catch (e) {
    await logRuntime({
      organizationId: instance.organization_id,
      module: "webhook",
      action: "uazapi_reply_context_failed",
      status: "error",
      errorMessage: e instanceof Error ? e.message.slice(0, 200) : "reply_context_failed",
      payloadSnapshot: { instance_id: instance.id, message_id: normalized.message_id },
    });
  }
}

// ============================================================================
// triggerReactions — fire-and-forget reactions after message persistence
// ============================================================================

/**
 * Dispatches post-persist reactions: workflow resolution + copilot AI response.
 * All errors are swallowed — webhook always returns 200.
 */
export async function triggerReactions(
  supabase: SupabaseClient,
  persisted: PersistedMessage,
  context: ReactionContext,
): Promise<void> {
  // Groups: persist-only, no downstream reactions
  if (context.isGroup) return;

  // Número da cobrança (ADR-0040): a mensagem fica no chat, mas não aciona
  // copilot nem resolve espera de workflow comercial — o devedor conversa com
  // gente da cobrança. O vínculo com lead já foi barrado no banco. Só importa
  // quando há reação a disparar; eco de envio não paga nada.
  if (context.shouldTriggerCopilot || context.shouldResolveWaitResponse) {
    const setor = context.numeroReservado !== undefined
      ? context.numeroReservado
      : await setorDoNumero(supabase, persisted.instance_id);
    if (setor) return;
  }

  // 1. Resolve waiting workflow executions (fire-and-forget)
  if (context.shouldResolveWaitResponse && !persisted.button_reply_recognized) {
    supabase
      .rpc("resolve_wait_response_by_phone", {
        p_phone: persisted.phone_number,
        p_organization_id: persisted.organization_id,
        p_channel: "whatsapp",
      })
      .then(({ error }) => {
        if (error) {
          void logRuntime({
            organizationId: persisted.organization_id,
            module: "workflow",
            action: "resolve_wait_response_failed",
            status: "error",
            payloadSnapshot: {
              instance_id: persisted.instance_id,
              error: error.message,
            },
          });
        }
      });
  }

  // 2. Copilot dispatch — queue for batching instead of direct call
  if (!context.shouldTriggerCopilot) return;

  // Media → resolve to a FETCHABLE Storage URL before handing it to the copilot.
  // The raw Uazapi/WhatsApp media URL (.enc) expires + needs auth, so the
  // transcription step (resolveMediaContent) can't download it → it falls back
  // to a placeholder and the IA goes mute. Persist on-demand (idempotent) and
  // pass the copilot the Storage public URL instead. Graceful: on failure we
  // keep the raw URL (transcription degrades to placeholder, never throws).
  // Fix 2026-06-22: inbound audio/image understanding was broken platform-wide.
  let copilotMediaUrl: string | null = persisted.media_url ?? null;
  if (copilotMediaUrl && UAZAPI_BASE_URL && COPILOT_MEDIA_TYPES.has(persisted.message_type)) {
    try {
      const persistResult = await downloadAndPersistMedia(
        supabase,
        UAZAPI_BASE_URL,
        {
          instanceId: persisted.instance_id,
          organizationId: persisted.organization_id,
          messageId: persisted.message_id,
          sourceUrl: copilotMediaUrl,
          messageType: persisted.message_type,
        },
        { timeoutMs: 15_000 },
      );
      if (persistResult.ok && persistResult.publicUrl) {
        copilotMediaUrl = persistResult.publicUrl;
      } else {
        console.warn(
          `[whatsapp-webhook] copilot media persist failed (${persistResult.ok ? "no_public_url" : persistResult.error}) — using raw url for ${persisted.message_id}`,
        );
      }
    } catch (e) {
      console.warn(`[whatsapp-webhook] copilot media resolve threw: ${(e as Error).message}`);
    }
  }

  // Fila durável (copilot_message_queue) — rollout canário por org via env
  // COPILOT_QUEUE_ENABLED_ORGS (csv de org_ids, ou "*" p/ todas). Fora da
  // allowlist a entrega segue no caminho fallback abaixo (fetch + waitUntil,
  // já provado). Quando habilitada: enfileira → trigger pg_net dispara o
  // copilot-batch-processor, que gera+entrega+retry de forma durável.
  // Vazia (default) = comportamento idêntico ao atual p/ todas as orgs.
  const queueEnabledOrgs = (Deno.env.get("COPILOT_QUEUE_ENABLED_ORGS") ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const queueEnabled = queueEnabledOrgs.includes("*")
    || queueEnabledOrgs.includes(persisted.organization_id);

  if (queueEnabled) {
    // FK da fila → whatsapp_messages.id (uuid). persisted.message_id é o id
    // externo do WhatsApp (text); o uuid da linha já veio da persistência
    // (persisted.row_id = mesma linha de UNIQUE(message_id, instance_id)).
    // Antes era um SELECT extra ao PostgREST por mensagem (F5a). Vale nos DOIS
    // caminhos — inclusive com UAZAPI_INGEST_RPC_ORGS vazio (única mudança do
    // caminho antigo): o row_id do select em persistMessage é a mesma linha.
    const waRow = persisted.row_id ? { id: persisted.row_id } : null;

    if (waRow?.id) {
      // batch_key é coluna GERADA (phone || ':' || organization_id) — NÃO inserir.
      const batchKey = `${persisted.phone_number}:${persisted.organization_id}`;
      const { error: queueError } = await supabase
        .from("copilot_message_queue")
        .insert({
          organization_id: persisted.organization_id,
          conversation_id: context.conversationId ?? null,
          message_id: waRow.id,
          phone: persisted.phone_number,
        });

      if (!queueError) {
        void logRuntime({
          organizationId: persisted.organization_id,
          module: "webhook",
          action: "copilot_queued",
          status: "success",
          payloadSnapshot: {
            instance_id: persisted.instance_id,
            message_id: persisted.message_id,
            batch_key: batchKey,
            channel: "whatsapp",
          },
        });
        return; // worker (trigger pg_net) entrega de forma durável
      }
      console.error("[whatsapp-webhook] Queue insert failed, falling back to direct call:", queueError.message);
    } else {
      console.warn("[whatsapp-webhook] Queue: whatsapp_messages.id não resolvido — fallback");
    }
  }

  // FALLBACK: call agent-message directly (existing code)
  const agentMessagePayload = {
    from: persisted.phone_number,
    message: persisted.content,
    channel: "whatsapp",
    organization_id: persisted.organization_id,
    push_name: persisted.push_name,
    incoming_message_type: persisted.message_type,
    media_url: copilotMediaUrl,
    // Quem conhece a Instance é este webhook. O gatilho `lead_replied` filtra
    // por número de origem, mas dispara lá dentro do agent-message — sem este
    // campo a identidade do número se perde no caminho e o filtro "só o número
    // do Closer" vira "qualquer número", em silêncio.
    instance_id: persisted.instance_id,
    message_context: {
      storage: "whatsapp_messages",
      messageId: persisted.row_id,
      boxId: persisted.instance_id,
      provider: persisted.provider,
      participantId: persisted.phone_number,
    },
  };

  // A entrega da resposta da IA (fetch agent-message → enviar chunks) roda DEPOIS
  // do 200 deste webhook. Sem EdgeRuntime.waitUntil o isolate do Supabase Edge
  // pode ser reciclado antes do .then() rodar (agent-message leva 6–26s + sleeps
  // por chunk) → a mensagem fica persistida em conversation_messages mas NUNCA é
  // enviada ao WhatsApp ("IA parou de responder"). waitUntil mantém o isolate
  // vivo até a entrega terminar, sem bloquear o 200. (RC 2026-06-24)
  const aiDeliveryPromise = fetch(`${SUPABASE_URL}/functions/v1/agent-message`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(agentMessagePayload),
  })
    .then(async (res) => {
      if (!res.ok) {
        console.error(
          `[whatsapp-webhook] agent-message returned ${res.status} for message ${persisted.message_id}`,
        );
        void logRuntime({
          organizationId: persisted.organization_id,
          module: "webhook",
          action: "uazapi_agent_message_failed",
          status: "error",
          payloadSnapshot: {
            instance_id: persisted.instance_id,
            message_id: persisted.message_id,
            http_status: res.status,
          },
        });
        return;
      }

      const agentData = await res.json().catch(() => null);
      if (!agentData || agentData.skipped) return;

      const parts: string[] = agentData.messages ?? (agentData.message ? [agentData.message] : []);
      if (parts.length === 0) return;

      try {
        const { sendTextViaInstance } = await import("../_shared/whatsapp-dispatch.ts");
        const { data: fullInstance } = await supabase
          .from("whatsapp_instances")
          .select("*")
          .eq("id", persisted.instance_id)
          .maybeSingle();
        if (!fullInstance) {
          console.error("[whatsapp-webhook] Instance not found for AI response delivery:", persisted.instance_id);
          return;
        }

        let chunksSent = 0;
        let summaryAccepted = true;
        const summaryMessageIds: string[] = [];
        let canceledMidDelivery = false;
        // #1156 — id da INBOUND (estável entre retries). NÃO crypto.randomUUID: nonce
        // por-chamada re-gerava a cada retry → idk novo → reply inteira reenviada e o
        // barAt=2 do idk virava código morto. Com o id persistido, o retry do chunk i
        // reusa o mesmo idk → conflito → hit=2 → barAt=2 dispara → retry idempotente.
        const dedupNonce = persisted.message_id;
        // Turno que produziu a resposta: o handoff dele não cancela o próprio texto.
        const replyTurn = replyTurnFromAgentResponse(agentData);
        for (let i = 0; i < parts.length; i++) {
          const text = parts[i]?.trim();
          if (!text) continue;

          if (i > 0) await new Promise((r) => setTimeout(r, 1200 + Math.random() * 800));

          // RC-cancel: per-part cancellation gate (libera só o handoff do próprio turno)
          const { decision, check: cancelCheck } = await checkReplyGate(supabase, {
            organizationId: persisted.organization_id,
            phone: persisted.phone_number,
            turn: replyTurn,
            gate: "outbound_chunks",
          });
          if (decision === "cancel") {
            canceledMidDelivery = true;
            logCopilotCancellation({
              organizationId: persisted.organization_id,
              gate: "outbound_chunks",
              phone: persisted.phone_number,
              chunksSent,
              chunksTotal: parts.length,
              source: cancelCheck.source,
            });
            console.log(
              `[whatsapp-webhook] Copilot canceled mid-delivery; aborting after ${chunksSent} of ${parts.length} part(s)`,
            );
            break;
          }

          const sendResult = await sendTextViaInstance(
            supabase, fullInstance, persisted.phone_number, text,
            {
              trackSource: "copilot",
              // idk só multi-chunk: chunks distintos da MESMA reply não colidem
              // no dedup por conteúdo. Single-chunk sem idk → pega loop. #1156.
              idempotencyKey: agentData.quote_presentation ? `quote-summary:${agentData.quote_presentation.message_id}:${i}` : parts.length > 1 ? `wh:${dedupNonce}:${i}` : undefined,
            },
          );

          const msgId = sendResult.messageId
            ?? `agent_wh_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
          summaryAccepted &&= sendResult.success && Boolean(sendResult.messageId);
          if (sendResult.messageId) summaryMessageIds.push(sendResult.messageId);

          await supabase.from("whatsapp_messages").upsert({
            organization_id: persisted.organization_id,
            instance_id: persisted.instance_id,
            message_id: msgId,
            remote_jid: `${persisted.phone_number}@s.whatsapp.net`,
            phone_number: persisted.phone_number,
            direction: "outgoing",
            message_type: "text",
            content: text,
            status: sendResult.success ? (sendResult.status === "queued" ? "pending" : "sent") : "failed",
            timestamp: new Date().toISOString(),
            sent_by_ai: true,
            sent_source: "copilot",
          }, { onConflict: "message_id,instance_id", ignoreDuplicates: true });

          if (!sendResult.success) {
            console.error("[whatsapp-webhook] AI response send failed:", sendResult.error);
            void logRuntime({
              organizationId: persisted.organization_id,
              module: "webhook",
              action: "copilot_response_send_failed",
              status: "error",
              payloadSnapshot: {
                instance_id: persisted.instance_id,
                phone: persisted.phone_number,
                error: sendResult.error,
                part: i,
              },
            });
          } else {
            chunksSent++;
          }
        }
        if (summaryAccepted && chunksSent === parts.length && !canceledMidDelivery) {
          await recordQuotePresentation(supabase, persisted.organization_id, persisted.instance_id, agentData.quote_presentation, summaryMessageIds);
        }

        if (canceledMidDelivery) {
          console.log(`[whatsapp-webhook] AI response partial: ${chunksSent} of ${parts.length} part(s) delivered before cancellation`);
        } else {
          console.log(`[whatsapp-webhook] AI response delivered: ${parts.length} part(s) to ${persisted.phone_number}`);
        }
      } catch (deliveryErr) {
        console.error("[whatsapp-webhook] AI response delivery error:", deliveryErr);
        void logRuntime({
          organizationId: persisted.organization_id,
          module: "webhook",
          action: "copilot_response_delivery_error",
          status: "error",
          payloadSnapshot: {
            instance_id: persisted.instance_id,
            phone: persisted.phone_number,
            error: deliveryErr instanceof Error ? deliveryErr.message : String(deliveryErr),
          },
        });
      }
    })
    .catch((err) => {
      console.error(
        `[whatsapp-webhook] agent-message fetch threw for message ${persisted.message_id}:`,
        err,
      );
      void logRuntime({
        organizationId: persisted.organization_id,
        module: "webhook",
        action: "uazapi_agent_message_error",
        status: "error",
        payloadSnapshot: {
          instance_id: persisted.instance_id,
          message_id: persisted.message_id,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    });

  // Mantém o isolate vivo até a entrega terminar (ver comentário no fetch acima).
  if (typeof (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime?.waitUntil === "function") {
    (globalThis as unknown as { EdgeRuntime: { waitUntil: (p: Promise<unknown>) => void } }).EdgeRuntime.waitUntil(aiDeliveryPromise);
  }

  void logRuntime({
    organizationId: persisted.organization_id,
    module: "webhook",
    action: "uazapi_agent_message_dispatched",
    status: "success",
    payloadSnapshot: {
      instance_id: persisted.instance_id,
      message_id: persisted.message_id,
      channel: "whatsapp",
    },
  });
}

// ============================================================================
// persistMessage — upsert normalized message into whatsapp_messages
// ============================================================================

export async function persistMessage(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
  normalized: NormalizedMessage,
  replayTag: string | null,
): Promise<PersistedMessage | null> {
  // Group messages: capture-by-default (BL-WA-05) but skip downstream lead /
  // copilot / pipeline side-effects. Org can opt out via
  // organizations.capture_groups = false (restores legacy drop behavior).
  if (normalized.is_group) {
    let captureGroups = true;
    try {
      const { data: org } = await supabase
        .from("organizations")
        .select("capture_groups")
        .eq("id", instance.organization_id)
        .maybeSingle();
      if (org && (org as any).capture_groups === false) captureGroups = false;
    } catch (_) {
      // best-effort — default to capture if the lookup fails
    }

    if (!captureGroups) {
      await logRuntime({
        organizationId: instance.organization_id,
        module: "webhook",
        action: "uazapi_group_message_skipped",
        status: "success",
        payloadSnapshot: {
          instance_id: instance.id,
          remote_jid: normalized.remote_jid,
          message_id: normalized.message_id,
          reason: "capture_groups_off",
        },
      });
      return null;
    }
  }

  const { error } = await supabase
    .from("whatsapp_messages")
    .upsert(normalized, {
      onConflict: "message_id,instance_id",
      ignoreDuplicates: true,
    });

  if (error) {
    await logRuntime({
      organizationId: instance.organization_id,
      module: "webhook",
      action: "uazapi_messages_upsert_error",
      status: "error",
      payloadSnapshot: { instance_id: instance.id, error: error.message },
    });
    const parked = await enqueueDlq(supabase, {
      source_ip: null,
      url_path: "",
      event: "messages",
      reason: "upsert_failed",
      payload: normalized as unknown as Record<string, unknown>,
      resolved_instance_id: instance.id,
    });
    // Falhou gravar a mensagem E falhou estacioná-la na DLQ: não sobrou cópia
    // em lugar nenhum. Propagar é o que faz o handler responder 5xx e o provedor
    // reentregar. Devolver null aqui — como era antes — levava a um 200 que
    // afirmava ao Uazapi uma entrega que nunca houve.
    if (!parked) {
      throw new Error("message_lost: upsert e DLQ falharam para a mesma mensagem");
    }
    return null;
  }
  const earlierStatuses = normalized.direction === "outgoing" ? statusesBeforeEcho(normalized.status) : [];
  if (earlierStatuses.length) {
    const { error: statusError } = await supabase.from("whatsapp_messages")
      .update({ status: normalized.status })
      .eq("organization_id", normalized.organization_id).eq("instance_id", normalized.instance_id)
      .eq("message_id", normalized.message_id!).eq("direction", "outgoing")
      .in("status", earlierStatuses);
    if (statusError) throw new Error("message_echo_status_update_failed");
    await completeQuotePresentations(supabase, normalized.organization_id, normalized.instance_id, [normalized.message_id!]);
  }
  const { data: stored } = await supabase.from("whatsapp_messages").select("id")
    .eq("organization_id", normalized.organization_id).eq("message_id", normalized.message_id!)
    .eq("instance_id", normalized.instance_id).maybeSingle();
  if (!stored?.id) return null;

  let buttonReplyRecognized = false;
  // Resolve only through the earlier durable admission. Text/media and structured
  // selections share arbitration; receipts without an admission cannot invent one.
  if (normalized.direction === "incoming" && !normalized.is_group) {
    const received = await supabase.rpc("receive_workflow_button_reply", {
      p_message_row_id: stored.id, p_organization_id: normalized.organization_id,
    });
    if (received.error) throw new Error("question_button_reply_persistence_failed");
    buttonReplyRecognized = received.data?.recognized === true;
  }

  return await finalizePersistedMessage(supabase, instance, normalized, stored.id, buttonReplyRecognized);
}

/** Pós-persistência comum aos dois caminhos (PostgREST e RPC): mídia, log de grupo, retorno. */
async function finalizePersistedMessage(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
  normalized: NormalizedMessage,
  rowId: string,
  buttonReplyRecognized: boolean,
): Promise<PersistedMessage | null> {
  // Best-effort: download encrypted WhatsApp CDN media and persist to Storage.
  // Ver shouldPersistMedia — grupo não desce mídia.
  if (shouldPersistMedia(normalized)) {
    persistMediaToStorage(
      supabase,
      instance,
      normalized.message_id!,
      normalized.message_type,
      normalized.media_url!,
    ).catch((err) => console.error(`[webhook] media persist fire-forget:`, err));
  }

  // Group messages: persist + log, then signal "no reactions"
  if (normalized.is_group) {
    await logRuntime({
      organizationId: instance.organization_id,
      module: "webhook",
      action: "uazapi_group_message_captured",
      status: "success",
      payloadSnapshot: {
        instance_id: instance.id,
        remote_jid: normalized.remote_jid,
        message_id: normalized.message_id,
      },
    });
    return null;
  }

  return {
    row_id: rowId,
    button_reply_recognized: buttonReplyRecognized,
    organization_id: normalized.organization_id,
    instance_id: normalized.instance_id,
    message_id: normalized.message_id!,
    phone_number: normalized.phone_number!,
    content: normalized.content,
    direction: normalized.direction,
    message_type: normalized.message_type,
    push_name: normalized.push_name,
    media_url: normalized.media_url,
    provider: instance.provider?.trim() || "uazapi",
  };
}

// ============================================================================
// ingestMessageViaRpc — F5a: admissão + upsert + eco + select + receive em 1 RPC
// ============================================================================

type IngestRpcResult = {
  status: "persisted" | "no_message_id" | "group_skipped" | "upsert_failed"
    | "echo_status_failed" | "missing_row" | "button_reply_failed";
  row_id?: string;
  button_reply_recognized?: boolean;
  echo_status_updated?: boolean;
  error_message?: string;
};

/**
 * Mesmo contrato de (register_workflow_button_ingress → persistMessage), com
 * uma ida ao PostgREST em vez de 3–4. A SQL preserva a admissão do botão em
 * qualquer falha posterior (sub-blocos com savepoint); aqui só se traduz o
 * status de volta para os mesmos logs, DLQ e erros do caminho antigo.
 * `undefined` = parar sem reações (sem message_id).
 */
async function ingestMessageViaRpc(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
  data: Record<string, unknown>,
  receivedVia: "webhook" | "dlq_replay",
): Promise<{ normalized: NormalizedMessage; persisted: PersistedMessage | null } | undefined> {
  const call = (message: NormalizedMessage | null, echoPrior: string[]) =>
    supabase.rpc("ingest_uazapi_message", {
      p_instance_id: instance.id, p_payload: data, p_message: message,
      p_source: receivedVia, p_echo_prior_statuses: echoPrior,
    });

  // Código + mensagem do Postgres/PostgREST (sem details/hint, que podem trazer
  // valores da linha). Sem isto o 503 não diz se foi PT404, PT409 ou timeout.
  const rpcUnavailable = async (error: { code?: string; message?: string }) => {
    await logRuntime({
      organizationId: instance.organization_id,
      module: "webhook",
      action: "uazapi_ingest_rpc_error",
      status: "error",
      errorMessage: error.code || "rpc_error",
      payloadSnapshot: {
        instance_id: instance.id,
        code: error.code ?? null,
        message: typeof error.message === "string" ? error.message.slice(0, 200) : null,
      },
    });
    return new Error("question_buttons_ingress_unavailable");
  };

  let normalized: NormalizedMessage;
  try {
    normalized = normalizeMessage(data, instance) as NormalizedMessage;
    normalized.received_via = receivedVia;
  } catch (e) {
    // O caminho antigo admitia o botão ANTES de normalizar: mantém a admissão.
    const admission = await call(null, []);
    if (admission.error) throw await rpcUnavailable(admission.error);
    throw e;
  }

  const hasMessageId = !!normalized.message_id;
  // Qualquer erro da RPC = nada gravado (nem a admissão) → 503 + reentrega, igual
  // à falha do register no caminho antigo.
  const { data: rpcData, error } = await call(
    hasMessageId ? normalized : null,
    hasMessageId && normalized.direction === "outgoing" ? statusesBeforeEcho(normalized.status) : [],
  );
  if (error) throw await rpcUnavailable(error);
  const result = rpcData as IngestRpcResult | null;

  switch (result?.status) {
    case "no_message_id":
      await logRuntime({
        organizationId: instance.organization_id,
        module: "webhook",
        action: "uazapi_missing_message_id",
        status: "error",
        payloadSnapshot: { instance_id: instance.id, type: normalized.message_type },
      });
      return undefined;
    case "group_skipped":
      await logRuntime({
        organizationId: instance.organization_id,
        module: "webhook",
        action: "uazapi_group_message_skipped",
        status: "success",
        payloadSnapshot: {
          instance_id: instance.id,
          remote_jid: normalized.remote_jid,
          message_id: normalized.message_id,
          reason: "capture_groups_off",
        },
      });
      return { normalized, persisted: null };
    case "upsert_failed": {
      await logRuntime({
        organizationId: instance.organization_id,
        module: "webhook",
        action: "uazapi_messages_upsert_error",
        status: "error",
        payloadSnapshot: { instance_id: instance.id, error: result.error_message ?? "upsert_failed" },
      });
      const parked = await enqueueDlq(supabase, {
        source_ip: null,
        url_path: "",
        event: "messages",
        reason: "upsert_failed",
        payload: normalized as unknown as Record<string, unknown>,
        resolved_instance_id: instance.id,
      });
      // Sem linha e sem DLQ: 5xx para o provedor reentregar (ver persistMessage).
      if (!parked) throw new Error("message_lost: upsert e DLQ falharam para a mesma mensagem");
      return { normalized, persisted: null };
    }
    case "echo_status_failed":
      throw new Error("message_echo_status_update_failed");
    case "missing_row":
    case "button_reply_failed":
    case "persisted":
      break;
    default:
      throw new Error("uazapi_ingest_unexpected_result");
  }

  // Ordem do caminho antigo: eco → cotação → select → receive. Eco só existe em
  // outgoing e receive só em incoming, então fechar a cotação aqui é equivalente.
  if (result.echo_status_updated) {
    await completeQuotePresentations(supabase, normalized.organization_id, normalized.instance_id, [normalized.message_id!]);
  }
  if (result.status === "missing_row" || !result.row_id) return { normalized, persisted: null };
  if (result.status === "button_reply_failed") throw new Error("question_button_reply_persistence_failed");

  const persisted = await finalizePersistedMessage(
    supabase, instance, normalized, result.row_id, result.button_reply_recognized === true,
  );
  return { normalized, persisted };
}

// ============================================================================
// Group opt-out + message edit
// ============================================================================

/**
 * Explicit group opt-out (organizations.capture_groups = false). A failed or
 * empty lookup means capture: the same fail-open policy as persistMessage, so
 * absence never implies a skip.
 */
async function orgCapturesGroups(supabase: SupabaseClient, organizationId: string): Promise<boolean> {
  try {
    const { data: org, error } = await supabase.from("organizations")
      .select("capture_groups").eq("id", organizationId).maybeSingle();
    return !!error || org?.capture_groups !== false;
  } catch (_) {
    return true;
  }
}

/**
 * Edição de mensagem (Chamado 4b8d5fd1). A Uazapi avisa como evento `messages`
 * com id PRÓPRIO e `edited` = id da original; gravá-la como mensagem nova
 * duplicava o balão e, na edição do cliente, disparava copilot e wait-response.
 *
 * Original gravada → UPDATE content + edited nela (nenhum trigger de whatsapp_messages
 * escuta UPDATE dessas colunas). Original ausente → a edição vira linha própria
 * marcada `edited`, sempre pelo upsert PostgREST, com a flag F5a ligada ou não:
 * a RPC `ingest_uazapi_message` recusa chaves fora do c_allowed e `edited` não
 * está lá. Nos dois casos: sem admissão de botão (uma edição registrada como
 * `other` resolveria a pergunta pendente), sem copilot, sem wait-response.
 */
async function handleMessageEdit(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
  data: Record<string, unknown>,
  edit: UazapiMessageEdit,
  receivedVia: "webhook" | "dlq_replay",
): Promise<void> {
  // Mesma política da reação: a original de um grupo com opt-out nunca foi gravada.
  if (messageChatIdentity(data).isGroup && !(await orgCapturesGroups(supabase, instance.organization_id))) {
    await logRuntime({
      organizationId: instance.organization_id,
      module: "webhook",
      action: "uazapi_group_edit_skipped",
      status: "success",
      payloadSnapshot: { instance_id: instance.id, reason: "capture_groups_off" },
    });
    return;
  }

  const ids = buildMessageIdCandidates(edit.originalId, instance.phone_number, data.owner);
  const { data: original, error } = await supabase.from("whatsapp_messages")
    .select("id").eq("organization_id", instance.organization_id)
    .eq("instance_id", instance.id).in("message_id", ids).limit(1).maybeSingle();
  // Erro de leitura não é "original ausente": inserir aqui recriaria a duplicata.
  if (error) throw new Error("Edit target lookup failed");

  if (original) {
    // Evento sem texto só marca: nunca apagar o conteúdo da original.
    const patch = edit.text === null ? { edited: true } : { content: edit.text, edited: true };
    const { error: updateError } = await supabase.from("whatsapp_messages").update(patch)
      .eq("id", original.id).eq("organization_id", instance.organization_id).eq("instance_id", instance.id);
    if (updateError) throw new Error("Edit persistence failed");
    return;
  }

  const normalized = normalizeMessage(data, instance) as NormalizedMessage;
  normalized.received_via = receivedVia;
  normalized.edited = true;
  // Legenda editada chega em content.caption com `text: ""`: sem isto, linha vazia.
  if (edit.text !== null) normalized.content = edit.text;
  if (!normalized.message_id) {
    await logRuntime({
      organizationId: instance.organization_id,
      module: "webhook",
      action: "uazapi_missing_message_id",
      status: "error",
      payloadSnapshot: { instance_id: instance.id, type: normalized.message_type },
    });
    return;
  }
  await persistMessage(supabase, instance, normalized, receivedVia === "dlq_replay" ? "dlq_replay" : null);
}

// ============================================================================
// handleMessagesEvent — ~20 LOC pipeline
// ============================================================================

async function handleMessagesEvent(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
  data: any,
  receivedVia: "webhook" | "dlq_replay" = "webhook",
) {
  const reaction = uazapiMessageReaction(data);
  if (reaction) {
    // The target of a group reaction was deliberately not captured when this
    // org opted out of groups. Apply the same explicit policy as persistMessage
    // before looking for that target; absence alone must never imply a skip.
    if (messageChatIdentity(data).isGroup && !(await orgCapturesGroups(supabase, instance.organization_id))) {
      await logRuntime({
        organizationId: instance.organization_id,
        module: "webhook",
        action: "uazapi_group_reaction_skipped",
        status: "success",
        payloadSnapshot: { instance_id: instance.id, reason: "capture_groups_off" },
      });
      return;
    }
    const ids = buildMessageIdCandidates(reaction.messageId, instance.phone_number, data.owner);
    // Compare-and-swap prevents simultaneous reactions from overwriting each other.
    // Failure remains non-2xx; do not acknowledge an update that was not stored.
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data: target, error } = await supabase.from("whatsapp_messages")
        .select("id,reactions").eq("organization_id", instance.organization_id)
        .eq("instance_id", instance.id).in("message_id", ids).limit(1).maybeSingle();
      if (error || !target) throw new Error("Reaction target unavailable");
      const next = mergeUazapiReaction(target.reactions, reaction);
      const { data: changed, error: updateError } = await supabase.from("whatsapp_messages")
        .update({ reactions: next }).eq("id", target.id)
        .eq("organization_id", instance.organization_id).eq("instance_id", instance.id)
        .eq("reactions", JSON.stringify(target.reactions)).select("id");
      if (updateError) throw new Error("Reaction persistence failed");
      if (changed?.length) return;
    }
    throw new Error("Reaction update contention");
  }
  // Antes da divisão RPC/PostgREST: a edição vale igual com a flag F5a ligada ou não.
  const edit = uazapiMessageEdit(data);
  if (edit) {
    await handleMessageEdit(supabase, instance, data, edit, receivedVia);
    return;
  }
  // F5a: 1 RPC em vez de ingress + upsert + select + receive (rollout por org).
  if (uazapiIngestRpcEnabled(instance.organization_id)) {
    const ingested = await ingestMessageViaRpc(supabase, instance, data, receivedVia);
    if (!ingested?.persisted || ingested.normalized.is_group) return;
    await attachReplyContext(supabase, instance, ingested.normalized, ingested.persisted.row_id);
    await triggerReactions(supabase, ingested.persisted, {
      shouldTriggerCopilot: computeShouldTriggerCopilot(ingested.normalized),
      shouldResolveWaitResponse: ingested.normalized.direction === "incoming" && !!ingested.normalized.phone_number,
      isGroup: ingested.normalized.is_group,
      replaySource: receivedVia === "dlq_replay" ? "dlq_replay" : null,
      numeroReservado: instance.reserved_for ?? null,
    });
    return;
  }
  // Authoritative receipt is committed before normalization/persistence/media work.
  // SQL serializes admission with timeout using the same execution/question locks.
  const admission = await supabase.rpc("register_workflow_button_ingress", {
    p_organization_id: instance.organization_id, p_instance_id: instance.id,
    p_payload: data, p_source: receivedVia,
  });
  if (admission.error) throw new Error("question_buttons_ingress_unavailable");
  const normalized = normalizeMessage(data, instance) as NormalizedMessage;
  normalized.received_via = receivedVia;

  if (!normalized.message_id) {
    await logRuntime({
      organizationId: instance.organization_id,
      module: "webhook",
      action: "uazapi_missing_message_id",
      status: "error",
      payloadSnapshot: { instance_id: instance.id, type: normalized.message_type },
    });
    return;
  }

  const persisted = await persistMessage(
    supabase, instance, normalized,
    receivedVia === "dlq_replay" ? "dlq_replay" : null,
  );
  if (!persisted) return; // DLQ'd, group-only, or upsert failed

  if (normalized.is_group) return; // groups: persist only

  await attachReplyContext(supabase, instance, normalized, persisted.row_id);
  await triggerReactions(supabase, persisted, {
    shouldTriggerCopilot: computeShouldTriggerCopilot(normalized),
    shouldResolveWaitResponse: normalized.direction === "incoming" && !!normalized.phone_number,
    isGroup: normalized.is_group,
    replaySource: receivedVia === "dlq_replay" ? "dlq_replay" : null,
    numeroReservado: instance.reserved_for ?? null,
  });
}

async function handlePaymentResponseEvent(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
  data: any
) {
  // Uazapi payload: { pixkey, amount, status: 'paid'|'pending'|'failed',
  //                   track_id, chatid, messageid }
  const status = String(data.status ?? "").toLowerCase();
  if (status !== "paid" && status !== "completed" && status !== "failed") {
    return;
  }

  const leadId = data.track_id ?? null;
  const remoteJid = data.chatid ?? data.remoteJid ?? null;

  // Reflect payment status into the related message row
  const messageId = data.messageid ?? data.id;
  if (messageId) {
    await supabase
      .from("whatsapp_messages")
      .update({ status: status === "failed" ? "failed" : "paid" })
      .eq("message_id", messageId)
      .eq("instance_id", instance.id);
  }

  // Move the proposal lead stage to "pago" on successful payment
  if (status === "paid" || status === "completed") {
    const targetLeadId = leadId
      ? leadId
      : remoteJid
      ? await (async () => {
          const { data: msg } = await supabase
            .from("whatsapp_messages")
            .select("lead_id")
            .eq("instance_id", instance.id)
            .eq("remote_jid", remoteJid)
            .not("lead_id", "is", null)
            .order("timestamp", { ascending: false })
            .limit(1)
            .maybeSingle();
          return (msg as any)?.lead_id ?? null;
        })()
      : null;

    if (targetLeadId) {
      await upsertPipeEntry(supabase, {
        leadId: targetLeadId,
        orgId: instance.organization_id,
        slug: "propostas",
        stageKey: "pago",
        metadata: { paid_at: new Date().toISOString() },
      });

      await supabase.from("lead_history").insert({
        organization_id: instance.organization_id,
        lead_id: targetLeadId,
        action: "payment_confirmed",
        description: `PIX confirmado via Uazapi (R$ ${data.amount ?? "?"})`,
        source: "webhook",
        metadata: data as Record<string, unknown>,
      });
    }
  }

  await logRuntime({
    organizationId: instance.organization_id,
    module: "webhook",
    action: "uazapi_payment_response",
    status: status === "paid" || status === "completed" ? "success" : "error",
    payloadSnapshot: {
      instance_id: instance.id,
      lead_id: leadId,
      pix_status: status,
    },
  });
}

async function handleMessagesUpdateEvent(supabase: SupabaseClient, instance: ResolvedInstance, data: any, options: {
  requireTarget?: boolean; unmatchedReceiptGraceMs?: number; queuedEventCreatedAt?: string;
  suppressQuotePresentation?: boolean;
  exactRecoveryMessageId?: boolean;
} = {}) {
  return await applyMessageUpdate(supabase, instance, data, options);
}

async function handleConnectionEvent(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
  data: any,
  options: { queuedReplay?: boolean } = {},
) {
  const state = String(data.status ?? data.state ?? "").toLowerCase();
  const mapped = storedUazapiConnectionState(state);
  if (!mapped) return; // Unknown vendor states must not violate the persisted status constraint.

  const { data: prevInstance } = await supabase
    .from("whatsapp_instances")
    .select("status, phone_number, session_dead_since, session_dead_reason")
    .eq("id", instance.id)
    .maybeSingle();
  const previousStatus = prevInstance?.status;

  const update: Record<string, unknown> = {
    status: mapped,
    updated_at: new Date().toISOString(),
  };

  // A live connection is proof the session is no longer dead. Without this the
  // dead stamp outlived every successful re-pair until the watchdog's next
  // 10-min tick: the settings modal kept polling over a spent QR, the red
  // banner stayed up and dispatch skipped the number — so people deleted a
  // working instance and created another. Only cleared on `connected`, never
  // stamped here: a remote logout fires no disconnect webhook, so death stays
  // the watchdog's verdict (see whatsapp-session-watchdog). Not on a queued
  // replay: it skips the replay-age check, so a stale `connected` could erase a
  // death the watchdog stamped after it — the status poll and the watchdog
  // still clear a real recovery.
  const recovered =
    !options.queuedReplay && mapped === "connected" && prevInstance?.session_dead_since != null;
  if (recovered) {
    update.session_dead_since = null;
    update.session_dead_reason = null;
  }

  // Capture the connected account's own number so the settings UI can show
  // which number is live. The connection event sometimes carries it
  // (owner/jid/wid). Never overwrite a known number with nothing.
  if (mapped === "connected" && !prevInstance?.phone_number) {
    const ownerFromEvent = extractOwnerNumber(data);
    if (ownerFromEvent) update.phone_number = ownerFromEvent;
  }

  await supabase
    .from("whatsapp_instances")
    .update(update)
    .eq("id", instance.id);

  if (recovered) {
    await logRuntime({
      organizationId: instance.organization_id,
      module: "whatsapp",
      action: "session_recovered",
      status: "success",
      payloadSnapshot: {
        instance_id: instance.id,
        organization_id: instance.organization_id,
        source: "connection_webhook",
        previous_reason: prevInstance?.session_dead_reason ?? null,
      },
    });
  }

  if (mapped === "connected" && previousStatus !== "connected") {
    // Auto-sync: trigger default history sync on first connect
    await maybeAutoSync(supabase, instance);
  }

  // NOTE: no provider probe here. This handler runs on the webhook 200-ack path
  // (inside the PROCESSING_TIMEOUT_MS budget); a slow getStatus would force a
  // 500 → Uazapi retry storm — forbidden for this 🔴 area. When the connection
  // event doesn't embed the owner number, the backfill is owned by the
  // `whatsapp-session-watchdog` cron, which already fetches /instance/all and
  // persists phone_number off the ack path. The settings poll path
  // (useCheckConnectionStatus) also fills it on the next status check.
}

async function maybeAutoSync(
  supabase: SupabaseClient,
  instance: ResolvedInstance,
) {
  try {
    const cutoff = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const { data: recentJobs } = await supabase
      .from("history_sync_jobs")
      .select("id")
      .eq("instance_id", instance.id)
      .in("status", ["queued", "running", "completed"])
      .gte("created_at", cutoff)
      .limit(1);

    if (recentJobs && recentJobs.length > 0) return;

    await supabase.from("history_sync_jobs").insert({
      organization_id: instance.organization_id,
      instance_id: instance.id,
      scope: "default",
      max_days: 30,
      max_messages_per_chat: 500,
      max_chats: 100,
      status: "queued",
      triggered_by: "auto_connect",
    });
  } catch {
    // Never block webhook processing on auto-sync failure
  }
}

// ============================================================================
// HTTP handler
// ============================================================================

function genericResponse(status: number, body?: unknown): Response {
  return new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: withSecurityHeaders({ "Content-Type": "application/json" }),
  });
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  // A timeout does not cancel database work. Track the original promise so a
  // standalone graceful shutdown (or Edge isolate) cannot abandon it silently.
  (globalThis as { EdgeRuntime?: { waitUntil?: (task: Promise<unknown>) => void } })
    .EdgeRuntime?.waitUntil?.(p);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("processing_timeout")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface WhatsAppWebhookOptions {
  /** Standalone rollout gate; evaluates the database-resolved instance, never a URL hint. */
  allowInstance?: (instanceId: string, organizationId: string) => boolean;
  /** Dedicated ingress must not ACK receipts before their target exists. */
  strictUpdateTargets?: boolean;
  /** Internal durable replay only; the original ingress already checked age. */
  trustedQueuedReplay?: boolean;
  /** Worker-only DB provenance. Never derive from request body. */
  suppressQuotePresentation?: boolean;
  /** Worker-only recovery scope: exact database message ID and chat. */
  exactRecoveryMessageId?: boolean;
  /** Durable queue creation time; worker-only bounded grace for pure receipts with absent targets. */
  queuedEventCreatedAt?: string;
  unmatchedReceiptGraceMs?: number;
  /** Optional durable admission after authentication and database tenant resolution.
   * Only null selects inline handling. An admission error must never fall back. */
  admitEvent?: (context: {
    supabase: SupabaseClient;
    instance: { id: string; organization_id: string };
    event: string;
    payload: Record<string, unknown>;
    pathInstanceId?: string;
  }) => Promise<Response | null | InlineExecution>;
}

/** A database ticket stays live until the actual business operation succeeds. */
export interface InlineExecution {
  kind: "inline";
  complete: () => Promise<void>;
}

export function createWhatsAppWebhookHandler(options: WhatsAppWebhookOptions = {}) {
  return withErrorBoundary("whatsapp-webhook", async (req: Request) => {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname.endsWith("/health")) {
      return genericResponse(200, { ok: true });
    }


    if (req.method !== "POST") return genericResponse(405);

    const sourceIp =
      req.headers.get("x-forwarded-for")?.split(",")[0].trim() ??
      req.headers.get("cf-connecting-ip") ??
      "unknown";

    // Replay provenance: whatsapp-dlq-replay sets x-replay-source so we can
    // tag the resulting row with received_via='dlq_replay'.
    const replaySource: "webhook" | "dlq_replay" =
      req.headers.get("x-replay-source") === "dlq-replay" ? "dlq_replay" : "webhook";

    const rl = options.trustedQueuedReplay ? { allowed: true } : checkRateLimit(sourceIp);
    if (!rl.allowed) {
      await logRuntime({
        module: "webhook",
        action: "uazapi_rate_limit",
        status: "error",
        payloadSnapshot: { source_ip: sourceIp },
      });
      return genericResponse(429, { error: "rate_limited" });
    }

    // URL formats supported:
    //   /whatsapp-webhook/<SECRET>                         — instance from payload
    //   /whatsapp-webhook/<SECRET>/<INSTANCE_ID>           — instance from URL
    //   /whatsapp-webhook/<SECRET>/<INSTANCE_ID>/<EVENT>   — instance + event from URL
    //   /whatsapp-webhook/<SECRET>/<EVENT>                 — legacy addUrlEvents
    const KNOWN_EVENTS = new Set(["messages", "messages_update", "connection", "payment", "payment_response"]);
    const pathSegments = url.pathname.split("/").filter(Boolean);
    const idx = pathSegments.findIndex((s) => s === "whatsapp-webhook");
    const pathSecret = idx >= 0 ? pathSegments[idx + 1] : undefined;
    const seg2 = idx >= 0 ? pathSegments[idx + 2] : undefined;
    const seg3 = idx >= 0 ? pathSegments[idx + 3] : undefined;

    let pathInstanceId: string | undefined;
    let pathEvent: string | undefined;
    if (seg2 && seg3) {
      pathInstanceId = seg2;
      pathEvent = seg3;
    } else if (seg2) {
      if (KNOWN_EVENTS.has(seg2)) {
        pathEvent = seg2;
      } else {
        pathInstanceId = seg2;
      }
    }

    if (
      !pathSecret ||
      !UAZAPI_WEBHOOK_SECRET ||
      !timingSafeCompare(pathSecret, UAZAPI_WEBHOOK_SECRET)
    ) {
      await logRuntime({
        module: "webhook",
        action: "uazapi_auth_fail",
        status: "error",
        payloadSnapshot: {
          source_ip: sourceIp,
          path_secret_prefix: pathSecret ? pathSecret.slice(0, 8) : null,
        },
      });
      return genericResponse(404);
    }

    const contentLength = Number(req.headers.get("content-length") ?? 0);
    if (contentLength > BODY_SIZE_LIMIT) {
      return genericResponse(413, { error: "body_too_large" });
    }

    let payload: any;
    try {
      payload = await req.json();
    } catch {
      return genericResponse(400, { error: "invalid_json" });
    }

    if (!payload || typeof payload !== "object") {
      return genericResponse(400, { error: "invalid_payload" });
    }

    if (!options.trustedQueuedReplay && typeof payload.timestamp === "number") {
      const ageMs = Math.abs(Date.now() - payload.timestamp * 1000);
      if (ageMs > REPLAY_WINDOW_MS) {
        await logRuntime({
          module: "webhook",
          action: "uazapi_replay_rejected",
          status: "error",
          payloadSnapshot: {
            source_ip: sourceIp,
            age_ms: ageMs,
            event: payload.event,
          },
        });
        return genericResponse(400, { error: "stale_payload" });
      }
    }

    // Uazapi V2 sends event name in EventType (PascalCase), not event.
    // payload.event in V2 is the event DATA object, not the type string.
    const rawEvent =
      (typeof payload.event === "string" ? payload.event : null) ??
      (typeof payload.EventType === "string" ? payload.EventType : null) ??
      pathEvent ??
      "unknown";
    const event = rawEvent.toLowerCase();

    // pathInstanceId (from URL) is the reliable Uazapi instance ID for reconfigured instances.
    // Defensive picker tolerates Uazapi V2 schema variations (empty strings, camel/Pascal/snake aliases).
    const { ref: uazapiInstanceId, explicitId: hasExplicitInstanceId } = pickInstanceRef(payload, pathInstanceId);
    const uazapiToken = pickUazapiToken(payload);

    const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Persistent rate limit — authoritative check (in-memory is first-line only)
    const persistentRl = options.trustedQueuedReplay ? { allowed: true, remaining: 0 } : await checkRateLimitPersistent(
      supabase,
      `whatsapp-webhook:${sourceIp}`,
      RATE_LIMIT_MAX,
      Math.floor(RATE_LIMIT_WINDOW_MS / 1000),
    );
    if (!persistentRl.allowed) {
      await logRuntime({
        module: "webhook",
        action: "uazapi_rate_limit_persistent",
        status: "error",
        payloadSnapshot: { source_ip: sourceIp, remaining: persistentRl.remaining },
      });
      return genericResponse(429, { error: "rate_limited" });
    }

    if (!uazapiInstanceId && !uazapiToken) {
      // A scoped standalone canary cannot admit an event whose instance is
      // unknown. Leave it unacknowledged for provider retry; Edge keeps DLQ.
      if (options.allowInstance) return genericResponse(503, { error: "instance_not_enabled" });
      // Shape only. The raw payload (message text, phones, tokens) stays in the
      // DLQ row below, which is service_role-only; runtime_logs never gets it.
      await logRuntime({
        module: "webhook",
        action: "uazapi_missing_instance",
        status: "error",
        payloadSnapshot: {
          source_ip: sourceIp,
          event,
          url_path: redactedWebhookPath(url.pathname),
          ...payloadShape(payload),
        },
      });
      const parked = await enqueueDlq(supabase, {
        source_ip: sourceIp,
        url_path: url.pathname,
        event,
        reason: "missing_instance",
        payload,
      });
      return dlqOutcomeResponse(parked, "missing_instance");
    }

    // Only an explicit id field may compete with the token. `instanceName` is
    // chosen by the customer (uazapi-provider initInstance `name`): naming an
    // instance after another org's `r…` id would otherwise hijack routing,
    // since the id outranks the token inside the RPC.
    const resolution = await resolveUazapiInstance(
      supabase,
      hasExplicitInstanceId ? uazapiInstanceId : null,
      uazapiToken,
    );
    const instance: ResolvedInstance | null = resolution?.instance ?? null;
    // Token is the normal path for V2 payloads (they carry `instanceName`, the
    // display name, not the `r…` id). The fallback signal is only an anomaly
    // when the payload/path DID carry an explicit instance id that missed.
    if (resolution?.via === "token" && hasExplicitInstanceId) {
      await logRuntime({
        module: "webhook",
        action: "uazapi_resolved_by_token_fallback",
        status: "success",
        payloadSnapshot: {
          instance_id: resolution.instance.id,
          organization_id: resolution.instance.organization_id,
          event,
          had_instance_id_candidate: true,
        },
      });
    }
    if (!instance) {
      if (options.allowInstance) return genericResponse(503, { error: "instance_not_enabled" });
      // ERR-4 early-drop: a token whose DLQ rows already exhausted replay will
      // never resolve — 200 without enqueueing (no DLQ row, no error log).
      // Sampled "skipped" log keeps the drop volume observable in runtime_logs.
      if (uazapiToken && (await isPoisonToken(uazapiToken))) {
        poisonDropsSinceBoot += 1;
        if (poisonDropsSinceBoot % POISON_DROP_LOG_SAMPLE === 1) {
          await logRuntime({
            module: "webhook",
            action: "uazapi_unknown_instance_dropped",
            status: "skipped",
            payloadSnapshot: {
              event,
              // Fingerprint, not a token prefix: a prefix is part of the secret.
              // Correlate with SQL: left(encode(sha256(convert_to(payload->>'token','UTF8')),'hex'),12).
              instance_ref_sha256: await tokenFingerprint(uazapiToken),
              drops_since_boot: poisonDropsSinceBoot,
            },
          });
        }
        return genericResponse(200);
      }
      await logRuntime({
        module: "webhook",
        action: "uazapi_unknown_instance",
        status: "error",
        payloadSnapshot: {
          source_ip: sourceIp,
          event,
          uazapi_instance_id: uazapiInstanceId,
        },
      });
      const parked = await enqueueDlq(supabase, {
        source_ip: sourceIp,
        url_path: url.pathname,
        event,
        reason: "unknown_instance",
        payload,
      });
      return dlqOutcomeResponse(parked, "unknown_instance");
    }

    if (options.allowInstance && !options.allowInstance(instance.id, instance.organization_id)) {
      return genericResponse(503, { error: "instance_not_enabled" });
    }

    let inlineExecution: InlineExecution | null = null;
    if (options.admitEvent) {
      try {
        const admitted = await options.admitEvent({ supabase, instance, event, payload, pathInstanceId });
        if (admitted instanceof Response) return admitted;
        if (admitted !== null) inlineExecution = admitted;
      } catch {
        return genericResponse(503, { error: "admission_unavailable" });
      }
    }

    try {
      let updateOutcome: UnmatchedReceiptOutcome | undefined;
      const businessWork = (async () => {
          switch (event) {
            case "messages": {
              const msgData = uazapiEventMessage(payload);
              await handleMessagesEvent(supabase, instance, msgData, replaySource);
              scheduleContactAvatarCandidate(supabase, instance, payload);
              break;
            }
            case "messages_update": {
              if (options.trustedQueuedReplay && isFileDownloadedNotification(payload)) {
                updateOutcome = { outcome: "provider_notification", unmatchedCount: 0 };
                break;
              }
              const updateData = normalizeMessageUpdatePayload(payload);
              updateOutcome = await handleMessagesUpdateEvent(supabase, instance, updateData, {
                requireTarget: (options.strictUpdateTargets ?? false)
                  || (inlineExecution !== null && !isPureReceiptUpdate(updateData)),
                ...(options.trustedQueuedReplay ? {
                  queuedEventCreatedAt: options.queuedEventCreatedAt,
                  unmatchedReceiptGraceMs: options.unmatchedReceiptGraceMs,
                  suppressQuotePresentation: options.suppressQuotePresentation === true,
                  exactRecoveryMessageId: options.exactRecoveryMessageId === true,
                } : {}),
              });
              break;
            }
            case "connection":
              await handleConnectionEvent(
                supabase,
                instance,
                payload.data ?? { status: payload.state, state: payload.state },
                { queuedReplay: options.trustedQueuedReplay === true },
              );
              break;
            case "payment":
            case "payment_response":
              await handlePaymentResponseEvent(
                supabase,
                instance,
                payload.data ?? payload
              );
              break;
            default:
              await logRuntime({
                organizationId: instance.organization_id,
                module: "webhook",
                action: "uazapi_unhandled_event",
                status: "success",
                payloadSnapshot: {
                  event,
                  instance_id: instance.id,
                  keys: Object.keys(payload).slice(0, 15),
                },
              });
          }
        })();
      // Attach before the HTTP deadline races. Late success still closes the
      // ticket; rejected work or failed settlement leaves it for reconciliation.
      const trackedWork = inlineExecution
        ? businessWork.then(() => inlineExecution.complete())
        : businessWork;
      await withTimeout(trackedWork, PROCESSING_TIMEOUT_MS);

      await logRuntime({
        organizationId: instance.organization_id,
        module: "webhook",
        action: "uazapi_process",
        status: "success",
        payloadSnapshot: { event, instance_id: instance.id },
      });

      return genericResponse(200, updateOutcome
        ? { ok: true, outcome: updateOutcome.outcome, unmatched_count: updateOutcome.unmatchedCount }
        : { ok: true });
    } catch (e) {
      await logRuntime({
        organizationId: instance.organization_id,
        module: "webhook",
        action: "uazapi_process_error",
        status: "error",
        payloadSnapshot: {
          event,
          instance_id: instance.id,
          error: (e as Error).message,
        },
      });
      if ((e as Error).message === "question_buttons_ingress_unavailable") {
        return genericResponse(503, { error: "question_buttons_ingress_unavailable" });
      }
      if ((e as Error).message === "execution_settlement_failed") {
        return genericResponse(503, { error: "execution_settlement_failed" });
      }
      return genericResponse(500, { error: "internal" });
    }
  });
}

export const whatsappWebhookHandler = createWhatsAppWebhookHandler();

export {
  checkRateLimit,
  timingSafeCompare,
  normalizeMessage,
  handleConnectionEvent,
  rateLimitState,
  RATE_LIMIT_MAX,
  REPLAY_WINDOW_MS,
};
