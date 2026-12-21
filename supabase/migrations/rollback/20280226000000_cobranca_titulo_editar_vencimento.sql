-- Rollback de 20280226000000_cobranca_titulo_editar_vencimento.sql
-- Remove a RPC e o tipo de evento. O CHECK antigo recusaria linhas com o tipo
-- novo, então o DELETE abaixo vai antes: o histórico dessas edições se perde;
-- as datas já gravadas nos títulos ficam. Rode ANTES de reverter o front.

BEGIN;

DROP FUNCTION IF EXISTS public.cobranca_titulo_vencimento_editar(uuid, date, text);

DELETE FROM public.cobranca_eventos WHERE tipo = 'titulo_vencimento_alterado';

ALTER TABLE public.cobranca_eventos DROP CONSTRAINT cobranca_eventos_tipo_check;
ALTER TABLE public.cobranca_eventos ADD CONSTRAINT cobranca_eventos_tipo_check CHECK (tipo IN (
  'inadimplente_criado', 'inadimplente_editado', 'inadimplente_arquivado',
  'titulo_incluido', 'titulo_cancelado', 'importado',
  'caso_aberto', 'etapa_alterada', 'responsavel_alterado', 'caso_encerrado',
  'promessa_registrada', 'acordo_registrado', 'compromisso_encerrado',
  'pagamento_registrado', 'contato_registrado', 'nao_contatar_alterado',
  'mensagem_enviada', 'mensagem_recebida', 'envio_falhou'));

COMMIT;
