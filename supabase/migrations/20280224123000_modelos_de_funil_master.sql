-- 20280224123000_modelos_de_funil_master.sql
-- ROLLBACK pareado: rollback/20280224123000_modelos_de_funil_master.sql
--
-- Modelos de funil que o MASTER aplica numa org nova: escolhe o modelo
-- (Opala, Mustang) e a variação, e o sistema cria todos os funis e etapas.
--
-- Hoje os conjuntos Opala/Mustang existem só como cópias à mão em cada org.
-- Esta migration guarda o desenho como dado (snapshot da org de referência
-- "Funil Milennials", 17/12/2026) para o master editar sem depender de uma
-- org viva.
--
-- Expand puro: 3 tabelas novas + 1 RPC. Nada existente muda.
--   funnel_models           modelo (Opala, Mustang)
--   funnel_model_pipelines  funis do modelo, com etapas e links em jsonb
--   funnel_model_variants   variação = subconjunto dos funis do modelo
--
-- Segurança: tabelas só para master (RLS). A RPC é SECURITY DEFINER, exige
-- is_master_user() e escreve só na org informada. anon sem EXECUTE.

CREATE TABLE IF NOT EXISTS public.funnel_models (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z0-9_]+$'),
  label       text NOT NULL,
  description text,
  color       text NOT NULL DEFAULT '#3b82f6',
  position    integer NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.funnel_model_pipelines (
  model_key   text NOT NULL REFERENCES public.funnel_models(key) ON DELETE CASCADE,
  key         text NOT NULL CHECK (key ~ '^[a-z0-9-]+$'),
  name        text NOT NULL,
  description text,
  icon        text NOT NULL DEFAULT 'kanban',
  color       text NOT NULL DEFAULT '#3b82f6',
  position    integer NOT NULL DEFAULT 0,
  -- [{stage_key,name,color,is_active,is_final_positive,is_final_negative,
  --   stage_role,requires_sale_value,target:{pipeline,stage_key}}], na ordem
  stages      jsonb NOT NULL CHECK (jsonb_typeof(stages) = 'array'),
  PRIMARY KEY (model_key, key)
);

CREATE TABLE IF NOT EXISTS public.funnel_model_variants (
  model_key     text NOT NULL REFERENCES public.funnel_models(key) ON DELETE CASCADE,
  key           text NOT NULL CHECK (key ~ '^[a-z0-9_]+$'),
  label         text NOT NULL,
  description   text,
  position      integer NOT NULL DEFAULT 0,
  pipeline_keys text[] NOT NULL CHECK (cardinality(pipeline_keys) > 0),
  PRIMARY KEY (model_key, key)
);

ALTER TABLE public.funnel_models          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.funnel_model_pipelines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.funnel_model_variants  ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS funnel_models_master ON public.funnel_models;
CREATE POLICY funnel_models_master ON public.funnel_models
  USING ((SELECT public.is_master_user()))
  WITH CHECK ((SELECT public.is_master_user()));

DROP POLICY IF EXISTS funnel_model_pipelines_master ON public.funnel_model_pipelines;
CREATE POLICY funnel_model_pipelines_master ON public.funnel_model_pipelines
  USING ((SELECT public.is_master_user()))
  WITH CHECK ((SELECT public.is_master_user()));

DROP POLICY IF EXISTS funnel_model_variants_master ON public.funnel_model_variants;
CREATE POLICY funnel_model_variants_master ON public.funnel_model_variants
  USING ((SELECT public.is_master_user()))
  WITH CHECK ((SELECT public.is_master_user()));

REVOKE ALL ON public.funnel_models, public.funnel_model_pipelines, public.funnel_model_variants FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.funnel_models, public.funnel_model_pipelines, public.funnel_model_variants TO authenticated;

COMMENT ON TABLE public.funnel_models IS
  'Modelos de funil aplicáveis por master a uma org (Opala, Mustang). Ver master_aplicar_modelo_de_funil.';

-- ── Semente ──────────────────────────────────────────────────────────────
-- Etapa: s=stage_key n=name c=color; o campos opcionais: inactive, fp, fn,
-- role, target. Expandido para o formato completo logo abaixo.

INSERT INTO public.funnel_models (key, label, description, color, position) VALUES
  ('opala',   'Opala',   'Captação e gestão de representantes: entrevista, parceria formalizada e carteira de representantes.', '#3b82f6', 0),
  ('mustang', 'Mustang', 'Operação comercial completa: reunião, propostas, confirmação, vendas e carteira de clientes.',        '#ef4444', 1)
