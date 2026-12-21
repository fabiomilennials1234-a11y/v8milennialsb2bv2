// Cobrança · editar o vencimento de um título em aberto (20280226120000) num
// Postgres real (PGlite). GRANT/RLS do banco real ficam com o pgTAP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const TORQUE = 'b2ad1ffb-e136-4356-846b-9f210f902573';
const U_ADMIN = id(1);
const U_MEMBRO = id(2);
const TM_ADMIN = id(11);
const TM_MEMBRO = id(12);

const MIGRATIONS = [
  '20271212000000_cobranca_fundacao',
  '20271212000010_cobranca_endurecer_acl',
  '20271213000000_cobranca_regua',
  '20271214000000_cobranca_colunas_da_regua',
  '20280118010000_cobranca_trilhas_colunas_manuais_e_prazo',
  '20280120030000_cobranca_entrada_no_vencimento',
  '20280121000000_cobranca_importar_responsavel_e_observacoes',
  '20280121010000_cobranca_ordem_das_colunas',
  '20280123003000_cobranca_promessa_destino_e_prazo',
  '20280126000000_cobranca_pagamento_por_titulo',
];
const NOVA = '20280226120000_cobranca_titulo_editar_vencimento';

async function setup() {
  const db = new PGlite();
  await db.exec(read('./fixtures/cobranca-baseline.sql'));
  await db.exec(`
    INSERT INTO organizations (id, name, slug) VALUES ('${TORQUE}', 'TorqueCRM', 'torquecrm');
    INSERT INTO team_members (id, organization_id, user_id, name, role) VALUES
      ('${TM_ADMIN}', '${TORQUE}', '${U_ADMIN}', 'Admin', 'admin'),
      ('${TM_MEMBRO}', '${TORQUE}', '${U_MEMBRO}', 'Membro', 'member');
  `);
  for (const m of MIGRATIONS) await db.exec(read(`../../supabase/migrations/${m}.sql`));
  await db.exec(`
    INSERT INTO member_feature_permissions (team_member_id, feature_key, enabled) VALUES
      ('${TM_MEMBRO}', 'cobranca.view', true);
  `);
  await db.exec(read(`../../supabase/migrations/${NOVA}.sql`));
  return db;
}

async function as(db, uid) {
  await db.exec(`RESET ROLE; SET test.uid = '${uid}'; SET test.role = 'authenticated'; SET ROLE authenticated;`);
}
async function asPostgres(db) {
  await db.exec(`RESET ROLE; SET test.uid = ''; SET test.role = '';`);
}
const one = async (db, sql) => (await db.query(sql)).rows[0];
const val = async (db, sql) => Object.values(await one(db, sql))[0];

async function devedor(db, titulos) {
  await as(db, U_ADMIN);
  const inad = await val(db, `SELECT cobranca_inadimplente_salvar('${TORQUE}', NULL,
    '${JSON.stringify({ nome: 'Devedor Exemplo', telefone: '5548999990001', titulos }).replace(/'/g, "''")}'::jsonb)`);
  const t = await one(db, `SELECT id FROM cobranca_titulos WHERE inadimplente_id = '${inad}' ORDER BY numero LIMIT 1`);
  return { inad, titulo: t.id };
}

const venc = (db, titulo) => val(db, `SELECT vencimento::text FROM cobranca_titulos WHERE id = '${titulo}'`);
const editar = (db, titulo, data, motivo = null) =>
  val(db, `SELECT cobranca_titulo_vencimento_editar('${titulo}', '${data}', ${motivo ? `'${motivo}'` : 'NULL'})::text`);

const TITULOS = [{ numero: '0802.03', valor: 214.96, vencimento: '2026-12-21' }];

