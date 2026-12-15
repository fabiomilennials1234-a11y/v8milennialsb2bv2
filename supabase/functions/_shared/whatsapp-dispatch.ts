// deno-lint-ignore-file no-explicit-any
/**
 * whatsapp-dispatch — shared helpers consumed by senders/dispatchers.
 *
 * Bridges the org/agent/instance lookup layer into the WhatsAppProvider
 * adapter. Callers (outbound-sender, audio-sender, followup-sender,
 * ai-action-executor, campaign-rule-dispatch, etc.) pass an
 * organization_id + (optional) agent_id and receive a ready provider
 * + normalized phone string.
 *
 * Centralizes:
 * - Instance resolution precedence (agent.whatsapp_instance_id → first
 *   connected instance of the org)
 * - Phone normalization (Brazilian 55 prefix)
 * - Provider factory with error wrapping
 *
 * ─── Bifurcação por flag user_write_instance_strict (Etapa B) ───────────────
 * Quando o caller informa `lead_id` E a flag está ATIVA na organização,
 * `resolveDispatchContext` resolve a instância via instance-write-guard
 * (vínculo responsável→instância). Em caso de erro propaga
 * `DispatchResolutionError` com code `lead_no_instance` etc — NÃO faz fallback
 * para a primeira instância da org. Quando a flag está OFF ou `lead_id` é
 * omitido, o comportamento legado é preservado byte-a-byte.
 */

import {
  getWhatsAppProvider,
  type WhatsAppInstance,
  type WhatsAppProvider,
  type SendResult,
} from "./whatsapp-client.ts";
import {
  isStrictWriteEnabled,
  resolveLeadWriteInstance,
  type WriteInstanceErrorCode,
} from "./instance-write-guard.ts";
import { resolverDestino } from "./phone/destino-whatsapp.ts";
import { governSend, isSkippedSend } from "./send-governor/gate.ts";
import { espelharMidiaDosComponentes } from "./mirror-template-media.ts";
import { deriveCategory } from "./send-governor/core.ts";
import type { SendCategory } from "./send-governor/types.ts";
import { isValidGroupJid } from "./whatsapp-jid.ts";
import { GROUP_PROVIDERS } from "./instance-routing.ts";

export type ResolveOptions = {
  /** Preferred instance id from agent.whatsapp_instance_id */
  preferredInstanceId?: string | null;
  /** If true, requires status='open' or 'connected'. Default false (tolerant). */
  requireConnected?: boolean;
};

export type ResolvedDispatchContext = {
  provider: WhatsAppProvider;
  instance: WhatsAppInstance;
  /** Normalized phone ready to send (55xx...). */
  normalizedPhone: string;
};

export type DispatchResolutionErrorCode =
  | "missing_phone"
  | "no_instance"
  | "provider_init_failed"
  // Strict-write outcomes (flag user_write_instance_strict ON)
  | "lead_not_found"
  | "lead_no_responsible"
  | "lead_no_instance"
  | "lead_instance_inactive";

export class DispatchResolutionError extends Error {
  override readonly name = "DispatchResolutionError";
  constructor(
    public readonly code: DispatchResolutionErrorCode,
    message: string
  ) {
    super(message);
  }
}

/**
 * Mapeia error_code do instance-write-guard para code do DispatchResolutionError.
 * Mantido como função local para preservar contrato público.
 */
function mapWriteGuardError(
  code: WriteInstanceErrorCode | undefined,
): DispatchResolutionErrorCode {
  switch (code) {
    case "LEAD_NOT_FOUND":
      return "lead_not_found";
    case "NO_RESPONSIBLE":
      return "lead_no_responsible";
    case "NO_INSTANCE":
      return "lead_no_instance";
    case "INSTANCE_INACTIVE":
      return "lead_instance_inactive";
    default:
      return "no_instance";
  }
}

/**
 * Normalize phone to Brazilian format. Adds 55 if missing. Strips non-digits.
 *
 * Regra LEGADA, mantida para a org sem a flag `telefone_destino_correto`. Ela
 * prefixa 55 em qualquer número — inclusive internacional — e não põe o 9 no
 * celular antigo. Os envios usam `resolverDestino`, que escolhe a regra por org.
 */
