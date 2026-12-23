/**
 * Tests for _shared/erp/toth-fx-store.ts — tokens, lease de renovação, disjuntor
 * e state do PKCE, contra um banco fake em memória.
 *
 * O invariante que justifica este arquivo: o refresh token do Toth é ROTATIVO, e
 * reusar um refresh já trocado revoga o vínculo inteiro. Duas Edge Functions que
 * renovem ao mesmo tempo destroem a integração — então "uma renovação por vez" e
 * "quem levou 401 só recarrega se outro já renovou" são provados aqui, não
 * presumidos.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { setDenoEnv } from "../helpers/deno-mock";

type Row = Record<string, unknown>;

/** Banco mínimo: o suficiente do query builder do supabase-js que o store usa. */
class FakeDb {
  tables: Record<string, Row[]> = {};
  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }
}

class Query implements PromiseLike<{ data: unknown; error: null | { message: string } }> {
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private payload: Row = {};
  private conflict = "";
  private preds: Array<(r: Row) => boolean> = [];
  private returning = false;
  private single = false;

  constructor(private db: FakeDb, private table: string) {}

  select(_cols?: string) {
    this.returning = true;
    return this;
  }
  insert(p: Row) {
    this.op = "insert";
    this.payload = p;
    return this;
  }
  update(p: Row) {
    this.op = "update";
    this.payload = p;
    return this;
  }
  upsert(p: Row, opts?: { onConflict?: string }) {
    this.op = "upsert";
    this.payload = p;
    this.conflict = opts?.onConflict ?? "";
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(c: string, v: unknown) {
    this.preds.push((r) => r[c] === v);
    return this;
  }
  is(c: string, v: null) {
    this.preds.push((r) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v));
    return this;
  }
  gt(c: string, v: string) {
    this.preds.push((r) => r[c] != null && String(r[c]) > v);
    return this;
  }
  lt(c: string, v: string) {
    this.preds.push((r) => r[c] != null && String(r[c]) < v);
    return this;
  }
  or(expr: string) {
    const parts = expr.split(",").map((p) => {
      const [col, op, ...rest] = p.split(".");
      return { col, op, val: rest.join(".") };
    });
    this.preds.push((r) =>
      parts.some(({ col, op, val }) => {
        if (op === "is" && val === "null") return r[col] === null || r[col] === undefined;
        if (op === "lt") return r[col] != null && String(r[col]) < val;
        if (op === "gt") return r[col] != null && String(r[col]) > val;
        if (op === "eq") return String(r[col]) === val;
        return false;
      }),
    );
    return this;
  }
  maybeSingle() {
    this.single = true;
    return this;
  }
  then<T1, T2>(
    onfulfilled?: ((v: { data: unknown; error: null | { message: string } }) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((e: unknown) => T2 | PromiseLike<T2>) | null,
  ) {
    return Promise.resolve(this.exec()).then(onfulfilled, onrejected);
  }

  // Síncrono de propósito: filtro + escrita num passo só = compare-and-set atômico,
  // como o UPDATE ... WHERE do Postgres.
  private exec() {
    const rows = this.db.rows(this.table);
    const match = rows.filter((r) => this.preds.every((p) => p(r)));
    let data: unknown = null;
    switch (this.op) {
      case "select":
        data = match.map((r) => ({ ...r }));
        break;
      case "insert":
        rows.push({ ...this.payload });
        data = this.returning ? [{ ...this.payload }] : null;
        break;
      case "update":
        for (const r of match) Object.assign(r, this.payload);
        data = this.returning ? match.map((r) => ({ ...r })) : null;
        break;
      case "upsert": {
        const key = this.conflict;
        const hit = rows.find((r) => r[key] === this.payload[key]);
        if (hit) Object.assign(hit, this.payload);
        else rows.push({ ...this.payload });
        break;
      }
      case "delete":
        this.db.tables[this.table] = rows.filter((r) => !match.includes(r));
        break;
    }
    if (this.single) data = Array.isArray(data) ? (data[0] ?? null) : data;
    return { data, error: null };
  }
}

function makeAdmin(db: FakeDb) {
  return { from: (table: string) => new Query(db, table) } as never;
}

const KEY = "a1".repeat(32);
const CONN_ID = "conn-1";
const ORG_ID = "org-1";
const ORIGIN = "https://erp.exemplo.com.br:8443";
const CREDS = { origin: ORIGIN, clientId: "app-id", clientSecret: "app-secret" };

function tokenBody(access: string, refresh: string) {
  return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: 900, scope: "flow-api" };
}
function res(body: unknown, status = 200): Response {
  return { ok: status < 300, status, text: async () => JSON.stringify(body) } as unknown as Response;
}