ON CONFLICT (key) DO NOTHING;

CREATE TEMP TABLE _seed_funis (model_key text, key text, name text, color text, position int, stages jsonb);

INSERT INTO _seed_funis VALUES
('mustang','mustang-propostas','Mustang - Propostas','#ef4444',0,'[
  {"s":"novo_lead","n":"Novo Lead"},
  {"s":"esperando_resposta","n":"Esperando Resposta"},
  {"s":"nao_respondeu_automacao","n":"Não respondeu automação","inactive":true},
  {"s":"conversando","n":"Conversando"},
  {"s":"negociando","n":"Compromisso Marcado"},
  {"s":"proposta_enviada","n":"Proposta Enviada","fp":true,"c":"#22c55e","target":{"pipeline":"mustang-vendas","stage_key":"negociando_frio"}},
  {"s":"perdido_desqualificado","n":"Perdido/Desqualificado","fn":true,"role":"lost"},
  {"s":"futuro","n":"Futuro"},
  {"s":"sem_resposta","n":"Sem resposta"}]'),
('mustang','mustang-reuniao','Mustang - Reunião','#ef4444',1,'[
  {"s":"novo_lead","n":"Novo Lead"},
  {"s":"esperando_resposta","n":"Esperando Resposta"},
  {"s":"marcando_reuniao","n":"Marcando Reunião"},
  {"s":"reuniao_marcada","n":"Reunião Marcada","fp":true,"c":"#22c55e","role":"meeting_booked"},
  {"s":"perdido_desqualificado","n":"Perdido/Desqualificado","fn":true,"role":"lost"},
  {"s":"futuro","n":"Futuro"},
  {"s":"sem_resposta","n":"Sem resposta"}]'),
('mustang','mustang-confirmacao','Mustang - Confirmação','#ef4444',2,'[
  {"s":"confirmar_reuniao","n":"Confirmar reunião"},
  {"s":"remarcar","n":"Remarcar"},
  {"s":"reuniao_comparecida","n":"Reunião Comparecida"},
  {"s":"perdido_desqualificado","n":"Perdido / Desqualificado","fn":true,"role":"lost"}]'),
('mustang','mustang-vendas','Mustang - Vendas','#ef4444',3,'[
  {"s":"negociando_frio","n":"Negociando Frio"},
  {"s":"negociando_quente","n":"Negociando Quente"},
  {"s":"vendido","n":"Vendido","fp":true,"c":"#22c55e","role":"won"},
  {"s":"perdido_desqualificado","n":"Perdido / Desqualificado","fn":true,"role":"lost"},
  {"s":"futuro","n":"Futuro"}]'),
('mustang','mustang-carteira','Mustang - Carteira','#ef4444',4,'[
  {"s":"novo_lead","n":"Novo Cliente"},
  {"s":"campeao","n":"Campeão"},
  {"s":"cliente_fiel","n":"Cliente Fiel"},
  {"s":"resgate","n":"Resgate"},
  {"s":"inativos","n":"Inativos"},
  {"s":"bloqueados","n":"Bloqueados"}]'),
('opala','opala-marcando-entrevista','Opala - Marcando Entrevista','#3b82f6',0,'[
  {"s":"novo_representante","n":"Novo Representante"},
  {"s":"abordado","n":"Abordado"},
  {"s":"marcando_entrevista","n":"Marcando Entrevista"},
  {"s":"entrevista_marcada","n":"Entrevista Marcada","fp":true,"c":"#22c55e","role":"meeting_booked"},
  {"s":"perdido_desqualificado","n":"Perdido/Desqualificado","fn":true,"role":"lost"},
  {"s":"futuro","n":"Futuro"},
  {"s":"sem_resposta","n":"Sem resposta"}]'),
('opala','opala-confirmacao','Opala - Confirmação','#3b82f6',1,'[
  {"s":"confirmar_entrevista","n":"Confirmar entrevista"},
  {"s":"remarcar","n":"Remarcar"},
  {"s":"entrevista_comparecida","n":"Entrevista Comparecida"},
  {"s":"perdido_desqualificado","n":"Perdido / Desqualificado","fn":true,"role":"lost"}]'),
