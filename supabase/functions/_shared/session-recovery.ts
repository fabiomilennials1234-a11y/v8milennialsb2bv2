import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { InstanceStatus } from "./whatsapp-client.ts";
import { logRuntime } from "./logger.ts";

/**
 * Clears a stale dead-session stamp once the provider confirms the number is
 * live and logged in again.
 *
 * `whatsapp_instances.session_dead_since` decides liveness everywhere: the
 * settings modal, the red SessionDeadBanner, dispatch and the write guard all
 * treat a stamped row as dead regardless of `status`. Before this, only the
 * `whatsapp-session-watchdog` cron (every 10 min) ever cleared it, so a
 * successful re-pair stayed "dead" for up to 10 minutes: the connect modal kept
 * polling over a spent QR, the banner stayed red and dispatch skipped the
 * number. People read that as "reconnect doesn't work" and deleted a working
 * instance to create another.
 *
 * Requires `state === "connected"`, not just `connected`: Uazapi can report the
 * websocket up while the account is not logged in yet (mid-pairing).
 *
 * The `.not(session_dead_since is null)` filter makes this a no-op write for
 * every healthy poll. Org-scoped on top of the caller's own tenant check.
 * Never throws: a failed clear must not fail the status read — the watchdog
 * still reconciles on its next tick.
 *
 * @returns true when a dead stamp was actually cleared.
 */
export async function clearDeadSessionIfLive(
  supabaseAdmin: SupabaseClient,
  args: { instanceId: string; organizationId: string; status: InstanceStatus; source: string },
): Promise<boolean> {
  if (!args.status.connected || args.status.state !== "connected") return false;
  try {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_instances")
      .update({ session_dead_since: null, session_dead_reason: null })
      .eq("id", args.instanceId)
      .eq("organization_id", args.organizationId)
      .not("session_dead_since", "is", null)
      .select("id");
    if (error) {
      console.warn(`[session-recovery] clear failed for ${args.instanceId}: ${error.message}`);
      return false;
    }
    if (!data || data.length === 0) return false;
    await logRuntime({
      organizationId: args.organizationId,
      module: "whatsapp",
      action: "session_recovered",
      status: "success",
      entityType: "whatsapp_instances",
      entityId: args.instanceId,
      payloadSnapshot: {
        instance_id: args.instanceId,
        organization_id: args.organizationId,
        source: args.source,
      },
    });
    return true;
  } catch (e) {
    console.warn(`[session-recovery] clear threw for ${args.instanceId}: ${(e as Error).message}`);
    return false;
  }
}