export function normalizeBrazilianPhone(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let phone = String(raw).replace(/\D/g, "");
  if (phone.length === 0) return null;
  if (!phone.startsWith("55")) phone = "55" + phone;
  return phone;
}

/**
 * Resolve instance by org, optionally preferring an agent's instance.
 * Returns the canonical WhatsAppInstance row with provider field.
 */
export async function resolveInstance(
  supabaseAdmin: any,
  organizationId: string,
  opts: ResolveOptions = {}
): Promise<WhatsAppInstance | null> {
  // 1) Preferred (e.g. agent.whatsapp_instance_id)
  if (opts.preferredInstanceId) {
    const { data } = await supabaseAdmin
      .from("whatsapp_instances")
      .select("*")
      .eq("id", opts.preferredInstanceId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (data) return data as WhatsAppInstance;
  }

  // 2) First connected instance of the org.
  //
  // Provider-scoped (Meta Cloud isolation, Rule 1): this provider-BLIND
  // fallback feeds legacy auto-dispatch (copilot/follow-up/campaign/pipe). A
  // Meta Cloud number is gated by Meta's 24h window + templates and must NEVER
  // be picked here, or a free-form Uazapi-intended reply mis-routes through the
  // Meta API. meta_cloud instances are reachable only via an explicit
  // preferredInstanceId (step 1) or the strict-write binding. Filtering to the
  // legacy providers is a no-op for current orgs (all uazapi/evolution).
  // Número reservado a um setor (cobrança, ADR-0040) nunca é "o primeiro da
  // org": quem quer ele pede pelo id. Ver `recusaDoNumeroReservado`.
  const query = supabaseAdmin
    .from("whatsapp_instances")
    .select("*")
    .eq("organization_id", organizationId)
    .in("provider", ["uazapi", "evolution"])
    .is("reserved_for", null)
    .order("created_at", { ascending: true })
    .limit(1);

  if (opts.requireConnected) {
    // status 'open' (Evolution) or 'connected' (Uazapi)
    query.in("status", ["open", "connected"]);
  }

  const { data } = await query.maybeSingle();
  return (data ?? null) as WhatsAppInstance | null;
}

/**
 * selectSendableInstance — org-wide pick for automation senders that used a
 * bare `status IN (open, connected) LIMIT 1`, which can grab a ZOMBIE: a row
 * whose status froze at 'connected' after a remote logout (session_dead_since
 * is the real verdict, stamped by whatsapp-session-watchdog).
 *
 * PREFER-LIVE-WITH-FALLBACK (anti-ban Onda 0 QW5) — chat-safety contract:
 *   1. Prefer a live session: not session-dead, most recently connected.
 *      Provider-scoped to uazapi/evolution (Meta Cloud isolation, Rule 1 —
 *      same rationale as resolveInstance above): a meta_cloud row is always
 *      "live" here (the watchdog only audits uazapi rows) and would otherwise
 *      deterministically win the recency ordering, mis-routing free-form
 *      copilot replies through the Meta API.
 *   2. FALLBACK: the legacy query, MINUS one predicate only — it drops the
 *      liveness filter (session_dead_since can be a stale false-positive of the
 *      10-min watchdog cycle, and a hard filter would silence the copilot) but
 *      KEEPS the provider allowlist. It relaxes liveness, never provider. This
 *      NEVER returns null where a LEGACY-PROVIDER row existed.
 *
 * PROVIDER ALLOWLIST, NOT A DENYLIST — both queries are scoped to
 * ['uazapi','evolution']. This function hands its row to `getWhatsAppProvider`,
 * which assumes a session-based chip; every non-legacy provider (meta_cloud
 * today, notificame next) is template/window-gated and must never receive a
 * free-form automation message picked here. An allowlist makes the 5th provider
 * born excluded — a denylist of the known names would leave the hole open.
 * The only caller, copilot-batch-processor, already treats null as the
 * retryable `no_active_instance`, so the fail-closed exit path exists.
 *
 * RESERVED NUMBERS — both queries skip `reserved_for IS NOT NULL` (the
 * collections number, ADR-0040): a copilot reply to a sales lead must never go
 * out through the debt-collection chip.
 */
export async function selectSendableInstance(
  supabaseAdmin: any,
  organizationId: string,
): Promise<WhatsAppInstance | null> {
  const { data: live } = await supabaseAdmin
    .from("whatsapp_instances")
    .select("*")
    .eq("organization_id", organizationId)
    .in("provider", ["uazapi", "evolution"])
    .in("status", ["open", "connected"])
    .is("reserved_for", null)
    .is("session_dead_since", null)
    .order("last_connection_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (live) return live as WhatsAppInstance;

  // Liveness fallback — the legacy selection minus the session_dead_since
  // filter. The provider allowlist stays (see the contract above).
  const { data: fallback } = await supabaseAdmin
    .from("whatsapp_instances")
    .select("*")
    .eq("organization_id", organizationId)
    .in("provider", ["uazapi", "evolution"])
    .in("status", ["open", "connected"])
    .is("reserved_for", null)
    .limit(1)
    .maybeSingle();
  return (fallback ?? null) as WhatsAppInstance | null;
}

/**
 * Resolve instance + provider + normalized phone in one call.
 * Throws DispatchResolutionError with actionable code on failure.
 *
 * Strict-write flag (Etapa B):
 *   - Quando `lead_id` é informado E feature flag `user_write_instance_strict`
 *     está ON na org, resolve a instância via responsible_user_id (RPC
 *     get_lead_write_instance). Erros NÃO caem para a primeira instância da
 *     org; propagam como DispatchResolutionError com code específico.
 *   - Quando flag OFF ou `lead_id` ausente, comportamento legado: precedência
 *     `preferred_instance_id` → primeira instância da org (filtro
 *     status=open|connected quando require_connected=true).
 */
export async function resolveDispatchContext(
  supabaseAdmin: any,
  input: {
    organization_id: string;
    phone: string | null | undefined;
    preferred_instance_id?: string | null;
    require_connected?: boolean;
    /**
     * Optional. Quando informado E a flag user_write_instance_strict está ON
     * na org, força resolução pelo vínculo responsável→instância. Caller
     * propaga o lead_id sempre que conhecido — ignorado de forma transparente
     * quando flag OFF.
     */
    lead_id?: string | null;
  }
): Promise<ResolvedDispatchContext> {
  const normalizedPhone = await resolverDestino(
    supabaseAdmin,
    input.organization_id,
    input.phone,
    normalizeBrazilianPhone,
  );
  if (!normalizedPhone) {
    throw new DispatchResolutionError("missing_phone", "Lead has no phone");
  }

  let instance: WhatsAppInstance | null = null;

  // ── Caminho ESTRITO: flag ON e lead_id presente ─────────────────────────
  if (input.lead_id) {
    const strict = await isStrictWriteEnabled(supabaseAdmin, input.organization_id);
    if (strict) {
      const result = await resolveLeadWriteInstance(supabaseAdmin, input.lead_id);
      if (!result.ok || !result.instance) {
        throw new DispatchResolutionError(
          mapWriteGuardError(result.errorCode),
          `Strict write failed: ${result.errorCode ?? "unknown"}`,
        );
      }
      // Carrega o row completo de whatsapp_instances (provider precisa de tudo)
      const { data: full } = await supabaseAdmin
        .from("whatsapp_instances")
        .select("*")
        .eq("id", result.instance.instanceId)
        .maybeSingle();
      if (!full) {
        throw new DispatchResolutionError(
          "lead_no_instance",
          "Strict write resolved instance not loadable",
        );
      }
      instance = full as WhatsAppInstance;
    }
  }

  // ── Caminho LEGADO: flag OFF ou lead_id ausente ─────────────────────────
  if (!instance) {
    instance = await resolveInstance(supabaseAdmin, input.organization_id, {
      preferredInstanceId: input.preferred_instance_id,
      requireConnected: input.require_connected,
    });
  }

  if (!instance) {
    throw new DispatchResolutionError(
      "no_instance",
      "No WhatsApp instance available for org"
    );
  }

  let provider: WhatsAppProvider;
  try {
    provider = await getWhatsAppProvider(instance, supabaseAdmin);
  } catch (e) {
    throw new DispatchResolutionError(
      "provider_init_failed",
      `Provider init failed: ${(e as Error).message}`
    );
  }

  return { provider, instance, normalizedPhone };
}

// ============================================================================
// Convenience send helpers — consumed by legacy dispatchers
// (pipe-rule-dispatch, campaign-rule-dispatch, semi-automatic-dispatch)
// Wrap provider calls and normalize phone so call sites don't duplicate.
// ============================================================================

export type SendResultSimple = {
  acceptedAt?: string;
  deliveryState?: "not_sent" | "rejected" | "uncertain" | "accepted";
  retryAt?: string;
  success: boolean;
  messageId?: string;
  whatsappMessageId?: string;
  status?: SendResult["status"];
  error?: string;
};

/** Acceptance advances the workflow, but must not manufacture a delivery receipt. */
export function dispatchSendResult(result: SendResult): SendResultSimple {
  if (result.status === "failed") return { success: false, messageId: result.message_id, status: "failed", error: "provider_send_failed" };
  return { success: true, messageId: result.message_id, ...(result.status ? { status: result.status } : {}) };
}

type SendTextOpts = {
  trackSource?: string;
  trackId?: string;
  delay?: number;
  replyId?: string;
  idempotencyKey?: string;
  /**
   * Categoria explícita do governor. Sem ela, vale `deriveCategory(trackSource)`.
   * Existe para o caminho manual do proxy: o `trackSource` dele precisa seguir
   * `"whatsapp-api-proxy"` (é o que o webhook lê para autoria e classificação),
   * mas `deriveCategory` leria esse valor como automação.
   */
  category?: SendCategory;
  /** Rótulo nativo "Encaminhada" no WhatsApp (Uazapi). */
  forward?: boolean;
};

/** Opções de envio de mídia — mesmo contrato de `SendTextOpts` no que se aplica. */
type SendMediaOpts = Pick<
  SendTextOpts,
  "trackSource" | "trackId" | "idempotencyKey" | "category" | "forward"
>;

/**
 * Núcleo governado do envio de texto: provider + Send Governor + classificação
 * do resultado. Privado — os dois remetentes públicos decidem o DESTINO e o que
 * o governor enxerga como destinatário, e só então delegam aqui.
 *
 * `destination` vai ao provider sem transformação. `governorRecipient` é o que
 * o governor usa para os gates por destinatário (frio P4, dedup interno) — null
 * quando o destino não é telefone (grupo), porque ali "nunca escreveu" não tem
 * significado e o gate frio barraria todo envio em enforce.
 */
async function sendTextGoverned(
  supabaseAdmin: any,
  instance: WhatsAppInstance,
  destination: string,
  governorRecipient: string | null,
  text: string,
  opts: SendTextOpts,
): Promise<SendResultSimple> {
  const reservado = recusaDoNumeroReservado(instance, opts.trackSource, opts.category);
  if (reservado) return { success: false, deliveryState: "not_sent", error: reservado };
  try {
    const provider = await getWhatsAppProvider(instance, supabaseAdmin);
    // Send Governor (SHADOW seam). doSend runs exactly once; in shadow/off it
    // ALWAYS runs and `governed` is exactly the provider response (shape byte-
    // for-byte preserved). isSkippedSend is dormant here (only enforce skips).
    // content/idempotencyKey alimentam o dedup conversacional DENTRO do governSend (#1156).
    const governed = await governSend(
      supabaseAdmin,
      {
        orgId: instance.organization_id,
        instanceId: instance.id,
        category: opts.category ?? deriveCategory(opts.trackSource),
        recipientPhone: governorRecipient,
        trackSource: opts.trackSource,
        content: text,
        idempotencyKey: opts.idempotencyKey,
      },
      () =>
        provider.sendText({
          number: destination,
          text,
          trackSource: opts.trackSource,
          trackId: opts.trackId,
          delay: opts.delay,
          replyid: opts.replyId,
          ...(opts.forward ? { forward: true } : {}),
        }),
    );
    if (isSkippedSend(governed)) {
      return { success: false, error: `governor_${governed.action}:${governed.reason}` };
    }
    return dispatchSendResult(governed);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : (error as any)?.message ?? JSON.stringify(error),
    };
  }
}

/**
 * Número reservado a um setor (`whatsapp_instances.reserved_for`; hoje só
 * `'collections'`, a cobrança — ADR-0040) só envia mensagem DESSE setor ou de
 * mão humana. Copilot, workflow, disparo e follow-up comerciais são recusados
 * aqui, no choke, antes de qualquer I/O: o devedor não pode receber automação
 * de venda pelo número da cobrança.
 *
 * Os fallbacks de instância (`resolveInstance`, `selectSendableInstance`) já não
 * escolhem número reservado; esta é a segunda porta, para quem chega com a
 * instância na mão (instância fixa num nó, binding, etc.).
 *
 * Fail-open de propósito quando a linha veio sem a coluna (select parcial): a
 * coluna ausente não pode derrubar o envio do resto da plataforma.
 */
export function recusaDoNumeroReservado(
  instance: { reserved_for?: string | null } | null | undefined,
  trackSource?: string | null,
  category?: SendCategory,
): string | null {
  const setor = instance?.reserved_for;
  if (!setor) return null;
  if (setor === "collections" && trackSource === "cobranca") return null;
  if ((category ?? deriveCategory(trackSource)) === "manual") return null;
  return `instance_reserved_for_${setor}`;
}

export async function sendTextViaInstance(
  supabaseAdmin: any,
  instance: WhatsAppInstance,
  phoneNumber: string,
  text: string,
  opts: SendTextOpts = {}
): Promise<SendResultSimple> {
  const phone = await resolverDestino(supabaseAdmin, instance.organization_id, phoneNumber, normalizeBrazilianPhone);
  if (!phone) return { success: false, error: "Invalid phone" };
  return await sendTextGoverned(supabaseAdmin, instance, phone, phone, text, opts);
}



/**
 * Manda TEXTO para um GRUPO (`…@g.us`) — nó `send_to_group`.
 *
 * Separado de `sendTextViaInstance` de propósito: aquele helper tem mais de dez
 * callers e o destinatário dele É um telefone (normalizado, checado pelo gate
 * frio). Um flag `isGroup` lá mudaria o significado do parâmetro para todos.
 *
 *  - O JID é validado no formato estrito e vai INTACTO ao provider — nunca por
 *    `normalizeBrazilianPhone`, que leria os dígitos do grupo como telefone.
 *  - Só Uazapi: é o único provedor com envio a grupo verificado.
 *  - O governor recebe `recipientPhone: null` — o gate frio (P4) procuraria
 *    inbound do JID em `channel_messages` e barraria em enforce; o dedup
 *    interno por destinatário também é pulado (o handler já reserva por
 *    conteúdo antes). Cap, assinatura, quarentena e categoria seguem valendo.
 */
export async function sendTextToGroupViaInstance(
  supabaseAdmin: any,
  instance: WhatsAppInstance,
  groupJid: string,
  text: string,
  opts: SendTextOpts = {}
): Promise<SendResultSimple> {
  if (!isValidGroupJid(groupJid)) return { success: false, error: "Invalid group JID" };
  if (!(GROUP_PROVIDERS as readonly string[]).includes(String(instance.provider))) {
    return {
      success: false,
      error: `Group send not supported by provider ${String(instance.provider)}`,
    };
  }
  return await sendTextGoverned(supabaseAdmin, instance, groupJid, null, text, opts);
}

/**
 * Manda um TEMPLATE aprovado. É a única saída fora da janela de 24 horas.
 *
 * ─── POR QUE ELE PRECISA EXISTIR AQUI ───────────────────────────────────────
 *
 * Havia cinco remetentes neste arquivo e nenhum de template. Sem este, o nó de
 * template ficaria fora da costura que todos os outros têm: a governança de
 * envio, o dedup de conteúdo e a classificação de falha. Dois regimes para o
 * mesmo produto.
 *
 * ⚠️ NEM TODO PROVIDER TEM TEMPLATE. Uazapi e Evolution não o implementam — é
 * conceito da API oficial. O recurso ausente é recusado com mensagem legível,
 * antes de qualquer I/O, e não com um erro de "propriedade indefinida".
 *
 * ⚠️ O `previewText` e os `buttonLabels` VIAJAM JUNTO, e isso não é enfeite: a
 * Meta renderiza a mensagem do lado dela, então a linha gravada nasceria sem
 * texto e a conversa exibiria "Mensagem interativa" no lugar do que o cliente
 * recebeu. Só quem tem o corpo aprovado e os parâmetros consegue reproduzi-lo.
 *
 * ⚠️ A MÍDIA DO CABEÇALHO É ESPELHADA AQUI, e o lugar é escolhido (#1706). A URL
 * que vem aprovada com o template é do CDN da Meta, assinada: NÓS baixamos com
 * 200 e o pipeline de envio DELA recebe 403 (`131053`). O caminho do chat já
 * espelhava no proxy; o da automação mandava a URL crua, e a recusa chegava por
 * CALLBACK — depois de esta função ter devolvido `success`. Para quem montou o
 * funil, a mensagem sumia sem passo vermelho.
 *
 * Espelhar no TRANSPORTE, e não no handler do nó, é o que faz todo remetente de
 * template herdar o conserto — inclusive o escape de janela fechada, que monta
 * os componentes por outro caminho.
 *
 * E fica DENTRO do doSend: um envio que o governor barrar não paga download,
 * upload, nem deixa arquivo órfão no storage.
 */
export async function sendTemplateViaInstance(
  supabaseAdmin: any,
  instance: WhatsAppInstance,
  phoneNumber: string,
  template: {
    name: string;
    language: string;
    components: unknown[];
    previewText: string;
    buttonLabels: string[];
  },
  opts: { trackSource?: string; trackId?: string; idempotencyKey?: string } = {}
): Promise<SendResultSimple> {
  const phone = await resolverDestino(supabaseAdmin, instance.organization_id, phoneNumber, normalizeBrazilianPhone);
  if (!phone) return { success: false, error: "Invalid phone" };
  const reservado = recusaDoNumeroReservado(instance, opts.trackSource);
  if (reservado) return { success: false, deliveryState: "not_sent", error: reservado };

  try {
    const provider = await getWhatsAppProvider(instance, supabaseAdmin);

    if (!provider.sendTemplate) {
      return {
        success: false,
        error: `provider ${instance.provider} does not support sendTemplate`,
      };
    }

    // Send Governor (SHADOW seam) — mesmo contrato de `sendTextViaInstance`.
    // O conteúdo que alimenta o dedup é o texto RENDERIZADO: dois envios do
    // mesmo template com parâmetros diferentes são mensagens diferentes.
    //
    // ⚠️ `isApprovedTemplate` É MARCADO AQUI, NO CHOKE, e não nos chamadores.
    // São dois hoje — o nó de workflow (`enviar-template.ts`) e o disparo
    // oficial (`process-blast-recipients`) — e um terceiro que esquecesse a
    // marca voltaria a ser barrado pela P5 em silêncio. Esta função é a
    // definição de "envio de template": não há como entrar aqui sem ser um.
    const governed = await governSend(
      supabaseAdmin,
      {
        orgId: instance.organization_id,
        instanceId: instance.id,
        category: deriveCategory(opts.trackSource),
        recipientPhone: phone,
        trackSource: opts.trackSource,
        content: template.previewText,
        idempotencyKey: opts.idempotencyKey,
        isApprovedTemplate: true,
      },
      async () =>
        await provider.sendTemplate!({
          number: phone,
          templateName: template.name,
          language: template.language,
          components: await espelharMidiaDosComponentes(
            template.components,
            instance.organization_id,
            { storage: supabaseAdmin.storage },
            // Automação e disparo não veem a recusa da Meta (ela vem por
            // callback): link de cabeçalho que não espelhou vira erro do envio.
            { estrito: true },
          ),
          previewText: template.previewText,
          buttonLabels: template.buttonLabels,
          trackSource: opts.trackSource,
          trackId: opts.trackId,
        } as never),
    );

    if (isSkippedSend(governed)) {
      return { success: false, error: `governor_${governed.action}:${governed.reason}`, ...(governed.action === "defer" && governed.retryAt ? { retryAt: governed.retryAt } : {}) };
    }
    return dispatchSendResult(governed);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : (error as any)?.message ?? JSON.stringify(error),
    };
  }
}

