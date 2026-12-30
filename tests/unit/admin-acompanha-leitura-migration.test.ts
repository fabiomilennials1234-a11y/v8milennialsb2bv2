// @vitest-environment node
/**
 * Migration 20280227090000 ("a equipe lê, o admin acompanha") num Postgres em
 * memória (PGlite). Entram literais: normalize_brazilian_phone e is_master_user
 * (baseline), leads_vivos_do_numero, whatsapp_readable_instance_ids,
 * mark_conversation_read / mark_conversation_unread e o escopo por responsável
 * (can_see_chat_scope → chat_scope_for_recipient).
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const ARQUIVO = "20280227090000_admin_acompanha_leitura_da_equipe.sql";
const MIGRATION = read(`supabase/migrations/${ARQUIVO}`);
const ROLLBACK = read(`supabase/migrations/rollback/${ARQUIVO}`);

/** Recorta `CREATE OR REPLACE FUNCTION <nome>` até o fim do corpo. */
function funcao(arquivo: string, assinatura: string): string {
  const sql = read(`supabase/migrations/${arquivo}`);
  const inicio = sql.indexOf(`CREATE OR REPLACE FUNCTION ${assinatura}`);
  if (inicio < 0) throw new Error(`${assinatura} não achada em ${arquivo}`);
  const resto = sql.slice(inicio);
  const tag = /AS\s+(\$\w*\$)/.exec(resto)!;
  const fim = resto.indexOf(tag[1], tag.index + tag[0].length) + tag[1].length;
  return `${resto.slice(0, fim)};`;
}

const BASELINE = "20260101000000_baseline_prod_schema.sql";
const UNREAD = "20271019000001_chat_unread_reply.sql";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const ORG2 = id(2);
const BOX = id(11);
const BOX_RESTRITA = id(12);
const BOX_ORG2 = id(21);
const CANAL_IG = id(31);
const [ANA, CARLOS, BIA, INATIVO, MASTER, ADMIN2] = [101, 102, 103, 104, 105, 201].map(id);
const tm = (user: string) => user.replace("-8000-", "-9000-");
const LEAD = id(301);
/** Como a chave real: DDD + número, já por normalize_brazilian_phone. */
const FONE = "21999990001";
const FONE_CRU = "5521999990001";
const CHAVE = `whatsapp:${BOX}:${FONE}`;

const db = new PGlite();

