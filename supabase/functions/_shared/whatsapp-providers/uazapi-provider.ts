import { InstanceProvisioningUncertainError } from "../instance-provisioning.ts";
// deno-lint-ignore-file no-explicit-any

/**
 * UazapiProvider — WhatsAppProvider implementation backed by UazapiClient
 *
 * Translates the unified WhatsAppProvider interface into Uazapi API calls.
 * All Uazapi-specific methods are fully implemented.
 *
 * createInstance also persists the per-instance token via set_uazapi_credentials RPC.
 */

import { assertLegacyWebhookWriteAllowed } from "../uazapi-ingress-write-guard.ts";
import { configureUazapiWebhook, normalizeWebhook } from "../uazapi-webhook-policy.ts";
import { normalizeUazapiMessageResult } from "../uazapi-message-result.ts";
import { UazapiClient } from "../uazapi-client.ts";
import { normalizeGroupParticipants, type GroupParticipant } from "../group-mentions.ts";
import { extractOwnerNumber } from "../whatsapp-owner.ts";
import { deriveDeviceName } from "../whatsapp-device-name.ts";
import {
  resolveManagedRegion,
  ufFromPhone,
  type ManagedRegion,
} from "../whatsapp-proxy-region.ts";
import type {
  CreateInstanceInput,
  CreateInstanceResult,
  InstanceStatus,
  SendMediaOptions,
  SendMenuOptions,
  SendMenuResult,
  TrackedMenuQuery,
  TrackedMenuResult,
  SendPixButtonOptions,
  SendResult,
  SendTextOptions,
  WhatsAppProvider,
} from "../whatsapp-client.ts";
import type {
  UazapiSenderAdvancedInput,
  UazapiSenderCreateResponse,
  UazapiSenderMessage,
  UazapiSenderResponse,
} from "../uazapi-types.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

// ---------------------------------------------------------------------------
// Normalise Uazapi status string → InstanceStatus
// ---------------------------------------------------------------------------

function normaliseStatus(raw: {
  status?: string | { connected?: boolean; loggedIn?: boolean };
  connected?: boolean;
  qrcode?: string;
  paircode?: string;
  owner?: string;
}): InstanceStatus {
  const rawStatus = raw.status;
  // Uazapi /instance/init returns status as object {connected, loggedIn, jid},
  // while /instance/status returns a string. Handle both.
  const statusObj = typeof rawStatus === "object" && rawStatus !== null ? rawStatus : null;
  const s = (typeof rawStatus === "string" ? rawStatus : "").toLowerCase();

  let state: InstanceStatus["state"] = "unknown";
  if (statusObj) {
    state = statusObj.connected ? "connected" : "disconnected";
  } else if (s === "connected") state = "connected";
  else if (s === "connecting") state = "connecting";
  else if (s === "hibernated") state = "hibernated";
  else if (s === "disconnected" || s === "closed") state = "disconnected";

  const isConnected = state === "hibernated" ? false : statusObj?.connected ?? raw.connected ?? state === "connected";

  return {
    connected: isConnected,
    state,
    qrcode: raw.qrcode,
    paircode: raw.paircode,
    owner: raw.owner,
  };
}

// ---------------------------------------------------------------------------
// UazapiProvider config
// ---------------------------------------------------------------------------

export interface UazapiProviderConfig {
  baseUrl: string;
  token: string;
  adminToken?: string;
  instanceId: string;
  organizationId: string;
  supabaseAdmin: SupabaseClient;
}

// ---------------------------------------------------------------------------
// UazapiProvider
// ---------------------------------------------------------------------------

export class UazapiProvider implements WhatsAppProvider {
  readonly provider = "uazapi" as const;

  private readonly client: UazapiClient;
  private readonly baseUrl: string;
  private readonly instanceId: string;
  private readonly organizationId: string;
  private readonly supabaseAdmin: SupabaseClient;

  constructor(config: UazapiProviderConfig) {
    this.client = new UazapiClient({
      baseUrl: config.baseUrl,
      token: config.token,
      adminToken: config.adminToken,
    });
    this.baseUrl = config.baseUrl;
    this.instanceId = config.instanceId;
    this.organizationId = config.organizationId;
    this.supabaseAdmin = config.supabaseAdmin;
  }

