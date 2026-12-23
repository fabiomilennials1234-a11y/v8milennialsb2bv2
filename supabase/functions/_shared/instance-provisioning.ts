import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { CreateInstanceInput, WhatsAppProvider } from "./whatsapp-client.ts";

/**
 * The provider client throws plain `{ status, message, provider_code }` objects,
 * not Errors — reading only `Error.message` turned every one of them into the
 * same opaque sentence and lost the reason (SORVFOODS, 2026-11-30). Never echo
 * `raw`: it is the provider's response body.
 */
function describeCause(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  const c = cause as { status?: unknown; message?: unknown; provider_code?: unknown } | null;
  const parts = [
    typeof c?.status === "number" ? `HTTP ${c.status}` : null,
    typeof c?.provider_code === "string" ? c.provider_code : null,
    typeof c?.message === "string" ? c.message.slice(0, 300) : null,
  ].filter(Boolean);
  return parts.length > 0
    ? `Remote instance provisioning is uncertain: ${parts.join(" · ")}`
    : "Remote instance provisioning is uncertain";
}

/** Remote creation may have succeeded. Keep credentials, identity and safety leases. */
export class InstanceProvisioningUncertainError extends Error {
  constructor(cause: unknown) {
    super(describeCause(cause), { cause });
    this.name = "InstanceProvisioningUncertainError";
  }
}

export async function provisionWhatsAppInstance(
  provider: Pick<WhatsAppProvider, "createInstance">,
  input: CreateInstanceInput,
  admin: SupabaseClient,
) {
  try {
    return await provider.createInstance(input);
  } catch (error) {
    if (!(error instanceof InstanceProvisioningUncertainError)) {
      // Only failures known to precede remote provisioning may discard the placeholder.
      const { error: cleanupError } = await admin.from("whatsapp_instances").delete()
        .eq("id", input.instance_id).eq("organization_id", input.organization_id);
      if (cleanupError) throw new Error("Instance placeholder cleanup failed", { cause: error });
    }
    throw error;
  }
}
