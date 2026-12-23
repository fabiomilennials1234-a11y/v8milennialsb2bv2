import { describe, it, expect, vi } from "vitest";
import {
  judgePlaceholder,
  recoverPlaceholder,
  placeholderVerdictMessage,
  PLACEHOLDER_GRACE_MS,
  type PlaceholderRow,
  type PlaceholderRecoveryIO,
} from "../../supabase/functions/_shared/instance-placeholder-recovery.ts";
import { normaliseProviderList } from "../../supabase/functions/_shared/whatsapp-instance-reconcile.ts";
import { isHumanPortugueseMessage } from "../../src/shared/errors/to-app-error";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const ORG = "27eab7ac-6d14-4b62-9e7b-c3bcdfbb396f";
const ROW_ID = "363d3837-79ea-4bf0-899c-53cdd2699e1c";

function row(over: Partial<PlaceholderRow> = {}): PlaceholderRow {
  return {
    id: ROW_ID,
    organization_id: ORG,
    instance_name: "Stefania",
    provider: "uazapi",
    status: "connecting",
    phone_number: null,
    created_at: new Date(NOW - 40 * 60_000).toISOString(),
    ...over,
  };
}

function judge(over: Partial<Parameters<typeof judgePlaceholder>[0]> = {}) {
  return judgePlaceholder({ row: row(), hasCredentials: false, providerInstances: [], now: NOW, ...over });
}

describe("judgePlaceholder", () => {
  it("releases the SORVFOODS shape: no credentials, never connected, old, absent from provider", () => {
    expect(judge({ providerInstances: [{ id: "rOther", adminField02: "11111111-1111-1111-1111-111111111111" }] }))
      .toEqual({ kind: "release" });
  });

  it("keeps a row with credentials — the name is genuinely in use", () => {
    expect(judge({ hasCredentials: true })).toEqual({ kind: "in_use" });
  });

  it.each([
    ["connected", null],
    ["disconnected", null],
    ["connecting", "5519999990000"],
  ])("keeps a row that is not an untouched placeholder (status=%s phone=%s)", (status, phone) => {
    expect(judge({ row: row({ status, phone_number: phone }) })).toEqual({ kind: "in_use" });
  });

  it("keeps non-uazapi rows", () => {
    expect(judge({ row: row({ provider: "evolution" }) })).toEqual({ kind: "in_use" });
  });

  it("refuses inside the grace window and says how long to wait", () => {
    const v = judge({ row: row({ created_at: new Date(NOW - 30_000).toISOString() }) });
    expect(v).toEqual({ kind: "too_recent", retryAfterMs: PLACEHOLDER_GRACE_MS - 30_000 });
  });

  it("treats an unparseable created_at as too recent, never as old", () => {
    expect(judge({ row: row({ created_at: "garbage" }) }).kind).toBe("too_recent");
  });

  it("is inconclusive when the provider list could not be read", () => {
    expect(judge({ providerInstances: null })).toEqual({ kind: "inconclusive" });
  });

  it("keeps the row when the provider carries an instance stamped with its id (case-insensitive)", () => {
    expect(judge({ providerInstances: [{ id: "rX", adminField02: ROW_ID.toUpperCase() }] }))
      .toEqual({ kind: "provisioned_remotely" });
  });

  it("keeps the row when the provider has same org + same name even without the stamp", () => {
    expect(judge({ providerInstances: [{ id: "rX", adminField01: ORG, name: "Stefania" }] }))
      .toEqual({ kind: "provisioned_remotely" });
  });

  it("does not confuse another org's instance with the same name", () => {
    expect(judge({ providerInstances: [{ id: "rX", adminField01: "other-org", name: "Stefania" }] }))
      .toEqual({ kind: "release" });
  });
});

function io(over: Partial<PlaceholderRecoveryIO> = {}): PlaceholderRecoveryIO {
  return {
    hasCredentials: vi.fn(async () => false),
    listProviderInstances: vi.fn(async () => []),
    deletePlaceholder: vi.fn(async () => true),
    ...over,
  };
}