async function como<T>(user: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SELECT set_config('test.uid', '${user ?? ""}', false); SET ROLE ${user ? "authenticated" : "service_role"};`);
  try {
    return await fn();
  } finally {
    await db.exec(`RESET ROLE; SELECT set_config('test.uid', '', false);`);
  }
}
const abrir = (user: string, box = BOX, fone = FONE) =>
  como(user, () => db.query(`SELECT public.mark_conversation_read($1, $2)`, [box, fone]));
const upsert = (user: string, chave: string, quando = "now()", org = ORG) =>
  como(user, () =>
    db.query(
      `INSERT INTO public.conversation_read_state (organization_id, user_id, conversation_key, last_read_at)
       VALUES ($1, $2, $3, ${quando})
       ON CONFLICT (organization_id, user_id, conversation_key) DO UPDATE SET last_read_at = EXCLUDED.last_read_at`,
      [org, user, chave],
    ),
  );
async function leitores(chave = CHAVE): Promise<string[]> {
  const r = await db.query<{ user_id: string }>(
    `SELECT user_id FROM public.conversation_read_state WHERE conversation_key = $1 ORDER BY user_id`, [chave]);
  return r.rows.map((l) => l.user_id);
}

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA private;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.uid', true), '')::uuid $$;

    CREATE TYPE public.app_role AS ENUM ('admin', 'member');
    CREATE TABLE public.organizations (id uuid PRIMARY KEY, name text, feature_flags jsonb NOT NULL DEFAULT '{}', chat_restrict_to_owner boolean DEFAULT false);
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    CREATE TABLE public.member_feature_permissions (team_member_id uuid, feature_key text, enabled boolean);
    CREATE TABLE public.whatsapp_conversation_summary (organization_id uuid, instance_id uuid, normalized_phone text, lead_id uuid,
      PRIMARY KEY (organization_id, instance_id, normalized_phone));
    CREATE TABLE public.team_members (id uuid PRIMARY KEY, organization_id uuid, user_id uuid, role public.app_role, is_active boolean DEFAULT true);
    CREATE TABLE public.master_users (user_id uuid, is_active boolean DEFAULT true);
    CREATE TABLE public.whatsapp_instances (id uuid PRIMARY KEY, organization_id uuid);
    CREATE TABLE public.whatsapp_instance_allowed_members (whatsapp_instance_id uuid, team_member_id uuid);
    CREATE TABLE public.messaging_channels (id uuid PRIMARY KEY, organization_id uuid);
    CREATE TABLE public.leads (id uuid PRIMARY KEY, organization_id uuid, normalized_phone text, deleted_at timestamptz,
      pre_sale_responsible_id uuid, sale_responsible_id uuid, sdr_id uuid, closer_id uuid, responsible_id uuid);
    CREATE TABLE public.lead_phones (lead_id uuid, organization_id uuid, normalized_phone text, deleted_at timestamptz);
    CREATE TABLE public.lead_owners (lead_id uuid, team_member_id uuid, role text);
    CREATE TABLE public.lead_social_identities (organization_id uuid, lead_id uuid, channel_type text, external_user_id text);
    CREATE TABLE public.conversation_read_state (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, user_id uuid NOT NULL,
      conversation_key text NOT NULL, last_read_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      marked_unread boolean NOT NULL DEFAULT false,
      UNIQUE (organization_id, user_id, conversation_key));

    CREATE FUNCTION public.get_my_organization_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT organization_id FROM public.team_members WHERE user_id = auth.uid() AND is_active $$;
    CREATE FUNCTION public.is_org_admin(p uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT EXISTS (SELECT 1 FROM public.team_members WHERE user_id = auth.uid() AND organization_id = p AND is_active AND role = 'admin') $$;

    ALTER TABLE public.conversation_read_state ENABLE ROW LEVEL SECURITY;
  `);
  const master = funcao(BASELINE, `"public"."is_master_user"`).replace("'public', 'extensions'", "'public'");
  await db.exec(master);
  await db.exec(`
    CREATE POLICY own ON public.conversation_read_state TO authenticated
      USING ((SELECT public.is_master_user()) OR (user_id = auth.uid() AND organization_id IN (SELECT public.get_my_organization_ids())))
      WITH CHECK ((SELECT public.is_master_user()) OR (user_id = auth.uid() AND organization_id IN (SELECT public.get_my_organization_ids())));
  `);
  await db.exec(funcao(BASELINE, `"public"."normalize_brazilian_phone"`));
  await db.exec(funcao("20280102000000_numero_compartilhado_escolha_e_vinculo_anterior.sql", "private.leads_vivos_do_numero"));
  await db.exec(funcao("20271021000013_isolate_whatsapp_notifications.sql", "public.whatsapp_readable_instance_ids"));
  await db.exec(funcao("20271126000000_avisos_a_todos_os_donos_e_owner_includes.sql", "private.chat_scope_for_recipient"));
  await db.exec(funcao("20271021000013_isolate_whatsapp_notifications.sql", "public.can_see_chat_scope"));
  await db.exec(funcao(UNREAD, "public.mark_conversation_read"));
  await db.exec(funcao(UNREAD, "public.mark_conversation_unread"));
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // reaplicável
}, 60_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(`
    TRUNCATE public.organizations, public.team_members, public.master_users, public.whatsapp_instances,
      public.whatsapp_instance_allowed_members, public.messaging_channels, public.leads, public.lead_phones,
      public.lead_owners, public.lead_social_identities, public.whatsapp_conversation_summary, public.conversation_read_state;
    INSERT INTO public.organizations VALUES ('${ORG}', 'Riofix', '{"admin_acompanha_leitura": true}'), ('${ORG2}', 'Outra', '{}');
    INSERT INTO public.team_members VALUES
      ('${tm(ANA)}', '${ORG}', '${ANA}', 'member', true),
      ('${tm(CARLOS)}', '${ORG}', '${CARLOS}', 'admin', true),
      ('${tm(BIA)}', '${ORG}', '${BIA}', 'admin', true),
      ('${tm(INATIVO)}', '${ORG}', '${INATIVO}', 'admin', false),
      ('${tm(ADMIN2)}', '${ORG2}', '${ADMIN2}', 'admin', true);
    INSERT INTO public.master_users VALUES ('${MASTER}', true);
    INSERT INTO public.whatsapp_instances VALUES ('${BOX}', '${ORG}'), ('${BOX_RESTRITA}', '${ORG}'), ('${BOX_ORG2}', '${ORG2}');
    INSERT INTO public.whatsapp_instance_allowed_members VALUES ('${BOX}', '${tm(ANA)}');
    INSERT INTO public.messaging_channels VALUES ('${CANAL_IG}', '${ORG}');
    INSERT INTO public.leads (id, organization_id, normalized_phone) VALUES ('${LEAD}', '${ORG}', public.normalize_brazilian_phone('${FONE_CRU}'));
  `);
});

