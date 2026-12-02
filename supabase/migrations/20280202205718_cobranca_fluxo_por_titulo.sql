-- A etapa individual é opcional. Títulos existentes e novos seguem a etapa
-- do caso até que alguém os mova individualmente ou como grupo no quadro.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.cobranca_etapas ADD CONSTRAINT cobranca_etapas_org_id UNIQUE (organization_id, id);
ALTER TABLE public.cobranca_titulos ADD COLUMN etapa_individual_id uuid;
ALTER TABLE public.cobranca_titulos ADD CONSTRAINT cobranca_titulos_etapa_na_org
  FOREIGN KEY (organization_id, etapa_individual_id) REFERENCES public.cobranca_etapas (organization_id, id)
  ON DELETE SET NULL (etapa_individual_id);
CREATE INDEX cobranca_titulos_etapa_individual ON public.cobranca_titulos (organization_id, etapa_individual_id)
  WHERE etapa_individual_id IS NOT NULL;

CREATE OR REPLACE VIEW public.cobranca_titulos_saldo WITH (security_invoker = true) AS
SELECT t.id, t.organization_id, t.inadimplente_id, t.origem, t.numero, t.descricao,
       t.valor, t.vencimento, t.status, t.pago_em,
       COALESCE(p.pago, 0)::numeric(14, 2) AS valor_pago,
       CASE WHEN t.status = 'aberto' THEN GREATEST(t.valor - COALESCE(p.pago, 0), 0)
            ELSE 0 END::numeric(14, 2) AS saldo,
       t.created_at, t.etapa_individual_id
  FROM public.cobranca_titulos t
  LEFT JOIN LATERAL (SELECT sum(pg.valor) AS pago FROM public.cobranca_pagamentos pg WHERE pg.titulo_id = t.id) p ON true;

CREATE FUNCTION private.cobranca_fluxo_por_titulo(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = p_org
                   AND o.feature_flags -> 'cobranca_por_titulo' = 'true'::jsonb);
$fn$;

CREATE FUNCTION public.cobranca_fluxo_titulos(p_org uuid, p_apos uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  PERFORM private.cobranca_exigir(p_org, 'view');
  IF NOT private.cobranca_fluxo_por_titulo(p_org) THEN
    RAISE EXCEPTION 'O fluxo por título não está habilitado nesta organização.' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM (
      SELECT t.id, t.inadimplente_id, t.origem, t.numero, t.descricao, t.valor, t.vencimento,
             t.status, t.pago_em, t.valor_pago, t.saldo, COALESCE(t.etapa_individual_id, c.etapa_id) AS etapa_id
        FROM public.cobranca_titulos_saldo t
        JOIN public.cobranca_casos c ON c.organization_id = t.organization_id
         AND c.inadimplente_id = t.inadimplente_id AND c.encerrado_em IS NULL
        JOIN public.cobranca_inadimplentes i ON i.id = c.inadimplente_id AND i.arquivado_em IS NULL
       WHERE t.organization_id = p_org AND t.saldo > 0 AND (p_apos IS NULL OR t.id > p_apos)
       ORDER BY t.id LIMIT 500
    ) x), '[]'::jsonb);
END
$fn$;

CREATE FUNCTION private.cobranca_validar_movimento_titulos(
  p_caso public.cobranca_casos, p_titulos uuid[], p_origem uuid, p_destino uuid
)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $fn$
BEGIN
  IF p_caso.id IS NULL OR p_caso.encerrado_em IS NOT NULL THEN
    RAISE EXCEPTION 'O caso não está em aberto.' USING ERRCODE = 'PT409';
  END IF;
  IF p_origem IS NULL OR p_origem = p_destino OR NOT EXISTS (
    SELECT 1 FROM public.cobranca_etapas e WHERE e.id = p_destino
      AND e.organization_id = p_caso.organization_id AND e.papel = 'aberta'
  ) THEN
    RAISE EXCEPTION 'Escolha outra etapa aberta da cobrança.' USING ERRCODE = 'PT422';
  END IF;
  IF COALESCE(cardinality(p_titulos), 0) = 0 OR cardinality(p_titulos) <> (
    SELECT count(*) FROM public.cobranca_titulos_saldo t WHERE t.id = ANY(p_titulos)
      AND t.organization_id = p_caso.organization_id AND t.inadimplente_id = p_caso.inadimplente_id
      AND t.saldo > 0 AND COALESCE(t.etapa_individual_id, p_caso.etapa_id) = p_origem
  ) THEN
    RAISE EXCEPTION 'A seleção mudou. Atualize o quadro e selecione os títulos novamente.' USING ERRCODE = 'PT409';
  END IF;
END
$fn$;

