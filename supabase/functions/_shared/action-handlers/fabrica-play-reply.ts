import type { ActionInput, ActionResult } from "./types.ts";
import { getPinnedWhatsAppInstance, persistOutboundMessage } from "./whatsapp-helpers.ts";
import { normalizeBrazilianPhone, sendTextViaInstance } from "../whatsapp-dispatch.ts";

export const FABRICA_PLAY_INBOUND_KEY = "fabrica_play_whatsapp_inbound";

/** Reply to a service-admitted inbound message on its original WhatsApp box. */
export async function sendFabricaPlayReply(input: ActionInput): Promise<ActionResult> {
  const { supabase, organizationId, params } = input;
  const executionId = params._executionId;
  const nodeId = params._nodeId;
  if (typeof executionId !== "string" || typeof nodeId !== "string") {
    return { success: false, error: "Inbound execution is missing its action", retryable: false };
  }

  const binding = {
    p_execution_id: executionId,
    p_organization_id: organizationId,
    p_node_id: nodeId,
  };
  const { data, error } = await supabase.rpc("resolve_fabrica_play_whatsapp_reply", binding);
  if (error) return { success: false, error: "Could not resolve the stored inbound reply" };
  const reply = data?.[0];
  if (!reply || typeof reply.message_text !== "string" || !reply.message_text.trim() ||
      typeof reply.instance_id !== "string" || params.whatsappInstanceId !== reply.instance_id) {
    return { success: false, error: "Inbound reply is expired or its box no longer matches", retryable: false };
  }
  const phone = normalizeBrazilianPhone(reply.phone_number);
  if (!phone) return { success: false, error: "Inbound message has no valid phone", retryable: false };

  const wa = await getPinnedWhatsAppInstance(supabase, organizationId, reply.instance_id, ["uazapi"]);
  if (!wa.ok) return wa.failure;

  const claim = await supabase.rpc("resolve_fabrica_play_whatsapp_reply", { ...binding, p_claim: true });
  if (claim.error) return { success: false, error: "Could not claim the stored inbound reply" };
  const dispatch = claim.data?.[0];
  if (!dispatch) {
    const { data: previous, error: lookupError } = await supabase.from("whatsapp_messages")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("instance_id", wa.instanceId)
      .eq("phone_number", phone)
      .eq("direction", "outgoing")
      .eq("sent_source", "workflow")
      .eq("content", reply.message_text)
      .gte("created_at", reply.admitted_at)
      .in("status", ["sent", "delivered", "read"])
      .limit(1);
    return !lookupError && previous?.length
      ? { success: true, message: "WhatsApp reply already sent" }
      : { success: false, error: "Previous reply attempt has no confirmation", retryable: false };
  }

  const sent = await sendTextViaInstance(supabase, wa.instance, phone, dispatch.message_text, {
    trackSource: "workflow-action", trackId: executionId,
    idempotencyKey: `fabrica-play-reply:${executionId}`,
  });
  if (!sent.success) {
    // The provider may have accepted a request even when its response is lost.
    return { success: false, error: sent.error ?? "WhatsApp reply was not confirmed", retryable: false };
  }
  await persistOutboundMessage(supabase, {
    organizationId, instanceId: wa.instanceId, provider: wa.instance.provider,
    providerMessageId: sent.messageId, providerStatus: sent.status,
    phone, messageType: "conversation", content: dispatch.message_text, leadId: dispatch.lead_id,
  });
  return {
    success: true, message: "WhatsApp reply sent",
    data: { message_id: sent.messageId, provider_status: sent.status ?? "accepted" },
  };
}