  // =========================================================================
  // Instance lifecycle
  // =========================================================================

  async createInstance(input: CreateInstanceInput): Promise<CreateInstanceResult> {
    assertLegacyWebhookWriteAllowed(input.instance_id);
    // Webhook auth: Uazapi has no HMAC / customHeaders. Secret is embedded
    // as a path segment; edge function validates with timingSafeCompare.
    if (!input.webhook_secret) {
      throw new Error("UazapiProvider.createInstance: webhook_secret required");
    }
    const webhookUrl = `${input.webhook_url.replace(/\/$/, "")}/${input.webhook_secret}`;

    let resp: Awaited<ReturnType<UazapiClient["initInstance"]>>;
    try {
      resp = await this.client.initInstance({
        name: input.instance_name,
        adminField01: input.organization_id,
        adminField02: input.instance_id,
      });
    } catch (error) {
      // An open circuit breaker refuses BEFORE any request leaves: Uazapi never
      // heard of this instance, so the failure is certain and the placeholder
      // must be discarded. Every other failure here may have reached Uazapi.
      if ((error as { provider_code?: unknown } | null)?.provider_code === "circuit_breaker_open") {
        throw new Error("Uazapi indisponível no momento (circuit breaker aberto); nenhuma instância foi criada.");
      }
      throw new InstanceProvisioningUncertainError(error);
    }

    try {

      // Extract from nested response: instance.id, instance.token, top-level status object
      const instanceId = resp.instance?.id ?? (resp as any).id;
      const instanceToken = resp.instance?.token ?? resp.token;
      if (typeof instanceId !== "string" || !instanceId || typeof instanceToken !== "string" || !instanceToken) {
        throw new Error("Uazapi creation response is missing instance identity or token");
      }

      // Persist token via RPC — service_role only
      const { error: rpcError } = await this.supabaseAdmin.rpc(
        "set_uazapi_credentials",
        {
          p_instance_id: input.instance_id,
          p_organization_id: input.organization_id,
          p_uazapi_instance_id: instanceId,
          p_uazapi_token: instanceToken,
        }
      );

      if (rpcError) {
        throw new Error(
          `Failed to persist uazapi credentials via RPC: ${rpcError.message}`
        );
      }

      // Creation only accepts name/admin metadata. Configure the webhook explicitly
      // using the newly obtained instance token.
      const instanceClient = new UazapiClient({
        baseUrl: this.baseUrl,
        token: instanceToken,
      });
      await configureUazapiWebhook(instanceClient, this.supabaseAdmin, input.instance_id, input.organization_id, webhookUrl);

      return {
        provider_instance_id: instanceId,
        provider_token: instanceToken,
        status: normaliseStatus({
          status: resp.status ?? resp.instance?.status,
          qrcode: resp.instance?.qrcode ?? (resp as any).qrcode,
          paircode: resp.instance?.paircode ?? (resp as any).paircode,
          owner: extractOwnerNumber(resp),
        }),
      };
    } catch (error) {
      throw new InstanceProvisioningUncertainError(error);
    }
  }

  async getStatus(): Promise<InstanceStatus> {
    const raw: any = await this.client.getInstanceStatus();
    const inst = raw.instance ?? raw;
    return normaliseStatus({
      status: inst.status,
      connected: inst.connected ?? raw.status?.connected ?? raw.connected,
      qrcode: inst.qrcode,
      paircode: inst.paircode,
      owner: extractOwnerNumber(raw),
    });
  }

  /**
   * Resolve the regional proxy for this instance, or null to send nothing.
   *
   * Never throws and never blocks the connection: every failure path — no phone,
   * non-Brazilian number, catalog unavailable, UF absent from the catalog —
   * degrades to today's behaviour. See _shared/whatsapp-proxy-region.ts for why
   * the granularity is state and not city.
   */
  private async resolveProxyRegion(
    phone?: string
  ): Promise<ManagedRegion | null> {
    try {
      let effectivePhone = phone ?? null;

      // QR flow sends no phone. The instance's own stored number is the same
      // number being paired, so it is the honest source for the region.
      if (!effectivePhone) {
        const { data } = await this.supabaseAdmin
          .from("whatsapp_instances")
          .select("phone_number")
          .eq("id", this.instanceId)
          .maybeSingle();
        effectivePhone = (data?.phone_number as string | null) ?? null;
      }

      const uf = ufFromPhone(effectivePhone);
      if (!uf) return null;

      const catalog = await this.client.listProxyCities("br", uf);
      return resolveManagedRegion({
        phone: effectivePhone,
        catalog: catalog?.cities ?? null,
      });
    } catch (e) {
      console.warn(
        `[uazapi] proxy region skipped for instance=${this.instanceId}: ${(e as Error).message}`
      );
      return null;
    }
  }

