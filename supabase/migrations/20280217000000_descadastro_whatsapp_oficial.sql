-- 20280217000000_descadastro_whatsapp_oficial.sql
--
-- Descadastro (opt-out) no WhatsApp OFICIAL. O template de retomada promete
-- "Responda SAIR para não receber mais mensagens" e traz o botão "Não tenho
-- interesse"; sem isto a promessa é falsa e a Meta penaliza a qualidade do número.
--
-- Quando chega mensagem RECEBIDA cujo texto é exatamente um pedido de parar:
--   1. aplica a etiqueta "Não perturbe" no lead (cria a etiqueta na org se faltar);
--   2. leva a entrada do lead, em todo funil que tenha etapa de PERDA, para essa
--      etapa. Os fluxos da Emdisa conferem "Está na etapa X?" antes de cada envio,
--      então tirar o card da etapa PARA as repescagens em andamento;
--   3. grava `lead_history` ('opt_out_whatsapp').
-- Entrada em etapa de ganho NUNCA é movida (decisão G do CTO: mover negócio ganho
-- para fora de "ganho" dispara `sale_reversed`, irreversível).
--
-- ── Por que um gatilho em `channel_messages` ───────────────────────────────
-- O webhook é edge function: mudar lá exige deploy e fica fora do banco. O gatilho
-- cobre toda mensagem recebida, pelo caminho que for. Falha aqui NUNCA pode impedir
-- a gravação da mensagem: corpo protegido por EXCEPTION, só WARNING.
--
-- ── Segurança ──────────────────────────────────────────────────────────────
-- É a direção SEGURA do risco do webhook sem assinatura: uma mensagem forjada só
-- consegue DESCADASTRAR um lead, nunca expor dado nem criar lead. O pedido precisa
-- ser a frase INTEIRA (não "sair da loja amanhã"): comparação exata, sem acento,
-- sem pontuação, sem caixa.
--
-- ── O botão "Não tenho interesse" ──────────────────────────────────────────
-- Assume-se que o toque no botão chega como texto igual ao rótulo do botão. NÃO
-- verificado: o template só foi enviado para análise. Conferir com o primeiro toque
-- real; se vier como outro tipo, ajustar `v_frases`/o campo lido.

-- Lock curto: o gatilho em `leads`/`channel_messages` e o ALTER TABLE disputam lock com o
-- tráfego de produção. Melhor falhar em 5 s e repetir do que travar o webhook ou
-- cair em deadlock (visto no teste, 11/12/2026).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE OR REPLACE FUNCTION public.trg_channel_messages_descadastro()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_frases constant text[] := ARRAY[
    'sair','parar','pare','cancelar','stop','descadastrar','remover',
    'nao tenho interesse','nao quero receber','nao quero mais receber','nao quero'
  ];
  v_norm text;
  v_lead uuid;
  v_tag  uuid;
  v_chave text;
BEGIN
  BEGIN
    IF NEW.direction <> 'incoming' OR NEW.channel <> 'whatsapp' THEN
      RETURN NEW;
    END IF;

    v_norm := lower(btrim(regexp_replace(
                translate(COALESCE(NEW.content, ''),
                          'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
                          'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'),
                '[^a-zA-Z ]', '', 'g')));
    IF (v_norm = ANY (v_frases)) IS NOT TRUE THEN
      RETURN NEW;
    END IF;

    -- Lead: o vínculo do webhook; senão, telefone ÚNICO na org.
    v_lead := NEW.lead_id;
    IF v_lead IS NULL THEN
      v_chave := public.canonical_br_whatsapp_id(COALESCE(NEW.contact_external_id, NEW.phone_number));
      SELECT l.id INTO v_lead
        FROM leads l
       WHERE l.organization_id = NEW.organization_id AND l.deleted_at IS NULL
         AND public.canonical_br_whatsapp_id(l.phone_digits) = v_chave
         AND (SELECT count(*) FROM leads o
               WHERE o.organization_id = NEW.organization_id AND o.deleted_at IS NULL
                 AND public.canonical_br_whatsapp_id(o.phone_digits) = v_chave) = 1;
    END IF;
    IF v_lead IS NULL THEN
      RAISE WARNING 'descadastro sem lead identificável: org=% contato=%', NEW.organization_id, NEW.contact_external_id;
      RETURN NEW;
    END IF;

    -- Etiqueta
    SELECT id INTO v_tag FROM tags WHERE organization_id = NEW.organization_id AND name = 'Não perturbe';
    IF v_tag IS NULL THEN
      INSERT INTO tags (organization_id, name, color)
      VALUES (NEW.organization_id, 'Não perturbe', '#ef4444')
      ON CONFLICT (name, organization_id) DO NOTHING;
      SELECT id INTO v_tag FROM tags WHERE organization_id = NEW.organization_id AND name = 'Não perturbe';
    END IF;
    INSERT INTO lead_tags (lead_id, tag_id) VALUES (v_lead, v_tag) ON CONFLICT (lead_id, tag_id) DO NOTHING;

    -- Entradas abertas -> etapa de perda do MESMO funil (ganho não é tocado).
    -- stage_id E stage_key no SET: os gatilhos `UPDATE OF stage_key` olham a lista do SET.
    UPDATE pipeline_entries pe
       SET stage_id = lost.id, stage_key = lost.stage_key, stage_changed_at = now()
      FROM pipeline_stages cur,
           -- a primeira etapa de PERDA de cada funil (derivada; não pode ser LATERAL
           -- sobre o alvo do UPDATE)
           (SELECT DISTINCT ON (s.pipeline_id) s.pipeline_id, s.id, s.stage_key
              FROM pipeline_stages s
             WHERE s.stage_role = 'lost' AND s.is_active IS NOT FALSE
             ORDER BY s.pipeline_id, s.position) lost
     WHERE pe.lead_id = v_lead
       AND pe.organization_id = NEW.organization_id
       AND lost.pipeline_id = pe.pipeline_id
       AND cur.id = pe.stage_id
       AND cur.stage_role NOT IN ('won', 'lost');

    INSERT INTO lead_history (lead_id, organization_id, action, description, created_by, source, metadata)
    VALUES (v_lead, NEW.organization_id, 'opt_out_whatsapp',
            'Pediu para não receber mais mensagens no WhatsApp', NULL, 'automation',
            jsonb_build_object('texto', left(COALESCE(NEW.content, ''), 60), 'channel_message_id', NEW.id));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'trg_channel_messages_descadastro: % (%)', SQLERRM, SQLSTATE;
  END;
  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.trg_channel_messages_descadastro() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_channel_messages_descadastro ON public.channel_messages;
CREATE TRIGGER trg_channel_messages_descadastro
  AFTER INSERT ON public.channel_messages
  FOR EACH ROW
  WHEN (NEW.direction = 'incoming' AND NEW.channel = 'whatsapp')
  EXECUTE FUNCTION public.trg_channel_messages_descadastro();

NOTIFY pgrst, 'reload schema';