export async function sendAudioViaInstance(
  supabaseAdmin: any,
  instance: WhatsAppInstance,
  phoneNumber: string,
  audioUrl: string,
  opts: { trackSource?: string; trackId?: string; idempotencyKey?: string } = {}
): Promise<SendResultSimple> {
  const phone = await resolverDestino(supabaseAdmin, instance.organization_id, phoneNumber, normalizeBrazilianPhone);
  if (!phone) return { success: false, error: "Invalid phone" };
  const reservado = recusaDoNumeroReservado(instance, opts.trackSource);
  if (reservado) return { success: false, deliveryState: "not_sent", error: reservado };
  try {
    const provider = await getWhatsAppProvider(instance, supabaseAdmin);
    // Send Governor (SHADOW seam) — see sendTextViaInstance for the contract.
    const governed = await governSend(
      supabaseAdmin,
      {
        orgId: instance.organization_id,
        instanceId: instance.id,
        category: deriveCategory(opts.trackSource),
        recipientPhone: phone,
        trackSource: opts.trackSource,
        content: audioUrl,
        idempotencyKey: opts.idempotencyKey,
      },
      () =>
        provider.sendMedia({
          number: phone,
          type: "ptt",
          file: audioUrl,
          trackSource: opts.trackSource,
          trackId: opts.trackId,
        }),
    );
    if (isSkippedSend(governed)) {
      return { success: false, error: `governor_${governed.action}:${governed.reason}` };
    }
    return dispatchSendResult(governed);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : (error as any)?.message ?? JSON.stringify(error),
    };
  }
}

