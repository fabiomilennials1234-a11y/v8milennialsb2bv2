-- 20280215000000_erp_aplicar_compras_bi_lote_grande.sql
--
-- CORREÇÃO DE DESEMPENHO de 20280214000000_erp_aplicar_compras_bi.sql.
--
-- Medido em produção no 1º ciclo real (export do Power BI, janela de 180 dias):
-- 3.215 CNPJs no lote -> a função passou de 170 s e estourou o tempo. O teste da
-- migration anterior usou 124 linhas e não pegava isto.
--
-- Causa: o casamento comparava `regexp_replace(v.value, ...) = bi.cnpj` direto
-- sobre `lead_custom_field_values`. Com o campo vindo de variável plpgsql o
-- Postgres não tem índice nem hash para essa expressão e repete a limpeza do
-- valor a cada comparação: lote x valores do campo.
--
-- Correção: CTE MATERIALIZED `lead_cnpj` (lead -> CNPJ limpo, uma passada pelo
-- índice de `field_id`) e hash join com o lote. Regra de negócio, parâmetros,
-- grants e retorno IDÊNTICOS aos da migration anterior. Só `CREATE OR REPLACE`.
--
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
  ), lead_cnpj AS MATERIALIZED (
    -- Uma passada só: lead -> CNPJ limpo. Sem isto o Postgres compara o lote inteiro
    -- com cada valor (regexp_replace por comparação) e um lote de ~3 mil CNPJs passa
    -- de 170 s. Aqui é um hash join sobre ~600 linhas da org.
    SELECT l.id AS lead_id, l.created_at, regexp_replace(v.value, '\D', '', 'g') AS cnpj
      FROM lead_custom_field_values v
      JOIN leads l ON l.id = v.lead_id AND l.organization_id = p_org AND l.deleted_at IS NULL
     WHERE v.field_id = v_campo_cnpj
  ), casado AS (
    SELECT lc.lead_id, lc.created_at, bi.cadastro, bi.ultima
      FROM bi
      JOIN lead_cnpj lc ON lc.cnpj = bi.cnpj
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
