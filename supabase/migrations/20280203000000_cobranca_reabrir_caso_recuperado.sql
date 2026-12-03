-- 20280203000000_cobranca_reabrir_caso_recuperado.sql
--
-- Cobrança (Agilsul): quem arrasta um caso para Recuperado por engano precisa
-- poder tirá-lo de lá. Hoje `cobranca_caso_mover` recusa qualquer caso
-- encerrado ("Caso encerrado não volta ao fluxo") e o card em Recuperado nem
-- arrasta na tela.
--
-- Regra nova, só para o desfecho Recuperado: mover o caso para uma coluna
-- ABERTA reabre o caso (encerrado_em e desfecho voltam a NULL, etapa_desde
-- recomeça). Perdido e Cancelado seguem definitivos: esses desfechos baixam ou
-- cancelam títulos, e desfazer isso aqui seria adivinhar o que o ERP diz.
--
-- Recuperado só mexe em compromissos (cumpridos) e em pagamentos, que ficam
-- como estão: o histórico não se reescreve. Reaberto sem saldo, o caso não
-- recebe mensagem da régua (o candidato exige saldo > 0) e não pode ser
-- reaberto se o devedor já tem outro caso aberto (índice único parcial).
--
-- Mesma assinatura da função: CREATE OR REPLACE preserva os GRANTs.
-- Reversão: supabase/migrations/rollback/20280203000000_cobranca_reabrir_caso_recuperado.sql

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
  v_reabre boolean := false;
BEGIN
  SELECT * INTO v_caso FROM public.cobranca_casos WHERE id = p_caso FOR UPDATE;
  IF v_caso.id IS NULL THEN
    RAISE EXCEPTION 'Caso não encontrado.' USING ERRCODE = 'PT404', DETAIL = 'caso_nao_encontrado';
  END IF;
  PERFORM private.cobranca_exigir(v_caso.organization_id, 'edit');

  SELECT * INTO v_etapa FROM public.cobranca_etapas
   WHERE id = p_etapa AND organization_id = v_caso.organization_id;
  IF v_etapa.id IS NULL THEN
    RAISE EXCEPTION 'Etapa não encontrada.' USING ERRCODE = 'PT404', DETAIL = 'etapa_nao_encontrada';
  END IF;

  IF v_caso.encerrado_em IS NOT NULL THEN
    -- Só o Recuperado volta, e só para uma coluna aberta.
    IF v_caso.desfecho IS DISTINCT FROM 'recuperado' OR v_etapa.papel <> 'aberta' THEN
      RAISE EXCEPTION 'Caso encerrado não volta ao fluxo.' USING ERRCODE = 'PT422', DETAIL = 'caso_encerrado';
    END IF;
    IF EXISTS (SELECT 1 FROM public.cobranca_casos
                WHERE inadimplente_id = v_caso.inadimplente_id AND encerrado_em IS NULL) THEN
      RAISE EXCEPTION 'Este cliente já tem outro caso em aberto.' USING ERRCODE = 'PT422', DETAIL = 'ja_ha_caso_aberto';
    END IF;
    v_reabre := true;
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
           etapa_desde = CASE WHEN etapa_id = p_etapa AND NOT v_reabre THEN etapa_desde ELSE now() END,
           encerrado_em = NULL,
           desfecho = NULL
     WHERE id = p_caso;
    IF v_caso.etapa_id <> p_etapa THEN
      PERFORM private.cobranca_evento(v_caso.organization_id, v_caso.inadimplente_id, p_caso,
        'etapa_alterada',
        jsonb_build_object('de', v_caso.etapa_id, 'para', p_etapa) ||
        CASE WHEN v_reabre THEN jsonb_build_object('reaberto', true) ELSE '{}'::jsonb END);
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