export async function sendMenuViaInstance(
  supabaseAdmin: any,
  instance: WhatsAppInstance,
  phoneNumber: string,
  menu: {
    type: "button" | "list" | "poll" | "carousel";
    text: string;
    choices: string[];
    footer?: string;
    listButtonLabel?: string;
    imageButton?: string;
    selectableCount?: number;
  },
  opts: { trackSource?: string; trackId?: string; delay?: number; idempotencyKey?: string; requiredProvider?: "uazapi" } = {}
): Promise<SendResultSimple> {
  const phone = await resolverDestino(supabaseAdmin, instance.organization_id, phoneNumber, normalizeBrazilianPhone);
  if (!phone) return { success: false, deliveryState: "not_sent", error: "Invalid phone" };
  const reservado = recusaDoNumeroReservado(instance, opts.trackSource);
  if (reservado) return { success: false, deliveryState: "not_sent", error: reservado };
  let attempted = false;
  try {
    const provider = await getWhatsAppProvider(instance, supabaseAdmin);
    if ((opts.requiredProvider && provider.provider !== opts.requiredProvider) || !provider.sendMenu) {
      return {
        success: false, deliveryState: "not_sent",
        error: `${provider.provider} does not support interactive menus`,
      };
    }
    // Send Governor (SHADOW seam) — see sendTextViaInstance for the contract.
    const sendMenu = provider.sendMenu.bind(provider);
    const governed = await governSend(
      supabaseAdmin,
      {
        orgId: instance.organization_id,
        instanceId: instance.id,
        category: deriveCategory(opts.trackSource),
        recipientPhone: phone,
        trackSource: opts.trackSource,
        content: menu.text,
        idempotencyKey: opts.idempotencyKey,
      },
      () => {
        attempted = true;
        return sendMenu({
          number: phone,
          type: menu.type,
          text: menu.text,
          choices: menu.choices,
          footer: menu.footer,
          listButtonLabel: menu.listButtonLabel,
          imageButton: menu.imageButton,
          selectableCount: menu.selectableCount,
          delay: opts.delay,
          trackSource: opts.trackSource,
          trackId: opts.trackId,
        });
      },
    );
    if (isSkippedSend(governed)) {
      return { success: false, deliveryState: "not_sent", error: `governor_${governed.action}:${governed.reason}` };
    }
    return { ...dispatchSendResult(governed), whatsappMessageId: governed.whatsapp_message_id, acceptedAt: governed.accepted_at, deliveryState: governed.status === "failed" ? "rejected" : "accepted" };
  } catch (error) {
    return {
      success: false, deliveryState: attempted ? "uncertain" : "not_sent",
      error: error instanceof Error ? error.message : (error as any)?.message ?? JSON.stringify(error),
    };
  }
}