CREATE FUNCTION private.cobranca_regua_variaveis_etapa(
  p_caso uuid, p_etapa uuid, p_agora timestamptz, p_titulos uuid[] DEFAULT '{}'::uuid[]
)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $fn$
  WITH titulos AS MATERIALIZED (
    SELECT t.id, t.numero, t.vencimento, t.saldo, (p_agora AT TIME ZONE o.timezone)::date AS hoje
      FROM public.cobranca_casos c
      JOIN public.organizations o ON o.id = c.organization_id
      JOIN public.cobranca_titulos_saldo t ON t.organization_id = c.organization_id AND t.inadimplente_id = c.inadimplente_id
     WHERE c.id = p_caso AND c.encerrado_em IS NULL AND t.saldo > 0
       AND (COALESCE(t.etapa_individual_id, c.etapa_id) = p_etapa OR t.id = ANY(p_titulos))
  ), lista AS (
    SELECT jsonb_agg(jsonb_build_object('numero', numero, 'vencimento', vencimento, 'valor', saldo)
                     ORDER BY vencimento, numero NULLS LAST, id) AS dados
      FROM (SELECT * FROM titulos ORDER BY vencimento, numero NULLS LAST, id LIMIT 20) t
  )
  SELECT private.cobranca_regua_variaveis(p_caso, 'entrada_manual', NULL, p_agora) || jsonb_build_object(
    'valor', COALESCE(sum(saldo), 0), 'vencimento', min(vencimento), 'dias_atraso', min(hoje) - min(vencimento),
    'titulos', count(*), 'lista_titulos', COALESCE((SELECT dados FROM lista), '[]'::jsonb))
  FROM titulos;
$fn$;

