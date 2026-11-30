/**
 * Unit tests for whatsapp-webhook pure logic (no Deno.serve invocation).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { extractQuotedText } from "../../supabase/functions/whatsapp-webhook/quoted-text.ts";

const envStub: Record<string, string> = {
  SUPABASE_URL: "https://local.supabase.test",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
  UAZAPI_WEBHOOK_SECRET: "test-secret-never-used-in-prod",
};

vi.stubGlobal("Deno", {
  env: {
    get: (k: string) => envStub[k] ?? undefined,
    toObject: () => ({ ...envStub }),
  },
  serve: (_handler: unknown) => {},
});

vi.mock("../../supabase/functions/_shared/error-boundary.ts", () => ({
  withErrorBoundary: (_name: string, fn: unknown) => fn,
}));

vi.mock("../../supabase/functions/_shared/logger.ts", () => ({
  logRuntime: vi.fn(async () => {}),
  redactSecrets: (v: unknown) => v,
}));

vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({
  createClient: vi.fn(() => ({ from: vi.fn() })),
}));

vi.mock("../../supabase/functions/_shared/auth.ts", () => ({
  timingSafeCompare: (a: string, b: string) => a === b,
  checkRateLimitPersistent: vi.fn(async () => ({ allowed: true, remaining: 100, resetAt: "" })),
}));

const mod = await import(
  "../../supabase/functions/whatsapp-webhook/index.ts"
);
const {
  timingSafeCompare,
  checkRateLimit,
  normalizeMessage,
  handleConnectionEvent,
  rateLimitState,
  RATE_LIMIT_MAX,
  REPLAY_WINDOW_MS,
} = mod as unknown as {
  timingSafeCompare: (a: string, b: string) => boolean;
  checkRateLimit: (ip: string) => { allowed: boolean; remaining: number };
  normalizeMessage: (data: unknown, instance: unknown) => Record<string, unknown>;
  handleConnectionEvent: (
    supabase: unknown,
    instance: { id: string; organization_id: string; instance_name: string },
    data: unknown,
    options?: { queuedReplay?: boolean },
  ) => Promise<void>;
  rateLimitState: Map<string, unknown>;
  RATE_LIMIT_MAX: number;
  REPLAY_WINDOW_MS: number;
};

/**
 * Minimal chainable Supabase double for handleConnectionEvent. Records the
 * payload passed to `.update()`. The select() path resolves to `prev`.
 */
function makeConnSupabase(
  prev: {
    status: string | null;
    phone_number: string | null;
    session_dead_since?: string | null;
    session_dead_reason?: string | null;
  },
  sink: { payload?: Record<string, unknown> },
) {
  const builder = {
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: prev }) }),
    }),
    update: (payload: Record<string, unknown>) => {
      sink.payload = payload;
      return { eq: async () => ({ error: null }) };
    },
  };
  return { from: () => builder };
}

const connInstance = {
  id: "inst-1",
  organization_id: "org-1",
  instance_name: "test-instance",
};

describe("timingSafeCompare (re-exported from _shared/auth)", () => {
  // Note: in tests this uses a mocked simple equality; the real implementation
  // in _shared/auth.ts uses crypto.subtle.timingSafeEqual with dummy comparison
  // on length mismatch (no timing leak). These tests verify the module wiring.
  it("returns true for identical strings", () => {
    expect(timingSafeCompare("abc", "abc")).toBe(true);
  });
  it("returns false for different strings of same length", () => {
    expect(timingSafeCompare("abc", "abd")).toBe(false);
  });
  it("returns false for different-length strings", () => {
    expect(timingSafeCompare("abc", "abcd")).toBe(false);
  });
  it("returns false when compared string is empty", () => {
    expect(timingSafeCompare("secret", "")).toBe(false);
  });
  it("returns true for two empty strings", () => {
    expect(timingSafeCompare("", "")).toBe(true);
  });
  it("handles long realistic secret", () => {
    const a = "a".repeat(64);
    const b = "a".repeat(63) + "b";
    expect(timingSafeCompare(a, b)).toBe(false);
    expect(timingSafeCompare(a, a)).toBe(true);
  });
});