describe("quem limpa o não lida de quem", () => {
  it("vendedora abre: some para ela e para os admins ativos", async () => {
    await abrir(ANA);
    expect(await leitores()).toEqual([ANA, CARLOS, BIA]);
  });

  it("admin abre: some para o outro admin, nunca para a vendedora", async () => {
    await abrir(CARLOS);
    expect(await leitores()).toEqual([CARLOS, BIA]);
  });

  it("conta master não propaga", async () => {
    await abrir(MASTER);
    expect(await leitores()).toEqual([MASTER]);
  });

  it("org sem a flag fica como era", async () => {
    await db.exec(`UPDATE public.organizations SET feature_flags = '{}'`);
    await abrir(ANA);
    expect(await leitores()).toEqual([ANA]);
  });

  it("webhook (service_role) não dispara propagação", async () => {
    await como(null, () => db.query(
      `INSERT INTO public.conversation_read_state (organization_id, user_id, conversation_key) VALUES ($1, $2, $3)`, [ORG, ANA, CHAVE]));
    expect(await leitores()).toEqual([ANA]);
  });
});

describe("admin responsável pelo lead", () => {
  const colunas = ["pre_sale_responsible_id", "sale_responsible_id", "sdr_id", "closer_id", "responsible_id"];
  it.each(colunas)("%s: continua não lida até ele abrir", async (coluna) => {
    await db.exec(`UPDATE public.leads SET ${coluna} = '${tm(CARLOS)}'`);
    await abrir(ANA);
    expect(await leitores()).toEqual([ANA, BIA]);
    await abrir(CARLOS);
    expect(await leitores()).toEqual([ANA, CARLOS, BIA]);
  });

  it("co-dono também é protegido", async () => {
    await db.exec(`INSERT INTO public.lead_owners VALUES ('${LEAD}', '${tm(CARLOS)}', 'co')`);
    await abrir(BIA);
    expect(await leitores()).toEqual([BIA]);
  });

  it.each([
    ["telefone do cadastro foi trocado", "21988887777"],
    ["cadastro gravado com 0 no DDD", "021999990001"],
  ])("%s: vale o lead vinculado à conversa", async (_nome, telefone) => {
    await db.exec(`UPDATE public.leads SET sale_responsible_id = '${tm(CARLOS)}', normalized_phone = '${telefone}';
      INSERT INTO public.whatsapp_conversation_summary VALUES ('${ORG}', '${BOX}', '${FONE}', '${LEAD}')`);
    await abrir(ANA);
    expect(await leitores()).toEqual([ANA, BIA]);
  });

  it("vale pelo telefone de contato do lead", async () => {
    await db.exec(`UPDATE public.leads SET normalized_phone = NULL, sale_responsible_id = '${tm(CARLOS)}';
      INSERT INTO public.lead_phones VALUES ('${LEAD}', '${ORG}', '${FONE}', NULL);`);
    await abrir(ANA);
    expect(await leitores()).toEqual([ANA, BIA]);
  });
});