CREATE FUNCTION private.cobranca_modelo_agrupado(p_modelo text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $fn$
  SELECT CASE WHEN p_modelo IS NULL OR p_modelo ~ '\{titulo_(numero|vencimento|valor)\}' THEN p_modelo
         ELSE p_modelo || E'\n\nTítulos desta etapa\n• {titulo_numero} · {titulo_vencimento} · {titulo_valor}' END;
$fn$;

CREATE FUNCTION private.cobranca_etapa_enviada_hoje(p_caso uuid, p_etapa uuid, p_agora timestamptz, p_tz text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.cobranca_regua_envios en
    WHERE en.caso_id = p_caso AND en.etapa_id = p_etapa AND en.gatilho IN ('entrada_manual', 'atraso')
      AND (en.status = 'enviando' OR (
        (en.status = 'enviado' OR (en.status = 'falhou' AND en.motivo = 'resultado_incerto'))
        -- Resultado incerto bloqueia pelo dia em que o worker registrou a falha.
        AND ((CASE WHEN en.status = 'enviado' THEN en.enviado_em ELSE en.updated_at END)
             AT TIME ZONE p_tz)::date = (p_agora AT TIME ZONE p_tz)::date)));
$fn$;

CREATE FUNCTION public.cobranca_titulos_previa_envio(p_org uuid, p_caso uuid, p_titulos uuid[], p_origem uuid, p_destino uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_caso public.cobranca_casos%ROWTYPE;
  v_previa jsonb;
  v_tz text;
BEGIN
  PERFORM private.cobranca_exigir(p_org, 'view');
  IF NOT private.cobranca_fluxo_por_titulo(p_org) THEN
    RAISE EXCEPTION 'O fluxo por título não está habilitado nesta organização.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_caso FROM public.cobranca_casos WHERE id = p_caso AND organization_id = p_org;
  PERFORM private.cobranca_validar_movimento_titulos(v_caso, p_titulos, p_origem, p_destino);
  v_previa := public.cobranca_caso_previa_envio(p_caso, p_destino, now());
  SELECT timezone INTO v_tz FROM public.organizations WHERE id = p_org;
  RETURN v_previa || jsonb_build_object(
    'mensagem', private.cobranca_modelo_agrupado(v_previa ->> 'mensagem'),
    'variaveis', private.cobranca_regua_variaveis_etapa(p_caso, p_destino, now(), p_titulos),
    'bloqueio', CASE WHEN v_previa ->> 'bloqueio' NOT IN ('ja_enviado_hoje') THEN v_previa ->> 'bloqueio'
      WHEN private.cobranca_etapa_enviada_hoje(p_caso, p_destino, now(), v_tz) THEN 'ja_enviado_hoje'
      ELSE NULL END);
END
$fn$;

CREATE FUNCTION public.cobranca_titulos_mover(
  p_org uuid, p_caso uuid, p_titulos uuid[], p_origem uuid, p_destino uuid, p_enviar boolean
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_caso public.cobranca_casos%ROWTYPE;
  v_etapa public.cobranca_etapas%ROWTYPE;
  v_previa jsonb;
  v_envio text;
  v_tz text;
  v_n integer;
BEGIN
  PERFORM private.cobranca_exigir(p_org, 'edit');
  IF NOT private.cobranca_fluxo_por_titulo(p_org) THEN
    RAISE EXCEPTION 'O fluxo por título não está habilitado nesta organização.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_caso FROM public.cobranca_casos WHERE id = p_caso AND organization_id = p_org FOR UPDATE;
  SELECT * INTO v_etapa FROM public.cobranca_etapas WHERE id = p_destino AND organization_id = p_org FOR SHARE;
  PERFORM private.cobranca_validar_movimento_titulos(v_caso, p_titulos, p_origem, p_destino);
  IF p_enviar AND v_etapa.mensagem IS NOT NULL THEN
    v_previa := public.cobranca_titulos_previa_envio(p_org, p_caso, p_titulos, p_origem, p_destino);
    v_envio := v_previa ->> 'bloqueio';
  END IF;

  UPDATE public.cobranca_titulos SET etapa_individual_id = p_destino
   WHERE id = ANY(p_titulos) AND organization_id = p_org AND inadimplente_id = v_caso.inadimplente_id
     AND status = 'aberto' AND COALESCE(etapa_individual_id, v_caso.etapa_id) = p_origem;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> cardinality(p_titulos) THEN
    RAISE EXCEPTION 'A seleção mudou. Atualize o quadro e selecione os títulos novamente.' USING ERRCODE = 'PT409';
  END IF;

  PERFORM private.cobranca_evento(p_org, v_caso.inadimplente_id, p_caso, 'etapa_alterada',
    jsonb_build_object('escopo', 'titulos', 'de', p_origem, 'para', p_destino, 'titulos', p_titulos, 'quantidade', v_n,
      'numeros', (SELECT jsonb_agg(COALESCE(t.numero, 'Sem número') ORDER BY t.vencimento, t.id)
        FROM public.cobranca_titulos t WHERE t.id = ANY(p_titulos))));

  IF p_enviar AND v_etapa.mensagem IS NOT NULL AND v_envio IS NULL THEN
    SELECT timezone INTO v_tz FROM public.organizations WHERE id = p_org;
    IF EXISTS (SELECT 1 FROM public.cobranca_regua_envios en WHERE en.caso_id = p_caso
      AND en.etapa_id = p_destino AND en.gatilho IN ('entrada_manual', 'atraso') AND en.status = 'pendente') THEN
      v_envio := 'na_fila';
    ELSE
      INSERT INTO public.cobranca_regua_envios
        (organization_id, caso_id, inadimplente_id, etapa_id, gatilho, dias, referencia, status, agendado_para)
      VALUES (p_org, p_caso, v_caso.inadimplente_id, p_destino, 'entrada_manual',
              COALESCE(v_etapa.entrada_dias, 0), (now() AT TIME ZONE v_tz)::date, 'pendente', now())
      ON CONFLICT (caso_id, etapa_id, referencia) WHERE gatilho = 'entrada_manual' DO NOTHING;
      v_envio := CASE WHEN FOUND THEN 'na_fila' ELSE 'ja_enviado_hoje' END;
    END IF;
  END IF;
  RETURN jsonb_build_object('envio', v_envio);
END
$fn$;

REVOKE ALL ON FUNCTION private.cobranca_fluxo_por_titulo(uuid),
  private.cobranca_validar_movimento_titulos(public.cobranca_casos, uuid[], uuid, uuid),
  private.cobranca_regua_variaveis_etapa(uuid, uuid, timestamptz, uuid[]), private.cobranca_modelo_agrupado(text),
  private.cobranca_etapa_enviada_hoje(uuid, uuid, timestamptz, text) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.cobranca_fluxo_titulos(uuid, uuid),
  public.cobranca_titulos_previa_envio(uuid, uuid, uuid[], uuid, uuid),
  public.cobranca_titulos_mover(uuid, uuid, uuid[], uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cobranca_fluxo_titulos(uuid, uuid),
  public.cobranca_titulos_previa_envio(uuid, uuid, uuid[], uuid, uuid),
  public.cobranca_titulos_mover(uuid, uuid, uuid[], uuid, uuid, boolean) TO authenticated, service_role;

-- O ciclo automático do caso acompanha os títulos que herdaram a etapa.
CREATE OR REPLACE FUNCTION private.cobranca_regua_candidatos(p_org uuid, p_agora timestamptz, p_caso uuid DEFAULT NULL)
RETURNS TABLE (
  caso_id uuid, inadimplente_id uuid, passo_id uuid, etapa_id uuid, gatilho text, dias integer,
  referencia date, status text, motivo text, mover_para uuid
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $fn$
  WITH cfg AS (
    SELECT r.*, o.timezone, private.cobranca_fluxo_por_titulo(p_org) AS por_titulo,
           (p_agora AT TIME ZONE o.timezone)::date AS hoje
      FROM public.cobranca_regua r
      JOIN public.organizations o ON o.id = r.organization_id
     WHERE r.organization_id = p_org
  ), casos AS (
    SELECT c.id AS caso_id, c.inadimplente_id, c.etapa_id, e.posicao AS etapa_posicao, e.papel, e.pausa_regua,
           i.telefone, i.nao_contatar, s.venc, COALESCE(s.saldo, 0) AS saldo, COALESCE(s.n_titulos, 0) AS n_titulos,
           EXISTS (SELECT 1 FROM public.cobranca_compromissos co
                    WHERE co.caso_id = c.id AND co.status = 'ativo') AS tem_compromisso,
           EXISTS (SELECT 1 FROM public.cobranca_eventos ev
                    WHERE ev.caso_id = c.id AND ev.tipo = 'etapa_alterada'
                      AND ev.dados ->> 'escopo' IS DISTINCT FROM 'titulos') AS ja_movido,
           EXISTS (SELECT 1 FROM public.cobranca_eventos ev
                    WHERE ev.caso_id = c.id AND ev.tipo = 'mensagem_recebida'
                      AND ev.created_at > p_agora - make_interval(days => cfg.pausa_apos_resposta_dias)) AS respondeu,
           EXISTS (SELECT 1 FROM public.cobranca_regua_envios en
                    WHERE en.caso_id = c.id AND en.status IN ('enviado', 'enviando', 'pendente')
                      AND COALESCE(en.enviado_em, en.agendado_para) > p_agora - make_interval(days => cfg.intervalo_minimo_dias)) AS recente
      FROM cfg
      JOIN public.cobranca_casos c ON c.organization_id = cfg.organization_id AND c.encerrado_em IS NULL
                                  AND (p_caso IS NULL OR c.id = p_caso)
      JOIN public.cobranca_etapas e ON e.id = c.etapa_id
      JOIN public.cobranca_inadimplentes i ON i.id = c.inadimplente_id AND i.arquivado_em IS NULL
      LEFT JOIN LATERAL (
        SELECT min(ts.vencimento) FILTER (WHERE ts.saldo > 0) AS venc, sum(ts.saldo) AS saldo,
               count(*) FILTER (WHERE ts.saldo > 0) AS n_titulos
          FROM public.cobranca_titulos_saldo ts
         WHERE ts.inadimplente_id = c.inadimplente_id
           AND (NOT cfg.por_titulo OR ts.etapa_individual_id IS NULL)
      ) s ON true
  ), atraso AS (
    SELECT ca.caso_id, ca.inadimplente_id, NULL::uuid AS passo_id, t.id AS etapa_id,
           'atraso'::text AS gatilho, t.entrada_dias AS dias, ca.venc AS referencia,
           CASE WHEN t.mensagem IS NULL OR ca.telefone IS NULL OR ca.nao_contatar THEN 'pulado'
                ELSE 'pendente' END AS status,
           CASE WHEN t.mensagem IS NULL THEN 'so_etapa'
                WHEN ca.telefone IS NULL THEN 'sem_telefone'
                WHEN ca.nao_contatar THEN 'nao_contatar' END AS motivo,
           t.id AS mover_para,
           ca.respondeu OR ca.recente AS adiar
      FROM casos ca
      CROSS JOIN cfg
      CROSS JOIN LATERAL (
        SELECT e.* FROM public.cobranca_etapas e
         WHERE e.organization_id = cfg.organization_id AND e.papel = 'aberta' AND e.automacao_ativa
           AND e.entrada_dias IS NOT NULL AND e.entrada_dias <= cfg.hoje - ca.venc
           AND (e.trilha = 'unico' OR ca.n_titulos >= 2)
         ORDER BY (e.trilha = CASE WHEN ca.n_titulos >= 2 THEN 'multiplos' ELSE 'unico' END) DESC,
                  e.entrada_dias DESC
         LIMIT 1
      ) t
     WHERE ca.papel = 'aberta' AND NOT ca.pausa_regua AND NOT ca.tem_compromisso
       AND ca.saldo > 0 AND ca.venc IS NOT NULL
       -- Só para a frente. Exceção: o caso que ainda está na coluna de entrada dele e
       -- ninguém moveu (cadastro novo) recebe a mensagem da própria coluna — é o
       -- "no dia do vencimento" (0 dias). "Só mover" à mão conta como movido.
       AND (t.posicao > ca.etapa_posicao OR (t.id = ca.etapa_id AND NOT ca.ja_movido))
       AND NOT EXISTS (
         SELECT 1 FROM public.cobranca_regua_envios en
          WHERE en.caso_id = ca.caso_id AND en.gatilho = 'atraso'
            AND en.dias = t.entrada_dias AND en.referencia = ca.venc)
       -- A mensagem desta coluna já saiu à mão nesta dívida: a equipe tirou o
       -- card de lá depois; a régua não repete.
       AND NOT EXISTS (
         SELECT 1 FROM public.cobranca_regua_envios en
          WHERE en.caso_id = ca.caso_id AND en.gatilho = 'entrada_manual' AND en.etapa_id = t.id
            AND en.referencia >= ca.venc AND en.status IN ('pendente', 'enviando', 'enviado'))
  ), lembrete AS (
    SELECT ca.caso_id, ca.inadimplente_id, p.id AS passo_id, NULL::uuid AS etapa_id,
           'lembrete_compromisso'::text AS gatilho, p.dias, pa.vencimento AS referencia,
           CASE WHEN ca.telefone IS NULL OR ca.nao_contatar THEN 'pulado' ELSE 'pendente' END AS status,
           CASE WHEN ca.telefone IS NULL THEN 'sem_telefone'
                WHEN ca.nao_contatar THEN 'nao_contatar' END AS motivo,
           NULL::uuid AS mover_para,
           false AS adiar
      FROM casos ca
      CROSS JOIN cfg
      JOIN public.cobranca_compromissos co ON co.caso_id = ca.caso_id AND co.status = 'ativo'
      CROSS JOIN LATERAL (
        SELECT pa.vencimento FROM public.cobranca_compromisso_parcelas pa
         WHERE pa.compromisso_id = co.id AND pa.vencimento >= cfg.hoje
         ORDER BY pa.vencimento
         LIMIT 1
      ) pa
      CROSS JOIN LATERAL (
        SELECT p.* FROM public.cobranca_regua_passos p
         WHERE p.organization_id = cfg.organization_id AND p.ativo AND p.gatilho = 'lembrete_compromisso'
           AND p.dias >= pa.vencimento - cfg.hoje
         ORDER BY p.dias
         LIMIT 1
      ) p
     WHERE NOT EXISTS (
       SELECT 1 FROM public.cobranca_regua_envios en
        WHERE en.caso_id = ca.caso_id AND en.gatilho = 'lembrete_compromisso'
          AND en.dias = p.dias AND en.referencia = pa.vencimento)
  )
  SELECT caso_id, inadimplente_id, passo_id, etapa_id, gatilho, dias, referencia, status, motivo, mover_para
    FROM (SELECT * FROM atraso UNION ALL SELECT * FROM lembrete) x
   WHERE NOT (x.status = 'pendente' AND x.adiar);
$fn$;

-- Revalidação e renderização na reserva usam a etapa efetiva do título.
CREATE OR REPLACE FUNCTION public.cobranca_regua_reservar(p_lote integer DEFAULT 10, p_agora timestamptz DEFAULT now())
RETURNS TABLE (
  envio_id uuid, organization_id uuid, instancia_id uuid, telefone text,
  mensagem text, variaveis jsonb
)
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $fn$
#variable_conflict use_column
DECLARE
  v_org     record;
  v_env     public.cobranca_regua_envios%ROWTYPE;
  v_motivo  text;
  v_inst    uuid;
  v_tel     text;
  v_msg     text;
  v_variaveis jsonb;
  v_perdido record;
  v_n       integer := 0;
BEGIN
  FOR v_perdido IN
    UPDATE public.cobranca_regua_envios en
       SET status = 'falhou', motivo = 'resultado_incerto', lease_ate = NULL,
           ultimo_erro = 'O worker caiu durante o envio; a mensagem pode ou não ter saído.'
     WHERE en.status = 'enviando' AND en.lease_ate < p_agora
     RETURNING en.organization_id AS org, en.inadimplente_id AS inad, en.caso_id AS caso, en.id AS envio
  LOOP
    PERFORM private.cobranca_evento(v_perdido.org, v_perdido.inad, v_perdido.caso, 'envio_falhou',
      jsonb_build_object('envio_id', v_perdido.envio, 'motivo', 'resultado_incerto'));
  END LOOP;

  FOR v_org IN
    SELECT r.organization_id, r.janela, r.teto_diario, r.intervalo_min_segundos, r.intervalo_max_segundos,
           o.timezone, private.cobranca_fluxo_por_titulo(r.organization_id) AS por_titulo
      FROM public.cobranca_regua r
      JOIN public.organizations o ON o.id = r.organization_id
     WHERE r.ativa
       AND (r.proximo_envio_apos IS NULL OR r.proximo_envio_apos <= p_agora)
       AND private.cobranca_habilitada(r.organization_id)
       AND private.cobranca_na_janela(r.janela, o.timezone, p_agora)
       AND EXISTS (SELECT 1 FROM public.cobranca_regua_envios en
                    WHERE en.organization_id = r.organization_id AND en.status = 'pendente'
                      AND en.agendado_para <= p_agora)
     ORDER BY r.proximo_envio_apos NULLS FIRST
     FOR UPDATE OF r SKIP LOCKED
  LOOP
    EXIT WHEN v_n >= p_lote;

    v_inst := private.cobranca_regua_instancia(v_org.organization_id);
    CONTINUE WHEN v_inst IS NULL;

    CONTINUE WHEN (SELECT count(*) FROM public.cobranca_regua_envios en
                    WHERE en.organization_id = v_org.organization_id AND en.status = 'enviado'
                      AND (en.enviado_em AT TIME ZONE v_org.timezone)::date
                          = (p_agora AT TIME ZONE v_org.timezone)::date) >= v_org.teto_diario;

    LOOP
      -- Movimento à mão primeiro (alguém está esperando); depois o mais atrasado.
      SELECT * INTO v_env FROM public.cobranca_regua_envios en
       WHERE en.organization_id = v_org.organization_id AND en.status = 'pendente'
         AND en.agendado_para <= p_agora
       ORDER BY (en.gatilho = 'entrada_manual') DESC, en.dias DESC, en.agendado_para, en.created_at, en.id
       LIMIT 1
       FOR UPDATE SKIP LOCKED;
      EXIT WHEN NOT FOUND;

      v_motivo := NULL;
      v_tel := NULL;
      SELECT CASE
               WHEN c.encerrado_em IS NOT NULL THEN 'caso_encerrado'
               WHEN i.arquivado_em IS NOT NULL THEN 'arquivado'
               WHEN i.nao_contatar THEN 'nao_contatar'
               WHEN i.telefone IS NULL THEN 'sem_telefone'
               WHEN v_env.gatilho IN ('atraso', 'entrada_manual') AND NOT v_org.por_titulo
                    AND v_env.etapa_id IS DISTINCT FROM c.etapa_id THEN 'saiu_da_coluna'
               WHEN v_env.gatilho IN ('atraso', 'entrada_manual') AND v_org.por_titulo
                    AND private.cobranca_etapa_enviada_hoje(c.id, v_env.etapa_id, p_agora, v_org.timezone)
                    THEN 'ja_enviado_hoje'
               WHEN v_env.gatilho = 'atraso' AND EXISTS (
                      SELECT 1 FROM public.cobranca_etapas e2
                       WHERE e2.id = v_env.etapa_id AND NOT e2.automacao_ativa) THEN 'automacao_desligada'
               WHEN v_env.gatilho = 'atraso' AND EXISTS (
                      SELECT 1 FROM public.cobranca_compromissos co
                       WHERE co.caso_id = c.id AND co.status = 'ativo') THEN 'compromisso_ativo'
               WHEN v_env.gatilho = 'atraso' AND COALESCE((
                      SELECT min(ts.vencimento) FILTER (WHERE ts.saldo > 0)
                        FROM public.cobranca_titulos_saldo ts
                       WHERE ts.inadimplente_id = c.inadimplente_id
                         AND (NOT v_org.por_titulo OR ts.etapa_individual_id IS NULL)), 'infinity'::date) <> v_env.referencia
                    THEN 'divida_mudou'
               WHEN v_env.gatilho = 'lembrete_compromisso' AND NOT EXISTS (
                      SELECT 1 FROM public.cobranca_compromissos co
                        JOIN public.cobranca_compromisso_parcelas pa ON pa.compromisso_id = co.id
                       WHERE co.caso_id = c.id AND co.status = 'ativo' AND pa.vencimento = v_env.referencia)
                    THEN 'compromisso_encerrado'
             END,
             i.telefone
        INTO v_motivo, v_tel
        FROM public.cobranca_casos c
        JOIN public.cobranca_inadimplentes i ON i.id = c.inadimplente_id
       WHERE c.id = v_env.caso_id;
      IF NOT FOUND THEN
        v_motivo := 'caso_encerrado';
      END IF;

      v_msg := NULL;
      IF v_env.gatilho = 'lembrete_compromisso' THEN
        SELECT p.mensagem INTO v_msg FROM public.cobranca_regua_passos p WHERE p.id = v_env.passo_id AND p.ativo;
      ELSE
        SELECT e.mensagem INTO v_msg FROM public.cobranca_etapas e WHERE e.id = v_env.etapa_id;
      END IF;
      IF v_motivo IS NULL AND v_msg IS NULL THEN
        v_motivo := 'sem_mensagem';
      END IF;

      v_variaveis := NULL;
      IF v_motivo IS NULL AND v_org.por_titulo AND v_env.gatilho IN ('atraso', 'entrada_manual') THEN
        v_variaveis := private.cobranca_regua_variaveis_etapa(v_env.caso_id, v_env.etapa_id, p_agora);
        v_msg := private.cobranca_modelo_agrupado(v_msg);
        IF COALESCE((v_variaveis ->> 'titulos')::integer, 0) = 0 THEN
          v_motivo := 'saiu_da_coluna';
        END IF;
      END IF;

      IF v_motivo IS NOT NULL THEN
        UPDATE public.cobranca_regua_envios SET status = 'cancelado', motivo = v_motivo WHERE id = v_env.id;
        CONTINUE;
      END IF;

      UPDATE public.cobranca_regua_envios
         SET status = 'enviando', tentativas = tentativas + 1, lease_ate = p_agora + interval '3 minutes',
             telefone = v_tel
       WHERE id = v_env.id;

      UPDATE public.cobranca_regua
         SET proximo_envio_apos = p_agora + make_interval(secs =>
               v_org.intervalo_min_segundos
               + floor(random() * (v_org.intervalo_max_segundos - v_org.intervalo_min_segundos + 1)))
       WHERE organization_id = v_org.organization_id;

      envio_id := v_env.id;
      organization_id := v_org.organization_id;
      instancia_id := v_inst;
      telefone := v_tel;
      mensagem := v_msg;
      variaveis := COALESCE(v_variaveis, private.cobranca_regua_variaveis(v_env.caso_id, v_env.gatilho, v_env.referencia, p_agora));
      RETURN NEXT;
      v_n := v_n + 1;
      EXIT;
    END LOOP;
  END LOOP;
END
$fn$;

CREATE OR REPLACE FUNCTION public.cobranca_coluna_remover(p_etapa uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_etapa public.cobranca_etapas%ROWTYPE;
BEGIN
  SELECT * INTO v_etapa FROM public.cobranca_etapas WHERE id = p_etapa FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Coluna não encontrada.' USING ERRCODE = 'PT404', DETAIL = 'coluna_inexistente';
  END IF;
  PERFORM private.cobranca_exigir(v_etapa.organization_id, 'edit');
  IF v_etapa.papel <> 'aberta'
     OR NOT (v_etapa.personalizada OR (v_etapa.entrada_dias IS NOT NULL AND NOT v_etapa.pausa_regua)) THEN
    RAISE EXCEPTION 'Só colunas de dias de atraso e colunas manuais criadas por você podem ser removidas.' USING ERRCODE = 'PT422', DETAIL = 'coluna_fixa';
  END IF;
  IF EXISTS (SELECT 1 FROM public.cobranca_casos WHERE etapa_id = p_etapa AND encerrado_em IS NULL)
     OR EXISTS (SELECT 1 FROM public.cobranca_titulos_saldo t
                 WHERE t.organization_id = v_etapa.organization_id AND t.etapa_individual_id = p_etapa AND t.saldo > 0) THEN
    RAISE EXCEPTION 'Há casos ou títulos nesta coluna. Mova-os antes de remover.' USING ERRCODE = 'PT409', DETAIL = 'coluna_com_casos';
  END IF;
  UPDATE public.cobranca_regua_envios SET status = 'cancelado', motivo = 'coluna_removida'
   WHERE etapa_id = p_etapa AND status = 'pendente';
  DELETE FROM public.cobranca_etapas WHERE id = p_etapa;
  PERFORM private.cobranca_etapas_reordenar(v_etapa.organization_id);
END
$fn$;

CREATE OR REPLACE FUNCTION public.cobranca_caso_mover(
  p_caso uuid, p_etapa uuid, p_posicao double precision DEFAULT NULL, p_enviar boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_caso   public.cobranca_casos%ROWTYPE;
  v_etapa  public.cobranca_etapas%ROWTYPE;
  v_inad   public.cobranca_inadimplentes%ROWTYPE;
  v_tz     text;
  v_envio  text := NULL;
  v_status text;
  v_motivo text;
BEGIN
  SELECT * INTO v_caso FROM public.cobranca_casos WHERE id = p_caso FOR UPDATE;
  IF v_caso.id IS NULL THEN
    RAISE EXCEPTION 'Caso não encontrado.' USING ERRCODE = 'PT404', DETAIL = 'caso_nao_encontrado';
  END IF;
  PERFORM private.cobranca_exigir(v_caso.organization_id, 'edit');
  IF v_caso.encerrado_em IS NOT NULL THEN
    RAISE EXCEPTION 'Caso encerrado não volta ao fluxo.' USING ERRCODE = 'PT422', DETAIL = 'caso_encerrado';
  END IF;

  SELECT * INTO v_etapa FROM public.cobranca_etapas
   WHERE id = p_etapa AND organization_id = v_caso.organization_id;
  IF v_etapa.id IS NULL THEN
    RAISE EXCEPTION 'Etapa não encontrada.' USING ERRCODE = 'PT404', DETAIL = 'etapa_nao_encontrada';
  END IF;

  IF v_etapa.papel = 'aberta' THEN
    -- A operação de caso inteiro (lista de inadimplentes) reúne todos os títulos.
    IF private.cobranca_fluxo_por_titulo(v_caso.organization_id) THEN
      UPDATE public.cobranca_titulos SET etapa_individual_id = NULL
       WHERE organization_id = v_caso.organization_id AND inadimplente_id = v_caso.inadimplente_id
         AND status = 'aberto' AND etapa_individual_id IS NOT NULL;
    END IF;
    UPDATE public.cobranca_casos
       SET etapa_id = p_etapa,
           posicao = COALESCE(p_posicao,
                       COALESCE((SELECT max(posicao) FROM public.cobranca_casos
                                  WHERE etapa_id = p_etapa AND encerrado_em IS NULL), 0) + 1),
           etapa_desde = CASE WHEN etapa_id = p_etapa THEN etapa_desde ELSE now() END
     WHERE id = p_caso;
    IF v_caso.etapa_id <> p_etapa THEN
      PERFORM private.cobranca_evento(v_caso.organization_id, v_caso.inadimplente_id, p_caso,
        'etapa_alterada', jsonb_build_object('de', v_caso.etapa_id, 'para', p_etapa));
    END IF;

    IF p_enviar AND v_etapa.mensagem IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.cobranca_regua r
                      WHERE r.organization_id = v_caso.organization_id AND r.ativa)
         OR private.cobranca_regua_instancia(v_caso.organization_id) IS NULL THEN
        v_envio := 'regua_desligada';
      ELSE
        SELECT * INTO v_inad FROM public.cobranca_inadimplentes WHERE id = v_caso.inadimplente_id;
        SELECT o.timezone INTO v_tz FROM public.organizations o WHERE o.id = v_caso.organization_id;
        v_status := CASE WHEN v_inad.telefone IS NULL OR v_inad.nao_contatar THEN 'pulado' ELSE 'pendente' END;
        v_motivo := CASE WHEN v_inad.telefone IS NULL THEN 'sem_telefone'
                         WHEN v_inad.nao_contatar THEN 'nao_contatar' END;
        INSERT INTO public.cobranca_regua_envios
          (organization_id, caso_id, inadimplente_id, etapa_id, gatilho, dias, referencia, status, motivo, agendado_para)
        VALUES
          (v_caso.organization_id, p_caso, v_caso.inadimplente_id, p_etapa, 'entrada_manual',
           COALESCE(v_etapa.entrada_dias, 0), (now() AT TIME ZONE v_tz)::date, v_status, v_motivo, now())
        ON CONFLICT (caso_id, etapa_id, referencia) WHERE gatilho = 'entrada_manual' DO NOTHING;
        v_envio := CASE WHEN NOT FOUND THEN 'ja_enviado_hoje'
                        WHEN v_status = 'pendente' THEN 'na_fila'
                        ELSE v_motivo END;
      END IF;
    END IF;
    RETURN jsonb_build_object('caso_id', p_caso, 'envio', v_envio);
  END IF;

  IF v_etapa.papel = 'recuperado' AND EXISTS (
       SELECT 1 FROM public.cobranca_titulos_saldo
        WHERE inadimplente_id = v_caso.inadimplente_id AND saldo > 0) THEN
    RAISE EXCEPTION 'Ainda há saldo em aberto. Registre o pagamento para recuperar o caso.'
      USING ERRCODE = 'PT422', DETAIL = 'saldo_em_aberto';
  END IF;

  IF v_etapa.papel = 'cancelado' THEN
    UPDATE public.cobranca_titulos SET status = 'cancelado'
     WHERE inadimplente_id = v_caso.inadimplente_id AND status = 'aberto';
  END IF;

  PERFORM private.cobranca_encerrar_caso(p_caso, v_etapa.papel);
  RETURN jsonb_build_object('caso_id', p_caso, 'envio', NULL);
END
$fn$;

CREATE OR REPLACE FUNCTION public.cobranca_regua_previa(p_org uuid, p_agora timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_cfg  record;
  v_hoje date;
BEGIN
  PERFORM private.cobranca_exigir(p_org, 'view');

  SELECT r.*, o.timezone INTO v_cfg
    FROM public.cobranca_regua r JOIN public.organizations o ON o.id = r.organization_id
   WHERE r.organization_id = p_org;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('configurada', false);
  END IF;
  v_hoje := (p_agora AT TIME ZONE v_cfg.timezone)::date;

  RETURN jsonb_build_object(
    'configurada', true,
    'ativa', v_cfg.ativa,
    'numero_pronto', private.cobranca_regua_instancia(p_org) IS NOT NULL,
    'na_janela', private.cobranca_na_janela(v_cfg.janela, v_cfg.timezone, p_agora),
    'proxima_janela', private.cobranca_proxima_janela(v_cfg.janela, v_cfg.timezone, p_agora),
    'teto_diario', v_cfg.teto_diario,
    'enviados_hoje', (SELECT count(*) FROM public.cobranca_regua_envios en
                       WHERE en.organization_id = p_org AND en.status = 'enviado'
                         AND (en.enviado_em AT TIME ZONE v_cfg.timezone)::date = v_hoje),
    'na_fila', (SELECT count(*) FROM public.cobranca_regua_envios en
                 WHERE en.organization_id = p_org AND en.status IN ('pendente', 'enviando')),
    'candidatos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'caso_id', c.caso_id, 'inadimplente_id', c.inadimplente_id, 'nome', i.nome,
               'gatilho', c.gatilho, 'dias', c.dias, 'status', c.status, 'motivo', c.motivo,
               'mover_para', c.mover_para, 'etapa_nome', e.nome,
               'mensagem', CASE WHEN c.gatilho = 'atraso' AND private.cobranca_fluxo_por_titulo(p_org)
                 THEN private.cobranca_modelo_agrupado(e.mensagem) ELSE COALESCE(p.mensagem, e.mensagem) END,
               'variaveis', CASE WHEN c.gatilho = 'atraso' AND private.cobranca_fluxo_por_titulo(p_org)
                 THEN private.cobranca_regua_variaveis_etapa(c.caso_id, c.etapa_id, p_agora, ARRAY(
                   SELECT t.id FROM public.cobranca_titulos t WHERE t.organization_id = p_org
                     AND t.inadimplente_id = c.inadimplente_id AND t.etapa_individual_id IS NULL))
                 ELSE private.cobranca_regua_variaveis(c.caso_id, c.gatilho, c.referencia, p_agora) END)
             ORDER BY c.gatilho, c.dias DESC, i.nome)
        FROM private.cobranca_regua_candidatos(p_org, p_agora) c
        JOIN public.cobranca_inadimplentes i ON i.id = c.inadimplente_id
        LEFT JOIN public.cobranca_regua_passos p ON p.id = c.passo_id
        LEFT JOIN public.cobranca_etapas e ON e.id = c.etapa_id), '[]'::jsonb));
END
$fn$;

COMMIT;