describe("recoverPlaceholder", () => {
  it("deletes an empty shell and reports release", async () => {
    const deps = io();
    await expect(recoverPlaceholder(row(), deps, NOW)).resolves.toEqual({ kind: "release" });
    expect(deps.deletePlaceholder).toHaveBeenCalledOnce();
  });

  it("never asks the provider nor deletes when local evidence already disqualifies", async () => {
    const deps = io({ hasCredentials: vi.fn(async () => true) });
    await expect(recoverPlaceholder(row(), deps, NOW)).resolves.toEqual({ kind: "in_use" });
    expect(deps.listProviderInstances).not.toHaveBeenCalled();
    expect(deps.deletePlaceholder).not.toHaveBeenCalled();
  });

  it("does not delete inside the grace window", async () => {
    const deps = io();
    const v = await recoverPlaceholder(row({ created_at: new Date(NOW - 1_000).toISOString() }), deps, NOW);
    expect(v.kind).toBe("too_recent");
    expect(deps.listProviderInstances).not.toHaveBeenCalled();
    expect(deps.deletePlaceholder).not.toHaveBeenCalled();
  });

  it("turns a provider-list failure into inconclusive, not a delete", async () => {
    const deps = io({ listProviderInstances: vi.fn(async () => { throw new Error("HTTP 502"); }) });
    await expect(recoverPlaceholder(row(), deps, NOW)).resolves.toEqual({ kind: "inconclusive" });
    expect(deps.deletePlaceholder).not.toHaveBeenCalled();
  });

  it("does not delete when the provider has the stamped instance", async () => {
    const deps = io({ listProviderInstances: vi.fn(async () => [{ id: "rX", adminField02: ROW_ID }]) });
    await expect(recoverPlaceholder(row(), deps, NOW)).resolves.toEqual({ kind: "provisioned_remotely" });
    expect(deps.deletePlaceholder).not.toHaveBeenCalled();
  });

  it("re-reads credentials right before deleting: a create that just finished wins", async () => {
    const hasCredentials = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const deps = io({ hasCredentials });
    await expect(recoverPlaceholder(row(), deps, NOW)).resolves.toEqual({ kind: "in_use" });
    expect(deps.deletePlaceholder).not.toHaveBeenCalled();
  });

  it("reports in_use when the guarded delete matched nothing (row changed meanwhile)", async () => {
    const deps = io({ deletePlaceholder: vi.fn(async () => false) });
    await expect(recoverPlaceholder(row(), deps, NOW)).resolves.toEqual({ kind: "in_use" });
  });
});

describe("placeholderVerdictMessage", () => {
  it.each([
    { kind: "in_use" as const },
    { kind: "too_recent" as const, retryAfterMs: 61_000 },
    { kind: "provisioned_remotely" as const },
    { kind: "inconclusive" as const },
  ])("writes a customer-facing Portuguese sentence for %o", (verdict) => {
    // The front only shows edge-function text that passes this filter.
    expect(isHumanPortugueseMessage(placeholderVerdictMessage(verdict))).toBe(true);
  });

  it("rounds the wait up to whole minutes", () => {
    expect(placeholderVerdictMessage({ kind: "too_recent", retryAfterMs: 61_000 })).toContain("2 min");
  });
});

describe("normaliseProviderList", () => {
  it("accepts a bare array and wrapped shapes", () => {
    const item = { id: "r1", adminField02: ROW_ID };
    expect(normaliseProviderList([item])?.[0].adminField02).toBe(ROW_ID);
    expect(normaliseProviderList({ instances: [item] })).toHaveLength(1);
    expect(normaliseProviderList({ data: [item] })).toHaveLength(1);
  });

  it("returns null for an unrecognised shape so nothing is judged", () => {
    expect(normaliseProviderList({ ok: true })).toBeNull();
  });
});
