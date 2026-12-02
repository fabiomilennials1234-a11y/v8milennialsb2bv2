-- 20280131000000_agenda_editar_agendamento.sql
--
-- Editar agendamento na Agenda do Comando (Café Jurerê, 30/11). Com a tela
-- /agenda desligada (`agenda_so_no_comando`), a reunião e o próximo contato só
-- existem no Comando, que não sabia editá-los. O formulário de edição é o
-- mesmo do "Nova agenda"; estas duas funções são o que ele precisa e o banco
-- ainda não tinha.
--
-- 1. `agenda_contato_editar` — grava EXATAMENTE dia, observação e contato de
--    um próximo contato aberto. `agenda_contato_marcar` não serve para editar:
--    ela mantém a observação antiga quando a nova vem vazia (COALESCE), então
--    apagar a observação era impossível.
--
-- 2. `reuniao_definir_participantes` — deixa a reunião com EXATAMENTE a lista
--    dada, numa transação: remove quem saiu, inclui quem entrou. Repetir com a
--    mesma lista não muda nada. Na Café 90% das reuniões têm participante
--    (1.460 de 1.631, 30/11).
--    Diferença de fundo para o INSERT direto de hoje (useCreateMeeting): a
--    policy de `meeting_participants` só confere a org da REUNIÃO, não a do
--    participante. Aqui o participante novo tem que ser membro ATIVO da mesma
--    org. Quem já participa fica, mesmo inativo — editar o horário não pode
--    obrigar a tirar quem saiu da equipe.
--
-- ── Segurança ────────────────────────────────────────────────────────────
-- As duas são SECURITY INVOKER: a RLS decide quem edita, igual a todo o resto
-- da agenda.
--   agenda_contatos: o dono ou o admin da org. Os outros não veem a linha →
--   "Agenda não encontrada".
--   meetings/meeting_participants: membro ativo da org.
-- As travas de linha continuam valendo: `agenda_contatos_imutaveis` (cliente
-- e dono não mudam) e `fn_lead_phone_do_mesmo_lead` (o contato é do cliente).
-- Sem EXECUTE para PUBLIC/anon.
--
-- ADITIVA: duas funções novas, nada existente muda.
-- Rollback: supabase/migrations/rollback/20280131000000_agenda_editar_agendamento.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.agenda_contato_editar(
  p_id uuid,
  p_data date,
  p_observacao text DEFAULT NULL,
  p_lead_phone uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF p_id IS NULL OR p_data IS NULL THEN
    RAISE EXCEPTION 'Escolha a data da agenda.' USING ERRCODE = '22023';
  END IF;

  -- Grava o que veio, inclusive vazio: observação em branco APAGA, contato
  -- nulo tira o contato. É a diferença para o "marcar".
  UPDATE public.agenda_contatos a
     SET data_agenda   = p_data,
         observacao    = NULLIF(btrim(p_observacao), ''),
         lead_phone_id = p_lead_phone
   WHERE a.id = p_id
     AND a.concluida_em IS NULL;

  -- A RLS esconde a agenda de quem não pode editá-la: "não achei" e "não pode"
  -- dão a mesma resposta, sem revelar que ela existe.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agenda não encontrada.' USING ERRCODE = 'P0002';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reuniao_definir_participantes(
  p_meeting uuid,
  p_participantes uuid[]
)
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_org uuid;
  v_ids uuid[];
BEGIN
  SELECT m.organization_id INTO v_org FROM public.meetings m WHERE m.id = p_meeting;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Reunião não encontrada.' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT x.id), '{}')
    INTO v_ids
    FROM unnest(COALESCE(p_participantes, '{}')) AS x(id)
   WHERE x.id IS NOT NULL;

  -- Quem entra tem que ser da equipe ATIVA desta org. Quem já participa fica.
  IF EXISTS (
       SELECT 1 FROM unnest(v_ids) AS x(id)
        WHERE NOT EXISTS (SELECT 1 FROM public.team_members tm
                           WHERE tm.id = x.id AND tm.organization_id = v_org AND tm.is_active)
          AND NOT EXISTS (SELECT 1 FROM public.meeting_participants mp
                           WHERE mp.meeting_id = p_meeting AND mp.team_member_id = x.id)) THEN
    RAISE EXCEPTION 'Participante não é da equipe desta organização.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.meeting_participants mp
   WHERE mp.meeting_id = p_meeting
     AND NOT (mp.team_member_id = ANY (v_ids));

  INSERT INTO public.meeting_participants (meeting_id, team_member_id)
  SELECT p_meeting, x.id FROM unnest(v_ids) AS x(id)
  ON CONFLICT (meeting_id, team_member_id) DO NOTHING;
END;
$function$;

REVOKE ALL ON FUNCTION public.agenda_contato_editar(uuid, date, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reuniao_definir_participantes(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agenda_contato_editar(uuid, date, text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reuniao_definir_participantes(uuid, uuid[]) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