let store: typeof import("../../supabase/functions/_shared/erp/toth-fx-store");
let fx: typeof import("../../supabase/functions/_shared/erp/toth-fx");

beforeAll(async () => {
  setDenoEnv("TOTH_ENCRYPTION_KEY", KEY);
  store = await import("../../supabase/functions/_shared/erp/toth-fx-store");
  fx = await import("../../supabase/functions/_shared/erp/toth-fx");
});

/** Relógio controlado: `sleep` avança o tempo em vez de esperar. */
function clock(start = Date.parse("2026-12-16T12:00:00Z")) {
  let t = start;
  return {
    now: () => t,
    // Avança o relógio E cede a vez a uma tarefa real: sem isso o prazo de 15 s
    // de espera pelo par renovado estoura em microtarefas, antes de o processo
    // que segura o lease terminar a chamada.
    sleep: async (ms: number) => {
      t += ms;
      await new Promise((r) => setTimeout(r, 1));
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

async function seed(db: FakeDb, c: ReturnType<typeof clock>, opts: { access?: string; refresh?: string; expiresInSec?: number } = {}) {
  db.rows("toth_connections").push({ id: CONN_ID, organization_id: ORG_ID });
  await store.saveFxTokenSet(makeAdmin(db), {
    connectionId: CONN_ID,
    organizationId: ORG_ID,
    tokens: {
      accessToken: opts.access ?? "acc-1",
      refreshToken: opts.refresh ?? "ref-1",
      expiresInSec: opts.expiresInSec ?? 900,
      scope: "flow-api",
    },
    now: c.now(),
  });
}

function provider(db: FakeDb, c: ReturnType<typeof clock>, fetchImpl: typeof fetch) {
  return new store.SupabaseTothFxTokenProvider(
    makeAdmin(db),
    { id: CONN_ID, organizationId: ORG_ID },
    CREDS,
    { fetchImpl, now: c.now, sleep: c.sleep },
  );
}

describe("saveFxTokenSet", () => {
  it("grava CIFRADO, sobe a generation e solta o lease", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    const row = db.rows("toth_oauth_tokens")[0];
    expect(row.generation).toBe(1);
    expect(JSON.stringify(row)).not.toContain("acc-1");
    expect(JSON.stringify(row)).not.toContain("ref-1");
    expect(row.refreshing_until).toBeNull();

    await store.saveFxTokenSet(makeAdmin(db), {
      connectionId: CONN_ID,
      organizationId: ORG_ID,
      tokens: { accessToken: "acc-2", refreshToken: "ref-2", expiresInSec: 900, scope: null },
      now: c.now(),
    });
    expect(db.rows("toth_oauth_tokens")).toHaveLength(1);
    expect(db.rows("toth_oauth_tokens")[0].generation).toBe(2);
  });
});

describe("SupabaseTothFxTokenProvider", () => {
  it("token fresco: devolve sem falar com o ERP", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    const f = vi.fn();
    const access = await provider(db, c, f as unknown as typeof fetch).getAccessToken();
    expect(access).toEqual({ token: "acc-1", generation: 1 });
    expect(f).not.toHaveBeenCalled();
  });

  it("token vencido: renova uma vez e GRAVA o par novo antes de devolver", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    c.advance(901_000);
    const f = vi.fn(async () => res(tokenBody("acc-2", "ref-2")));
    const access = await provider(db, c, f as unknown as typeof fetch).getAccessToken();
    expect(access).toEqual({ token: "acc-2", generation: 2 });
    expect(f).toHaveBeenCalledTimes(1);

    // a renovação mandou o refresh ANTIGO e o banco já tem o NOVO
    const sent = new URLSearchParams((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent.get("refresh_token")).toBe("ref-1");
    const row = db.rows("toth_oauth_tokens")[0];
    expect(row.generation).toBe(2);
    expect(row.refreshing_until).toBeNull();
  });

  it("DOIS processos com token vencido ⇒ UMA renovação só (single-flight)", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    c.advance(901_000);

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = vi.fn(async () => {
      await gate; // a renovação fica "no ar" enquanto o outro processo chega
      return res(tokenBody("acc-2", "ref-2"));
    });
    const a = provider(db, c, f as unknown as typeof fetch);
    const b = provider(db, c, f as unknown as typeof fetch);

    const both = Promise.all([a.getAccessToken(), b.getAccessToken()]);
    await new Promise((r) => setTimeout(r, 10));
    release();
    const [ra, rb] = await both;

    expect(f).toHaveBeenCalledTimes(1);
    expect(ra.token).toBe("acc-2");
    expect(rb.token).toBe("acc-2");
    expect(db.rows("toth_oauth_tokens")[0].generation).toBe(2);
  });

  it("quem levou 401 com a geração que OUTRO já renovou só recarrega (zero refresh gasto)", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    // outro processo renovou: generation 1 → 2
    await store.saveFxTokenSet(makeAdmin(db), {
      connectionId: CONN_ID,
      organizationId: ORG_ID,
      tokens: { accessToken: "acc-2", refreshToken: "ref-2", expiresInSec: 900, scope: null },
      now: c.now(),
    });
    const f = vi.fn();
    const out = await provider(db, c, f as unknown as typeof fetch).refreshAfterRejection({ token: "acc-1", generation: 1 });
    expect(out).toEqual({ token: "acc-2", generation: 2 });
    expect(f).not.toHaveBeenCalled();
  });

  it("401 com a geração ATUAL: renova de fato", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    const f = vi.fn(async () => res(tokenBody("acc-2", "ref-2")));
    const out = await provider(db, c, f as unknown as typeof fetch).refreshAfterRejection({ token: "acc-1", generation: 1 });
    expect(out.generation).toBe(2);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("invalid_grant: abre o disjuntor, marca link_required e SOLTA o lease", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    c.advance(901_000);
    const f = vi.fn(async () => res({ error: "invalid_grant", error_description: "refresh_token expirado." }, 400));
    const err = await provider(db, c, f as unknown as typeof fetch).getAccessToken().catch((e) => e);

    expect(err).toBeInstanceOf(fx.TothFxAuthError);
    expect(err.code).toBe("invalid_grant");
    const conn = db.rows("toth_connections")[0];
    expect(conn.fx_link_status).toBe("link_required");
    expect(conn.fx_breaker_reason).toBe("invalid_grant");
    expect(new Date(conn.fx_breaker_until as string).getTime()).toBeGreaterThan(c.now());
    expect(db.rows("toth_oauth_tokens")[0].refreshing_until).toBeNull();
  });

  it("5xx na renovação NÃO abre o disjuntor e o refresh atual continua valendo", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    c.advance(901_000);
    const f = vi.fn(async () => res({}, 503));
    const err = await provider(db, c, f as unknown as typeof fetch).getAccessToken().catch((e) => e);
    expect(err).toBeInstanceOf(fx.TothFxTransientError);
    expect(db.rows("toth_connections")[0].fx_breaker_until).toBeUndefined();
    expect(db.rows("toth_oauth_tokens")[0].generation).toBe(1);
    expect(db.rows("toth_oauth_tokens")[0].refreshing_until).toBeNull();
  });

  it("falha de rede AMBÍGUA: reenvia o MESMO refresh uma vez (tolerado em 60 s) e converge", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    c.advance(901_000);
    const f = vi
      .fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(res(tokenBody("acc-2", "ref-2")));
    const out = await provider(db, c, f as unknown as typeof fetch).getAccessToken();
    expect(out.token).toBe("acc-2");
    const bodies = f.mock.calls.map((call) => new URLSearchParams((call[1] as RequestInit).body as string).get("refresh_token"));
    expect(bodies).toEqual(["ref-1", "ref-1"]);
  });

  it("lease de outro processo que não termina: erro transitório, sem renovar por cima", async () => {
    const db = new FakeDb();
    const c = clock();
    await seed(db, c);
    c.advance(901_000);
    // outro worker segura o lease por 45 s e nunca grava
    db.rows("toth_oauth_tokens")[0].refreshing_until = new Date(c.now() + 45_000).toISOString();
    const f = vi.fn();
    const err = await provider(db, c, f as unknown as typeof fetch).getAccessToken().catch((e) => e);
    expect(err).toBeInstanceOf(fx.TothFxTransientError);
    expect(f).not.toHaveBeenCalled();
  });

  it("sem tokens (nunca vinculado): link_required", async () => {
    const db = new FakeDb();
    const c = clock();
    const err = await provider(db, c, vi.fn() as unknown as typeof fetch).getAccessToken().catch((e) => e);
    expect(err).toBeInstanceOf(fx.TothFxAuthError);
    expect(err.code).toBe("link_required");
  });
});

