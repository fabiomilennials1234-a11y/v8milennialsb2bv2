-- 20280214000000_erp_aplicar_compras_bi.sql
--
-- Integração ERP (via Power BI) → Torque: marca como comprador o lead que
-- comprou DEPOIS de entrar no CRM. Quem chama é o n8n, uma vez por dia, com a
-- lista de clientes e datas lida do modelo semântico do Power BI.
--
-- A regra mora aqui, no banco, e não no n8n: ela precisa ser a mesma sempre,
-- ter teste, rodar numa transação só e ser idempotente. O n8n só transporta.
--
-- ── Regra ────────────────────────────────────────────────────────────────
--   • Casamento: CNPJ/CPF (só dígitos) do BI = valor do campo personalizado
--     `p_campo_cnpj` ("CNPJ:") do lead. `leads` não tem coluna de CNPJ.
--   • Elegível: data da última compra > dia (fuso de São Paulo) em que o lead
--     foi criado. Cliente antigo que já aparecia no BI e não comprou depois do
--     lead NÃO é marcado.
--   • Tipo: cadastro no ERP >= dia do lead → cliente NOVO; senão ANTIGO. Decide
--     a etapa de destino (`p_etapa_novo` / `p_etapa_antigo`).
--   • Efeito, por lead elegível:
--       1. move a entrada MAIS RECENTE do lead no funil `p_pipeline` (se o lead
--          já está numa das duas etapas de venda, não move). Com as duas
--          etapas NULL não move: só etiqueta + data, e quem decide o destino é
--          o fluxo da org disparado pela etiqueta (ex.: "Compra confirmada");
--       2. aplica a etiqueta `p_tag`;
--       3. grava `p_campo_data` (data) com a maior data já vista.
--   • Move com `stage_id` E `stage_key` no SET: os gatilhos `UPDATE OF stage_key`
--     (evento de etapa, histórico, closed_at) olham a lista do SET, não o que o
--     BEFORE espelha. `SET stage_id` sozinho não deixa rastro.
--   • Idempotente: repetir o mesmo lote não muda nada (etiqueta ON CONFLICT, data
--     só cresce, lead já vendido não é movido de novo).
--
-- `p_dry_run = true` devolve o mesmo resumo sem escrever nada.
--
-- Segurança: SECURITY DEFINER escreve em várias tabelas da org, por isso só o
-- service_role executa (n8n usa a chave de serviço do projeto). Nada de
-- anon/authenticated. A org vem como parâmetro e todo acesso é filtrado por ela.
--
-- Formato de `p_compras`: [{"cnpj":"09591788000122","cadastro":"2009-08-12",
--                           "ultima_compra":"2026-12-03"}, ...]
-- Linhas sem `ultima_compra` (cadastrado e nunca comprou), CNPJ com tamanho
-- diferente de 11/14 e CNPJ só de zeros são ignoradas e contadas no resumo.