describe("checkRateLimit", () => {
  beforeEach(() => {
    rateLimitState.clear();
  });
  it("allows first request", () => {
    const r = checkRateLimit("1.2.3.4");
    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(RATE_LIMIT_MAX - 1);
  });
  it("decrements remaining on each request", () => {
    checkRateLimit("1.2.3.4");
    const r = checkRateLimit("1.2.3.4");
    expect(r.allowed).toBe(true);
    expect(r.remaining).toBe(RATE_LIMIT_MAX - 2);
  });
  it("blocks after RATE_LIMIT_MAX requests", () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) checkRateLimit("1.2.3.4");
    const r = checkRateLimit("1.2.3.4");
    expect(r.allowed).toBe(false);
    expect(r.remaining).toBe(0);
  });
  it("isolates counts per IP", () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) checkRateLimit("1.1.1.1");
    expect(checkRateLimit("1.1.1.1").allowed).toBe(false);
    expect(checkRateLimit("2.2.2.2").allowed).toBe(true);
  });
  it("resets after window expires", () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) checkRateLimit("9.9.9.9");
    expect(checkRateLimit("9.9.9.9").allowed).toBe(false);
    const rec = rateLimitState.get("9.9.9.9") as { resetAt: number } | undefined;
    if (rec) rec.resetAt = Date.now() - 1;
    const after = checkRateLimit("9.9.9.9");
    expect(after.allowed).toBe(true);
    expect(after.remaining).toBe(RATE_LIMIT_MAX - 1);
  });
});

describe("normalizeMessage", () => {
  const instance = {
    id: "inst-uuid-001",
    organization_id: "org-uuid-001",
    instance_name: "test-instance",
  };
  it("normalizes incoming text message", () => {
    const n = normalizeMessage(
      {
        id: "msg-001",
        chatid: "5511999999999@c.us",
        fromMe: false,
        type: "text",
        text: "hello",
        caption: "hello",
        timestamp: 1700000000,
        pushName: "Fabio",
      },
      instance
    );
    expect(n.organization_id).toBe("org-uuid-001");
    expect(n.instance_id).toBe("inst-uuid-001");
    expect(n.message_id).toBe("msg-001");
    expect(n.direction).toBe("incoming");
    expect(n.message_type).toBe("text");
    expect(n.content).toBe("hello");
    expect(n.condition_text).toBe("hello");
    expect(n.condition_text_source).toBe("text");
    expect(n.phone_number).toBe("5511999999999");
    expect(n.status).toBe("received");
    expect(n.push_name).toBe("Fabio");
  });
  it("normalizes outgoing message (fromMe=true)", () => {
    const n = normalizeMessage(
      { id: "m", chatid: "x@c.us", fromMe: true, text: "x" },
      instance
    );
    expect(n.direction).toBe("outgoing");
    expect(n.status).toBe("sent");
  });
  it("handles media message", () => {
    const n = normalizeMessage(
      {
        id: "m",
        chatid: "x@c.us",
        fromMe: false,
        type: "image",
        mediaUrl: "https://cdn/x.jpg",
        caption: "p",
      },
      instance
    );
    expect(n.message_type).toBe("image");
    expect(n.media_url).toBe("https://cdn/x.jpg");
    expect(n.content).toBe("p");
    expect(n.condition_text).toBe("p");
    expect(n.condition_text_source).toBe("caption");
  });
  it("falls back to remoteJid when chatid absent", () => {
    const n = normalizeMessage(
      { id: "m", remoteJid: "5511@c.us", fromMe: false },
      instance
    );
    expect(n.remote_jid).toBe("5511@c.us");
  });
  it("returns null message_id when not present", () => {
    expect(normalizeMessage({ chatid: "x", fromMe: false }, instance).message_id).toBeNull();
  });
  it("infers message_type", () => {
    expect(normalizeMessage({ id: "a", text: "hi" }, instance).message_type).toBe("text");
    expect(normalizeMessage({ id: "b", media: { url: "x" } }, instance).message_type).toBe("media");
    expect(normalizeMessage({ id: "c" }, instance).message_type).toBe("unknown");
  });
  it("uses key.id as fallback for message_id", () => {
    expect(normalizeMessage({ key: { id: "legacy" }, fromMe: false }, instance).message_id).toBe("legacy");
  });
  it("converts unix seconds to ISO", () => {
    const n = normalizeMessage({ id: "m", fromMe: false, timestamp: 1700000000 }, instance);
    expect(String(n.timestamp)).toMatch(/^2023-11-14/);
  });
  it("preserves raw_payload", () => {
    const data = { id: "m", fromMe: false, custom: "xyz" };
    expect(normalizeMessage(data, instance).raw_payload).toEqual(data);
  });

  it.each([false, true])("captures the group subject instead of the participant (fromMe=%s)", (fromMe) => {
    const data = { id: "group-msg", chatid: "120363024880200433@g.us", fromMe,
      groupName: "  Grupo Envase Jurerê  ", senderName: "Carolini", text: "Olá" };
    const n = normalizeMessage(data, instance);
    expect(n.is_group).toBe(true);
    expect(n.push_name).toBe("Carolini");
    expect(n.raw_payload).toEqual({ ...data, wa_contactName: "Grupo Envase Jurerê" });
    expect(data).not.toHaveProperty("wa_contactName");
    expect(n.organization_id).toBe(instance.organization_id);
    expect(n.instance_id).toBe(instance.id);
  });

  it.each([undefined, null, "   ", 123])("does not turn a participant into a group name when subject is %s", (groupName) => {
    const data = { id: "g", chatid: "120363024880200433@g.us", groupName,
      senderName: "Participante", wa_contactName: "Grupo salvo" };
    expect(normalizeMessage(data, instance).raw_payload).toEqual(data);
  });

  it("preserves individual address-book names even if a groupName field is present", () => {
    const data = { id: "m", chatid: "5547999999999@s.whatsapp.net",
      groupName: "Não é grupo", wa_contactName: "Cliente salvo", senderName: "Cliente" };
    expect(normalizeMessage(data, instance).raw_payload).toEqual(data);
  });

  // Regression: a reply ("esse é o valor" quoting "500k") used to reach the
  // copilot stripped of the quoted content, so the agent answered "o valor não
  // carregou". Fold the quoted text into content.
  it("folds quoted text into content (flat V2 contextInfo shape)", () => {
    const n = normalizeMessage(
      {
        id: "r1",
        chatid: "5511@c.us",
        fromMe: false,
        type: "text",
        text: "Esse é o valor",
        contextInfo: { quotedMessage: { conversation: "500k" } },
      },
      instance
    );
    expect(n.message_type).toBe("text");
    expect(n.content).toBe('[Em resposta a: "500k"]\nEsse é o valor');
    expect(n.condition_text).toBe("Esse é o valor");
    expect(n.condition_text_source).toBe("text");
  });
  it("folds quoted text into content (legacy nested message shape)", () => {
    const n = normalizeMessage(
      {
        id: "r2",
        chatid: "5511@c.us",
        fromMe: false,
        messageType: "conversation",
        message: { conversation: "João Pessoa" },
        contextInfo: {
          quotedMessage: { conversation: "E você é de qual cidade?" },
        },
      },
      instance
    );
    // No flat `text`, so body stays null but the quote is still surfaced.
    expect(n.content).toBe('[Em resposta a: "E você é de qual cidade?"]');
    expect(n.condition_text).toBeNull();
    expect(n.condition_text_source).toBeNull();
  });
  it("uses quoted media caption, else a typed placeholder", () => {
    const withCaption = normalizeMessage(
      {
        id: "r3",
        chatid: "5511@c.us",
        fromMe: false,
        type: "text",
        text: "esse aqui",
        contextInfo: { quotedMessage: { imageMessage: { caption: "tabela" } } },
      },
      instance
    );
    expect(withCaption.content).toBe('[Em resposta a: "tabela"]\nesse aqui');

    const noCaption = normalizeMessage(
      {
        id: "r4",
        chatid: "5511@c.us",
        fromMe: false,
        type: "text",
        text: "esse aqui",
        contextInfo: { quotedMessage: { imageMessage: {} } },
      },
      instance
    );
    expect(noCaption.content).toBe('[Em resposta a: "[imagem]"]\nesse aqui');
  });
  it("leaves content untouched when there is no quote", () => {
    const n = normalizeMessage(
      { id: "n1", chatid: "5511@c.us", fromMe: false, type: "text", text: "oi" },
      instance
    );
    expect(n.content).toBe("oi");
  });
});

