// @vitest-environment node
/**
 * Migration 20280227100000 (o contador soma só o que a pessoa vê na lista) num
 * Postgres em memória (PGlite). whatsapp_readable_instance_ids entra literal.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../../supabase/migrations/${p}`, import.meta.url), "utf8");
const ARQUIVO = "20280227100000_contador_nao_lidas_respeita_o_recorte.sql";
const MIGRATION = read(ARQUIVO);
const ROLLBACK = read(`rollback/${ARQUIVO}`);
const ANTERIOR = read("20271103100000_unread_counts_por_conversa.sql");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ORG, ORG2, BOX, BOX_FECHADA, BOX_ORG2] = [1, 2, 11, 12, 21].map(id);
const [ANA, BIA, ADMIN, MASTER, INATIVO] = [101, 102, 103, 104, 105].map(id);
const tm = (u: string) => u.replace("-8000-", "-9000-");
const F = { ana: "21900000001", bia: "21900000002", semDono: "21900000003", semLead: "21900000004", co: "21900000005" };
const TODAS = Object.values(F).sort();

const db = new PGlite();

async function como<T>(user: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SELECT set_config('test.uid', '${user ?? ""}', false); SET ROLE authenticated;`);
  try {
    return await fn();
  } finally {
    await db.exec(`RESET ROLE; SELECT set_config('test.uid', '', false);`);
  }
}
const contar = (user: string | null, caixas: string[] = [BOX]) =>
  como(user, async () => {
    const r = await db.query<{ normalized_phone: string; unread: number }>(
      `SELECT normalized_phone, unread FROM public.get_unread_counts($1::uuid[]) ORDER BY 1`, [caixas]);
    return r.rows;
  });
const fones = async (user: string | null, caixas?: string[]) => (await contar(user, caixas)).map((l) => l.normalized_phone);
const total = (user: string, caixas: string[] = [BOX]) =>
  como(user, async () => (await db.query<{ t: number }>(`SELECT public.get_unread_total($1::uuid[]) t`, [caixas])).rows[0].t);
const permitir = (user: string, chave: string) =>
  db.query(`INSERT INTO public.member_feature_permissions VALUES ($1, $2, true)`, [tm(user), chave]);
const ler = (user: string, fone: string, marcada = false) =>
  db.query(
    `INSERT INTO public.conversation_read_state (organization_id, user_id, conversation_key, last_read_at, marked_unread)
     VALUES ($1, $2, $3, now(), $4)`, [ORG, user, `whatsapp:${BOX}:${fone}`, marcada]);

/** Recorta `CREATE [OR REPLACE] FUNCTION <nome>` até o fim do corpo. */
function funcao(arquivo: string, nome: string): string {
  const sql = read(arquivo);
  const inicio = sql.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION ${nome.replace(".", "\\.")}\\(`));
  if (inicio < 0) throw new Error(`${nome} não achada em ${arquivo}`);
  const resto = sql.slice(inicio);
  const tag = /AS\s+(\$\w*\$)/.exec(resto)!;
  const fim = resto.indexOf(tag[1], tag.index + tag[0].length) + tag[1].length;
  return `${resto.slice(0, fim)};`;
}

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA private; GRANT USAGE ON SCHEMA private TO authenticated;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.organizations (id uuid PRIMARY KEY, chat_restrict_to_owner boolean DEFAULT false);
    CREATE TABLE public.team_members (id uuid PRIMARY KEY, organization_id uuid, user_id uuid, role text, is_active boolean);
    CREATE TABLE public.master_users (user_id uuid);
    CREATE TABLE public.member_feature_permissions (team_member_id uuid, feature_key text, enabled boolean);
    CREATE TABLE public.whatsapp_instances (id uuid PRIMARY KEY, organization_id uuid);
    CREATE TABLE public.whatsapp_instance_allowed_members (whatsapp_instance_id uuid, team_member_id uuid);
    CREATE TABLE public.leads (id uuid PRIMARY KEY, organization_id uuid, normalized_phone text, deleted_at timestamptz,
      pre_sale_responsible_id uuid, sale_responsible_id uuid, sdr_id uuid, closer_id uuid);
    CREATE TABLE public.whatsapp_conversations (id uuid DEFAULT gen_random_uuid(), organization_id uuid, instance_id uuid,
      normalized_phone text, created_at timestamptz, archived_at timestamptz, deleted_at timestamptz);
    CREATE TABLE public.lead_owners (lead_id uuid, team_member_id uuid, role text);
    CREATE TABLE public.whatsapp_messages (organization_id uuid, instance_id uuid, normalized_phone text, direction text,
      deleted_at timestamptz, is_group boolean DEFAULT false, "timestamp" timestamptz);
    CREATE TABLE public.conversation_read_state (organization_id uuid, user_id uuid, conversation_key text,
      last_read_at timestamptz, marked_unread boolean DEFAULT false, UNIQUE (organization_id, user_id, conversation_key));
    CREATE FUNCTION public.is_master_user() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT EXISTS (SELECT 1 FROM public.master_users WHERE user_id = auth.uid()) $$;
    CREATE FUNCTION public.get_my_organization_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT id FROM public.organizations WHERE public.is_master_user()
      UNION SELECT organization_id FROM public.team_members WHERE user_id = auth.uid() AND is_active $$;
    CREATE FUNCTION public.my_team_member_id(p uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT id FROM public.team_members WHERE user_id = auth.uid() AND organization_id = p AND is_active LIMIT 1 $$;
    CREATE FUNCTION public.is_org_admin(p uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT public.is_master_user() OR EXISTS (SELECT 1 FROM public.team_members
        WHERE user_id = auth.uid() AND organization_id = p AND is_active AND role = 'admin') $$;
  `);
  await db.exec(funcao("20270926000000_caixa_unificada_lista_por_conjunto.sql", "public.whatsapp_readable_instance_ids"));
  await db.exec(funcao("20271116000000_lead_owners_n_donos.sql", "public.rls_lead_co_owned"));
  await db.exec(ANTERIOR);
  await db.exec(funcao("20271019000001_chat_unread_reply.sql", "public.get_unread_total"));

  await db.exec(`
    INSERT INTO public.organizations VALUES ('${ORG}'), ('${ORG2}');
    INSERT INTO public.team_members VALUES
      ('${tm(ANA)}','${ORG}','${ANA}','member',true), ('${tm(BIA)}','${ORG}','${BIA}','member',true),
      ('${tm(ADMIN)}','${ORG}','${ADMIN}','admin',true), ('${tm(INATIVO)}','${ORG}','${INATIVO}','member',false);
    INSERT INTO public.master_users VALUES ('${MASTER}');
    INSERT INTO public.whatsapp_instances VALUES ('${BOX}','${ORG}'), ('${BOX_FECHADA}','${ORG}'), ('${BOX_ORG2}','${ORG2}');
    INSERT INTO public.whatsapp_instance_allowed_members VALUES
      ('${BOX}','${tm(ANA)}'), ('${BOX}','${tm(BIA)}'), ('${BOX}','${tm(INATIVO)}'),
      ('${BOX_FECHADA}','${tm(BIA)}');
    INSERT INTO public.leads (id, organization_id, normalized_phone, sale_responsible_id) VALUES
      ('${id(301)}','${ORG}','${F.ana}','${tm(ANA)}'), ('${id(302)}','${ORG}','${F.bia}','${tm(BIA)}'),
      ('${id(303)}','${ORG}','${F.semDono}',NULL), ('${id(305)}','${ORG}','${F.co}','${tm(BIA)}'),
      -- mesmo número noutra org, da mesma pessoa: não abre a conversa daqui
      ('${id(306)}','${ORG2}','${F.bia}','${tm(ANA)}');
    INSERT INTO public.lead_owners VALUES ('${id(305)}','${tm(ANA)}','co');
    INSERT INTO public.whatsapp_messages (organization_id, instance_id, normalized_phone, direction, "timestamp")
      SELECT '${ORG}', '${BOX}', f, 'incoming', now() - interval '1 hour'
      FROM unnest(ARRAY['${TODAS.join("','")}']) f, generate_series(1, 2);
    INSERT INTO public.whatsapp_messages (organization_id, instance_id, normalized_phone, direction, "timestamp") VALUES
      ('${ORG}','${BOX_FECHADA}','${F.ana}','incoming', now() - interval '1 hour'),
      ('${ORG2}','${BOX_ORG2}','${F.ana}','incoming', now() - interval '1 hour');
  `);
});

