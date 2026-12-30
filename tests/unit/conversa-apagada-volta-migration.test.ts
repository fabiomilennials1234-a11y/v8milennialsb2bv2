/**
 * 20280227110000 — conversa apagada volta quando o cliente escreve, sem
 * ressuscitar o histórico que o admin apagou. Roda a migration em PGlite.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

const DIR = path.resolve(__dirname, "../../supabase/migrations");
const NOME = "20280227110000_conversa_apagada_volta_com_mensagem_nova.sql";
const MIGRATION = readFileSync(path.join(DIR, NOME), "utf8");
const ROLLBACK = readFileSync(path.join(DIR, "rollback", NOME), "utf8");
const GATILHO = readFileSync(path.join(DIR, "20271115000000_whatsapp_unarchive_on_inbound.sql"), "utf8");
const PURGA = MIGRATION.split("$purga$")[1];

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const [ORG, ORG2, CAIXA, CAIXA2, ADMIN, ADMIN2, MEMBRO, MORTA] = [1, 2, 11, 12, 21, 22, 23, 13].map(id);
const FONE = "5511999990000";

let db: PGlite;

const msg = (o: Partial<Record<"inst" | "dir" | "via" | "ts" | "jid", string>> = {}) =>
  db.query(
    `INSERT INTO public.whatsapp_messages (organization_id, instance_id, phone_number, normalized_phone, remote_jid, direction, received_via, "timestamp")
     VALUES ($1,$2,$3,$3,$4,$5,$6,${o.ts ?? "now()"})`,
    [ORG, o.inst ?? CAIXA, FONE, o.jid ?? `${FONE}@s.whatsapp.net`, o.dir ?? "incoming", o.via ?? "webhook"],
  );
const conversa = (apagada: string, arquivada = "NULL") =>
  db.exec(`INSERT INTO public.whatsapp_conversations (organization_id, instance_id, phone_number, normalized_phone, deleted_at, archived_at)
           VALUES ('${ORG}','${CAIXA}','${FONE}','${FONE}',${apagada},${arquivada})`);
const estado = async () =>
  (await db.query<{ apagada: boolean; arquivada: boolean; marca: boolean }>(
    `SELECT deleted_at IS NOT NULL apagada, archived_at IS NOT NULL arquivada, historico_apagado_ate IS NOT NULL marca FROM public.whatsapp_conversations`,
  )).rows[0];
const como = (u: string) => db.exec(`SELECT set_config('t.uid','${u}',false)`);
const apagar = (inst: string, org: string) =>
  db.query(`SELECT public.soft_delete_whatsapp_conversation($1,$2,$3)`, [inst, FONE, org]);

async function banco() {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('t.uid',true),'')::uuid $$;
    CREATE TABLE public.admins(u uuid, o uuid);
    INSERT INTO public.admins VALUES ('${ADMIN}','${ORG}'),('${ADMIN2}','${ORG2}');
    CREATE FUNCTION public.is_org_admin(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.admins WHERE u = auth.uid() AND o = p) $$;
    CREATE FUNCTION public.assert_org_access(p uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM public.admins WHERE u = auth.uid() AND o = p)
         AND NOT (auth.uid() = '${MEMBRO}' AND p = '${ORG}') THEN RAISE EXCEPTION 'access_denied'; END IF; END $$;
    CREATE TABLE public.whatsapp_instances(id uuid PRIMARY KEY, organization_id uuid);
    INSERT INTO public.whatsapp_instances VALUES ('${CAIXA}','${ORG}'),('${CAIXA2}','${ORG2}');
    CREATE TABLE public.whatsapp_conversations(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, instance_id uuid NOT NULL,
      phone_number text NOT NULL, normalized_phone text, archived_at timestamptz, deleted_at timestamptz, deleted_by uuid,
      created_at timestamptz DEFAULT now(), UNIQUE (instance_id, phone_number));
    CREATE TABLE public.whatsapp_messages(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, instance_id uuid, phone_number text NOT NULL,
      normalized_phone text, remote_jid text NOT NULL, direction text NOT NULL, received_via text, is_group boolean DEFAULT false,
      edited boolean DEFAULT false, deleted_at timestamptz, "timestamp" timestamptz NOT NULL);
    CREATE FUNCTION public.get_unread_counts(p uuid[]) RETURNS bigint LANGUAGE sql STABLE AS $f$
      SELECT count(*) FROM public.whatsapp_conversations c WHERE NOT COALESCE((
     SELECT w.archived_at IS NOT NULL AND w.deleted_at IS NULL FROM public.whatsapp_conversations w WHERE w.id = c.id), false) $f$;`);
  await db.exec(GATILHO);
}

beforeEach(async () => {
  await banco();
  await db.exec(MIGRATION);
}, 30_000);

describe("mensagem recebida", () => {
  it("traz a conversa apagada de volta e guarda a data da exclusão", async () => {
    await conversa("now() - interval '1 hour'", "now() - interval '2 hours'");
    await msg();
    expect(await estado()).toEqual({ apagada: false, arquivada: false, marca: true });
  });

  it.each([
    ["resposta nossa", { dir: "outgoing" }],
    ["importação de histórico", { via: "history_sync" }],
    ["grupo", { jid: "1@g.us" }],
    ["mensagem anterior à exclusão", { ts: "now() - interval '2 hours'" }],
    ["mensagem em outra caixa", { inst: MORTA }],
  ])("%s não reabre", async (_n, o) => {
    await conversa("now() - interval '1 hour'");
    await msg(o);
    expect(await estado()).toEqual({ apagada: true, arquivada: false, marca: false });
  });

  it("arquivada continua reabrindo, sem marca de exclusão", async () => {
    await conversa("NULL", "now() - interval '1 hour'");
    await msg();
    expect(await estado()).toEqual({ apagada: false, arquivada: false, marca: false });
  });

  it("apagada de novo: vale a data mais nova", async () => {
    await conversa("now() - interval '3 days'");
    await msg({ ts: "now() - interval '2 days'" });
    await db.exec(`UPDATE public.whatsapp_conversations SET deleted_at = now() - interval '1 day'`);
    await msg();
    const { rows } = await db.query<{ ok: boolean }>(
      `SELECT historico_apagado_ate > now() - interval '25 hours' ok FROM public.whatsapp_conversations`);
    expect(rows[0].ok).toBe(true);
  });
});

it("purga: some só o que é anterior à exclusão, e a conversa que voltou fica", async () => {
  await conversa("now() - interval '31 days'");
  await db.exec(`DROP TRIGGER trg_unarchive_on_inbound ON public.whatsapp_messages`);
  await msg({ ts: "now() - interval '40 days'" });
  await db.exec(`UPDATE public.whatsapp_conversations SET historico_apagado_ate = deleted_at, deleted_at = NULL`);
  await msg({ ts: "now() - interval '1 day'" });
  await db.exec(PURGA);
  const { rows } = await db.query<{ m: number; c: number }>(
    `SELECT (SELECT count(*)::int FROM public.whatsapp_messages) m, (SELECT count(*)::int FROM public.whatsapp_conversations) c`);
  expect(rows[0]).toEqual({ m: 1, c: 1 });
});

it("purga: antes dos 30 dias não apaga nada", async () => {
  await conversa("now() - interval '10 days'");
  await msg({ ts: "now() - interval '11 days'" });
  await msg();
  await db.exec(PURGA);
  expect((await db.query(`SELECT 1 FROM public.whatsapp_messages`)).rows).toHaveLength(2);
});

it("purga: linha forjada por outra org não apaga mensagem alheia", async () => {
  await msg({ ts: "now() - interval '40 days'" });
  for (const col of ["deleted_at", "historico_apagado_ate"]) {
    await db.exec(`DELETE FROM public.whatsapp_conversations;
      INSERT INTO public.whatsapp_conversations (organization_id, instance_id, phone_number, ${col})
      VALUES ('${ORG2}','${CAIXA}','${FONE}', now() - interval '31 days')`);
    await db.exec(PURGA);
    expect((await db.query(`SELECT 1 FROM public.whatsapp_messages`)).rows).toHaveLength(1);
  }
});

it("usuário comum arquiva, mas não grava as colunas de exclusão", async () => {
  await conversa("NULL");
  await db.exec(`GRANT ALL ON public.whatsapp_conversations TO authenticated; SET ROLE authenticated`);
  try {
    await db.exec(`UPDATE public.whatsapp_conversations SET archived_at = now()`);
    for (const col of ["deleted_at", "historico_apagado_ate"]) {
      await expect(db.exec(`UPDATE public.whatsapp_conversations SET ${col} = now()`)).rejects.toThrow(/soft_delete/);
      await expect(db.exec(`INSERT INTO public.whatsapp_conversations (organization_id, instance_id, phone_number, ${col})
        VALUES ('${ORG}','${MORTA}','${FONE}', now())`)).rejects.toThrow(/soft_delete/);
    }
  } finally {
    await db.exec(`RESET ROLE`);
  }
  expect(await estado()).toEqual({ apagada: false, arquivada: true, marca: false });
});

it("linha apagada não muda de telefone nem de caixa, mas o upsert de arquivar passa", async () => {
  await conversa("now()");
  await db.exec(`GRANT ALL ON public.whatsapp_conversations TO authenticated; SET ROLE authenticated`);
  try {
    for (const troca of ["phone_number = '1'", "normalized_phone = NULL", `instance_id = '${MORTA}'`]) {
      await expect(db.exec(`UPDATE public.whatsapp_conversations SET ${troca}`)).rejects.toThrow(/soft_delete/);
    }
    await db.exec(`INSERT INTO public.whatsapp_conversations (organization_id, instance_id, phone_number, archived_at)
      VALUES ('${ORG}','${CAIXA}','${FONE}', now())
      ON CONFLICT (instance_id, phone_number) DO UPDATE SET organization_id = EXCLUDED.organization_id,
        instance_id = EXCLUDED.instance_id, phone_number = EXCLUDED.phone_number, archived_at = EXCLUDED.archived_at`);
  } finally {
    await db.exec(`RESET ROLE`);
  }
  expect(await estado()).toEqual({ apagada: true, arquivada: true, marca: false });
});

it("a função de apagar continua gravando quando chamada por usuário comum", async () => {
  await como(ADMIN);
  await db.exec(`GRANT USAGE ON SCHEMA auth TO authenticated; SET ROLE authenticated`);
  try { await apagar(CAIXA, ORG); } finally { await db.exec(`RESET ROLE`); }
  expect((await estado()).apagada).toBe(true);
});

describe("apagar conversa", () => {
  it("admin da org apaga, inclusive em caixa que já não existe", async () => {
    await como(ADMIN);
    await apagar(CAIXA, ORG);
    await apagar(MORTA, ORG);
    expect((await db.query(`SELECT 1 FROM public.whatsapp_conversations WHERE deleted_at IS NOT NULL`)).rows).toHaveLength(2);
  });

  it("membro não apaga", async () => {
    await como(MEMBRO);
    await expect(apagar(CAIXA, ORG)).rejects.toThrow(/administradores/);
  });

  it("admin de outra org não apaga: nem declarando a org alheia, nem a própria", async () => {
    await conversa("NULL");
    await db.exec(`INSERT INTO public.whatsapp_conversations (organization_id, instance_id, phone_number) VALUES ('${ORG}','${MORTA}','${FONE}')`);
    await como(ADMIN2);
    await expect(apagar(CAIXA, ORG)).rejects.toThrow(/access_denied/);
    await expect(apagar(CAIXA, ORG2)).rejects.toThrow(/não encontrada/);
    await expect(apagar(MORTA, ORG2)).rejects.toThrow(/não encontrada/);
    expect((await db.query(`SELECT 1 FROM public.whatsapp_conversations WHERE deleted_at IS NOT NULL`)).rows).toHaveLength(0);
  });

  it("anon não executa", async () => {
    const { rows } = await db.query<{ x: boolean }>(
      `SELECT has_function_privilege('anon','public.soft_delete_whatsapp_conversation(uuid,text,uuid)','EXECUTE') x`);
    expect(rows[0].x).toBe(false);
  });
});

it("contador deixa de somar conversa apagada", async () => {
  await conversa("now()");
  expect((await db.query<{ n: number }>(`SELECT public.get_unread_counts('{}')::int n`)).rows[0].n).toBe(0);
});

it("ao aplicar, volta só quem escreveu nos últimos 30 dias depois de apagada; reaplicar é inócuo", async () => {
  await banco();
  await db.exec(`DROP TRIGGER trg_unarchive_on_inbound ON public.whatsapp_messages`);
  await conversa("now() - interval '40 days'");
  await msg({ ts: "now() - interval '35 days'" });
  await db.exec(MIGRATION);
  expect((await estado()).apagada).toBe(true);
  await msg({ ts: "now() - interval '3 days'" });
  await db.exec(MIGRATION);
  expect(await estado()).toEqual({ apagada: false, arquivada: false, marca: true });
});

it("rollback devolve o gatilho antigo sem perder a marca", async () => {
  await db.exec(ROLLBACK);
  await conversa("now() - interval '1 hour'");
  await msg();
  expect(await estado()).toEqual({ apagada: true, arquivada: false, marca: false });
});