describe("extractQuotedText", () => {
  it("reads flat contextInfo.quotedMessage.conversation", () => {
    expect(
      extractQuotedText({ contextInfo: { quotedMessage: { conversation: "500k" } } })
    ).toBe("500k");
  });
  it("reads quoted extendedTextMessage.text", () => {
    expect(
      extractQuotedText({
        contextInfo: { quotedMessage: { extendedTextMessage: { text: "oi" } } },
      })
    ).toBe("oi");
  });
  it("reads quoted nested under message.contextInfo", () => {
    expect(
      extractQuotedText({
        message: { contextInfo: { quotedMessage: { conversation: "x" } } },
      })
    ).toBe("x");
  });
  it("falls back to a typed placeholder for captionless media", () => {
    expect(
      extractQuotedText({ contextInfo: { quotedMessage: { audioMessage: {} } } })
    ).toBe("[áudio]");
  });
  it("returns null when there is no quote", () => {
    expect(extractQuotedText({ text: "plain" })).toBeNull();
    expect(extractQuotedText(null)).toBeNull();
    expect(extractQuotedText("string")).toBeNull();
  });
  it("trims whitespace from quoted text", () => {
    expect(
      extractQuotedText({ contextInfo: { quotedMessage: { conversation: "  hey  " } } })
    ).toBe("hey");
  });
});