afterAll(() => db.close());

beforeEach(async () => {
  await db.exec(`
    TRUNCATE public.whatsapp_conversations, public.conversation_read_state, public.member_feature_permissions;
    UPDATE public.organizations SET chat_restrict_to_owner = (id = '${ORG}');
    DROP FUNCTION IF EXISTS private.riofix_balcao_current_scope();
  `);
  await db.exec(MIGRATION);
});

describe("o defeito, antes da migration", () => {
  it("vendedor contava conversa de outro vendedor e de caixa que não lê", async () => {
    await db.exec(ROLLBACK);
    expect(await fones(ANA)).toEqual(TODAS);
    expect(await fones(ANA, [BOX_FECHADA])).toEqual([F.ana]);
  });
});

describe("org com recorte por responsável", () => {
  it("vendedor conta só os leads dele e os que divide", async () => {
    expect(await contar(ANA)).toEqual([
      { normalized_phone: F.ana, unread: 2 },
      { normalized_phone: F.co, unread: 2 },
    ]);
    expect(await total(ANA)).toBe(4);
    expect(await fones(BIA)).toEqual([F.bia, F.co]);
  });

  it("leads.view_unassigned soma o lead sem dono, não o número sem lead", async () => {
    await permitir(ANA, "leads.view_unassigned");
    expect(await fones(ANA)).toEqual([F.ana, F.semDono, F.co]);
  });

  it("admin, master e leads.view_all contam tudo", async () => {
    await permitir(ANA, "leads.view_all");
    for (const quem of [ANA, ADMIN, MASTER]) expect(await fones(quem)).toEqual(TODAS);
  });

  it("lead apagado não abre a conversa", async () => {
    await db.exec(`UPDATE public.leads SET deleted_at = now() WHERE normalized_phone = '${F.ana}'`);
    try {
      expect(await fones(ANA)).toEqual([F.co]);
    } finally {
      await db.exec(`UPDATE public.leads SET deleted_at = NULL`);
    }
  });

  it("marcar como não lida conta 1, e só na conversa que a pessoa vê", async () => {
    await ler(ANA, F.ana, true);
    await ler(ANA, F.bia, true);
    await ler(ANA, F.co);
    expect(await contar(ANA)).toEqual([{ normalized_phone: F.ana, unread: 1 }]);
  });
});

