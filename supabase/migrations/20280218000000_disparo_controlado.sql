-- 20280218000000_disparo_controlado.sql
--
-- Disparo em massa de template do WhatsApp OFICIAL com ritmo, horário e freio.
--
-- ── Por que existe ───────────────────────────────────────────────────────
-- O disparo por etapa existente (`pipe-rule-dispatch`) envia pelo chip (Evolution),
-- 3 por rodada, e não fala com o canal oficial. O motor que envia template da Meta
-- é o de WORKFLOWS, disparado por etiqueta. O que faltava era quem SOLTA os leads
-- para esse workflow no ritmo certo:
--   • só em horário comercial (BRT) e em dias úteis;
--   • em lotes pequenos, com teto por dia (limite do número na Meta: 1.000/24 h);
--   • PILOTO primeiro: libera N leads e PAUSA sozinho para alguém olhar entrega,
--     leitura e descadastros antes de escalar;
--   • freio automático: pausa se a taxa de falha ou de descadastro passar do limite.
--
-- ── Como funciona ────────────────────────────────────────────────────────
-- `disparo_tick()` roda a cada 15 min (pg_cron). Para cada campanha ATIVA, dentro da
-- janela: confere saúde, calcula quanto ainda pode soltar e APLICA A ETIQUETA da
-- campanha nos próximos leads da etapa de origem. A etiqueta é o gatilho do workflow
-- (que envia o template e move o card) E a atribuição para medir cadastro.
-- Nada é enviado por aqui: soltar = aplicar a etiqueta. Campanha nasce DESATIVADA.
--
-- ── Quem é elegível, conferido na hora de soltar (não na criação) ────────
--   • card na etapa de origem do funil da campanha;
--   • SEM as etiquetas "Não perturbe", "Comprado", "Site", "Site Emdisa · Cadastro"
--     e sem a da própria campanha;
--   • com primeiro nome utilizável (a Meta recusa variável vazia);
--   • SEM nenhuma mensagem RECEBIDA (quem respondeu é do vendedor, não de disparo
--     automático) e sem template enviado nos últimos 7 dias (não dobrar o contato).
--
-- ── Saúde (freio) ────────────────────────────────────────────────────────
-- Mede os templates da campanha nas conversas dos leads já soltos, pelo telefone
-- canônico (a mensagem ENVIADA não carrega `lead_id`; ver o item 3 abaixo).
--   falha     = failed / (delivered + read + failed), com amostra mínima;
--   descadastro = leads soltos que hoje têm "Não perturbe" / soltos.
--
-- ⚠️ Depende de 20280216000000 (vínculo por telefone) e 20280217000000 (descadastro).
-- ⚠️ `SET LOCAL lock_timeout`: o gatilho em `channel_messages` disputa lock com o webhook.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- ─── 1. Tabelas ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.disparo_campanhas (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  nome            text NOT NULL,
  tag_nome        text NOT NULL,           -- gatilho do workflow + atribuição
  pipeline_id     uuid NOT NULL REFERENCES public.pipelines(id),
  etapa_origem_key text NOT NULL,          -- de onde sai (ex.: fazendo_disparo)
  template_nome   text NOT NULL,           -- para medir a saúde
  ativo           boolean NOT NULL DEFAULT false,
  fase            text NOT NULL DEFAULT 'piloto' CHECK (fase IN ('piloto', 'escala')),
  piloto_qtd      int  NOT NULL DEFAULT 40  CHECK (piloto_qtd > 0),
  lote_qtd        int  NOT NULL DEFAULT 25  CHECK (lote_qtd > 0),
  max_por_dia     int  NOT NULL DEFAULT 300 CHECK (max_por_dia > 0 AND max_por_dia <= 1000),
  dias_semana     int[] NOT NULL DEFAULT '{1,2,3,4,5}',            -- isodow: 1 = segunda
  janelas         jsonb NOT NULL DEFAULT '[["09:00","11:30"],["14:00","17:00"]]'::jsonb,
  falha_max       numeric NOT NULL DEFAULT 0.08 CHECK (falha_max > 0 AND falha_max <= 1),
  optout_max      numeric NOT NULL DEFAULT 0.02 CHECK (optout_max > 0 AND optout_max <= 1),
  amostra_min     int  NOT NULL DEFAULT 30,
  pausada_motivo  text,
  pausada_em      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, nome)
);

