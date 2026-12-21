-- 20280226000000_cobranca_titulo_editar_vencimento.sql
--
-- Cobrança: a equipe precisa corrigir a data de vencimento de um título em
-- aberto (lançamento errado, prazo renegociado). Até aqui só dava para
-- cancelar e incluir de novo, o que perdia o número e o histórico do título.
--
-- Regras:
--   * só título EM ABERTO (pago/cancelado/baixado são histórico);
--   * título do ERP não: o ERP é a fonte e o próximo sync reescreveria a data;
--   * o vencimento é lido ao vivo (atraso, coluna da régua, mensagem), então
--     nada derivado precisa ser recalculado aqui;
--   * grava evento `titulo_vencimento_alterado` (de, para, motivo opcional).
--
-- Reversão: supabase/migrations/rollback/20280226000000_cobranca_titulo_editar_vencimento.sql

ALTER TABLE public.cobranca_eventos DROP CONSTRAINT cobranca_eventos_tipo_check;
ALTER TABLE public.cobranca_eventos ADD CONSTRAINT cobranca_eventos_tipo_check CHECK (tipo IN (
  'inadimplente_criado', 'inadimplente_editado', 'inadimplente_arquivado',
  'titulo_incluido', 'titulo_cancelado', 'titulo_vencimento_alterado', 'importado',
  'caso_aberto', 'etapa_alterada', 'responsavel_alterado', 'caso_encerrado',
  'promessa_registrada', 'acordo_registrado', 'compromisso_encerrado',
  'pagamento_registrado', 'contato_registrado', 'nao_contatar_alterado',
  'mensagem_enviada', 'mensagem_recebida', 'envio_falhou'));

CREATE FUNCTION public.cobranca_titulo_vencimento_editar(
  p_titulo uuid, p_vencimento date, p_motivo text DEFAULT NULL
)
RETURNS date
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_t    public.cobranca_titulos%ROWTYPE;
  v_caso uuid;
BEGIN
  SELECT * INTO v_t FROM public.cobranca_titulos WHERE id = p_titulo FOR UPDATE;
  IF v_t.id IS NULL THEN
    RAISE EXCEPTION 'Título não encontrado.' USING ERRCODE = 'PT404', DETAIL = 'titulo_nao_encontrado';
  END IF;
  PERFORM private.cobranca_exigir(v_t.organization_id, 'edit');

  IF p_vencimento IS NULL OR p_vencimento < DATE '2000-01-01' OR p_vencimento > DATE '2100-12-31' THEN
    RAISE EXCEPTION 'Informe uma data de vencimento válida.' USING ERRCODE = 'PT422', DETAIL = 'vencimento_invalido';
  END IF;
  IF v_t.status <> 'aberto' THEN
    RAISE EXCEPTION 'Só título em aberto pode mudar de vencimento.' USING ERRCODE = 'PT422', DETAIL = 'titulo_nao_aberto';
  END IF;
  IF v_t.origem = 'erp' THEN
    RAISE EXCEPTION 'O vencimento de título do ERP muda no ERP.' USING ERRCODE = 'PT422', DETAIL = 'titulo_do_erp';
  END IF;
  IF p_vencimento = v_t.vencimento THEN
    RETURN v_t.vencimento;
  END IF;

  UPDATE public.cobranca_titulos SET vencimento = p_vencimento WHERE id = p_titulo;

  SELECT id INTO v_caso FROM public.cobranca_casos
   WHERE inadimplente_id = v_t.inadimplente_id AND encerrado_em IS NULL;
  PERFORM private.cobranca_evento(v_t.organization_id, v_t.inadimplente_id, v_caso, 'titulo_vencimento_alterado',
    jsonb_build_object(
      'titulo_id', p_titulo,
      'numero', v_t.numero,
      'de', v_t.vencimento,
      'para', p_vencimento,
      'motivo', NULLIF(btrim(p_motivo), '')));
  RETURN p_vencimento;
END
$fn$;

REVOKE ALL ON FUNCTION public.cobranca_titulo_vencimento_editar(uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cobranca_titulo_vencimento_editar(uuid, date, text) TO authenticated, service_role;