describe("marca d'água e lembrete manual", () => {
  const linha = async (user: string) => (await db.query<{ t: string; marked_unread: boolean; futuro: boolean }>(
    `SELECT last_read_at::text t, marked_unread, last_read_at > now() AS futuro FROM public.conversation_read_state WHERE user_id = $1`, [user])).rows[0];

  it("não recua a leitura do admin", async () => {
    await upsert(CARLOS, CHAVE);
    const antes = await linha(CARLOS);
    await upsert(ANA, CHAVE, "now() - interval '1 day'");
    expect((await linha(CARLOS)).t).toBe(antes.t);
  });

  it("regravar sem avançar não propaga", async () => {
    await upsert(ANA, CHAVE);
    await db.exec(`DELETE FROM public.conversation_read_state WHERE user_id <> '${ANA}'`);
    await upsert(ANA, CHAVE, "now() - interval '1 hour'");
    expect(await leitores()).toEqual([ANA]);
  });

  it("data futura do cliente é limitada a agora", async () => {
    await upsert(ANA, CHAVE, "now() + interval '1 year'");
    expect((await linha(CARLOS)).futuro).toBe(false);
  });

  it("'marcar como não lida' do admin sobrevive à leitura de outro", async () => {
    await como(CARLOS, () => db.query(`SELECT public.mark_conversation_unread($1, $2)`, [BOX, FONE]));
    expect(await leitores()).toEqual([CARLOS]);
    await abrir(ANA);
    expect((await linha(CARLOS)).marked_unread).toBe(true);
  });
});

describe("outros canais", () => {
  it("WhatsApp oficial propaga e respeita o responsável", async () => {
    await db.exec(`UPDATE public.leads SET sale_responsible_id = '${tm(CARLOS)}'`);
    const chave = `whatsapp_oficial:${BOX}:${FONE_CRU}`;
    await upsert(ANA, chave);
    expect(await leitores(chave)).toEqual([ANA, BIA]);
  });

  it("oficial vinculado por identidade, sem telefone no lead, respeita o responsável", async () => {
    const chave = `whatsapp_oficial:${BOX}:${FONE_CRU}`;
    await db.exec(`UPDATE public.leads SET sale_responsible_id = '${tm(CARLOS)}', normalized_phone = NULL;
      INSERT INTO public.lead_social_identities VALUES ('${ORG}', '${LEAD}', 'whatsapp', '${FONE_CRU}')`);
    await upsert(ANA, chave);
    expect(await leitores(chave)).toEqual([ANA, BIA]);
  });

  it("Instagram propaga e respeita o responsável pela identidade social", async () => {
    const chave = `instagram:${CANAL_IG}:17841400000000000`;
    await db.exec(`UPDATE public.leads SET sale_responsible_id = '${tm(CARLOS)}';
      INSERT INTO public.lead_social_identities VALUES ('${ORG}', '${LEAD}', 'instagram', '17841400000000000')`);
    await upsert(ANA, chave);
    expect(await leitores(chave)).toEqual([ANA, BIA]);
  });
});

describe("isolamento", () => {
  it.each([
    ["caixa que a pessoa não lê", `whatsapp:${BOX_RESTRITA}:${FONE}`],
    ["oficial em caixa que a pessoa não lê", `whatsapp_oficial:${BOX_RESTRITA}:${FONE_CRU}`],
    ["caixa de outra org", `whatsapp:${BOX_ORG2}:${FONE}`],
    ["chave malformada", `whatsapp:unknown:${FONE}`],
    ["sem interlocutor", `whatsapp:${BOX}:`],
    ["canal inexistente", `instagram:${BOX}:123`],
  ])("%s: grava a própria, não propaga", async (_nome, chave) => {
    await upsert(ANA, chave);
    expect(await leitores(chave)).toEqual([ANA]);
  });

  describe("org que restringe o chat ao responsável", () => {
    const IG = `instagram:${CANAL_IG}:17841400000000000`;
    beforeEach(() => db.exec(`UPDATE public.organizations SET chat_restrict_to_owner = true;
      INSERT INTO public.lead_social_identities VALUES ('${ORG}', '${LEAD}', 'instagram', '17841400000000000')`));

    it.each([["WhatsApp", CHAVE], ["Instagram", IG]])("%s: conversa de outro não propaga; a própria propaga", async (_n, chave) => {
      await upsert(ANA, chave);
      expect(await leitores(chave)).toEqual([ANA]);
      await db.exec(`UPDATE public.leads SET sdr_id = '${tm(ANA)}'`);
      await upsert(ANA, chave, "now()");
      expect(await leitores(chave)).toEqual([ANA, CARLOS, BIA]);
    });

    it("conversa visível só pelo vínculo com o lead propaga", async () => {
      await db.exec(`UPDATE public.leads SET sdr_id = '${tm(ANA)}', normalized_phone = '21988887777';
        INSERT INTO public.whatsapp_conversation_summary VALUES ('${ORG}', '${BOX}', '${FONE}', '${LEAD}')`);
      await abrir(ANA);
      expect(await leitores()).toEqual([ANA, CARLOS, BIA]);
    });
  });

  it("nada chega a admin de outra org", async () => {
    await db.exec(`UPDATE public.organizations SET feature_flags = '{"admin_acompanha_leitura": true}'`);
    await abrir(ANA);
    expect(await leitores()).not.toContain(ADMIN2);
  });

  it("nenhum papel da API executa as funções", async () => {
    const r = await db.query<{ n: number }>(`
      SELECT count(*)::int n FROM pg_proc p, unnest(ARRAY['anon','authenticated','service_role']) papel
      WHERE p.pronamespace = 'private'::regnamespace
        AND p.proname IN ('caixa_da_chave_de_conversa','leads_da_chave_de_conversa','admins_que_acompanham_leitura','pode_ler_chave_de_conversa',
                          'fn_admin_acompanha_leitura','aplicar_leitura_da_equipe_aos_admins')
        AND has_function_privilege(papel, p.oid, 'EXECUTE')`);
    expect(r.rows[0].n).toBe(0);
  });
});