export async function sendPixButtonViaInstance(
  supabaseAdmin: any,
  instance: WhatsAppInstance,
  phoneNumber: string,
  pix: {
    pixkey: string;
    pixkeyType: "cpf" | "cnpj" | "email" | "phone" | "random";
    amount: number;
    merchantName: string;
    text?: string;
  },
  opts: { trackSource?: string; trackId?: string; delay?: number; idempotencyKey?: string } = {}
): Promise<SendResultSimple> {
  const phone = await resolverDestino(supabaseAdmin, instance.organization_id, phoneNumber, normalizeBrazilianPhone);
  if (!phone) return { success: false, error: "Invalid phone" };
  const reservado = recusaDoNumeroReservado(instance, opts.trackSource);
  if (reservado) return { success: false, deliveryState: "not_sent", error: reservado };
  try {
    const provider = await getWhatsAppProvider(instance, supabaseAdmin);
    if (!provider.sendPixButton) {
      return {
        success: false,
        error: `${provider.provider} does not support PIX button`,
      };
    }
    // Send Governor (SHADOW seam) — see sendTextViaInstance for the contract.
    const sendPixButton = provider.sendPixButton.bind(provider);
    const governed = await governSend(
      supabaseAdmin,
      {
        orgId: instance.organization_id,
        instanceId: instance.id,
        category: deriveCategory(opts.trackSource),
        recipientPhone: phone,
        trackSource: opts.trackSource,
        content: pix.text ?? "",
        idempotencyKey: opts.idempotencyKey,
      },
      () =>
        sendPixButton({
          number: phone,
          pixkey: pix.pixkey,
          pixkeyType: pix.pixkeyType,
          amount: pix.amount,
          merchantName: pix.merchantName,
          text: pix.text,
          delay: opts.delay,
          trackSource: opts.trackSource,
          trackId: opts.trackId,
        }),
    );
    if (isSkippedSend(governed)) {
      return { success: false, error: `governor_${governed.action}:${governed.reason}` };
    }
    return dispatchSendResult(governed);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : (error as any)?.message ?? JSON.stringify(error),
    };
  }
}