CREATE TABLE IF NOT EXISTS public.disparo_lotes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campanha_id uuid NOT NULL REFERENCES public.disparo_campanhas(id) ON DELETE CASCADE,
  criado_em   timestamptz NOT NULL DEFAULT now(),
  liberados   int NOT NULL,
  lead_ids    uuid[] NOT NULL DEFAULT '{}',
  nota        text
);
CREATE INDEX IF NOT EXISTS idx_disparo_lotes_campanha ON public.disparo_lotes (campanha_id, criado_em);

ALTER TABLE public.disparo_campanhas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.disparo_lotes     ENABLE ROW LEVEL SECURITY;
-- Sem política de propósito: só service_role/dono (cron, n8n, operação) escrevem e leem.
REVOKE ALL ON public.disparo_campanhas, public.disparo_lotes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.disparo_campanhas, public.disparo_lotes TO service_role;

COMMENT ON TABLE public.disparo_campanhas IS
  'Campanha de disparo de template do WhatsApp oficial: ritmo, horário, piloto e freio. Soltar = aplicar a etiqueta que dispara o workflow. Nasce desativada.';

-- ─── 2. Funções ─────────────────────────────────────────────────────────────

-- Pausa com motivo.
CREATE OR REPLACE FUNCTION public.disparo_pausar(p_campanha uuid, p_motivo text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  UPDATE disparo_campanhas
     SET ativo = false, pausada_motivo = p_motivo, pausada_em = now(), updated_at = now()
   WHERE id = p_campanha;
$fn$;

-- Saúde da campanha, pelo que já foi solto.
CREATE OR REPLACE FUNCTION public.disparo_saude(p_campanha uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  c disparo_campanhas%ROWTYPE;
  r record;
  v_inicio timestamptz;
BEGIN
  SELECT * INTO c FROM disparo_campanhas WHERE id = p_campanha;
  IF NOT FOUND THEN RAISE EXCEPTION 'campanha % não existe', p_campanha; END IF;
  SELECT min(criado_em) INTO v_inicio FROM disparo_lotes WHERE campanha_id = p_campanha;

  WITH soltos AS (
    SELECT DISTINCT u.lead_id, public.canonical_br_whatsapp_id(l.phone_digits) AS chave
      FROM disparo_lotes lo
      CROSS JOIN LATERAL unnest(lo.lead_ids) AS u(lead_id)
      JOIN leads l ON l.id = u.lead_id
     WHERE lo.campanha_id = p_campanha
  ), env AS (
    SELECT m.status
      FROM channel_messages m
      JOIN soltos s ON s.chave = m.contact_external_id
     WHERE m.organization_id = c.organization_id
       AND m.direction = 'outgoing' AND m.message_type = 'template'
       AND m.raw_payload->'request'->'contents'->0->'template'->>'name' = c.template_nome
       AND m.timestamp >= COALESCE(v_inicio, now())
  )
  SELECT (SELECT count(*) FROM soltos)                                           AS soltos,
         (SELECT count(*) FROM env WHERE status = 'delivered')                   AS entregues,
         (SELECT count(*) FROM env WHERE status = 'read')                        AS lidos,
         (SELECT count(*) FROM env WHERE status = 'failed')                      AS falhas,
         (SELECT count(*) FROM env)                                              AS registrados,
         (SELECT count(*) FROM soltos s
            JOIN lead_tags lt ON lt.lead_id = s.lead_id
            JOIN tags t ON t.id = lt.tag_id AND t.organization_id = c.organization_id AND t.name = 'Não perturbe') AS optout,
         (SELECT count(DISTINCT s.lead_id) FROM soltos s
            JOIN channel_messages m ON m.contact_external_id = s.chave AND m.organization_id = c.organization_id
           WHERE m.direction = 'incoming' AND m.timestamp >= COALESCE(v_inicio, now())) AS responderam
    INTO r;

  RETURN jsonb_build_object(
    'soltos', r.soltos, 'envios_com_resultado', r.entregues + r.lidos + r.falhas, 'enviados_registrados', r.registrados,
    'entregues', r.entregues, 'lidos', r.lidos, 'falhas', r.falhas,
    'taxa_falha', CASE WHEN (r.entregues + r.lidos + r.falhas) = 0 THEN 0
                       ELSE round(r.falhas::numeric / (r.entregues + r.lidos + r.falhas), 4) END,
    'descadastros', r.optout,
    'taxa_descadastro', CASE WHEN r.soltos = 0 THEN 0 ELSE round(r.optout::numeric / r.soltos, 4) END,
    'responderam', r.responderam);
END
$fn$;

-- O relógio: roda a cada 15 min. Solta o próximo lote de cada campanha ativa.
CREATE OR REPLACE FUNCTION public.disparo_tick()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  c            disparo_campanhas%ROWTYPE;
  v_agora      timestamp := (now() AT TIME ZONE 'America/Sao_Paulo');
  v_hora       time := v_agora::time;
  v_dentro     boolean;
  v_saude      jsonb;
  v_hoje       int;
  v_total      int;
  v_qtd        int;
  v_ids        uuid[];
  v_tag        uuid;
  v_resumo     jsonb := '[]'::jsonb;
  j            jsonb;
BEGIN
  FOR c IN SELECT * FROM disparo_campanhas WHERE ativo ORDER BY created_at LOOP
    -- 1. janela
    v_dentro := (EXTRACT(isodow FROM v_agora)::int = ANY (c.dias_semana));
    IF v_dentro THEN
      v_dentro := false;
      FOR j IN SELECT * FROM jsonb_array_elements(c.janelas) LOOP
        IF v_hora >= (j->>0)::time AND v_hora <= (j->>1)::time THEN v_dentro := true; END IF;
      END LOOP;
    END IF;
    IF NOT v_dentro THEN
      v_resumo := v_resumo || jsonb_build_object('campanha', c.nome, 'acao', 'fora_da_janela');
      CONTINUE;
    END IF;

    -- 2. freio de saúde
    v_saude := disparo_saude(c.id);
    IF (v_saude->>'envios_com_resultado')::int >= c.amostra_min AND (v_saude->>'taxa_falha')::numeric > c.falha_max THEN
      PERFORM disparo_pausar(c.id, format('taxa de falha %s acima do limite %s', v_saude->>'taxa_falha', c.falha_max));
      v_resumo := v_resumo || jsonb_build_object('campanha', c.nome, 'acao', 'pausada_falha', 'saude', v_saude);
      CONTINUE;
    END IF;
    IF (v_saude->>'soltos')::int >= 50 AND (v_saude->>'taxa_descadastro')::numeric > c.optout_max THEN
      PERFORM disparo_pausar(c.id, format('taxa de descadastro %s acima do limite %s', v_saude->>'taxa_descadastro', c.optout_max));
      v_resumo := v_resumo || jsonb_build_object('campanha', c.nome, 'acao', 'pausada_descadastro', 'saude', v_saude);
      CONTINUE;
    END IF;

    -- 3. quanto ainda pode soltar
    SELECT COALESCE(sum(liberados), 0)::int INTO v_hoje FROM disparo_lotes
     WHERE campanha_id = c.id AND (criado_em AT TIME ZONE 'America/Sao_Paulo')::date = v_agora::date;
    SELECT COALESCE(sum(liberados), 0)::int INTO v_total FROM disparo_lotes WHERE campanha_id = c.id;

    v_qtd := least(c.lote_qtd, c.max_por_dia - v_hoje);
    IF c.fase = 'piloto' THEN
      IF v_total >= c.piloto_qtd THEN
        PERFORM disparo_pausar(c.id, 'piloto concluído: revisar entrega, leitura e descadastros; depois mudar fase para escala e reativar');
        v_resumo := v_resumo || jsonb_build_object('campanha', c.nome, 'acao', 'piloto_concluido', 'saude', v_saude);
        CONTINUE;
      END IF;
      v_qtd := least(v_qtd, c.piloto_qtd - v_total);
    END IF;
    IF v_qtd <= 0 THEN
      v_resumo := v_resumo || jsonb_build_object('campanha', c.nome, 'acao', 'teto_do_dia');
      CONTINUE;
    END IF;

    -- 4. quem solta: os mais recentes primeiro, com TODAS as travas conferidas agora
    SELECT id INTO v_tag FROM tags WHERE organization_id = c.organization_id AND name = c.tag_nome;
    IF v_tag IS NULL THEN
      INSERT INTO tags (organization_id, name, color) VALUES (c.organization_id, c.tag_nome, '#f59e0b')
      ON CONFLICT (name, organization_id) DO NOTHING;
      SELECT id INTO v_tag FROM tags WHERE organization_id = c.organization_id AND name = c.tag_nome;
    END IF;

    SELECT COALESCE(array_agg(x.lead_id), '{}') INTO v_ids FROM (
      SELECT l.id AS lead_id
        FROM pipeline_entries pe
        JOIN leads l ON l.id = pe.lead_id AND l.organization_id = c.organization_id AND l.deleted_at IS NULL
       WHERE pe.pipeline_id = c.pipeline_id
         AND pe.stage_key = c.etapa_origem_key
         AND NOT EXISTS (
               SELECT 1 FROM lead_tags lt JOIN tags t ON t.id = lt.tag_id
                WHERE lt.lead_id = l.id AND t.organization_id = c.organization_id
                  AND t.name IN ('Não perturbe', 'Comprado', 'Site', 'Site Emdisa · Cadastro', c.tag_nome))
         AND length(btrim(split_part(btrim(COALESCE(l.name, '')), ' ', 1))) >= 2
         AND l.name !~ '^(WhatsApp|Lead)\s+[0-9]{3,}$'
         AND public.canonical_br_whatsapp_id(l.phone_digits) ~ '^55[0-9]{10,11}$'
         AND NOT EXISTS (
               SELECT 1 FROM channel_messages m
                WHERE m.organization_id = c.organization_id
                  AND m.contact_external_id = public.canonical_br_whatsapp_id(l.phone_digits)
                  AND (m.direction = 'incoming'
                       OR (m.direction = 'outgoing' AND m.message_type = 'template' AND m.timestamp > now() - interval '7 days')))
       ORDER BY l.created_at DESC, l.id
       LIMIT v_qtd
    ) x;

    IF COALESCE(array_length(v_ids, 1), 0) = 0 THEN
      v_resumo := v_resumo || jsonb_build_object('campanha', c.nome, 'acao', 'sem_elegiveis');
      CONTINUE;
    END IF;

    INSERT INTO lead_tags (lead_id, tag_id) SELECT unnest(v_ids), v_tag ON CONFLICT (lead_id, tag_id) DO NOTHING;
    INSERT INTO disparo_lotes (campanha_id, liberados, lead_ids) VALUES (c.id, array_length(v_ids, 1), v_ids);
    v_resumo := v_resumo || jsonb_build_object('campanha', c.nome, 'acao', 'liberou', 'qtd', array_length(v_ids, 1));
  END LOOP;
  RETURN v_resumo;
END
$fn$;

REVOKE ALL ON FUNCTION public.disparo_pausar(uuid, text), public.disparo_saude(uuid), public.disparo_tick()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.disparo_pausar(uuid, text), public.disparo_saude(uuid), public.disparo_tick() TO service_role;

-- ─── 3. Mensagem ENVIADA também ligada ao lead ──────────────────────────────
--
-- O envio grava `channel_messages` com `lead_id` NULL de propósito (a linha só conhece
-- o telefone). Com o vínculo por telefone (20280216000000) a identidade existe: o
-- gatilho copia o lead para a linha no INSERT, nos dois sentidos. A resposta já era
-- resolvida pelo webhook; agora o template enviado também aparece na ficha do lead.
-- Falha aqui nunca impede a gravação da mensagem.

CREATE OR REPLACE FUNCTION public.trg_channel_messages_lead_cache()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
BEGIN
  BEGIN
    IF NEW.lead_id IS NULL AND NEW.channel = 'whatsapp' AND NEW.contact_external_id IS NOT NULL THEN
      SELECT si.lead_id INTO NEW.lead_id
        FROM lead_social_identities si
       WHERE si.organization_id = NEW.organization_id
         AND si.channel_type = 'whatsapp'
         AND si.external_user_id = NEW.contact_external_id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'trg_channel_messages_lead_cache: % (%)', SQLERRM, SQLSTATE;
  END;
  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.trg_channel_messages_lead_cache() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_channel_messages_lead_cache ON public.channel_messages;
CREATE TRIGGER trg_channel_messages_lead_cache
  BEFORE INSERT ON public.channel_messages
  FOR EACH ROW
  WHEN (NEW.lead_id IS NULL AND NEW.channel = 'whatsapp')
  EXECUTE FUNCTION public.trg_channel_messages_lead_cache();

-- ─── 4. O relógio (pg_cron) ─────────────────────────────────────────────────
-- A cada 15 min. Sem campanha ATIVA o tick não faz nada. O horário comercial é
-- decidido DENTRO da função, em BRT; o cron roda em UTC e só dispara a checagem.

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'disparo-tick';
    PERFORM cron.schedule('disparo-tick', '*/15 * * * *', 'SELECT public.disparo_tick()');
  END IF;
END
$cron$;

NOTIFY pgrst, 'reload schema';
