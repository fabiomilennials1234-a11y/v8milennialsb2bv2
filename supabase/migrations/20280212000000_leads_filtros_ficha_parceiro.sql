-- 20280212000000_leads_filtros_ficha_parceiro.sql
--
-- Campos calculados do PostgREST para a aba de filtros da Ficha do Parceiro.
-- Cada um vira filtro na lista, na contagem e na exportação pelo mesmo
-- `applyLeadListFilters` — o filtro roda no banco, ANTES do count/range, e a
-- lista nunca filtra só os 50 leads carregados.
--
--   lead_erp_situacao(leads)   situação do cliente no ERP ("0".."3"; "-" = não informada)
--   lead_erp_cidade(leads)     cidade do cadastro do ERP, em maiúsculas
--   lead_negocios_abertos(leads)  nº de negócios (cards de funil) em aberto
--   lead_negocios_total(leads)    nº de negócios (cards de funil) no total
--   lead_tag_ids(leads)        ids das etiquetas do lead
--   filtro_cidades_erp()       as cidades que a org tem, com a contagem
--
-- ── Por que SQL INVOKER e não SECURITY DEFINER ───────────────────────────
-- A `tem_agenda` (20280206000000) nasceu DEFINER e levou 14,6 s em 13 mil leads:
-- função DEFINER não é inlinada, e a guarda de org rodava por linha. Estas são
-- `LANGUAGE sql STABLE SECURITY INVOKER` de uma só expressão: o Postgres as
-- inlina como subconsulta na query da lista, e a RLS de cada tabela lida
-- (upsell_clients, pipeline_entries, lead_tags...) é a do CHAMADOR — o filtro
-- nunca mostra mais do que a tela já mostraria.
-- Medido em produção (Café Jurerê, 13,3 mil leads, só leitura, 09/12):
--   situação ...... ~130 ms na org inteira
--   negócios ...... ~210 ms (abertos + total juntos)
--
-- ── Regras ───────────────────────────────────────────────────────────────
-- Situação/cidade: MESMA regra da ficha (`aplicarCadastroCafeJurere`): o
-- snapshot `erp_metadata.cadastro` manda quando existe; sem ele vale
-- `erp_metadata.<chave>` e depois a coluna (`erp_status`/`erp_city`). Ler só a
-- coluna erra para Ativo em ~31 clientes (sync por recorte só regrava 0/3).
-- O cliente se acha por CÓDIGO (`external_id = btrim(erp_code)`), não por
-- `lead_id`: 59 leads ficam sem cliente pelo `lead_id` e 0 pelo código.
--
-- Negócio = card do lead num funil ATIVO (`pipeline_entries`) cujo negócio, se
-- houver, não foi apagado. Aberto = a regra da `relacao_negocios`: o
-- `deals.outcome` manda; sem ele, a etapa `won`/`lost` encerra. Venda avulsa
-- (deal sem card) NÃO conta aqui — é o que o card do funil mostra.
--
-- Para o Postgres inlinar, a função não pode ter `SET search_path` (opção de
-- função bloqueia a inlinagem) e o corpo é UMA expressão (por isso os
-- `SELECT (SELECT ...)`). Sem o SET pinado a trava de search_path não se aplica:
-- ela existe para DEFINER, e estas são INVOKER com tudo qualificado por `public.`.
--
-- Parâmetro sem nome em todas, para o PostgREST não as expor como RPC.
-- Sem colunas, sem gatilhos, sem backfill: nada escreve em `leads`.
-- Rollback: supabase/migrations/rollback/20280212000000_leads_filtros_ficha_parceiro.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.lead_erp_situacao(public.leads)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT coalesce((
    SELECT nullif(btrim(CASE
        WHEN jsonb_typeof(c.erp_metadata -> 'cadastro') = 'object'
         AND c.erp_metadata -> 'cadastro' <> '{}'::jsonb
          THEN c.erp_metadata -> 'cadastro' ->> 'situacaoParceiro'
        ELSE coalesce(c.erp_metadata ->> 'situacaoParceiro', c.erp_status)
      END), '')
    FROM public.upsell_clients c
    WHERE c.organization_id = ($1).organization_id
      AND c.external_source = 'toth'
      AND c.external_id = btrim(($1).erp_code)
    LIMIT 1
  ), '-');
$$;

CREATE OR REPLACE FUNCTION public.lead_erp_cidade(public.leads)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT (
    SELECT upper(nullif(btrim(CASE
        WHEN jsonb_typeof(c.erp_metadata -> 'cadastro') = 'object'
         AND c.erp_metadata -> 'cadastro' <> '{}'::jsonb
          THEN c.erp_metadata -> 'cadastro' ->> 'cidade'
        ELSE coalesce(c.erp_metadata ->> 'cidade', c.erp_city)
      END), ''))
    FROM public.upsell_clients c
    WHERE c.organization_id = ($1).organization_id
      AND c.external_source = 'toth'
      AND c.external_id = btrim(($1).erp_code)
    LIMIT 1
  );
$$;