describe("constants", () => {
  it("RATE_LIMIT_MAX is 1000", () => {
    expect(RATE_LIMIT_MAX).toBe(1000);
  });
  it("REPLAY_WINDOW_MS is 5min", () => {
    expect(REPLAY_WINDOW_MS).toBe(5 * 60 * 1000);
  });
});

describe("handleConnectionEvent — connected-number capture", () => {
  it("persists phone_number from the connection event owner JID on connect", async () => {
    const sink: { payload?: Record<string, unknown> } = {};
    // prev status already 'connected' → no transition → no autosync/probe path,
    // but the owner-capture branch still runs (phone_number was null).
    const sb = makeConnSupabase({ status: "connected", phone_number: null }, sink);

    await handleConnectionEvent(sb, connInstance, {
      status: "connected",
      owner: "554899998888@s.whatsapp.net",
    });

    expect(sink.payload?.status).toBe("connected");
    expect(sink.payload?.phone_number).toBe("554899998888");
  });

  it("does not overwrite an existing phone_number", async () => {
    const sink: { payload?: Record<string, unknown> } = {};
    const sb = makeConnSupabase(
      { status: "connected", phone_number: "5511111111111" },
      sink,
    );

    await handleConnectionEvent(sb, connInstance, {
      status: "connected",
      owner: "554899998888@s.whatsapp.net",
    });

    expect(sink.payload?.phone_number).toBeUndefined();
  });

  it("maps a disconnect event to status=disconnected without touching phone_number", async () => {
    const sink: { payload?: Record<string, unknown> } = {};
    const sb = makeConnSupabase({ status: "connected", phone_number: null }, sink);

    await handleConnectionEvent(sb, connInstance, { status: "disconnected" });

    expect(sink.payload?.status).toBe("disconnected");
    expect(sink.payload?.phone_number).toBeUndefined();
  });
});

describe("handleConnectionEvent — dead-session recovery", () => {
  it("connected sobre sessão marcada morta limpa session_dead_since/reason e loga a recuperação", async () => {
    const { logRuntime } = await import("../../supabase/functions/_shared/logger.ts");
    vi.mocked(logRuntime).mockClear();
    const sink: { payload?: Record<string, unknown> } = {};
    const sb = makeConnSupabase(
      {
        status: "connected",
        phone_number: "5511111111111",
        session_dead_since: "2026-11-30T08:15:00Z",
        session_dead_reason: "hibernated",
      },
      sink,
    );

    await handleConnectionEvent(sb, connInstance, { status: "connected" });

    expect(sink.payload).toMatchObject({
      status: "connected",
      session_dead_since: null,
      session_dead_reason: null,
    });
    expect(logRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "session_recovered",
        payloadSnapshot: expect.objectContaining({ source: "connection_webhook", previous_reason: "hibernated" }),
      }),
    );
  });

  it("disconnected NÃO mexe no carimbo de morte (veredito é do watchdog)", async () => {
    const sink: { payload?: Record<string, unknown> } = {};
    const sb = makeConnSupabase(
      { status: "connected", phone_number: null, session_dead_since: "2026-11-30T08:15:00Z" },
      sink,
    );

    await handleConnectionEvent(sb, connInstance, { status: "hibernated" });

    expect(sink.payload?.status).toBe("disconnected");
    expect(sink.payload).not.toHaveProperty("session_dead_since");
  });

  it("replay da fila NÃO limpa o carimbo (pode ser evento velho, anterior à morte)", async () => {
    const sink: { payload?: Record<string, unknown> } = {};
    const sb = makeConnSupabase(
      { status: "connected", phone_number: "5511111111111", session_dead_since: "2026-11-30T08:15:00Z" },
      sink,
    );

    await handleConnectionEvent(sb, connInstance, { status: "connected" }, { queuedReplay: true });

    expect(sink.payload?.status).toBe("connected");
    expect(sink.payload).not.toHaveProperty("session_dead_since");
  });

  it("linha sem registro anterior não quebra nem escreve campos de morte", async () => {
    const sink: { payload?: Record<string, unknown> } = {};
    const sb = {
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }),
        update: (payload: Record<string, unknown>) => {
          sink.payload = payload;
          return { eq: async () => ({ error: null }) };
        },
        insert: async () => ({ error: null }),
      }),
    };

    await handleConnectionEvent(sb, connInstance, { status: "connected" });

    expect(sink.payload?.status).toBe("connected");
    expect(sink.payload).not.toHaveProperty("session_dead_since");
  });

  it("connected em sessão saudável não escreve campos de morte", async () => {
    const sink: { payload?: Record<string, unknown> } = {};
    const sb = makeConnSupabase({ status: "connected", phone_number: "5511111111111", session_dead_since: null }, sink);

    await handleConnectionEvent(sb, connInstance, { status: "connected" });

    expect(sink.payload).not.toHaveProperty("session_dead_since");
  });
});
