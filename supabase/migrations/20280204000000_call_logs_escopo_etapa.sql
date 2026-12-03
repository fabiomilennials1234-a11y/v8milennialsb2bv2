-- Preserve a etapa da ligação mesmo quando o negócio muda de posição.
ALTER TABLE public.call_logs
  ADD COLUMN pipeline_entry_id uuid,
  ADD COLUMN pipeline_id uuid,
  ADD COLUMN stage_id uuid;

CREATE INDEX call_logs_manual_pipeline_stage_started_idx
  ON public.call_logs (organization_id, pipeline_id, stage_id, started_at, id)
  WHERE direction = 'outbound'
    AND voip_call_id IS NULL
    AND voip_provider IS NULL
    AND user_id IS NOT NULL;

CREATE FUNCTION private.set_call_log_pipeline_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.pipeline_entry_id, NEW.pipeline_id, NEW.stage_id)
       IS DISTINCT FROM ROW(OLD.pipeline_entry_id, OLD.pipeline_id, OLD.stage_id)
       OR (OLD.pipeline_entry_id IS NOT NULL AND
           ROW(NEW.organization_id, NEW.lead_id, NEW.user_id, NEW.direction,
               NEW.started_at, NEW.voip_call_id, NEW.voip_provider)
           IS DISTINCT FROM
           ROW(OLD.organization_id, OLD.lead_id, OLD.user_id, OLD.direction,
               OLD.started_at, OLD.voip_call_id, OLD.voip_provider)) THEN
      RAISE EXCEPTION 'O contexto da ligação registrada não pode ser alterado.'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.pipeline_id IS NOT NULL OR NEW.stage_id IS NOT NULL THEN
    RAISE EXCEPTION 'Informe apenas o negócio para registrar a ligação no funil.'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.pipeline_entry_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF (SELECT auth.uid()) IS NULL
     OR NEW.user_id IS DISTINCT FROM (SELECT auth.uid())
     OR NEW.voip_call_id IS NOT NULL OR NEW.voip_provider IS NOT NULL THEN
    RAISE EXCEPTION 'O registro manual deve pertencer ao usuário autenticado.'
      USING ERRCODE = '42501';
  END IF;

  SELECT e.pipeline_id, s.id
    INTO NEW.pipeline_id, NEW.stage_id
  FROM public.pipeline_entries e
  JOIN public.pipelines p ON p.id = e.pipeline_id AND p.organization_id = e.organization_id
  JOIN public.pipeline_stages s ON s.pipeline_id = e.pipeline_id
    AND s.organization_id = e.organization_id
    AND (s.id = e.stage_id OR (e.stage_id IS NULL AND s.stage_key = e.stage_key))
  WHERE e.id = NEW.pipeline_entry_id
    AND e.organization_id = NEW.organization_id
    AND e.lead_id = NEW.lead_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'O negócio ou a etapa está indisponível para registrar a ligação.'
      USING ERRCODE = '42501';
  END IF;

  NEW.started_at := statement_timestamp();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.set_call_log_pipeline_scope() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER set_call_log_pipeline_scope
BEFORE INSERT OR UPDATE OF pipeline_entry_id, pipeline_id, stage_id, organization_id,
  lead_id, user_id, direction, started_at, voip_call_id, voip_provider
ON public.call_logs
FOR EACH ROW EXECUTE FUNCTION private.set_call_log_pipeline_scope();

CREATE POLICY scoped_call_logs_select_pipeline ON public.call_logs
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (pipeline_id IS NULL OR EXISTS (
    SELECT 1 FROM public.pipelines p
    WHERE p.id = call_logs.pipeline_id AND p.organization_id = call_logs.organization_id
  ));