CREATE OR REPLACE FUNCTION public.lead_negocios_abertos(public.leads)
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT (SELECT count(*)::integer
  FROM public.pipeline_entries pe
  JOIN public.pipelines p ON p.id = pe.pipeline_id
    AND p.organization_id = pe.organization_id AND p.is_active = true
  LEFT JOIN public.deals d ON d.id = pe.deal_id
    AND d.organization_id = pe.organization_id AND d.deleted_at IS NULL
  LEFT JOIN public.pipeline_stages st ON st.pipeline_id = pe.pipeline_id
    AND st.organization_id = pe.organization_id AND st.is_active = true
    AND (st.stage_key = pe.stage_key OR st.id::text = pe.stage_key)
  WHERE pe.organization_id = ($1).organization_id
    AND pe.lead_id = ($1).id
    AND (pe.deal_id IS NULL OR d.id IS NOT NULL)
    AND CASE
      WHEN d.outcome IN ('won', 'lost', 'open') THEN d.outcome
      WHEN st.stage_role IN ('won', 'lost') THEN st.stage_role::text
      ELSE 'open'
    END = 'open');
$$;

CREATE OR REPLACE FUNCTION public.lead_negocios_total(public.leads)
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT (SELECT count(*)::integer
  FROM public.pipeline_entries pe
  JOIN public.pipelines p ON p.id = pe.pipeline_id
    AND p.organization_id = pe.organization_id AND p.is_active = true
  LEFT JOIN public.deals d ON d.id = pe.deal_id
    AND d.organization_id = pe.organization_id AND d.deleted_at IS NULL
  WHERE pe.organization_id = ($1).organization_id
    AND pe.lead_id = ($1).id
    AND (pe.deal_id IS NULL OR d.id IS NOT NULL));
$$;

CREATE OR REPLACE FUNCTION public.lead_tag_ids(public.leads)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT coalesce(
    (SELECT array_agg(lt.tag_id) FROM public.lead_tags lt WHERE lt.lead_id = ($1).id),
    '{}'::uuid[]
  );
$$;

-- As cidades que a org tem, para o seletor do filtro. Uma chamada por abertura
-- do painel (o front guarda em cache). RLS do chamador + corte por org.
CREATE OR REPLACE FUNCTION public.filtro_cidades_erp()
RETURNS TABLE (cidade text, total bigint) LANGUAGE sql STABLE SECURITY INVOKER
AS $$
  SELECT x.cidade, count(*) AS total
  FROM (
    SELECT upper(nullif(btrim(CASE
        WHEN jsonb_typeof(c.erp_metadata -> 'cadastro') = 'object'
         AND c.erp_metadata -> 'cadastro' <> '{}'::jsonb
          THEN c.erp_metadata -> 'cadastro' ->> 'cidade'
        ELSE coalesce(c.erp_metadata ->> 'cidade', c.erp_city)
      END), '')) AS cidade
    FROM public.upsell_clients c
    WHERE c.external_source = 'toth'
      AND c.organization_id IN (SELECT g.org_id FROM public.get_my_organization_ids() AS g(org_id))
  ) x
  WHERE x.cidade IS NOT NULL
  GROUP BY x.cidade
  ORDER BY x.cidade;
$$;

COMMENT ON FUNCTION public.lead_erp_situacao(public.leads) IS
  'Situação do cliente no ERP (0 ativo, 1 inativo, 2 bloqueado, 3 inconsistente; "-" = não informada). Mesma regra da ficha: cadastro do ERP antes da coluna. Cliente por external_id = erp_code. RLS do chamador.';
COMMENT ON FUNCTION public.lead_erp_cidade(public.leads) IS
  'Cidade do cadastro do ERP, em maiúsculas; NULL se não informada. Mesma regra da ficha. RLS do chamador.';
COMMENT ON FUNCTION public.lead_negocios_abertos(public.leads) IS
  'Quantos negócios (cards em funil ativo) do lead estão abertos. Regra de relacao_negocios. Venda avulsa sem card não conta. RLS do chamador.';
COMMENT ON FUNCTION public.lead_negocios_total(public.leads) IS
  'Quantos negócios (cards em funil ativo) o lead tem, abertos ou não. RLS do chamador.';
COMMENT ON FUNCTION public.lead_tag_ids(public.leads) IS
  'Ids das etiquetas do lead; filtre com overlaps. RLS do chamador.';
COMMENT ON FUNCTION public.filtro_cidades_erp() IS
  'Cidades do ERP da org com a contagem de clientes, para o filtro de cidade da Ficha do Parceiro.';

REVOKE ALL ON FUNCTION public.lead_erp_situacao(public.leads) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lead_erp_cidade(public.leads) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lead_negocios_abertos(public.leads) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lead_negocios_total(public.leads) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.lead_tag_ids(public.leads) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.filtro_cidades_erp() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lead_erp_situacao(public.leads) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lead_erp_cidade(public.leads) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lead_negocios_abertos(public.leads) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lead_negocios_total(public.leads) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lead_tag_ids(public.leads) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.filtro_cidades_erp() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
