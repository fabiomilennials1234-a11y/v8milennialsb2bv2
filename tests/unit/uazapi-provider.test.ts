/**
 * Unit tests for UazapiProvider
 *
 * Tests direct UazapiProvider behaviour — option translation, RPC calls,
 * status normalisation, and Uazapi-only methods routing to UazapiClient.
 *
 * UazapiClient.request is mocked via global fetch mock.
 * supabaseAdmin.rpc is mocked with vi.fn().
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { UazapiClient } from "../../supabase/functions/_shared/uazapi-client.ts";

// ---------------------------------------------------------------------------
// Polyfill Deno for Node/Vitest
// ---------------------------------------------------------------------------

if (typeof globalThis.Deno === "undefined") {
  (globalThis as Record<string, unknown>).Deno = {
    env: { get: () => undefined },
    serve: () => {},
  };
}

import { UazapiProvider } from "../../supabase/functions/_shared/whatsapp-providers/uazapi-provider.ts";
import type {
  CreateInstanceInput,
} from "../../supabase/functions/_shared/whatsapp-client.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRpc(returnValue: unknown = { data: null, error: null }) {
  return vi.fn().mockResolvedValue(returnValue);
}

function makeAdminMock(rpcOverride?: ReturnType<typeof vi.fn>) {
  return {
    rpc: rpcOverride ?? makeRpc(),
  } as unknown as SupabaseClient;
}

function makeProvider(opts?: { rpc?: ReturnType<typeof vi.fn> }): UazapiProvider {
  return new UazapiProvider({
    baseUrl: "https://uazapi.test",
    token: "tok-instance-abc",
    adminToken: "admin-token-xyz",
    instanceId: "inst-uuid-123",
    organizationId: "org-uuid-456",
    supabaseAdmin: makeAdminMock(opts?.rpc),
  });
}

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  UazapiClient._resetCircuitState();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  UazapiClient._resetCircuitState();
});

async function withTimers<T>(promise: Promise<T>): Promise<T> {
  const [result] = await Promise.allSettled([promise, vi.runAllTimersAsync()]);
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

// ---------------------------------------------------------------------------
// sendText — camelCase → snake_case translation
// ---------------------------------------------------------------------------

describe("UazapiProvider.sendMenu — Pergunta com botões", () => {
  it("não reenvia pergunta após HTTP 500 de resultado incerto", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonRes(500, { message: "ambiguous send" }));
    await expect(withTimers(makeProvider().sendMenu({
      number: "5511999999999", type: "button", text: "Escolha",
      choices: ["A|question-1:a"],
    }))).rejects.toMatchObject({ status: 500 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("não reenvia pergunta quando envio expira sem resposta HTTP", async () => {
    vi.mocked(fetch).mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    await expect(withTimers(makeProvider().sendMenu({
      number: "5511999999999", type: "button", text: "Escolha",
      choices: ["A|question-1:a"],
    }))).rejects.toMatchObject({ status: 504, provider_code: "timeout" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("envia imagem fixa preservando opções, rodapé e rastreamento", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonRes(200, {
      id: "internal-question-1", status: "Pending", messageTimestamp: 1700000000123,
    }));
    await makeProvider().sendMenu({
      number: "5511999999999", type: "button", text: "Escolha",
      choices: ["A|question-1:a"], footer: "Selecione",
      imageButton: "https://assets.example.test/catalog.jpg",
      trackSource: "workflow", trackId: "question-1",
    });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual({
      number: "5511999999999", type: "button", text: "Escolha",
      choices: ["A|question-1:a"], footerText: "Selecione",
      imageButton: "https://assets.example.test/catalog.jpg",
      track_source: "workflow", track_id: "question-1",
    });
  });

  it("preserva ID original do WhatsApp separado do ID interno", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonRes(200, {
      id: "internal-question-1", messageid: "whatsapp-question-1",
      status: "Pending", messageTimestamp: 1700000000123,
    }));
    const result = await makeProvider().sendMenu({
      number: "5511999999999", type: "button", text: "Escolha",
      choices: ["A|question-1:a"],
    });
    expect(result).toEqual({ accepted_at: "2023-11-14T22:13:20.123Z", message_id: "internal-question-1",
      whatsapp_message_id: "whatsapp-question-1", status: "queued", timestamp: 1700000000 });
  });
});

describe("UazapiProvider.sendText — option translation", () => {
  it("maps trackSource → track_source", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { id: "msg-1", status: "sent", timestamp: 1700000000 })
    );

    const provider = makeProvider();
    await provider.sendText({
      number: "5511999999999",
      text: "Hello",
      trackSource: "copilot-agent-abc",
    });

    const [, init] = vi.mocked(fetch).mock.calls[0];
    const body = JSON.parse(init?.body as string);
    expect(body.track_source).toBe("copilot-agent-abc");
    expect(body.trackSource).toBeUndefined();
  });

  it("maps trackId → track_id", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { id: "msg-2", status: "sent", timestamp: 1700000000 })
    );

    const provider = makeProvider();
    await provider.sendText({
      number: "5511999999999",
      text: "Hello",
      trackId: "dedup-key-abc",
    });

    const [, init] = vi.mocked(fetch).mock.calls[0];
    const body = JSON.parse(init?.body as string);
    expect(body.track_id).toBe("dedup-key-abc");
    expect(body.trackId).toBeUndefined();
  });

  it("maps both trackSource and trackId simultaneously", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { id: "msg-3", status: "sent", timestamp: 1700000000 })
    );

    const provider = makeProvider();
    await provider.sendText({
      number: "5511999999999",
      text: "Hello",
      trackSource: "workflow-x",
      trackId: "wf-idempotency-key",
    });

    const [, init] = vi.mocked(fetch).mock.calls[0];
    const body = JSON.parse(init?.body as string);
    expect(body.track_source).toBe("workflow-x");
    expect(body.track_id).toBe("wf-idempotency-key");
  });

  it("returns normalised SendResult from UazapiMessageResponse", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { id: "msg-abc", status: "queued", timestamp: 1700001234 })
    );

    const provider = makeProvider();
    const result = await provider.sendText({ number: "5511999999999", text: "Hi" });

    expect(result.message_id).toBe("msg-abc");
    expect(result.status).toBe("queued");
    expect(result.timestamp).toBe(1700001234);
  });
});

// ---------------------------------------------------------------------------
// sendMedia — type mapping including ptt
// ---------------------------------------------------------------------------

describe("UazapiProvider.sendMedia — type mapping", () => {
  it("maps type='ptt' through to UazapiClient correctly", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { id: "msg-ptt-1", status: "sent", timestamp: 1700000000 })
    );

    const provider = makeProvider();
    await provider.sendMedia({
      number: "5511999999999",
      type: "ptt",
      file: "data:audio/ogg;base64,abc123",
    });

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/send/media");
    const body = JSON.parse(init?.body as string);
    expect(body.type).toBe("ptt");
  });

  it("maps track_source and track_id in sendMedia body", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { id: "msg-med-1", status: "sent", timestamp: 1700000000 })
    );

    const provider = makeProvider();
    await provider.sendMedia({
      number: "5511999999999",
      type: "image",
      file: "https://example.com/img.png",
      trackSource: "campaign-media",
      trackId: "camp-msg-001",
    });

    const [, init] = vi.mocked(fetch).mock.calls[0];
    const body = JSON.parse(init?.body as string);
    expect(body.track_source).toBe("campaign-media");
    expect(body.track_id).toBe("camp-msg-001");
  });

  it("returns normalised SendResult", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { id: "msg-med-2", status: "sent", timestamp: 1700000099 })
    );

    const provider = makeProvider();
    const result = await provider.sendMedia({
      number: "5511999999999",
      type: "document",
      file: "https://example.com/doc.pdf",
    });

    expect(result.message_id).toBe("msg-med-2");
    expect(result.status).toBe("sent");
  });
});

// ---------------------------------------------------------------------------
// createInstance — calls initInstance + set_uazapi_credentials RPC
// ---------------------------------------------------------------------------

describe("UazapiProvider.createInstance", () => {
  const INSTANCE_INIT_RESPONSE = {
    id: "uazapi-inst-id-001",
    name: "my-instance",
    token: "per-instance-tok-xyz",
    status: "created",
  };

  function makeCreateInput(): CreateInstanceInput {
    return {
      instance_id: "inst-uuid-123",
      organization_id: "org-uuid-456",
      instance_name: "my-instance",
      webhook_url: "https://example.com/webhook",
      webhook_secret: "secret-123",
    };
  }

  it("calls initInstance on /instance/create with admintoken header", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(jsonRes(200, INSTANCE_INIT_RESPONSE)));

    const rpc = makeRpc({ data: null, error: null });
    const provider = makeProvider({ rpc });

    await provider.createInstance(makeCreateInput());

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/instance/create");
    const headers = init?.headers as Record<string, string>;
    expect(headers["admintoken"]).toBe("admin-token-xyz");
  });

  it("only sends documented creation fields; device label belongs to connect", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(jsonRes(200, INSTANCE_INIT_RESPONSE)));
    const provider = makeProvider({ rpc: makeRpc({ data: null, error: null }) });
    await provider.createInstance(makeCreateInput());
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(Object.keys(body).sort()).toEqual(["adminField01", "adminField02", "name"]);
  });

  it("calls set_uazapi_credentials RPC with correct parameters", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(jsonRes(200, INSTANCE_INIT_RESPONSE)));

    const rpc = makeRpc({ data: null, error: null });
    const provider = makeProvider({ rpc });

    await provider.createInstance(makeCreateInput());

    expect(rpc).toHaveBeenCalledTimes(2);
    const [rpcName, rpcParams] = rpc.mock.calls[0];
    expect(rpcName).toBe("set_uazapi_credentials");
    expect(rpcParams).toEqual({
      p_instance_id: "inst-uuid-123",
      p_organization_id: "org-uuid-456",
      p_uazapi_instance_id: "uazapi-inst-id-001",
      p_uazapi_token: "per-instance-tok-xyz",
    });
    expect(rpcParams).not.toHaveProperty("p_uazapi_instance_name");
  });

  it("throws when RPC returns error", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(jsonRes(200, INSTANCE_INIT_RESPONSE)));

    const rpc = makeRpc({ data: null, error: { message: "constraint violation" } });
    const provider = makeProvider({ rpc });

    await expect(
      provider.createInstance(makeCreateInput())
    ).rejects.toThrow("Failed to persist uazapi credentials via RPC");
  });

  it("returns CreateInstanceResult with provider_instance_id and provider_token", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(jsonRes(200, INSTANCE_INIT_RESPONSE)));

    const rpc = makeRpc({ data: null, error: null });
    const provider = makeProvider({ rpc });

    const result = await provider.createInstance(makeCreateInput());

    expect(result.provider_instance_id).toBe("uazapi-inst-id-001");
    expect(result.provider_token).toBe("per-instance-tok-xyz");
  });
});

// ---------------------------------------------------------------------------
// getStatus — normalises Uazapi payload to InstanceStatus
// ---------------------------------------------------------------------------

describe("UazapiProvider.getStatus — status normalisation", () => {
  it("normalises {connected: true} payload to InstanceStatus.connected = true", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { status: "connected", connected: true })
    );

    const provider = makeProvider();
    const status = await provider.getStatus();

    expect(status.connected).toBe(true);
    expect(status.state).toBe("connected");
  });

  it("normalises {status: 'disconnected', connected: false} payload", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { status: "disconnected", connected: false })
    );

    const provider = makeProvider();
    const status = await provider.getStatus();

    expect(status.connected).toBe(false);
    expect(status.state).toBe("disconnected");
  });

  it("normalises {status: 'closed'} to state=disconnected", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { status: "closed", connected: false })
    );

    const provider = makeProvider();
    const status = await provider.getStatus();

    expect(status.state).toBe("disconnected");
  });

  it("normalises {status: 'connecting'} payload", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { status: "connecting", connected: false, qrcode: "data:image/png;base64,abc" })
    );

    const provider = makeProvider();
    const status = await provider.getStatus();

    expect(status.connected).toBe(false);
    expect(status.state).toBe("connecting");
    expect(status.qrcode).toBe("data:image/png;base64,abc");
  });

  it("normalises unknown status to state=unknown", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { status: "somethingweird", connected: false })
    );

    const provider = makeProvider();
    const status = await provider.getStatus();

    expect(status.state).toBe("unknown");
    expect(status.connected).toBe(false);
  });

  it("extracts owner number from a top-level owner JID", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { status: "connected", connected: true, owner: "554899998888@s.whatsapp.net" })
    );

    const provider = makeProvider();
    const status = await provider.getStatus();

    expect(status.connected).toBe(true);
    expect(status.owner).toBe("554899998888");
  });

  it("extracts owner number from a nested instance object", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { instance: { status: "connected", connected: true, owner: "5548999998888" } })
    );

    const provider = makeProvider();
    const status = await provider.getStatus();

    expect(status.connected).toBe(true);
    expect(status.owner).toBe("5548999998888");
  });

  it("leaves owner undefined when the payload has no number", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { status: "connected", connected: true })
    );

    const provider = makeProvider();
    const status = await provider.getStatus();

    expect(status.owner).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// checkNumbers — /chat/check verdict normalisation + safety
// ---------------------------------------------------------------------------

describe("UazapiProvider.checkNumbers", () => {
  it("POSTs /chat/check and normalises the verdict to { number, isInWhatsapp }", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, [
        { query: "5511951674282", jid: "", isInWhatsapp: false },
        { query: "5511999999999", jid: "5511999999999@s.whatsapp.net", isInWhatsapp: true },
      ])
    );

    const provider = makeProvider();
    const res = await provider.checkNumbers(["5511951674282", "5511999999999"]);

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/chat/check");
    expect(JSON.parse(init?.body as string)).toEqual({
      numbers: ["5511951674282", "5511999999999"],
    });
    expect(res).toEqual([
      { number: "5511951674282", isInWhatsapp: false },
      { number: "5511999999999", isInWhatsapp: true },
    ]);
  });

  it("treats a per-item error or missing verdict as reachable (never gates on ambiguity)", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, [
        { query: "5511111111111", isInWhatsapp: false, error: "could not resolve" },
        { query: "5522222222222" }, // isInWhatsapp undefined
      ])
    );

    const provider = makeProvider();
    const res = await provider.checkNumbers(["5511111111111", "5522222222222"]);

    expect(res).toEqual([
      { number: "5511111111111", isInWhatsapp: true },
      { number: "5522222222222", isInWhatsapp: true },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Uazapi-only methods — route to UazapiClient correct endpoints
// ---------------------------------------------------------------------------

describe("UazapiProvider — Uazapi-only methods call correct endpoints", () => {
  it("react() calls /message/react with correct body", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));

    const provider = makeProvider();
    await provider.react("msg-id-1", "5511999999999", "👍");

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/message/react");
    const body = JSON.parse(init?.body as string);
    expect(body.id).toBe("msg-id-1");
    expect(body.number).toBe("5511999999999");
    expect(body.text).toBe("👍");
    expect(body.emoji).toBeUndefined();
  });

  it("edit() calls /message/edit with correct body", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));

    const provider = makeProvider();
    await provider.edit("msg-id-2", "5511999999999", "Updated text");

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/message/edit");
    const body = JSON.parse(init?.body as string);
    expect(body.id).toBe("msg-id-2");
    expect(body.text).toBe("Updated text");
  });

  it("pin() calls /message/pin with correct body", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));

    const provider = makeProvider();
    await provider.pin("msg-id-3", "5511999999999");

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/message/pin");
    const body = JSON.parse(init?.body as string);
    expect(body.id).toBe("msg-id-3");
    expect(body.pin).toBe(true);
    expect(body).not.toHaveProperty("number");
  });

  it("deleteForAll() calls /message/delete with correct body", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));

    const provider = makeProvider();
    await provider.deleteForAll("msg-id-4", "5511999999999");

    const [url] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/message/delete");
  });

  it("historySync() reads stored messages via /message/find", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { messages: [], nextCursor: undefined })
    ).mockResolvedValueOnce(jsonRes(200, []));

    const provider = makeProvider();
    const result = await provider.historySync({ chat_jid: "5511999999999@s.whatsapp.net", limit: 50 });

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/message/find");
    const body = JSON.parse(init?.body as string);
    expect(body.chatid).toBe("5511999999999@s.whatsapp.net");
    expect(body.limit).toBe(50);
    expect(result.messages).toEqual([]);
  });

  it("sendMenu() calls /send/menu with correct type and choices", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { id: "msg-menu-1", status: "sent", timestamp: 1700000000 })
    );

    const provider = makeProvider();
    const result = await provider.sendMenu({
      number: "5511999999999",
      type: "button",
      text: "Choose one",
      choices: ["Option A", "Option B"],
      trackSource: "workflow", trackId: "run-1", delay: 500,
    });

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/send/menu");
    const body = JSON.parse(init?.body as string);
    expect(body.type).toBe("button");
    expect(body.choices).toEqual(["Option A", "Option B"]);
    expect(body).toMatchObject({ track_source: "workflow", track_id: "run-1", delay: 500 });
    expect(result.message_id).toBe("msg-menu-1");
  });
});

// ---------------------------------------------------------------------------
// provider identity
// ---------------------------------------------------------------------------

describe("UazapiProvider.provider identity", () => {
  it("provider === 'uazapi'", () => {
    const provider = makeProvider();
    expect(provider.provider).toBe("uazapi");
  });
});

// ---------------------------------------------------------------------------
// readWebhook — read-back + shape normalisation (B2, incident 2026-06-24)
// ---------------------------------------------------------------------------

describe("UazapiProvider.readWebhook — webhook read-back", () => {
  it("GETs /webhook with the per-instance token", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { url: "https://x/whatsapp-webhook/secret", enabled: true })
    );

    const provider = makeProvider();
    await provider.readWebhook();

    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://uazapi.test/webhook");
    expect(init?.method).toBe("GET");
    expect((init?.headers as Record<string, string>)?.token).toBe("tok-instance-abc");
  });

  it("normalises a flat {url, enabled} payload", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { url: "https://x/whatsapp-webhook/secret", enabled: true })
    );

    const provider = makeProvider();
    const wh = await provider.readWebhook();
    expect(wh.url).toBe("https://x/whatsapp-webhook/secret");
    expect(wh.enabled).toBe(true);
  });

  it("normalises a nested {webhook:{...}} payload", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, { webhook: { url: "https://x/wh", enabled: false } })
    );

    const provider = makeProvider();
    const wh = await provider.readWebhook();
    expect(wh.url).toBe("https://x/wh");
    expect(wh.enabled).toBe(false);
  });

  it("normalises an array payload (first element)", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonRes(200, [{ url: "https://x/wh", enabled: true }])
    );

    const provider = makeProvider();
    const wh = await provider.readWebhook();
    expect(wh.url).toBe("https://x/wh");
    expect(wh.enabled).toBe(true);
  });

  it("returns null url/enabled when absent (unknown, not disabled)", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonRes(200, { events: ["messages"] }));

    const provider = makeProvider();
    const wh = await provider.readWebhook();
    expect(wh.url).toBeNull();
    expect(wh.enabled).toBeNull();
  });

  it("treats an empty-string url as null", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonRes(200, { url: "   ", enabled: true }));

    const provider = makeProvider();
    const wh = await provider.readWebhook();
    expect(wh.url).toBeNull();
  });
});

describe('bounded chat presence', () => {
  it.each([['composing', 'composing'], ['available', 'paused']] as const)('maps %s with short expiration', async (state, expected) => {
    vi.mocked(fetch).mockResolvedValue(jsonRes(200, { success: true }));
    await makeProvider().setPresence('5511999998888', state);
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toMatchObject({ number: '5511999998888', presence: expected, delay: 10000 });
  });
});

describe('managed creation retains recoverable provisioning state', () => {
  it('never deletes instance or cascades lease/credentials after failed readback', async () => {
    const { provisionWhatsAppInstance, InstanceProvisioningUncertainError } = await import('../../supabase/functions/_shared/instance-provisioning');
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { token:'lease',revision:1,exclude_groups:true }, error:null });
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonRes(200,{ id:'remote',token:'remote-token',status:'created' }))
      .mockResolvedValueOnce(jsonRes(200,{success:true}))
      .mockResolvedValueOnce(jsonRes(200,{url:'https://wrong.invalid',enabled:true}));
    const admin={from:vi.fn(),rpc};
    await expect(provisionWhatsAppInstance(makeProvider({rpc}), {
      instance_id:'inst-uuid-123',organization_id:'org-uuid-456',instance_name:'fixture',
      webhook_url:'https://fixture.invalid/webhook',webhook_secret:'fixture',
    },admin as never)).rejects.toBeInstanceOf(InstanceProvisioningUncertainError);
    expect(admin.from).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[0][0]).toBe('set_uazapi_credentials');
    expect(rpc.mock.calls[1][0]).toBe('prepare_uazapi_group_webhook');
  });
  it('cleans a scoped placeholder only for known pre-provisioning failure',async()=>{
    const {provisionWhatsAppInstance}=await import('../../supabase/functions/_shared/instance-provisioning');
    const chain={delete:vi.fn(),eq:vi.fn()};chain.delete.mockReturnValue(chain);chain.eq.mockReturnValue(chain);
    const admin={from:vi.fn().mockReturnValue(chain)};
    await expect(provisionWhatsAppInstance(makeProvider(), {
      instance_id:'i',organization_id:'org',instance_name:'fixture',webhook_url:'https://fixture.invalid',webhook_secret:'',
    },admin as never)).rejects.toThrow('webhook_secret required');
    expect(chain.eq.mock.calls).toEqual([['id','i'],['organization_id','org']]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('creation refused before any request (circuit breaker open)', () => {
  const input = {
    instance_id: 'i', organization_id: 'org', instance_name: 'fixture',
    webhook_url: 'https://fixture.invalid', webhook_secret: 'fixture',
  };

  it('is a certain failure: the placeholder is discarded', async () => {
    const { provisionWhatsAppInstance, InstanceProvisioningUncertainError } = await import('../../supabase/functions/_shared/instance-provisioning');
    const provider = makeProvider();
    (provider as unknown as { client: unknown }).client = {
      initInstance: vi.fn().mockRejectedValue({ status: 503, provider_code: 'circuit_breaker_open', message: 'open' }),
    };
    const chain = { delete: vi.fn(), eq: vi.fn() }; chain.delete.mockReturnValue(chain); chain.eq.mockReturnValue(chain);
    const admin = { from: vi.fn().mockReturnValue(chain) };
    const err = await provisionWhatsAppInstance(provider, input, admin as never).catch((e) => e);
    expect(err).not.toBeInstanceOf(InstanceProvisioningUncertainError);
    expect(chain.eq.mock.calls).toEqual([['id', 'i'], ['organization_id', 'org']]);
  });

  it('any other initInstance failure stays uncertain and keeps the reason, not the raw body', async () => {
    const { provisionWhatsAppInstance, InstanceProvisioningUncertainError } = await import('../../supabase/functions/_shared/instance-provisioning');
    const provider = makeProvider();
    (provider as unknown as { client: unknown }).client = {
      initInstance: vi.fn().mockRejectedValue({ status: 504, message: 'timeout', raw: { token: 'leak-me' } }),
    };
    const admin = { from: vi.fn() };
    const err = await provisionWhatsAppInstance(provider, input, admin as never).catch((e) => e);
    expect(err).toBeInstanceOf(InstanceProvisioningUncertainError);
    expect(err.message).toBe('Remote instance provisioning is uncertain: HTTP 504 · timeout');
    expect(err.message).not.toContain('leak-me');
    expect(admin.from).not.toHaveBeenCalled();
  });
});
