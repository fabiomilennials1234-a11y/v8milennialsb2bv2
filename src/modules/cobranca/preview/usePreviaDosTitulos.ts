import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";

import { CHAVE_COBRANCA } from "../hooks/useCobrancaDados";
import { rpcCobranca } from "../lib/rpc";
import { parseTitulo, type Etapa, type InadimplenteResumo, type TituloSaldo } from "../lib/tipos";

export const PREVIA_DOS_TITULOS = import.meta.env.DEV && import.meta.env.VITE_PREVIA_COBRANCA_TITULOS === "1";

export interface MovimentoDeTitulos {
  cliente: InadimplenteResumo;
  origem: Etapa;
  titulos: TituloSaldo[];
  destinoInicial?: Etapa;
}

export function totalDosTitulos(titulos: TituloSaldo[]) {
  return titulos.reduce((total, titulo) => total + Math.round(titulo.saldo * 100), 0) / 100;
}

export function usePreviaDosTitulos(organizationId: string | null | undefined) {
  return useQuery({
    queryKey: [CHAVE_COBRANCA, organizationId, "previa-titulos"],
    enabled: PREVIA_DOS_TITULOS && !!organizationId,
    queryFn: async () => {
      const { data, error } = await supabase.from("cobranca_titulos_saldo").select("*")
        .eq("organization_id", organizationId as string).eq("status", "aberto").order("vencimento").order("id");
      if (error) throw error;
      return (data ?? []).flatMap((linha) => {
        const raw = linha as typeof linha & { etapa_id?: string };
        return raw.etapa_id && raw.inadimplente_id
          ? [{ titulo: parseTitulo(raw), etapaId: raw.etapa_id, inadimplenteId: raw.inadimplente_id }]
          : [];
      });
    },
  });
}

type TitulosDaPrevia = NonNullable<ReturnType<typeof usePreviaDosTitulos>["data"]>;

export function agruparTitulosPorEtapa(casos: InadimplenteResumo[], etapas: Etapa[], linhas: TitulosDaPrevia) {
  const porCliente = new Map(casos.map((caso) => [caso.id, caso]));
  const porEtapa = new Map(etapas.map((etapa) => [etapa.id, etapa]));
  const grupos = new Map<string, InadimplenteResumo & { grupoDeTitulos: TituloSaldo[] }>();

  for (const { titulo, etapaId, inadimplenteId } of linhas) {
    const caso = porCliente.get(inadimplenteId);
    const etapa = porEtapa.get(etapaId);
    if (!caso || !etapa || etapa.papel !== "aberta" || titulo.saldo <= 0) continue;
    const chave = `${inadimplenteId}:${etapaId}`;
    let grupo = grupos.get(chave);
    if (!grupo) {
      grupo = {
        ...caso,
        etapaId,
        etapaNome: etapa.nome,
        etapaPapel: etapa.papel,
        etapaCor: etapa.cor,
        vencimentoMaisAntigo: titulo.vencimento,
        grupoDeTitulos: [],
      };
      grupos.set(chave, grupo);
    }
    grupo.grupoDeTitulos.push(titulo);
  }

  return [...grupos.values()].map((grupo) => ({
    ...grupo,
    saldoAberto: totalDosTitulos(grupo.grupoDeTitulos),
    titulosAbertos: grupo.grupoDeTitulos.length,
  }));
}

export function useMoverTitulosDaPrevia(organizationId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ movimento, destino, enviar }: { movimento: MovimentoDeTitulos; destino: Etapa; enviar: boolean }) => {
      if (!PREVIA_DOS_TITULOS || !organizationId) throw new Error("Prévia indisponível.");
      const { data, error } = await rpcCobranca("cobranca_previa_mover_titulos", {
        p_org: organizationId,
        p_inadimplente: movimento.cliente.id,
        p_titulos: movimento.titulos.map((titulo) => titulo.id),
        p_origem: movimento.origem.id,
        p_destino: destino.id,
        p_enviar: enviar,
      });
      if (error) throw error;
      if (!data) throw new Error("A prévia não confirmou a movimentação.");
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [CHAVE_COBRANCA, organizationId] }),
  });
}
