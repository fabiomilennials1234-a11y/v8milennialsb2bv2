import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useOrganization } from "@/modules/identity";
import { buscarTodosOsIdsDoFiltro, type LeadsFilterParams } from "./useLeads";
import type { ResultadoSelecaoDoFiltro } from "../lib/selecao-do-filtro";

export type EstadoSelecaoDoFiltro =
  | { fase: "ocioso" }
  | { fase: "lendo"; lidos: number }
  | { fase: "erro"; mensagem: string };

/**
 * Lê TODOS os ids do recorte atual da lista, com progresso e cancelamento.
 *
 * `selecionar` devolve `null` quando foi cancelado (ou quando o componente
 * saiu da tela no meio): nesse caso nada deve ser marcado. Uma leitura nova
 * cancela a anterior — trocar o filtro no meio não pode marcar o recorte velho.
 */
export function useSelecionarTodosDoFiltro() {
  const queryClient = useQueryClient();
  const { organizationId } = useOrganization();
  const [estado, setEstado] = useState<EstadoSelecaoDoFiltro>({ fase: "ocioso" });
  const ctrl = useRef<AbortController | null>(null);

  const cancelar = useCallback(() => {
    ctrl.current?.abort();
    ctrl.current = null;
    setEstado({ fase: "ocioso" });
  }, []);

  // Saiu da tela com a leitura em andamento: não deixa a requisição pendurada.
  useEffect(() => () => ctrl.current?.abort(), []);

  const selecionar = useCallback(
    async (filtros: Omit<LeadsFilterParams, "page" | "sort">): Promise<ResultadoSelecaoDoFiltro | null> => {
      if (!organizationId) return null;
      ctrl.current?.abort();
      const meu = new AbortController();
      ctrl.current = meu;
      setEstado({ fase: "lendo", lidos: 0 });
      try {
        const r = await buscarTodosOsIdsDoFiltro(queryClient, organizationId, filtros, {
          sinal: meu.signal,
          onProgresso: (lidos) => {
            if (ctrl.current === meu) setEstado({ fase: "lendo", lidos });
          },
        });
        if (ctrl.current !== meu) return null;
        ctrl.current = null;
        setEstado({ fase: "ocioso" });
        return r;
      } catch (e) {
        if (ctrl.current !== meu) return null;
        ctrl.current = null;
        if (e instanceof DOMException && e.name === "AbortError") {
          setEstado({ fase: "ocioso" });
          return null;
        }
        setEstado({ fase: "erro", mensagem: e instanceof Error ? e.message : "Erro ao ler os leads." });
        return null;
      }
    },
    [organizationId, queryClient],
  );

  return { estado, selecionar, cancelar };
}
