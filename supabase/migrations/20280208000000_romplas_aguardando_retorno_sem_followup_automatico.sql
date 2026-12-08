-- Romplas: card em "Aguardando retorno" deixa de gerar follow-up automatico
-- ("Retornar sobre a proposta", proximo dia util 09:00). O time agenda a mao.
--
-- Corpo vivo em prod lido em 08/12/2026; esta migration so remove o bloco do
-- follow-up. Etiquetas "Falta ligar" / "Ligacao feita" / "Contato ativo" ficam
-- identicas. Follow-ups ja criados nao sao tocados.
CREATE OR REPLACE FUNCTION private.romplas_registrar_etapa_de_contato()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_org uuid := TG_ARGV[0]::uuid;
  v_funnel uuid := TG_ARGV[1]::uuid;
  v_entry public.pipeline_entries%ROWTYPE;
  v_actor uuid := (SELECT auth.uid());
  v_actor_member uuid;
  v_responsible uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_entry := OLD;
  ELSE
    v_entry := NEW;
  END IF;

  IF v_entry.organization_id IS DISTINCT FROM v_org OR v_actor IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT id INTO v_actor_member FROM public.team_members
   WHERE organization_id = v_org AND user_id = v_actor AND is_active;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- As etiquetas pertencem à pessoa. Serialize a fila caso haja dois cards
  -- desse contato e preserve a pendência enquanto algum deles esperar ligação.
  SELECT l.responsible_id INTO v_responsible FROM public.leads l
   WHERE l.id = v_entry.lead_id AND l.organization_id = v_org AND l.deleted_at IS NULL
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF EXISTS (
    SELECT 1 FROM public.pipeline_entries e WHERE e.organization_id = v_org
      AND e.pipeline_id = v_funnel AND e.lead_id = v_entry.lead_id
      AND e.stage_key = 'falta_ligar' AND e.closed_at IS NULL
  ) THEN
    INSERT INTO public.lead_tags (lead_id, tag_id)
    SELECT v_entry.lead_id, t.id FROM public.tags t
     WHERE t.organization_id = v_org AND t.name = 'Falta ligar'
    ON CONFLICT (lead_id, tag_id) DO NOTHING;
  ELSE
    DELETE FROM public.lead_tags lt USING public.tags t
     WHERE lt.lead_id = v_entry.lead_id AND lt.tag_id = t.id
       AND t.organization_id = v_org AND t.name = 'Falta ligar';
  END IF;

  IF TG_OP = 'DELETE' OR v_entry.pipeline_id IS DISTINCT FROM v_funnel THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND v_entry.stage_key = 'ligacao_feita' THEN
    INSERT INTO public.lead_tags (lead_id, tag_id)
    SELECT v_entry.lead_id, t.id FROM public.tags t
     WHERE t.organization_id = v_org AND t.name IN ('Ligação feita', 'Contato ativo')
    ON CONFLICT (lead_id, tag_id) DO NOTHING;
  END IF;

  RETURN NULL;
END;
$function$;
