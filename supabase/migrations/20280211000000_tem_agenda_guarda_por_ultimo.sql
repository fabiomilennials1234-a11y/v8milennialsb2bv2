-- 20280211000000_tem_agenda_guarda_por_ultimo.sql
--
-- CORREÇÃO DE DESEMPENHO de public.tem_agenda(leads) (20280206000000).
--
-- Medido em produção (08/12), como usuário authenticated de uma org de 13 mil
-- leads: filtrar `tem_agenda = false` levava 14,6 s. A mesma regra escrita em
-- SQL direto, sem função, leva ~90 ms.
--
-- Causa: a função é SECURITY DEFINER, então o Postgres não a "inlina" e a roda
-- uma vez por linha. A guarda de organização
--     l.organization_id IN (SELECT ... FROM get_my_organization_ids())
-- ficava ANTES dos EXISTS e era reavaliada em cada uma dessas chamadas.
-- `get_my_organization_ids()` encadeia duas funções DEFINER (vínculo + bloqueio
-- de assinatura): ~0,5 ms por chamada × 13 mil linhas. Numa política de RLS ela
-- roda uma vez (vira InitPlan); dentro de uma função não.
--
-- Correção: os três EXISTS vêm PRIMEIRO e a guarda por ÚLTIMO. O `AND` avalia da
-- esquerda para a direita e para no primeiro falso: o cliente SEM agenda (a
-- maioria, ~88 % na maior org) nunca paga a guarda. Medido na mesma org, nas
-- mesmas condições:
--     só tem_agenda = false ........ 14,6 s -> 2,1 s
--     agendados (true) ............. 5,5 s  -> 2,3 s
--
-- ── Segurança: nada muda para quem chama ─────────────────────────────────
-- Com a guarda por último, o resultado só é TRUE se a guarda passar; a ordem só
-- decide QUANDO ela roda. Para a guarda continuar sendo a única porta, os três
-- EXISTS agora se amarram TODOS à org do lead recebido. Antes, o de
-- scheduled_user_messages usava só `lead_id`: com a guarda por último, um lead
-- de outra org forjado com a org do próprio atacante passaria na guarda e
-- revelaria, pela mensagem agendada, que aquele lead tem agenda. Agora o
-- EXISTS só casa quando o lead é mesmo daquela org. (Coberto no pgTAP, XO3.)
--
-- Só troca o corpo da função: mesma assinatura, mesmos grants, mesmo contrato.
-- Rollback: supabase/migrations/rollback/20280211000000_tem_agenda_guarda_por_ultimo.sql

CREATE OR REPLACE FUNCTION public.tem_agenda(l public.leads)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT (
       EXISTS (
         SELECT 1 FROM public.meetings m
          WHERE m.organization_id = l.organization_id
            AND m.lead_id = l.id
            AND m.status = 'scheduled'
       )
    OR EXISTS (
         SELECT 1 FROM public.agenda_contatos a
          WHERE a.organization_id = l.organization_id
            AND a.lead_id = l.id
            AND a.concluida_em IS NULL
       )
    OR EXISTS (
         SELECT 1 FROM public.scheduled_user_messages s
          WHERE s.organization_id = l.organization_id
            AND s.lead_id = l.id
            AND s.status IN ('scheduled', 'sending')
       )
  )
  -- Guarda por ÚLTIMO de propósito (ver o cabeçalho): só roda quando há agenda.
  AND l.organization_id IN (SELECT g.org_id FROM public.get_my_organization_ids() AS g(org_id));
$$;

COMMENT ON FUNCTION public.tem_agenda(public.leads) IS
  'Cliente tem agenda: reunião aberta, próximo contato aberto ou mensagem agendada por sair. Coluna computada do PostgREST. Só vale para leads de orgs do chamador. Os EXISTS vêm antes da guarda de org (desempenho: 14,6 s -> 2,1 s numa org de 13 mil leads).';
