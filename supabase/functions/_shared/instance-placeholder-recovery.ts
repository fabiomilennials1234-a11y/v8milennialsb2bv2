/**
 * Recovery of an abandoned `whatsapp_instances` placeholder.
 *
 * `createInstance` inserts the row BEFORE calling the provider, to have a stable
 * UUID to stamp on the remote instance (`adminField02`). When the provider call
 * fails in a way that may have happened after the remote side created the
 * instance, `provisionWhatsAppInstance` keeps the row on purpose
 * (`InstanceProvisioningUncertainError`): deleting it could strand a live remote
 * instance with no way back to it.
 *
 * Nothing ever resolved that uncertainty. The row stayed forever as
 * `status='connecting'` with no credentials, and because `(organization_id,
 * instance_name)` is unique it blocked the customer from creating the instance
 * again under the same name, while "Reconectar" on it failed with "No uazapi
 * credentials found" (SORVFOODS, 2026-11-30).
 *
 * This module resolves it at the only moment it matters — when the customer
 * asks for that name again — and only when every piece of evidence agrees the
 * row is an empty shell:
 *   - no provider credentials were ever persisted for it;
 *   - it never connected (still `connecting`, no phone number);
 *   - it is older than a grace window, so we never race a create still in flight
 *     (or a provider that finishes creating after our request timed out);
 *   - the provider's full instance list is readable and carries no instance
 *     stamped with this row's id (nor one with this org + name).
 * Any doubt keeps the row. A wrongly kept row costs the customer a retry; a
 * wrongly deleted one orphans a live instance.
 */

import type { ProviderInstance } from "./whatsapp-instance-reconcile.ts";

/** Long enough that no create (provider call capped well under this) is still in flight. */
export const PLACEHOLDER_GRACE_MS = 2 * 60_000;

export interface PlaceholderRow {
  id: string;
  organization_id: string;
  instance_name: string;
  provider: string;
  status: string | null;
  phone_number: string | null;
  created_at: string;
}

export type PlaceholderVerdict =
  /** Real instance (has credentials or ever connected): the name is genuinely taken. */
  | { kind: "in_use" }
  /** Placeholder, but too young to judge — a create may still be running. */
  | { kind: "too_recent"; retryAfterMs: number }
  /** The provider has an instance stamped as this row: provisioning did happen. */
  | { kind: "provisioned_remotely" }
  /** Provider list unreadable: absence cannot be proven. */
  | { kind: "inconclusive" }
  /** Every check agrees: an empty shell, safe to delete. */
  | { kind: "release" };

export function judgePlaceholder(input: {
  row: PlaceholderRow;
  hasCredentials: boolean;
  /** `null` when the provider list could not be read. */
  providerInstances: ProviderInstance[] | null;
  now: number;
}): PlaceholderVerdict {
  const { row, hasCredentials, providerInstances, now } = input;

  if (
    row.provider !== "uazapi" ||
    hasCredentials ||
    row.status !== "connecting" ||
    (row.phone_number ?? "").trim() !== ""
  ) {
    return { kind: "in_use" };
  }

  const createdAt = Date.parse(row.created_at);
  // An unparseable timestamp is not evidence of age.
  if (!Number.isFinite(createdAt)) return { kind: "too_recent", retryAfterMs: PLACEHOLDER_GRACE_MS };
  const age = now - createdAt;
  if (age < PLACEHOLDER_GRACE_MS) {
    return { kind: "too_recent", retryAfterMs: PLACEHOLDER_GRACE_MS - age };
  }

  if (providerInstances == null) return { kind: "inconclusive" };

  const rowId = row.id.toLowerCase();
  const remote = providerInstances.some((p) => {
    if ((p.adminField02 ?? "").trim().toLowerCase() === rowId) return true;
    // Belt and braces: same org + same name with a missing/dirty stamp is still
    // too close to call.
    return (
      (p.adminField01 ?? "").trim().toLowerCase() === row.organization_id.toLowerCase() &&
      (p.name ?? "") === row.instance_name
    );
  });
  if (remote) return { kind: "provisioned_remotely" };

  return { kind: "release" };
}

export interface PlaceholderRecoveryIO {
  hasCredentials(instanceId: string): Promise<boolean>;
  /** Normalised provider list, or `null` when it could not be read. */
  listProviderInstances(): Promise<ProviderInstance[] | null>;
  /**
   * Delete the row only if it is still an untouched placeholder. Returns whether
   * a row was actually deleted.
   */
  deletePlaceholder(row: PlaceholderRow): Promise<boolean>;
}

/**
 * Judge the row holding the requested name and, when it is an empty shell,
 * delete it. Credentials are re-read right before the delete so a create that
 * finished between the two reads is never discarded.
 */
export async function recoverPlaceholder(
  row: PlaceholderRow,
  io: PlaceholderRecoveryIO,
  now: number = Date.now(),
): Promise<PlaceholderVerdict> {
  const hasCredentials = await io.hasCredentials(row.id);
  const early = judgePlaceholder({ row, hasCredentials, providerInstances: [], now });
  // Skip the provider round-trip when the row is disqualified on local evidence.
  if (early.kind !== "release") return early;

  let providerInstances: ProviderInstance[] | null;
  try {
    providerInstances = await io.listProviderInstances();
  } catch {
    providerInstances = null;
  }

  const verdict = judgePlaceholder({ row, hasCredentials, providerInstances, now });
  if (verdict.kind !== "release") return verdict;

  if (await io.hasCredentials(row.id)) return { kind: "in_use" };
  const deleted = await io.deletePlaceholder(row);
  return deleted ? verdict : { kind: "in_use" };
}

/** What the customer reads when the name stays blocked. */
export function placeholderVerdictMessage(verdict: PlaceholderVerdict): string {
  switch (verdict.kind) {
    case "in_use":
      return "Já existe uma instância com esse nome. Use outro nome ou exclua a instância existente.";
    case "too_recent": {
      const minutes = Math.max(1, Math.ceil(verdict.retryAfterMs / 60_000));
      return `A criação anterior com esse nome ainda está sendo confirmada. Tente de novo em ${minutes} min.`;
    }
    case "provisioned_remotely":
      return "Uma criação anterior com esse nome ficou pela metade. Exclua a instância com esse nome e crie de novo.";
    case "inconclusive":
      return "Não foi possível confirmar com o provedor se esse nome está livre. Tente de novo em instantes.";
    case "release":
      return "";
  }
}