  async connectQR(
    phone?: string
  ): Promise<{ qrcode?: string; paircode?: string }> {
    const region = await this.resolveProxyRegion(phone);
    if (region) {
      console.log(
        `[uazapi] connect with managed proxy region ${region.proxy_managed_state}/${region.proxy_managed_city}`
      );
    }
    const raw: any = await this.client.connectInstance(phone, region ?? undefined, deriveDeviceName(this.organizationId));
    return {
      qrcode: raw.instance?.qrcode || raw.qrcode,
      paircode: raw.instance?.paircode || raw.paircode,
    };
  }

  async deleteInstance(): Promise<void> {
    await this.client.deleteInstance();
  }

  async logoutInstance(): Promise<void> {
    await this.client.logoutInstance();
  }

  // =========================================================================
  // Messaging
  // =========================================================================

  async sendText(opts: SendTextOptions): Promise<SendResult> {
    const resp = await this.client.sendText({
      number: opts.number,
      text: opts.text,
      delay: opts.delay,
      replyid: opts.replyid,
      readchat: opts.readchat,
      ...(opts.forward ? { forward: true } : {}),
      ...(opts.mentions?.length ? { mentions: opts.mentions.join(",") } : {}),
      track_source: opts.trackSource,
      track_id: opts.trackId,
    });
    return normalizeUazapiMessageResult(resp);
  }

  async sendLocation(opts: { number: string; latitude: number; longitude: number; name?: string; address?: string }): Promise<SendResult> {
    return normalizeUazapiMessageResult(await this.client.sendLocation(opts));
  }

  async sendContact(opts: { number: string; contacts: Array<{ nome: string; telefones: Array<{ numero: string; waId?: string }>; emails?: string[] }> }): Promise<SendResult> {
    if (opts.contacts.length !== 1 || (opts.contacts[0].emails?.length ?? 0) > 1) throw new Error("Uazapi accepts one contact and one email per message");
    const contact = opts.contacts[0];
    return normalizeUazapiMessageResult(await this.client.sendContact({ number: opts.number, fullName: contact.nome,
      phoneNumber: contact.telefones.map(p => p.numero).join(","), email: contact.emails?.[0] }));
  }

  async blockUser(number: string): Promise<void> { await this.client.blockContact(number, true); }
  async unblockUser(number: string): Promise<void> { await this.client.blockContact(number, false); }
  async listBlocked(): Promise<unknown> { return this.client.listBlocked(); }
  async requestHistory(opts: { number: string; mode?: "history" | "exact"; messageid?: string; count?: number }): Promise<{ success: boolean; mode?: string }> {
    return this.client.requestHistory(opts);
  }

  async sendMedia(opts: SendMediaOptions): Promise<SendResult> {
    const resp = await this.client.sendMedia({
      number: opts.number,
      replyid: opts.replyid,
      type: opts.type as any,
      file: opts.file,
      filename: opts.filename,
      caption: opts.caption,
      delay: opts.delay,
      ...(opts.forward ? { forward: true } : {}),
      ...(opts.mentions?.length ? { mentions: opts.mentions.join(",") } : {}),
      track_source: opts.trackSource,
      track_id: opts.trackId,
    });
    return normalizeUazapiMessageResult(resp);
  }

  /**
   * Pre-flight WhatsApp existence check (Uazapi /chat/check). Normalises the
   * verdict so only an explicit `isInWhatsapp:false` (with no per-item error)
   * is reported as not-on-WhatsApp; anything ambiguous is reported reachable so
   * callers never gate a send on uncertain data.
   */
  async checkNumbers(
    numbers: string[],
  ): Promise<Array<{ number: string; isInWhatsapp: boolean }>> {
    const res = await this.client.checkNumbers(numbers);
    return res.map((r) => ({
      number: r.query,
      isInWhatsapp: r.error ? true : r.isInWhatsapp !== false,
    }));
  }

