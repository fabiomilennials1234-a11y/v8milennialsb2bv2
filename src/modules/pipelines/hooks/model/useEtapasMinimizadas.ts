import { useCallback, useState } from "react";

/**
 * Etapas minimizadas do quadro, por funil.
 *
 * Preferência de máquina, não de org: quem minimiza uma etapa automática quer
 * ela minimizada amanhã também. Fica fora de `usePersistedState` (expira em
 * 24h), no mesmo molde de `useSidebarCollapsed`.
 */
const chave = (pipelineId: string) => `v8:ui:etapas-minimizadas:${pipelineId}`;

function ler(pipelineId: string | undefined): ReadonlySet<string> {
  if (!pipelineId) return new Set();
  try {
    const bruto = window.localStorage.getItem(chave(pipelineId));
    const lista: unknown = bruto ? JSON.parse(bruto) : [];
    return new Set(Array.isArray(lista) ? lista.filter((x): x is string => typeof x === "string") : []);
  } catch {
    // Modo privado, storage bloqueado ou JSON corrompido: tudo aberto.
    return new Set();
  }
}

function gravar(pipelineId: string, ids: ReadonlySet<string>) {
  try {
    window.localStorage.setItem(chave(pipelineId), JSON.stringify([...ids]));
  } catch {
    // Sem storage a preferência só não sobrevive ao reload.
  }
}

export function useEtapasMinimizadas(pipelineId: string | undefined) {
  const [porFunil, setPorFunil] = useState<{ id: string | undefined; ids: ReadonlySet<string> }>(() => ({
    id: pipelineId,
    ids: ler(pipelineId),
  }));

  // Troca de funil relê o storage durante o render (sem efeito, sem piscar).
  const atual = porFunil.id === pipelineId ? porFunil.ids : ler(pipelineId);
  if (porFunil.id !== pipelineId) setPorFunil({ id: pipelineId, ids: atual });

  const alternar = useCallback(
    (stageKey: string) => {
      if (!pipelineId) return;
      setPorFunil((prev) => {
        const base = prev.id === pipelineId ? prev.ids : ler(pipelineId);
        const prox = new Set(base);
        if (!prox.delete(stageKey)) prox.add(stageKey);
        gravar(pipelineId, prox);
        return { id: pipelineId, ids: prox };
      });
    },
    [pipelineId],
  );

  return { minimizadas: atual, alternar };
}
