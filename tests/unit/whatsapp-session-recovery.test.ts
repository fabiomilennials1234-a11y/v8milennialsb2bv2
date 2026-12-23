// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const logRuntime = vi.fn(async () => {});
vi.mock("../../supabase/functions/_shared/logger.ts", () => ({
  logRuntime,
  redactSecrets: (v: unknown) => v,
}));

const { clearDeadSessionIfLive } = await import(
  "../../supabase/functions/_shared/session-recovery.ts"
);

type Call = { method: string; args: unknown[] };

/** Chainable double that records the update query and resolves to `result`. */
function makeAdmin(result: { data: unknown; error: unknown }) {
  const calls: Call[] = [];
  const chain: Record<string, unknown> = {};
  for (const method of ["update", "eq", "not"]) {
    chain[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    };
  }
  chain.select = async (...args: unknown[]) => {
    calls.push({ method: "select", args });
    return result;
  };
  const from = vi.fn((table: string) => {
    calls.push({ method: "from", args: [table] });
    return chain;
  });
  return { client: { from } as never, calls, from };
}

const live = { connected: true, state: "connected" as const };
const base = { instanceId: "inst-1", organizationId: "org-1", source: "status_poll" };

beforeEach(() => logRuntime.mockClear());

describe("clearDeadSessionIfLive", () => {
  it("limpa session_dead_since/reason, escopado por id + org e só em linha marcada", async () => {
    const admin = makeAdmin({ data: [{ id: "inst-1" }], error: null });

    const cleared = await clearDeadSessionIfLive(admin.client, { ...base, status: live });

    expect(cleared).toBe(true);
    expect(admin.calls).toEqual([
      { method: "from", args: ["whatsapp_instances"] },
      { method: "update", args: [{ session_dead_since: null, session_dead_reason: null }] },
      { method: "eq", args: ["id", "inst-1"] },
      { method: "eq", args: ["organization_id", "org-1"] },
      { method: "not", args: ["session_dead_since", "is", null] },
      { method: "select", args: ["id"] },
    ]);
    expect(logRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ action: "session_recovered", status: "success", organizationId: "org-1" }),
    );
  });

  it("websocket de pé mas sem login (pareando) NÃO conta como vivo", async () => {
    const admin = makeAdmin({ data: [{ id: "inst-1" }], error: null });

    const cleared = await clearDeadSessionIfLive(admin.client, {
      ...base,
      status: { connected: true, state: "connecting" },
    });

    expect(cleared).toBe(false);
    expect(admin.from).not.toHaveBeenCalled();
  });

  it.each([
    { connected: false, state: "disconnected" as const },
    { connected: false, state: "hibernated" as const },
  ])("não toca no banco quando o provedor diz $state", async (status) => {
    const admin = makeAdmin({ data: [], error: null });

    expect(await clearDeadSessionIfLive(admin.client, { ...base, status })).toBe(false);
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("linha já saudável: update vira no-op e não loga recuperação", async () => {
    const admin = makeAdmin({ data: [], error: null });

    expect(await clearDeadSessionIfLive(admin.client, { ...base, status: live })).toBe(false);
    expect(logRuntime).not.toHaveBeenCalled();
  });

  it("falha do banco não derruba a leitura de status", async () => {
    const admin = makeAdmin({ data: null, error: { message: "boom" } });

    await expect(clearDeadSessionIfLive(admin.client, { ...base, status: live })).resolves.toBe(false);
    expect(logRuntime).not.toHaveBeenCalled();
  });
});