('opala','opala-formalizar-parceria','Opala - Formalizar Parceria','#3b82f6',2,'[
  {"s":"negociando","n":"Negociando"},
  {"s":"parceiro_formalizado","n":"Parceiro Formalizado"},
  {"s":"primeira_venda_realizada","n":"Primeira venda realizada"},
  {"s":"perdido","n":"Perdido","fn":true,"role":"lost"},
  {"s":"desqualificado","n":"Desqualificado","fn":true,"role":"lost"},
  {"s":"futuro","n":"Futuro"}]'),
('opala','opala-meus-representantes','Opala - Meus Representantes','#3b82f6',3,'[
  {"s":"representante_ativo","n":"Representante Ativo"},
  {"s":"representante_inativo","n":"Representante Inativo"}]');

INSERT INTO public.funnel_model_pipelines (model_key, key, name, description, icon, color, position, stages)
SELECT f.model_key, f.key, f.name, 'Modelo Milennials', 'kanban', f.color, f.position,
  (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'stage_key',         e.value->>'s',
      'name',              e.value->>'n',
      'color',             COALESCE(e.value->>'c', f.color),
      'is_active',         NOT COALESCE((e.value->>'inactive')::boolean, false),
      'is_final_positive', COALESCE((e.value->>'fp')::boolean, false),
      'is_final_negative', COALESCE((e.value->>'fn')::boolean, false),
      'stage_role',        COALESCE(e.value->>'role', 'open'),
      'target',            e.value->'target'
    )) ORDER BY e.ord)
   FROM jsonb_array_elements(f.stages) WITH ORDINALITY AS e(value, ord))
FROM _seed_funis f
ON CONFLICT (model_key, key) DO NOTHING;

DROP TABLE _seed_funis;

INSERT INTO public.funnel_model_variants (model_key, key, label, description, position, pipeline_keys) VALUES
  ('opala', 'com_reuniao', 'Com reunião',
   'Entrevista antes da parceria: Marcando Entrevista, Confirmação, Formalizar Parceria e Meus Representantes.', 0,
   ARRAY['opala-marcando-entrevista','opala-confirmacao','opala-formalizar-parceria','opala-meus-representantes']),
  ('opala', 'sem_reuniao', 'Sem reunião',
   'Vai direto à parceria: Formalizar Parceria e Meus Representantes.', 1,
   ARRAY['opala-formalizar-parceria','opala-meus-representantes']),
  ('mustang', 'completo', 'Completo',
   'Propostas, Reunião, Confirmação, Vendas e Carteira.', 0,
   ARRAY['mustang-propostas','mustang-reuniao','mustang-confirmacao','mustang-vendas','mustang-carteira']),
  ('mustang', 'sem_propostas', 'Sem Propostas',
   'Reunião, Confirmação, Vendas e Carteira.', 1,
   ARRAY['mustang-reuniao','mustang-confirmacao','mustang-vendas','mustang-carteira'])
ON CONFLICT (model_key, key) DO NOTHING;

-- ── RPC ──────────────────────────────────────────────────────────────────
-- Cria na org os funis da variação. Idempotente: funil que já existe na org
-- (mesmo slug, ou mesmo nome entre os ativos) é pulado e devolvido em
-- "skipped"; rodar de novo não duplica nada. Links entre funis são
-- resolvidos pelo slug do modelo, dentro do lote ou entre os funis já
-- existentes da org; sem destino, o link fica vazio.

