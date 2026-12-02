import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";

import { CHAVE_COBRANCA } from "./useCobrancaDados";
import { parsePreviaDoEnvio } from "../lib/regua";
import { rpcCobranca } from "../lib/rpc";
import { parseTitulo, type Etapa, type InadimplenteResumo, type TituloSaldo } from "../lib/tipos";

export const PREVIA_DOS_TITULOS = import.meta.env.DEV && import.meta.env.VITE_PREVIA_COBRANCA_TITULOS === "1";
export const FLAG_FLUXO_POR_TITULO = "cobranca_por_titulo";
const PREVIA_MOVIMENTO = "previa-mover-titulos";

export interface MovimentoDeTitulos {
  cliente: InadimplenteResumo;
  origem: Etapa;
  titulos: TituloSaldo[];
  destinoInicial?: Etapa;
}

export function totalDosTitulos(titulos: TituloSaldo[]) {
  return titulos.reduce((total, titulo) => total + Math.round(titulo.saldo * 100), 0) / 100;
}

function parseLinhas(linhas: Record<string, unknown>[]) {
  return linhas.flatMap((linha) => typeof linha.etapa_id === "string" && typeof linha.inadimplente_id === "string"
    ? [{ titulo: parseTitulo(linha), etapaId: linha.etapa_id, inadimplenteId: linha.inadimplente_id }]
    : []);
}

export function useTitulosDoFluxo(organizationId: string | null | undefined, habilitado: boolean) {
  return useQuery({
    queryKey: [CHAVE_COBRANCA, organizationId, "titulos-do-fluxo", PREVIA_DOS_TITULOS],
    enabled: habilitado && !!organizationId,
    queryFn: async () => {
      if (!organizationId) return [];
      if (PREVIA_DOS_TITULOS) {
        const { data, error } = await supabase.from("cobranca_titulos_saldo").select("*")
          .eq("organization_id", organizationId).eq("status", "aberto").order("vencimento").order("id");
        if (error) throw error;
        return parseLinhas(data ?? []);
      }
      const linhas: Record<string, unknown>[] = [];
      let p_apos: string | undefined;
      do {
        const { data, error } = await rpcCobranca("cobranca_fluxo_titulos", { p_org: organizationId, p_apos });
        if (error) throw error;
        if (!data) throw new Error("O fluxo não retornou os títulos.");
        linhas.push(...data);
        const ultimoId = data[data.length - 1]?.id;
        p_apos = data.length === 500 && typeof ultimoId === "string" ? ultimoId : undefined;
      } while (p_apos);
      return parseLinhas(linhas).sort((a, b) => a.titulo.vencimento.localeCompare(b.titulo.vencimento) || a.titulo.id.localeCompare(b.titulo.id));
    },
  });
}

type TitulosDoFluxo = ReturnType<typeof parseLinhas>;

export function agruparTitulosPorEtapa(casos: InadimplenteResumo[], etapas: Etapa[], linhas: TitulosDoFluxo) {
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

function selecaoDeTitulos(org: string, movimento: MovimentoDeTitulos, destino: Etapa) {
  if (!movimento.cliente.casoId) throw new Error("Caso da cobrança indisponível.");
  return {
    p_org: org,
    p_caso: movimento.cliente.casoId,
    p_titulos: movimento.titulos.map((titulo) => titulo.id),
    p_origem: movimento.origem.id,
    p_destino: destino.id,
  };
}

export function usePreviaMovimentoTitulos(org: string | null | undefined, movimento: MovimentoDeTitulos, destino?: Etapa) {
  return useQuery({
    queryKey: [CHAVE_COBRANCA, org, PREVIA_MOVIMENTO, movimento.cliente.casoId,
      movimento.origem.id, destino?.id, movimento.titulos.map((t) => t.id)],
    enabled: !PREVIA_DOS_TITULOS && !!org && !!destino?.mensagem,
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      if (!org || !destino) return null;
      const { data, error } = await rpcCobranca("cobranca_titulos_previa_envio", selecaoDeTitulos(org, movimento, destino));
      if (error) throw error;
      return parsePreviaDoEnvio(data);
    },
  });
}

export function useMoverTitulosDoFluxo(organizationId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ movimento, destino, enviar }: { movimento: MovimentoDeTitulos; destino: Etapa; enviar: boolean }) => {
      if (!organizationId) throw new Error("Organização indisponível.");
      const selecao = selecaoDeTitulos(organizationId, movimento, destino);
      if (!PREVIA_DOS_TITULOS) {
        const { data, error } = await rpcCobranca("cobranca_titulos_mover", { ...selecao, p_enviar: enviar });
        if (error) throw error;
        if (!data) throw new Error("A cobrança não confirmou a movimentação.");
        return { ...data, envio_simulado: false };
      }
      const { data, error } = await rpcCobranca("cobranca_previa_mover_titulos", {
        p_org: organizationId,
        p_inadimplente: movimento.cliente.id,
        p_titulos: selecao.p_titulos,
        p_origem: selecao.p_origem,
        p_destino: selecao.p_destino,
        p_enviar: enviar,
      });
      if (error) throw error;
      if (!data) throw new Error("A prévia não confirmou a movimentação.");
      return { ...data, envio: null };
    },
    onSettled: () => qc.invalidateQueries({
      queryKey: [CHAVE_COBRANCA, organizationId],
      predicate: (query) => query.queryKey[2] !== PREVIA_MOVIMENTO,
    }),
  });
}