it("falha na propagação não impede a própria leitura", async () => {
  await db.exec(`ALTER TABLE public.lead_owners RENAME TO lead_owners_x`);
  try {
    await abrir(ANA);
    expect(await leitores()).toEqual([ANA]);
  } finally {
    await db.exec(`ALTER TABLE public.lead_owners_x RENAME TO lead_owners`);
  }
});

describe("limpeza única", () => {
  const limpar = () => db.query<{ n: number }>(`SELECT private.aplicar_leitura_da_equipe_aos_admins('${ORG}') n`);

  it("leva admins até a leitura da equipe, protege o responsável, ignora o resto e é idempotente", async () => {
    const semDono = `whatsapp:${BOX}:21999990002`;
    const soMarcada = `whatsapp:${BOX}:21999990003`;
    const soMaster = `whatsapp:${BOX}:21999990004`;
    await db.exec(`UPDATE public.leads SET sale_responsible_id = '${tm(CARLOS)}';
      INSERT INTO public.conversation_read_state (organization_id, user_id, conversation_key, marked_unread) VALUES
        ('${ORG}', '${ANA}', '${CHAVE}', false), ('${ORG}', '${ANA}', '${semDono}', false),
        ('${ORG}', '${ANA}', '${soMarcada}', true), ('${ORG}', '${MASTER}', '${soMaster}', false);`);
    expect((await limpar()).rows[0].n).toBe(3);
    expect(await leitores()).toEqual([ANA, BIA]);
    expect(await leitores(semDono)).toEqual([ANA, CARLOS, BIA]);
    expect(await leitores(soMarcada)).toEqual([ANA]);
    expect(await leitores(soMaster)).toEqual([MASTER]);
    expect((await limpar()).rows[0].n).toBe(0);
  });

  it("protege o responsável pelo vínculo da conversa e tolera chave antiga sem caixa", async () => {
    await db.exec(`UPDATE public.leads SET sale_responsible_id = '${tm(CARLOS)}', normalized_phone = '21988887777';
      INSERT INTO public.whatsapp_conversation_summary VALUES ('${ORG}', '${BOX}', '${FONE}', '${LEAD}');
      INSERT INTO public.conversation_read_state (organization_id, user_id, conversation_key) VALUES
        ('${ORG}', '${ANA}', '${CHAVE}'), ('${ORG}', '${ANA}', 'whatsapp:unknown:${FONE}');`);
    await limpar();
    expect(await leitores()).toEqual([ANA, BIA]);
  });

  it("recusa org sem a flag", async () => {
    await db.exec(`UPDATE public.organizations SET feature_flags = '{}'`);
    await expect(limpar()).rejects.toThrow(/sem a flag/);
  });
});

it("rollback remove tudo e a migration volta a aplicar", async () => {
  await db.exec(ROLLBACK);
  await abrir(ANA);
  expect(await leitores()).toEqual([ANA]);
  await db.exec(MIGRATION);
});