export async function sendMediaViaInstance(
  supabaseAdmin: any,
  instance: WhatsAppInstance,
  phoneNumber: string,
  media: {
    type: "image" | "video" | "document" | "audio" | "ptt" | "sticker";
    file: string;
    filename?: string;
    caption?: string;
  },
  opts: SendMediaOpts = {}
): Promise<SendResultSimple> {
  const phone = await resolverDestino(supabaseAdmin, instance.organization_id, phoneNumber, normalizeBrazilianPhone);
  if (!phone) return { success: false, error: "Invalid phone" };
  const reservado = recusaDoNumeroReservado(instance, opts.trackSource, opts.category);
  if (reservado) return { success: false, deliveryState: "not_sent", error: reservado };
  try {
    const provider = await getWhatsAppProvider(instance, supabaseAdmin);
    // Send Governor (SHADOW seam) — see sendTextViaInstance for the contract.
    const governed = await governSend(
      supabaseAdmin,
      {
        orgId: instance.organization_id,
        instanceId: instance.id,
        category: opts.category ?? deriveCategory(opts.trackSource),
        recipientPhone: phone,
        trackSource: opts.trackSource,
        content: media.caption && media.caption.trim().length > 0 ? media.caption : media.file,
        idempotencyKey: opts.idempotencyKey,
      },
      () =>
        provider.sendMedia({
          number: phone,
          type: media.type,
          file: media.file,
          filename: media.filename,
          caption: media.caption,
          ...(opts.forward ? { forward: true } : {}),
          trackSource: opts.trackSource,
          trackId: opts.trackId,
        }),
    );
    if (isSkippedSend(governed)) {
      return { success: false, error: `governor_${governed.action}:${governed.reason}` };
    }
    return dispatchSendResult(governed);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : (error as any)?.message ?? JSON.stringify(error),
    };
  }
}