describe("conversa arquivada e apagada", () => {
  const conversa = (fone: string, criada: string, arquivada: string | null, apagada: string | null = null, caixa = BOX) =>
    db.query(
      `INSERT INTO public.whatsapp_conversations (organization_id, instance_id, normalized_phone, created_at, archived_at, deleted_at)
       VALUES ($1, $2, $3, $4, $5, $6)`, [ORG, caixa, fone, criada, arquivada, apagada]);

  it("arquivada não conta, nem para o admin, e volta a contar quando desarquivada", async () => {
    await conversa(F.ana, "2026-01-01", "2026-01-02");
    expect(await fones(ANA)).toEqual([F.co]);
    expect(await fones(ADMIN)).toEqual(TODAS.filter((f) => f !== F.ana));
    await db.exec(`UPDATE public.whatsapp_conversations SET archived_at = NULL`);
    expect(await fones(ANA)).toEqual([F.ana, F.co]);
  });

  it("com duas linhas vale a mais nova, e a de outra caixa não interfere", async () => {
    await conversa(F.ana, "2026-01-01", "2026-01-02");
    await conversa(F.ana, "2026-01-03", null);
    await conversa(F.co, "2026-01-01", "2026-01-02", null, BOX_FECHADA);
    expect(await fones(ANA)).toEqual([F.ana, F.co]);
  });

  it("apagada continua contando, mesmo arquivada", async () => {
    await conversa(F.ana, "2026-01-01", null, "2026-01-02");
    await conversa(F.co, "2026-01-01", "2026-01-02", "2026-01-02");
    expect(await fones(ANA)).toEqual([F.ana, F.co]);
  });
});