CREATE OR REPLACE FUNCTION public.erp_aplicar_compras_bi(
  p_org           uuid,
  p_pipeline      uuid,
  p_etapa_novo    text,    -- NULL nas duas = só etiqueta + data (o fluxo da org move)
  p_etapa_antigo  text,
  p_tag           text,
  p_compras       jsonb,
  p_campo_cnpj    text    DEFAULT 'CNPJ:',
  p_campo_data    text    DEFAULT 'Data da última compra',
  p_dry_run       boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_tz          constant text := 'America/Sao_Paulo';
  v_campo_cnpj  uuid;
  v_campo_data  uuid;
  v_tag         uuid;
  v_novo_id     uuid;
  v_novo_key    text;
  v_antigo_id   uuid;
  v_antigo_key  text;
  v_move        boolean;
  v_recebidos   int;
  v_validos     int;
  v_resumo      jsonb;
BEGIN
  IF p_compras IS NULL OR jsonb_typeof(p_compras) <> 'array' THEN
    RAISE EXCEPTION 'p_compras deve ser um array JSON' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = p_org) THEN
    RAISE EXCEPTION 'organização % não existe', p_org USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_campo_cnpj FROM lead_custom_fields
   WHERE organization_id = p_org AND field_name = p_campo_cnpj;
  IF v_campo_cnpj IS NULL THEN
    RAISE EXCEPTION 'campo personalizado "%" não existe na org', p_campo_cnpj USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_tag FROM tags WHERE organization_id = p_org AND name = p_tag;
  IF v_tag IS NULL THEN
    RAISE EXCEPTION 'etiqueta "%" não existe na org', p_tag USING ERRCODE = '22023';
  END IF;

  -- Modo só-etiqueta: as duas etapas nulas. A etiqueta aciona o fluxo da org
  -- (ex.: "Compra confirmada"), que decide para onde o card vai.
  IF (p_etapa_novo IS NULL) <> (p_etapa_antigo IS NULL) THEN
    RAISE EXCEPTION 'informe as duas etapas ou nenhuma' USING ERRCODE = '22023';
  END IF;
  v_move := p_etapa_novo IS NOT NULL;

  IF v_move THEN
    SELECT id, stage_key INTO v_novo_id, v_novo_key FROM pipeline_stages
     WHERE pipeline_id = p_pipeline AND organization_id = p_org AND name = p_etapa_novo;
    SELECT id, stage_key INTO v_antigo_id, v_antigo_key FROM pipeline_stages
     WHERE pipeline_id = p_pipeline AND organization_id = p_org AND name = p_etapa_antigo;
    IF v_novo_id IS NULL OR v_antigo_id IS NULL THEN
      RAISE EXCEPTION 'etapa "%" ou "%" não existe no funil', p_etapa_novo, p_etapa_antigo USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Campo de data: cria na primeira execução. Fica na org, não no lead.
  IF NOT p_dry_run THEN
    INSERT INTO lead_custom_fields (organization_id, field_name, field_type, is_required, display_order)
    SELECT p_org, p_campo_data, 'date', false,
           COALESCE((SELECT max(display_order) FROM lead_custom_fields WHERE organization_id = p_org), 0) + 1
    ON CONFLICT (organization_id, field_name) DO NOTHING;
  END IF;
  SELECT id INTO v_campo_data FROM lead_custom_fields
   WHERE organization_id = p_org AND field_name = p_campo_data;

  v_recebidos := jsonb_array_length(p_compras);

  WITH entrada AS (
    SELECT regexp_replace(COALESCE(e->>'cnpj', ''), '\D', '', 'g') AS cnpj,
           NULLIF(e->>'cadastro', '')::date                          AS cadastro,
           NULLIF(e->>'ultima_compra', '')::date                     AS ultima
      FROM jsonb_array_elements(p_compras) e
  ), bi AS (
    SELECT cnpj, min(cadastro) AS cadastro, max(ultima) AS ultima
      FROM entrada
     WHERE ultima IS NOT NULL
       AND length(cnpj) IN (11, 14)
       AND cnpj !~ '^0+$'
     GROUP BY cnpj
  )
  SELECT count(*) INTO v_validos FROM bi;

  WITH entrada AS (
    SELECT regexp_replace(COALESCE(e->>'cnpj', ''), '\D', '', 'g') AS cnpj,
           NULLIF(e->>'cadastro', '')::date                          AS cadastro,
           NULLIF(e->>'ultima_compra', '')::date                     AS ultima
      FROM jsonb_array_elements(p_compras) e
  ), bi AS (
    SELECT cnpj, min(cadastro) AS cadastro, max(ultima) AS ultima
      FROM entrada
     WHERE ultima IS NOT NULL
       AND length(cnpj) IN (11, 14)
       AND cnpj !~ '^0+$'
     GROUP BY cnpj
  ), casado AS (
    SELECT l.id AS lead_id, l.created_at, bi.cadastro, bi.ultima
      FROM bi
      JOIN lead_custom_field_values v
        ON v.field_id = v_campo_cnpj
       AND regexp_replace(v.value, '\D', '', 'g') = bi.cnpj
      JOIN leads l
        ON l.id = v.lead_id AND l.organization_id = p_org AND l.deleted_at IS NULL
  ), elegivel AS (
    SELECT c.lead_id, c.ultima,
           CASE WHEN c.cadastro IS NOT NULL
                 AND c.cadastro >= (c.created_at AT TIME ZONE v_tz)::date
                THEN 'novo' ELSE 'antigo' END AS tipo,
           (SELECT pe.id FROM pipeline_entries pe
             WHERE pe.lead_id = c.lead_id AND pe.pipeline_id = p_pipeline
             ORDER BY pe.created_at DESC LIMIT 1)                       AS entry_id,
           EXISTS (SELECT 1 FROM pipeline_entries pe
                    WHERE pe.lead_id = c.lead_id AND pe.pipeline_id = p_pipeline
                      AND pe.stage_id IN (v_novo_id, v_antigo_id))      AS ja_vendido
      FROM casado c
     WHERE c.ultima > (c.created_at AT TIME ZONE v_tz)::date
  ), mov AS (
    UPDATE pipeline_entries pe
       SET stage_id         = CASE a.tipo WHEN 'novo' THEN v_novo_id  ELSE v_antigo_id  END,
           stage_key        = CASE a.tipo WHEN 'novo' THEN v_novo_key ELSE v_antigo_key END,
           stage_changed_at = now()
      FROM elegivel a
     WHERE NOT p_dry_run
       AND v_move
       AND a.entry_id IS NOT NULL
       AND NOT a.ja_vendido
       AND pe.id = a.entry_id
    RETURNING a.lead_id
  ), tg AS (
    INSERT INTO lead_tags (lead_id, tag_id)
    SELECT a.lead_id, v_tag FROM elegivel a WHERE NOT p_dry_run
    ON CONFLICT (lead_id, tag_id) DO NOTHING
    RETURNING lead_id
  ), dt AS (
    INSERT INTO lead_custom_field_values (lead_id, field_id, value)
    SELECT a.lead_id, v_campo_data, a.ultima::text FROM elegivel a
     WHERE NOT p_dry_run AND v_campo_data IS NOT NULL
    ON CONFLICT (lead_id, field_id) DO UPDATE
       SET value = GREATEST(lead_custom_field_values.value, EXCLUDED.value),
           updated_at = now()
     WHERE lead_custom_field_values.value < EXCLUDED.value
    RETURNING lead_id
  )
  SELECT jsonb_build_object(
           'casados',        (SELECT count(*) FROM casado),
           'elegiveis',      (SELECT count(*) FROM elegivel),
           'ja_vendidos',    (SELECT count(*) FROM elegivel WHERE ja_vendido),
           'sem_entrada',    (SELECT count(*) FROM elegivel WHERE entry_id IS NULL),
           'a_mover',        (SELECT count(*) FROM elegivel WHERE v_move AND entry_id IS NOT NULL AND NOT ja_vendido),
           'movidos',        (SELECT count(*) FROM mov),
           'tags_novas',     (SELECT count(*) FROM tg),
           'datas_gravadas', (SELECT count(*) FROM dt),
           'detalhe',        COALESCE((SELECT jsonb_agg(jsonb_build_object(
                                 'lead_id', lead_id, 'tipo', tipo, 'ultima_compra', ultima,
                                 'acao', CASE WHEN NOT v_move THEN 'so_etiqueta'
                                              WHEN entry_id IS NULL THEN 'sem_entrada'
                                              WHEN ja_vendido THEN 'ja_vendido' ELSE 'mover' END)
                               ORDER BY ultima DESC) FROM elegivel), '[]'::jsonb)
         )
    INTO v_resumo;

  RETURN v_resumo || jsonb_build_object(
    'dry_run',   p_dry_run,
    'recebidos', v_recebidos,
    'validos',   v_validos,
    'ignorados', v_recebidos - v_validos
  );
END
$fn$;

COMMENT ON FUNCTION public.erp_aplicar_compras_bi(uuid, uuid, text, text, text, jsonb, text, text, boolean) IS
  'Marca como comprador (etapa + etiqueta + data) o lead que comprou depois de entrar no CRM, a partir de CNPJ e datas vindos do ERP/Power BI. Idempotente. Só service_role. Ver cabeçalho da migration.';

REVOKE ALL ON FUNCTION public.erp_aplicar_compras_bi(uuid, uuid, text, text, text, jsonb, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_aplicar_compras_bi(uuid, uuid, text, text, text, jsonb, text, text, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';