  // =========================================================================
  // Sender (mass send) — delegates to UazapiClient /sender/* (Uazapi-only)
  // =========================================================================

  async senderAdvanced(
    input: UazapiSenderAdvancedInput
  ): Promise<UazapiSenderCreateResponse> {
    return this.client.senderAdvanced(input);
  }

  async senderGet(folderId: string): Promise<UazapiSenderResponse> {
    return this.client.senderGet(folderId);
  }

  /** Per-message folder statuses (spike #943 / ADR-0016) — raw rows, fully paginated. */
  async senderListMessages(
    folderId: string,
    opts?: { messageStatus?: "Scheduled" | "Sent" | "Failed" }
  ): Promise<UazapiSenderMessage[]> {
    return this.client.senderListMessages(folderId, opts);
  }

  async senderPause(folderId: string): Promise<void> {
    await this.client.senderPause(folderId);
  }

  async senderResume(folderId: string): Promise<void> {
    await this.client.senderResume(folderId);
  }

  async senderStop(folderId: string): Promise<void> {
    await this.client.senderStop(folderId);
  }

  async setPresence(
    number: string,
    state: "composing" | "available"
  ): Promise<void> {
    // Uazapi /message/presence speaks whatsmeow *chat* presence: "composing"
    // (typing) and "paused" (stopped). "available"/"unavailable" are GLOBAL
    // presence values and get rejected here with 400 "Invalid presence value"
    // (confirmed in prod 2026-07-21 via setPresence_probe), so the stop/idle
    // state must map to "paused", not "available".
    const presence =
      state === "composing" ? "composing" : "paused";
    // Without a delay, the provider renews presence for up to five minutes.
    // Ten seconds bounds stale typing after a crashed/disconnected browser.
    await this.client.setPresence({ number, presence, delay: 10_000 });
  }

  async downloadMedia(
    messageId: string
  ): Promise<{ base64: string; mimetype: string }> {
    const resp = await this.client.downloadMedia(messageId);
    return { base64: resp.base64, mimetype: resp.mimetype };
  }

  // =========================================================================
  // Uazapi-only methods (fully implemented)
  // =========================================================================

  async sendMenu(opts: SendMenuOptions): Promise<SendMenuResult> {
    // `cta` é da Meta — um botão que abre link, sem resposta de volta. A Uazapi
    // não o tem, e mapeá-lo para `button` entregaria ao cliente um botão que
    // devolve texto no lugar de um que abre o navegador.
    if (opts.type === "cta") {
      throw new Error("uazapi does not support sendMenu(cta)");
    }

    const resp = await this.client.sendMenu({
      number: opts.number,
      type: opts.type,
      text: opts.text,
      choices: opts.choices,
      footer: opts.footer,
      selectableCount: opts.selectableCount,
      listButton: opts.listButtonLabel,
      imageButton: opts.imageButton,
      delay: opts.delay,
      track_source: opts.trackSource,
      track_id: opts.trackId,
    });
    const normalized = normalizeUazapiMessageResult(resp);
    const timestamp = resp.messageTimestamp ?? resp.timestamp!;
    return { ...normalized, whatsapp_message_id: resp.messageid,
      accepted_at: new Date(timestamp >= 1e12 ? timestamp : timestamp * 1000).toISOString() };
  }

  async findRecentMessages(opts: { number: string; limit: number }): Promise<unknown[]> {
    const chatid = opts.number.includes("@") ? opts.number : `${opts.number}@s.whatsapp.net`;
    const raw = await this.client.findRecentMessages({ chatid, limit: opts.limit });
    const page = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
    const rows = Array.isArray(raw) ? raw : page?.messages ?? page?.data;
    return Array.isArray(rows) ? rows : [];
  }