describe("state do PKCE", () => {
  it("é de USO ÚNICO e devolve o verifier decifrado", async () => {
    const db = new FakeDb();
    const admin = makeAdmin(db);
    const now = Date.parse("2026-12-16T12:00:00Z");
    await store.createOauthState(admin, {
      connectionId: CONN_ID,
      organizationId: ORG_ID,
      userId: "u1",
      state: "state-abc",
      verifier: "verifier-secreto",
      now,
    });
    // o state em claro e o verifier nunca são gravados
    expect(JSON.stringify(db.rows("toth_oauth_states"))).not.toContain("state-abc");
    expect(JSON.stringify(db.rows("toth_oauth_states"))).not.toContain("verifier-secreto");

    const first = await store.consumeOauthState(admin, "state-abc", now + 1000);
    expect(first).toEqual({ connectionId: CONN_ID, organizationId: ORG_ID, userId: "u1", verifier: "verifier-secreto" });
    expect(await store.consumeOauthState(admin, "state-abc", now + 2000)).toBeNull();
  });

  it("vencido (10 min) e desconhecido dão null", async () => {
    const db = new FakeDb();
    const admin = makeAdmin(db);
    const now = Date.parse("2026-12-16T12:00:00Z");
    await store.createOauthState(admin, {
      connectionId: CONN_ID, organizationId: ORG_ID, userId: "u1", state: "s1", verifier: "v", now,
    });
    expect(await store.consumeOauthState(admin, "s1", now + store.FX_STATE_TTL_MS + 1)).toBeNull();
    expect(await store.consumeOauthState(admin, "nunca-emitido", now)).toBeNull();
  });
});

