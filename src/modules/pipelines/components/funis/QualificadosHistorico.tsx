import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown } from "lucide-react";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";
import { formatPhoneBR } from "@/shared/format/phone";
import { useOrganization } from "@/modules/identity";
import {
  useQualificadosContagem,
  useQualificadosLista,
  type PeriodoQualificados,
} from "@/modules/pipelines/hooks/model/useQualificadosHistorico";
import {
  OPCOES_PERIODO_QUALIFICADOS,
  PASSO_DA_LISTA,
  ondeEstaAgora,
  rotuloDaQualificacao,
} from "@/modules/pipelines/lib/qualificados";

interface QualificadosHistoricoProps {
  pipelineId: string;
  stageId: string;
}

/**
 * Histórico de qualificados no alto da coluna de uma etapa com transição
 * automática (flag `funil_qualificados_historico`).
 *
 * O card que entra em ✅ Qualificado segue para o funil de negociação, então a
 * coluna nunca acumula. Este bloco lê o caderno de eventos e mostra quantos
 * passaram por aqui hoje / na semana / no mês e QUEM são, com o dado do lead e
 * onde ele está agora. É só leitura: nada aqui move, cria ou fecha card, e por
 * isso nenhuma automação do funil dispara.
 */
export function QualificadosHistorico({ pipelineId, stageId }: QualificadosHistoricoProps) {
  const navigate = useNavigate();
  const { timezone } = useOrganization();
  const [aberto, setAberto] = useState(false);
  const [periodo, setPeriodo] = useState<PeriodoQualificados>("hoje");
  const [limite, setLimite] = useState(PASSO_DA_LISTA);

  const contagem = useQualificadosContagem(pipelineId, stageId, true);
  // A lista só é buscada com o bloco aberto: fechado, o custo é o da contagem.
  const lista = useQualificadosLista(pipelineId, stageId, periodo, limite, aberto);

  const c = contagem.data;
  const agora = new Date();
  const total = lista.data?.total ?? 0;
  const itens = lista.data?.itens ?? [];

  return (
    <section
      aria-label="Histórico de qualificados"
      className="mx-2.5 mb-2.5 overflow-hidden rounded-xl border border-border/60 bg-card/60"
    >
      <button
        type="button"
        onClick={() => setAberto((v) => !v)}
        aria-expanded={aberto}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-muted-foreground">Qualificados</span>
        <span className="ml-auto flex items-baseline gap-3 text-[11px] text-muted-foreground">
          <Numero rotulo="Hoje" valor={c?.hoje} carregando={contagem.isLoading} />
          <Numero rotulo="Semana" valor={c?.semana} carregando={contagem.isLoading} />
          <Numero rotulo="Mês" valor={c?.mes} carregando={contagem.isLoading} />
        </span>
        <ChevronDown
          aria-hidden
          className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", aberto && "rotate-180")}
        />
      </button>

      {contagem.isError && (
        <p role="status" className="px-3 pb-2 text-[11px] text-warning-strong">
          Não foi possível carregar a contagem agora.
        </p>
      )}

      {aberto && (
        <div className="border-t border-border/50">
          <div className="px-3 py-2">
            <SegmentedControl
              label="Período dos qualificados"
              options={OPCOES_PERIODO_QUALIFICADOS.map((o) => ({ ...o }))}
              value={periodo}
              onValueChange={(v) => {
                setPeriodo(v as PeriodoQualificados);
                setLimite(PASSO_DA_LISTA);
              }}
            />
          </div>

          {lista.isError ? (
            <p role="status" className="px-3 pb-3 text-[11.5px] text-warning-strong">
              Não foi possível carregar a lista. Tente de novo em instantes.
            </p>
          ) : lista.isLoading ? (
            <p className="px-3 pb-3 text-[11.5px] text-muted-foreground">Carregando…</p>
          ) : itens.length === 0 ? (
            <p className="px-3 pb-3 text-[11.5px] text-muted-foreground">Ninguém foi qualificado neste período.</p>
          ) : (
            <ul className="max-h-[360px] divide-y divide-border/40 overflow-y-auto">
              {itens.map((q) => {
                const onde = ondeEstaAgora(q.atualFunil, q.atualEtapa);
                return (
                  <li key={q.leadId}>
                    <button
                      type="button"
                      onClick={() => navigate(`/leads?lead=${q.leadId}`)}
                      className="block w-full px-3 py-2 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold">{q.nome || "Sem nome"}</span>
                        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                          {rotuloDaQualificacao(q.qualificadoEm, agora, timezone)}
                        </span>
                      </span>
                      <span className="block truncate text-[11.5px] text-muted-foreground">
                        {[q.empresa, q.telefone ? formatPhoneBR(q.telefone) : null].filter(Boolean).join(" · ") || "—"}
                      </span>
                      {(onde || q.responsavel || q.vezes > 1) && (
                        <span className="block truncate text-[11px] text-muted-foreground/80">
                          {[
                            onde ? `Agora: ${onde}` : null,
                            q.responsavel,
                            q.vezes > 1 ? `qualificado ${q.vezes}×` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {itens.length > 0 && itens.length < total && (
            <button
              type="button"
              onClick={() => setLimite((l) => l + PASSO_DA_LISTA)}
              className="w-full border-t border-border/40 px-3 py-2 text-[11.5px] font-semibold text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              Ver mais ({total - itens.length})
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function Numero({ rotulo, valor, carregando }: { rotulo: string; valor: number | undefined; carregando: boolean }) {
  return (
    <span className="inline-flex items-baseline gap-1">
      <span>{rotulo}</span>
      <span className="text-[13px] font-bold tabular-nums text-foreground">{carregando || valor === undefined ? "–" : valor}</span>
    </span>
  );
}