CREATE OR REPLACE FUNCTION public.master_aplicar_modelo_de_funil(
  p_organization_id uuid,
  p_model_key       text,
  p_variant_key     text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_variant   public.funnel_model_variants%ROWTYPE;
  v_tpl       public.funnel_model_pipelines%ROWTYPE;
  v_pipe_key  text;
  v_pipe_id   uuid;
  v_order     integer;
  v_created   jsonb := '[]'::jsonb;
  v_skipped   jsonb := '[]'::jsonb;
  v_slug_ids  jsonb := '{}'::jsonb;
  v_stage     jsonb;
  v_pos       integer;
  v_target_id uuid;
BEGIN
  IF NOT public.is_master_user() THEN
    RAISE EXCEPTION 'access_denied: apenas master aplica modelo de funil' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_organization_id) THEN
    RAISE EXCEPTION 'organização % não existe', p_organization_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_variant
    FROM public.funnel_model_variants
   WHERE model_key = p_model_key AND key = p_variant_key;
  IF v_variant.key IS NULL THEN
    RAISE EXCEPTION 'modelo/variação inexistente: %/%', p_model_key, p_variant_key USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('funnel_model:' || p_organization_id::text));

  SELECT COALESCE(max(display_order), 0) INTO v_order
    FROM public.pipelines WHERE organization_id = p_organization_id;

  -- 1) funis e etapas, na ordem do modelo
  FOR v_tpl IN
    SELECT t.* FROM public.funnel_model_pipelines t
     WHERE t.model_key = p_model_key AND t.key = ANY (v_variant.pipeline_keys)
     ORDER BY t.position
  LOOP
    SELECT id INTO v_pipe_id FROM public.pipelines
     WHERE organization_id = p_organization_id
       AND (slug = v_tpl.key OR (is_active AND lower(name) = lower(v_tpl.name)))
     LIMIT 1;

    IF v_pipe_id IS NOT NULL THEN
      v_skipped := v_skipped || jsonb_build_object('key', v_tpl.key, 'name', v_tpl.name, 'reason', 'ja_existe');
      CONTINUE;
    END IF;

    v_order := v_order + 1;
    INSERT INTO public.pipelines (organization_id, name, slug, type, description, icon, color, display_order, is_active, config, created_by)
    VALUES (p_organization_id, v_tpl.name, v_tpl.key, 'custom', v_tpl.description, v_tpl.icon, v_tpl.color, v_order, true, '{}'::jsonb, auth.uid())
    RETURNING id INTO v_pipe_id;

    v_pos := 0;
    FOR v_stage IN SELECT value FROM jsonb_array_elements(v_tpl.stages) LOOP
      INSERT INTO public.pipeline_stages (
        organization_id, pipeline_id, pipeline_type, stage_key, name, color, position,
        is_active, is_final_positive, is_final_negative, stage_role
      ) VALUES (
        p_organization_id, v_pipe_id, NULL,
        v_stage->>'stage_key', v_stage->>'name', v_stage->>'color', v_pos,
        COALESCE((v_stage->>'is_active')::boolean, true),
        COALESCE((v_stage->>'is_final_positive')::boolean, false),
        COALESCE((v_stage->>'is_final_negative')::boolean, false),
        COALESCE(v_stage->>'stage_role', 'open')::public.stage_role
      );
      v_pos := v_pos + 1;
    END LOOP;

    v_slug_ids := v_slug_ids || jsonb_build_object(v_tpl.key, v_pipe_id);
    v_created  := v_created  || jsonb_build_object('id', v_pipe_id, 'key', v_tpl.key, 'name', v_tpl.name, 'slug', v_tpl.key);
  END LOOP;

  -- 2) links entre funis (só nas etapas recém-criadas)
  FOR v_tpl IN
    SELECT t.* FROM public.funnel_model_pipelines t
     WHERE t.model_key = p_model_key AND t.key = ANY (v_variant.pipeline_keys)
       AND v_slug_ids ? t.key
  LOOP
    FOR v_stage IN SELECT value FROM jsonb_array_elements(v_tpl.stages) WHERE value ? 'target' LOOP
      v_target_id := COALESCE(
        NULLIF(v_slug_ids ->> (v_stage->'target'->>'pipeline'), '')::uuid,
        (SELECT id FROM public.pipelines
          WHERE organization_id = p_organization_id AND slug = v_stage->'target'->>'pipeline')
      );
      CONTINUE WHEN v_target_id IS NULL;

      UPDATE public.pipeline_stages s
         SET target_pipeline_id = v_target_id,
             target_stage_id = (
               SELECT d.id FROM public.pipeline_stages d
                WHERE d.pipeline_id = v_target_id
                  AND d.stage_key = v_stage->'target'->>'stage_key')
       WHERE s.pipeline_id = (v_slug_ids ->> v_tpl.key)::uuid
         AND s.stage_key = v_stage->>'stage_key';
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
END;
$$;

REVOKE ALL ON FUNCTION public.master_aplicar_modelo_de_funil(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.master_aplicar_modelo_de_funil(uuid, text, text) TO authenticated;

COMMENT ON FUNCTION public.master_aplicar_modelo_de_funil(uuid, text, text) IS
  'Master-only. Cria na org os funis e etapas da variação de um modelo (Opala/Mustang). Idempotente: funil existente é pulado.';