test('muda o vencimento do título em aberto e registra de/para/motivo no histórico', async () => {
  const db = await setup();
  try {
    const d = await devedor(db, TITULOS);
    assert.equal(await editar(db, d.titulo, '2026-12-28', 'cliente pediu mais uma semana'), '2026-12-28');
    assert.equal(await venc(db, d.titulo), '2026-12-28');

    const ev = await one(db, `SELECT dados FROM cobranca_eventos WHERE inadimplente_id = '${d.inad}' AND tipo = 'titulo_vencimento_alterado'`);
    assert.equal(ev.dados.de, '2026-12-21');
    assert.equal(ev.dados.para, '2026-12-28');
    assert.equal(ev.dados.numero, '0802.03');
    assert.equal(ev.dados.motivo, 'cliente pediu mais uma semana');
  } finally {
    await db.close();
  }
});

test('mesma data não grava nada; motivo em branco vira nulo', async () => {
  const db = await setup();
  try {
    const d = await devedor(db, TITULOS);
    assert.equal(await editar(db, d.titulo, '2026-12-21'), '2026-12-21');
    assert.equal(await val(db, `SELECT count(*)::int FROM cobranca_eventos WHERE tipo = 'titulo_vencimento_alterado'`), 0);

    await editar(db, d.titulo, '2026-12-22', '   ');
    const ev = await one(db, `SELECT dados FROM cobranca_eventos WHERE tipo = 'titulo_vencimento_alterado'`);
    assert.equal(ev.dados.motivo, null);
  } finally {
    await db.close();
  }
});

test('recusa data inválida, título fechado e título do ERP — sem gravar', async () => {
  const db = await setup();
  try {
    const d = await devedor(db, [...TITULOS, { numero: '0802.04', valor: 10, vencimento: '2026-12-21' }]);
    await assert.rejects(editar(db, d.titulo, '1999-01-01'), /data de vencimento válida/);
    await assert.rejects(db.query(`SELECT cobranca_titulo_vencimento_editar('${d.titulo}', NULL)`), /data de vencimento válida/);

    await asPostgres(db);
    await db.exec(`UPDATE cobranca_titulos SET origem = 'erp' WHERE id = '${d.titulo}'`);
    await as(db, U_ADMIN);
    await assert.rejects(editar(db, d.titulo, '2026-12-28'), /muda no ERP/);

    await asPostgres(db);
    await db.exec(`UPDATE cobranca_titulos SET origem = 'manual', status = 'cancelado' WHERE id = '${d.titulo}'`);
    await as(db, U_ADMIN);
    await assert.rejects(editar(db, d.titulo, '2026-12-28'), /Só título em aberto/);

    assert.equal(await venc(db, d.titulo), '2026-12-21');
    assert.equal(await val(db, `SELECT count(*)::int FROM cobranca_eventos WHERE tipo = 'titulo_vencimento_alterado'`), 0);
  } finally {
    await db.close();
  }
});

test('quem só visualiza não edita; anon não executa', async () => {
  const db = await setup();
  try {
    const d = await devedor(db, TITULOS);
    await as(db, U_MEMBRO);
    await assert.rejects(editar(db, d.titulo, '2026-12-28'));
    assert.equal(await venc(db, d.titulo), '2026-12-21');

    await asPostgres(db);
    assert.equal(
      await val(db, `SELECT has_function_privilege('anon', 'public.cobranca_titulo_vencimento_editar(uuid, date, text)', 'EXECUTE')`),
      false,
    );
  } finally {
    await db.close();
  }
});

test('rollback pareado remove a RPC e o tipo de evento', async () => {
  const db = await setup();
  try {
    const d = await devedor(db, TITULOS);
    await editar(db, d.titulo, '2026-12-28');
    await asPostgres(db);
    await db.exec(read(`../../supabase/migrations/rollback/${NOVA}.sql`));
    assert.equal(await val(db, `SELECT count(*)::int FROM pg_proc WHERE proname = 'cobranca_titulo_vencimento_editar'`), 0);
    assert.equal(await val(db, `SELECT count(*)::int FROM cobranca_eventos WHERE tipo = 'titulo_vencimento_alterado'`), 0);
  } finally {
    await db.close();
  }
});
