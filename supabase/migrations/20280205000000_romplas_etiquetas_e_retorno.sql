-- Sincroniza as etiquetas e o retorno do funil Venda Direta Romplas no
-- mesmo movimento que grava o evento de etapa usado pelo Estúdio.
CREATE FUNCTION private.romplas_registrar_etapa_de_contato()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_org uuid := TG_ARGV[0]::uuid;
  v_funnel uuid := TG_ARGV[1]::uuid;
  v_entry public.pipeline_entries%ROWTYPE;
  v_actor uuid := (SELECT auth.uid());
  v_actor_member uuid;
  v_responsible uuid;
  v_assignee uuid;
  v_due_day date;
  v_timezone text;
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

  IF v_entry.stage_key = 'aguardando_retorno' AND NOT EXISTS (
    SELECT 1 FROM public.follow_ups f WHERE f.organization_id = v_org
      AND f.pipeline_entry_id = v_entry.id AND f.is_automated
      AND f.title = 'Retornar sobre a proposta' AND f.completed_at IS NULL AND f.archived_at IS NULL
  ) THEN
    SELECT m.id INTO STRICT v_assignee
      FROM unnest(ARRAY[v_entry.assigned_to, v_responsible, v_actor_member])
        WITH ORDINALITY AS candidate(id, preference)
      JOIN public.team_members m ON m.id = candidate.id AND m.organization_id = v_org AND m.is_active
      ORDER BY candidate.preference LIMIT 1;

    SELECT coalesce(timezone, 'America/Sao_Paulo') INTO v_timezone
      FROM public.organizations WHERE id = v_org;
    v_due_day := (statement_timestamp() AT TIME ZONE v_timezone)::date + 1;
    v_due_day := v_due_day + CASE extract(isodow FROM v_due_day) WHEN 6 THEN 2 WHEN 7 THEN 1 ELSE 0 END;

    INSERT INTO public.follow_ups (
      organization_id, lead_id, pipeline_entry_id, deal_id, assigned_to,
      title, description, due_date, priority, is_automated
    ) VALUES (
      v_org, v_entry.lead_id, v_entry.id, v_entry.deal_id, v_assignee,
      'Retornar sobre a proposta', 'Confira a proposta e combine o próximo passo com o cliente.',
      (v_due_day + time '09:00') AT TIME ZONE v_timezone, 'normal', true
    );
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.romplas_registrar_etapa_de_contato() FROM PUBLIC, anon, authenticated;

DO $romplas$
DECLARE
  v_org uuid;
  v_funnel uuid;
BEGIN
  SELECT o.id, p.id INTO v_org, v_funnel
    FROM public.organizations o
    JOIN public.pipelines p ON p.organization_id = o.id AND p.slug = 'reativacao'
    WHERE o.slug = 'romplas' AND p.name = 'Venda Direta Romplas' AND p.type = 'custom';
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.tags (organization_id, name, color)
  VALUES (v_org, 'Falta ligar', '#d97706')
  ON CONFLICT (name, organization_id) DO NOTHING;

  EXECUTE format(
    $trigger$CREATE TRIGGER romplas_contato_inserido
      AFTER INSERT ON public.pipeline_entries FOR EACH ROW
      WHEN (NEW.organization_id = %L AND NEW.pipeline_id = %L
            AND NEW.stage_key IN ('falta_ligar', 'aguardando_retorno'))
      EXECUTE FUNCTION private.romplas_registrar_etapa_de_contato(%L, %L)$trigger$,
      v_org, v_funnel, v_org, v_funnel);

  EXECUTE format(
    $trigger$CREATE TRIGGER romplas_contato_movido
      AFTER UPDATE OF stage_id, stage_key, pipeline_id ON public.pipeline_entries FOR EACH ROW
      WHEN (NEW.organization_id = %L AND OLD.organization_id = NEW.organization_id
            AND (OLD.pipeline_id, OLD.stage_key) IS DISTINCT FROM (NEW.pipeline_id, NEW.stage_key)
            AND ((OLD.pipeline_id = %L AND OLD.stage_key = 'falta_ligar')
                 OR (NEW.pipeline_id = %L AND NEW.stage_key IN ('falta_ligar', 'ligacao_feita', 'aguardando_retorno'))))
      EXECUTE FUNCTION private.romplas_registrar_etapa_de_contato(%L, %L)$trigger$,
      v_org, v_funnel, v_funnel, v_org, v_funnel);

  EXECUTE format(
    $trigger$CREATE TRIGGER romplas_contato_excluido
      AFTER DELETE ON public.pipeline_entries FOR EACH ROW
      WHEN (OLD.organization_id = %L AND OLD.pipeline_id = %L AND OLD.stage_key = 'falta_ligar')
      EXECUTE FUNCTION private.romplas_registrar_etapa_de_contato(%L, %L)$trigger$,
      v_org, v_funnel, v_org, v_funnel);
END
$romplas$;