describe("createTothFxClientForOrg", () => {
  const base = {
    id: CONN_ID,
    organization_id: ORG_ID,
    status: "connected",
    auth_mode: "oauth_fx",
    fx_base_url: ORIGIN,
    fx_ca_pem: null,
    fx_link_status: "linked",
  };

  async function withConn(patch: Row, creds = true) {
    const db = new FakeDb();
    db.rows("toth_connections").push({ ...base, ...patch });
    if (creds) {
      const { encryptSecret } = await import("../../supabase/functions/_shared/crypto");
      const id = await encryptSecret("app-id", KEY);
      const secret = await encryptSecret("app-secret", KEY);
      db.rows("toth_connection_secrets").push({
        connection_id: CONN_ID,
        fx_client_id_ciphertext: id.ciphertext,
        fx_client_id_nonce: id.nonce,
        fx_client_secret_ciphertext: secret.ciphertext,
        fx_client_secret_nonce: secret.nonce,
      });
    }
    return store.createTothFxClientForOrg(makeAdmin(db), ORG_ID, { fetchImpl: vi.fn() as unknown as typeof fetch });
  }

  it("conexão sem OAuth (caminho antigo) → not_oauth", async () => {
    const r = await withConn({ auth_mode: "legacy" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("not_oauth");
  });

  it("disjuntor aberto → para ANTES de qualquer chamada ao ERP", async () => {
    const r = await withConn({
      fx_breaker_until: new Date(Date.now() + 3_600_000).toISOString(),
      fx_breaker_reason: "forbidden",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("breaker_open");
      expect(r.message).toContain("forbidden");
    }
  });

  it("disjuntor já vencido não bloqueia", async () => {
    const r = await withConn({ fx_breaker_until: new Date(Date.now() - 1000).toISOString() });
    expect(r.ok).toBe(true);
  });

  it("sem vínculo concluído → not_linked", async () => {
    const r = await withConn({ fx_link_status: "link_required" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("not_linked");
  });

  it("sem credencial do aplicativo → no_credentials", async () => {
    const r = await withConn({}, false);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("no_credentials");
  });

  it("tudo certo → cliente pronto", async () => {
    const r = await withConn({});
    expect(r.ok).toBe(true);
  });

  it("origem interna gravada DIRETO pelo admin (RLS permite UPDATE) é recusada no uso — anti-SSRF", async () => {
    for (const origem of ["https://10.0.0.7:8443", "https://localhost:8443", "https://169.254.169.254"]) {
      const r = await withConn({ fx_base_url: origem });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("invalid_origin");
    }
  });

  it("validatedOrigin: público passa normalizado; interno e vazio viram null", () => {
    expect(store.validatedOrigin("https://cafejurere.ddns.net:8443/")).toBe("https://cafejurere.ddns.net:8443");
    expect(store.validatedOrigin("https://192.168.0.10")).toBeNull();
    expect(store.validatedOrigin(null)).toBeNull();
  });

  it("org sem conexão → no_connection", async () => {
    const r = await store.createTothFxClientForOrg(makeAdmin(new FakeDb()), ORG_ID);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("no_connection");
  });
});

describe("tripBreakerIfNeeded", () => {
  it("só abre para erro que exige gente; transitório e erro comum não abrem", async () => {
    const db = new FakeDb();
    db.rows("toth_connections").push({ id: CONN_ID });
    const admin = makeAdmin(db);
    expect(await store.tripBreakerIfNeeded(admin, CONN_ID, new fx.TothFxTransientError("rede", null))).toBe(false);
    expect(await store.tripBreakerIfNeeded(admin, CONN_ID, new Error("qualquer"))).toBe(false);
    expect(db.rows("toth_connections")[0].fx_breaker_until).toBeUndefined();

    expect(await store.tripBreakerIfNeeded(admin, CONN_ID, new fx.TothFxAuthError("sem acesso", "forbidden"))).toBe(true);
    const row = db.rows("toth_connections")[0];
    expect(row.fx_breaker_reason).toBe("forbidden");
    // 403 não derruba o vínculo: ele continua válido, o acesso é que foi negado
    expect(row.fx_link_status).toBeUndefined();
  });

  it("a mensagem gravada em last_error sai sem credencial", async () => {
    const db = new FakeDb();
    db.rows("toth_connections").push({ id: CONN_ID });
    const err = new fx.TothFxAuthError("falha: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def", "invalid_grant");
    await store.tripBreakerIfNeeded(makeAdmin(db), CONN_ID, err);
    expect(String(db.rows("toth_connections")[0].last_error)).not.toContain("eyJhbGciOiJIUzI1NiJ9");
  });
});
