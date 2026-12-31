/**
 * 20280227120000 — a exclusão da conversa continua valendo depois que a caixa é
 * excluída e recriada com o mesmo número. Roda a migration em PGlite.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, expect, it } from "vitest";

const DIR = path.resolve(__dirname, "../../supabase/migrations");
const NOME = "20280227120000_exclusao_de_conversa_sobrevive_a_caixa.sql";
const MIGRATION = readFileSync(path.join(DIR, NOME), "utf8");
const ROLLBACK = readFileSync(path.join(DIR, "rollback", NOME), "utf8");

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const [ORG, ORG2, VELHA, NOVA, OUTRA, DE_FORA] = [1, 2, 11, 12, 13, 14].map(id);
const FONE = "5511999990000";
let db: PGlite;

const cortes = async (org = ORG) =>
  (await db.query<{ instance_id: string; dia: string }>(
    `SELECT instance_id, to_char(apagado_ate AT TIME ZONE 'UTC', 'YYYY-MM-DD') dia
       FROM public.cortes_de_historico($1, $2) ORDER BY 1`, [org, [FONE]])).rows;
const caixa = (inst: string, org: string, numero: string) =>
  db.exec(`INSERT INTO public.whatsapp_instances VALUES ('${inst}','${org}','${numero}')`);
const conversa = (inst: string, apagada: string, corte = "NULL", org = ORG) =>
  db.exec(`INSERT INTO public.whatsapp_conversations (organization_id, instance_id, normalized_phone, deleted_at, historico_apagado_ate)
           VALUES ('${org}','${inst}','${FONE}',${apagada},${corte})`);
/** Como o proxy e o gatilho de reap: lápide da caixa, depois o DELETE com CASCADE. */
const excluirCaixa = (inst: string) =>
  db.exec(`INSERT INTO public.whatsapp_instance_reap_queue SELECT organization_id, id, phone_number FROM public.whatsapp_instances WHERE id = '${inst}';
           DELETE FROM public.whatsapp_instances WHERE id = '${inst}'`);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA private;
    CREATE TABLE public.organizations(id uuid PRIMARY KEY);
    INSERT INTO public.organizations VALUES ('${ORG}'),('${ORG2}');
    CREATE FUNCTION public.assert_org_access(p uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
      IF p::text = current_setting('t.negada', true) THEN RAISE EXCEPTION 'access_denied'; END IF; END $$;
    CREATE TABLE public.whatsapp_instances(id uuid PRIMARY KEY, organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE, phone_number text);
    CREATE TABLE public.whatsapp_instance_reap_queue(organization_id uuid, instance_id uuid UNIQUE, phone_number text);
    CREATE TABLE public.whatsapp_conversations(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
      instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
      normalized_phone text, deleted_at timestamptz, historico_apagado_ate timestamptz);
    CREATE TABLE public.whatsapp_conversation_summary(organization_id uuid, instance_id uuid, normalized_phone text, last_message_time timestamptz);
    CREATE TABLE public.whatsapp_messages(organization_id uuid, normalized_phone text, lead_id uuid);
    CREATE TABLE public.conversation_summaries(organization_id uuid, lead_id uuid, instance_id uuid);`);
  await db.exec(MIGRATION);
  await caixa(VELHA, ORG, "+55 (11) 3000-0000");
}, 30_000);

it("caixa excluída e recriada com o mesmo número: o corte vale nas duas", async () => {
  await conversa(VELHA, "'2026-12-10Z'");
  await excluirCaixa(VELHA);
  await caixa(NOVA, ORG, "551130000000");
  expect(await cortes()).toEqual([{ instance_id: VELHA, dia: "2026-12-10" }, { instance_id: NOVA, dia: "2026-12-10" }]);
});

it("exclusão feita na caixa nova alcança as mensagens da antiga, mesmo após a purga da linha", async () => {
  await excluirCaixa(VELHA);
  await caixa(NOVA, ORG, "551130000000");
  await conversa(NOVA, "'2026-12-10Z'");
  const esperado = [{ instance_id: VELHA, dia: "2026-12-10" }, { instance_id: NOVA, dia: "2026-12-10" }];
  expect(await cortes()).toEqual(esperado);
  await db.exec(`DELETE FROM public.whatsapp_conversations`);
  expect(await cortes()).toEqual(esperado);
});

const previa = (inst: string, quando: string, org = ORG) =>
  db.exec(`INSERT INTO public.whatsapp_conversation_summary VALUES ('${org}','${inst}','${FONE}','${quando}')`);
const previas = async () =>
  (await db.query<{ instance_id: string }>(`SELECT instance_id FROM public.whatsapp_conversation_summary ORDER BY 1`)).rows.map((r) => r.instance_id);

it.each([
  ["proxy: conversa antes da caixa", async () => { await db.exec(`DELETE FROM public.whatsapp_conversations`); await excluirCaixa(VELHA); }],
  ["cascata: só a caixa", () => excluirCaixa(VELHA)],
])("prévia apagada não volta para a lista da caixa recriada (%s)", async (_n, excluir) => {
  await db.exec(`INSERT INTO public.whatsapp_instance_reap_queue VALUES ('${ORG}','${OUTRA}','551130000000')`);
  for (const c of [VELHA, OUTRA]) await previa(c, "2026-12-09Z");
  await previa(DE_FORA, "2026-12-09Z", ORG2);
  await conversa(VELHA, "'2026-12-10Z'");
  await excluir();
  expect(await previas()).toEqual([DE_FORA]);
});

it("purga da conversa leva a prévia; prévia de mensagem posterior fica", async () => {
  await previa(VELHA, "2026-12-09Z");
  await conversa(VELHA, "'2026-12-10Z'");
  await db.exec(`DELETE FROM public.whatsapp_conversations`);
  expect(await previas()).toEqual([]);
  await previa(VELHA, "2026-12-11Z");
  await conversa(VELHA, "'2026-12-10Z'");
  await db.exec(`DELETE FROM public.whatsapp_conversations`);
  expect(await previas()).toEqual([VELHA]);
});

it("apagar a conversa descarta o resumo da IA daquele lead e daquela caixa, e só ele", async () => {
  const [LEAD, LEAD2] = [31, 32].map(id);
  await db.exec(`INSERT INTO public.whatsapp_messages VALUES ('${ORG}','${FONE}','${LEAD}'),('${ORG}','${FONE}',NULL),('${ORG}','551','${LEAD2}');
    INSERT INTO public.conversation_summaries VALUES ('${ORG}','${LEAD}','${VELHA}'),('${ORG}','${LEAD}',NULL),
      ('${ORG}','${LEAD}','${OUTRA}'),('${ORG}','${LEAD2}','${VELHA}'),('${ORG2}','${LEAD}','${VELHA}')`);
  const restam = async () => (await db.query(`SELECT 1 FROM public.conversation_summaries`)).rows.length;
  await conversa(VELHA, "NULL");
  expect(await restam()).toBe(5);
  await db.exec(`UPDATE public.whatsapp_conversations SET deleted_at = now()`);
  expect(await restam()).toBe(3);
});

it("caixa de outro número ou de outra org não é cortada", async () => {
  await caixa(OUTRA, ORG, "551140000000");
  await caixa(DE_FORA, ORG2, "551130000000");
  await conversa(VELHA, "'2026-12-10Z'");
  expect(await cortes()).toEqual([{ instance_id: VELHA, dia: "2026-12-10" }]);
  expect(await cortes(ORG2)).toEqual([]);
});

it("caixa sem número não se mistura com outra sem número", async () => {
  await caixa(OUTRA, ORG, "");
  await caixa(NOVA, ORG, "");
  await conversa(OUTRA, "'2026-12-10Z'");
  expect(await cortes()).toEqual([{ instance_id: OUTRA, dia: "2026-12-10" }]);
});

it("vale a data mais nova entre as colunas e entre exclusões seguidas", async () => {
  await conversa(VELHA, "'2026-12-10Z'", "'2026-12-20Z'");
  await db.exec(`DELETE FROM public.whatsapp_conversations`);
  await conversa(VELHA, "'2026-12-05Z'");
  await db.exec(`DELETE FROM public.whatsapp_conversations`);
  expect(await cortes()).toEqual([{ instance_id: VELHA, dia: "2026-12-20" }]);
});

it("conversa que nunca foi apagada não deixa lápide", async () => {
  await conversa(VELHA, "NULL");
  await excluirCaixa(VELHA);
  expect(await cortes()).toEqual([]);
});

it("excluir a org não trava na lápide", async () => {
  await conversa(VELHA, "'2026-12-10Z'");
  await db.exec(`DELETE FROM public.organizations WHERE id = '${ORG}'`);
  expect((await db.query(`SELECT 1 FROM private.historico_apagado`)).rows).toHaveLength(0);
});

it("sem acesso à org, recusa; e ninguém lê a lápide direto", async () => {
  await db.exec(`SELECT set_config('t.negada','${ORG}',false)`);
  await expect(cortes()).rejects.toThrow(/access_denied/);
  const { rows } = await db.query<{ anon: boolean; auth: boolean; tab: boolean }>(`SELECT
    has_function_privilege('anon','public.cortes_de_historico(uuid,text[])','EXECUTE') anon,
    has_function_privilege('authenticated','public.cortes_de_historico(uuid,text[])','EXECUTE') auth,
    has_table_privilege('authenticated','private.historico_apagado','SELECT') tab`);
  expect(rows[0]).toEqual({ anon: false, auth: true, tab: false });
});

it("roda duas vezes e o rollback guarda as datas", async () => {
  await db.exec(MIGRATION);
  await conversa(VELHA, "'2026-12-10Z'");
  await excluirCaixa(VELHA);
  await db.exec(ROLLBACK);
  expect((await db.query(`SELECT 1 FROM private.historico_apagado`)).rows).toHaveLength(1);
});