  async findTrackedMenu(opts: TrackedMenuQuery): Promise<TrackedMenuResult> {
    const chatid = `${opts.number}@s.whatsapp.net`;
    const raw = await this.client.findTrackedMessages({ chatid, track_id: opts.trackId, track_source: opts.trackSource });
    const page = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
    const rows = Array.isArray(raw) ? raw : page?.messages;
    if (!Array.isArray(rows) || page?.hasMore === true || rows.length > 1) return { state: "uncertain" };
    if (!rows.length) return { state: "not_found" };
    const message = rows[0];
    if (!message || typeof message !== "object" || message.track_id !== opts.trackId
      || message.track_source !== opts.trackSource || message.chatid !== chatid || message.fromMe !== true
      || typeof message.messageid !== "string" || !message.messageid.trim()
      || typeof message.messageTimestamp !== "number" || !Number.isFinite(message.messageTimestamp)
      || message.messageTimestamp <= 0) return { state: "uncertain" };
    const milliseconds = message.messageTimestamp >= 1e12 ? message.messageTimestamp : message.messageTimestamp * 1000;
    const acceptedAt = new Date(milliseconds);
    if (!Number.isFinite(acceptedAt.getTime())) return { state: "uncertain" };
    const state = String(message.status).toLowerCase();
    if (!["pending", "queued", "sent", "delivered", "read", "played", "server_ack", "delivery_ack", "read_ack", "failed", "error", "canceled", "cancelled"].includes(state)) return { state: "uncertain" };
    return { state: ["failed", "error", "canceled", "cancelled"].includes(state) ? "failed" : "accepted",
      whatsappMessageId: message.messageid, acceptedAt: acceptedAt.toISOString() };
  }

  async sendPixButton(opts: SendPixButtonOptions): Promise<SendResult> {
    const resp = await this.client.sendPixButton({
      number: opts.number,
      pixkey: opts.pixkey,
      pixkeyType: opts.pixkeyType as any,
      merchantName: opts.merchantName,
      amount: opts.amount,
      text: opts.text,
      delay: opts.delay,
      track_source: opts.trackSource,
      track_id: opts.trackId,
    });
    return normalizeUazapiMessageResult(resp);
  }

  async react(
    messageId: string,
    number: string,
    emoji: string
  ): Promise<void> {
    await this.client.react(messageId, number, emoji);
  }

  async edit(
    messageId: string,
    number: string,
    newText: string
  ): Promise<void> {
    await this.client.edit(messageId, number, newText);
  }

  async pin(messageId: string, number: string): Promise<void> {
    await this.client.pin(messageId, number);
  }

  async deleteForAll(messageId: string, number: string): Promise<void> {
    await this.client.deleteForAll(messageId, number);
  }

  async markRead(messageIds: string | string[]): Promise<void> {
    await this.client.markRead(messageIds);
  }

  async listChats(type: "all" | "individual" | "group" = "all"): Promise<Array<{ id: string; name?: string; isGroup?: boolean; lastMessageTimestamp?: number }>> {
    return this.client.listChats(type);
  }

  async getGroupParticipants(groupjid: string): Promise<GroupParticipant[]> {
    return normalizeGroupParticipants(await this.client.groupInfo(groupjid));
  }

  async historySync(opts: {
    chat_jid?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{ messages: unknown[]; nextCursor?: string }> {
    const number = opts.chat_jid ?? "";
    return this.client.historySync({ number, limit: opts.limit, cursor: opts.cursor });
  }

  async getMessageLimits(): Promise<{
    current: number | null;
    limit: number | null;
    reachout_timelock?: number;
    can_send_new_messages?: boolean | null;
  }> {
    return this.client.getMessageLimits();
  }

  async reconfigureWebhook(webhookUrl: string): Promise<void> {
    assertLegacyWebhookWriteAllowed(this.instanceId);
    await configureUazapiWebhook(this.client, this.supabaseAdmin, this.instanceId, this.organizationId, webhookUrl);
  }

  /**
   * Reads back the webhook config Uazapi has stored for this instance and
   * normalises it to { url, enabled }. Tolerates the V2 shape variations we've
   * seen (flat, nested under `webhook`/`value`/`data`, or an array). Returns
   * nulls when a field is absent so callers can treat "unknown" distinctly from
   * "disabled". Used to verify that reconfigureWebhook actually persisted.
   */
  async readWebhook() {
    return normalizeWebhook(await this.client.getWebhook());
  }
}