describe("caixa e org", () => {
  it("caixa sem permissão não conta, mesmo pedida", async () => {
    expect(await fones(ANA, [BOX_FECHADA])).toEqual([]);
    expect(await fones(ADMIN, [BOX_FECHADA])).toEqual([F.ana]);
  });

  it("caixa de outra org, membro inativo e sessão sem usuário: nada", async () => {
    expect(await fones(ADMIN, [BOX_ORG2])).toEqual([]);
    expect(await fones(INATIVO)).toEqual([]);
    expect(await fones(null)).toEqual([]);
    expect(await fones(ANA, [])).toEqual([]);
  });

  it("pessoa em duas orgs: o recorte de uma não vale para a outra", async () => {
    const outro = tm(ANA).replace("-9000-", "-9100-");
    await db.exec(`
      INSERT INTO public.team_members VALUES ('${outro}','${ORG2}','${ANA}','member',true);
      INSERT INTO public.whatsapp_instance_allowed_members VALUES ('${BOX_ORG2}','${outro}');
      INSERT INTO public.whatsapp_messages (organization_id, instance_id, normalized_phone, direction, "timestamp")
        VALUES ('${ORG2}','${BOX_ORG2}','${F.semLead}','incoming', now());`);
    try {
      expect(await fones(ANA, [BOX, BOX_ORG2])).toEqual([F.ana, F.ana, F.semLead, F.co]);
    } finally {
      await db.exec(`
        DELETE FROM public.team_members WHERE id = '${outro}';
        DELETE FROM public.whatsapp_instance_allowed_members WHERE team_member_id = '${outro}';
        DELETE FROM public.whatsapp_messages WHERE instance_id = '${BOX_ORG2}' AND normalized_phone = '${F.semLead}';`);
    }
  });

  it("org sem recorte: vendedor conta tudo da caixa dele", async () => {
    await db.exec(`UPDATE public.organizations SET chat_restrict_to_owner = false`);
    expect(await fones(ANA)).toEqual(TODAS);
  });
});

describe("objetos que só existem em prod", () => {
  it("balcão da Riofix não fica sob recorte", async () => {
    await db.exec(`CREATE FUNCTION private.riofix_balcao_current_scope() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS
      $$ SELECT CASE WHEN auth.uid() = '${ANA}' THEN '${ORG}'::uuid END $$`);
    expect(await fones(ANA)).toEqual(TODAS);
    expect(await fones(BIA)).toEqual([F.bia, F.co]);
  });

  it("onde há views private.*, migration e rollback leem delas", async () => {
    const tabelas = ["conversation_read_state", "whatsapp_messages", "leads"];
    await db.exec(tabelas.map((t) => `CREATE VIEW private.${t} AS SELECT * FROM public.${t};`).join("\n"));
    const corpo = async () =>
      (await db.query<{ s: string }>(`SELECT prosrc s FROM pg_proc WHERE proname = 'get_unread_counts'`)).rows[0].s;
    try {
      await db.exec(MIGRATION);
      for (const t of tabelas) {
        expect(await corpo()).toContain(`FROM private.${t} `);
        expect(await corpo()).not.toContain(`FROM public.${t} `);
      }
      expect(await fones(ANA)).toEqual([F.ana, F.co]);
      await db.exec(ROLLBACK);
      expect(await corpo()).not.toMatch(/FROM public\.(conversation_read_state|whatsapp_messages) /);
    } finally {
      await db.exec(tabelas.map((t) => `DROP VIEW private.${t};`).join("\n"));
    }
  });
});

it("com o recorte strict instalado e sem as views, a migration aborta", async () => {
  await db.exec(`CREATE FUNCTION private.strict_lead_member_orgs() RETURNS uuid[] LANGUAGE sql AS $$ SELECT '{}'::uuid[] $$`);
  try {
    await expect(db.exec(MIGRATION)).rejects.toThrow(/fora das views private/);
  } finally {
    await db.exec(`DROP FUNCTION private.strict_lead_member_orgs()`);
  }
});

it("a função auxiliar não é executável por nenhum papel da API", async () => {
  await expect(
    como(ANA, () => db.query(`SELECT * FROM private.escopo_de_nao_lidas($1::uuid[])`, [[BOX]])),
  ).rejects.toThrow(/permission denied/);
});
