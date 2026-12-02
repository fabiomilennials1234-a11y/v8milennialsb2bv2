import { renderizarMensagem } from "../../../supabase/functions/_shared/cobranca-regua-mensagem.ts";

const uuid = (tipo, n) => `a615000${tipo}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const dia = (n) => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" })
  .format(new Date(Date.now() + n * 86_400_000));
const total = (titulos) => titulos.reduce((soma, titulo) => soma + Math.round(titulo.saldo * 100), 0) / 100;
const modelo = "Olá, {nome}. Aqui é da cobrança da {empresa}.\n\nConfira os títulos desta cobrança:\n• {titulo_numero} · vence em {titulo_vencimento} · {titulo_valor}\n\nTotal em aberto nesta etapa: {valor}.";

export function seedCobranca(fx) {
  const organization_id = fx.orgId;
  const org = fx.db.organizations.find((item) => item.id === organization_id);
  org.name = "Agilsul · Demonstração";
  org.feature_flags = { ...org.feature_flags, cobranca: true };
  fx.db.user_prompt_impressions = [{ user_id: fx.authUser.id, prompt_key: "feature_suggestions_2026_10" }];
  const created_at = `${dia(-18)}T13:00:00-03:00`;
  const etapas = [
    { nome: "Vencimento", cor: "#e5a229", entrada_dias: 0, mensagem: modelo },
    { nome: "Pagamento agendado", cor: "#60a5fa", pausa_regua: true },
    { nome: "Em negociação", cor: "#a78bfa", pausa_regua: true, mensagem: modelo },
    { nome: "Jurídico", cor: "#f472b6", pausa_regua: true },
    { nome: "Recuperado", cor: "#34d399", papel: "recuperado" },
    { nome: "Perdido", cor: "#f87171", papel: "perdido" },
    { nome: "Cancelado", cor: "#a3a3a3", papel: "cancelado" },
  ].map((etapa, i) => ({ id: uuid(1, i + 1), organization_id, posicao: i + 1, papel: "aberta", automacao_ativa: true, ...etapa }));

  const clientes = [
    { nome: "Comercial Horizonte", etapa: 1, titulos: [
      { numero: "DEMO-101", dias: -6, valor: 218.75 },
      { numero: "DEMO-102", dias: 0, valor: 496.20 },
      { numero: "DEMO-103", dias: 13, valor: 369.90 },
      { numero: "DEMO-104", dias: 33, valor: 392.15 },
      { numero: "DEMO-100", dias: -8, valor: 320, pago: true },
    ] },
    { nome: "Mercado Vale Verde", etapa: 0, titulos: [
      { numero: "10401.01", dias: -3, valor: 280 },
      { numero: "10401.02", dias: 0, valor: 420 },
    ] },
    { nome: "Oficina Estação", etapa: 2, titulos: [{ numero: "10412.01", dias: -9, valor: 350 }] },
  ];
  const responsavel = fx.db.team_members[0];
  const base = clientes.map(({ nome }, i) => ({
    id: uuid(2, i + 1), organization_id, nome, origem: "manual", nao_contatar: false, created_at,
  }));
  const casos = base.map((cliente, i) => ({
    id: uuid(3, i + 1), organization_id, inadimplente_id: cliente.id, aberto_em: created_at,
    etapa_id: etapas[clientes[i].etapa].id, etapa_desde: created_at, encerrado_em: null, posicao: i,
    responsavel_id: responsavel.id,
  }));
  const titulos = clientes.flatMap((cliente, i) => cliente.titulos.map(({ numero, dias, valor, pago }, j) => ({
    id: uuid(4, i * 100 + j + 1), organization_id, inadimplente_id: base[i].id, etapa_id: etapas[cliente.etapa].id,
    origem: "manual", numero, valor, created_at, vencimento: dia(dias),
    saldo: pago ? 0 : valor, valor_pago: pago ? valor : 0, status: pago ? "pago" : "aberto", pago_em: pago ? dia(-7) : null,
  })));

  fx.db.cobranca_etapas = etapas;
  fx.db.cobranca_inadimplentes = base;
  fx.db.cobranca_casos = casos;
  fx.db.cobranca_titulos_saldo = titulos;
  fx.db.cobranca_eventos = [];
  fx.db.cobranca_compromissos = [];
  fx.db.cobranca_regua = [{ organization_id, ativa: true }];
  fx.db.cobranca_regua_passos = [];
  fx.db.cobranca_inadimplentes_resumo = base.map((cliente, i) => {
    const caso = casos[i];
    const etapa = etapas[clientes[i].etapa];
    const abertos = titulos.filter((t) => t.inadimplente_id === cliente.id && t.status === "aberto");
    return {
      ...cliente, caso_id: caso.id, aberto_em: caso.aberto_em, etapa_desde: caso.etapa_desde, posicao: caso.posicao,
      etapa_id: etapa.id, etapa_nome: etapa.nome, etapa_cor: etapa.cor, etapa_papel: etapa.papel,
      responsavel_id: responsavel.id, responsavel_nome: responsavel.name,
      saldo_aberto: total(abertos), titulos_abertos: abertos.length,
      vencimento_mais_antigo: abertos.map((titulo) => titulo.vencimento).sort()[0],
    };
  });

  fx.rpcCobranca = {
    cobranca_metricas: ({ p_org }) => {
      if (p_org !== organization_id) return recusar("Organização da prévia inválida.");
      const abertos = titulos.filter((titulo) => titulo.status === "aberto");
      return { em_aberto: total(abertos), casos_abertos: casos.length, titulos_abertos: abertos.length };
    },
    cobranca_previa_mover_titulos: ({ p_org, p_inadimplente, p_titulos, p_origem, p_destino, p_enviar }) => {
      const destino = etapas.find((etapa) => etapa.id === p_destino && etapa.papel === "aberta");
      const cliente = base.find((item) => item.id === p_inadimplente);
      if (p_org !== organization_id || !cliente || !destino || p_origem === p_destino || !Array.isArray(p_titulos) || !p_titulos.length) {
        return recusar("Movimentação inválida.");
      }
      const doCliente = titulos.filter((titulo) => titulo.inadimplente_id === cliente.id && titulo.status === "aberto" && titulo.saldo > 0);
      const selecionados = doCliente.filter((titulo) => p_titulos.includes(titulo.id) && titulo.etapa_id === p_origem);
      if (selecionados.length !== p_titulos.length) return recusar("Os títulos selecionados já mudaram de etapa.");
      if (p_enviar && !destino.mensagem) return recusar("Esta etapa não tem mensagem configurada.");

      for (const titulo of selecionados) titulo.etapa_id = destino.id;
      const evento = {
        id: fx.db.cobranca_eventos.length + 1, organization_id, inadimplente_id: cliente.id,
        caso_id: casos.find((caso) => caso.inadimplente_id === cliente.id).id,
        autor_id: fx.authUser.id, created_at: new Date().toISOString(), tipo: "titulos_movidos_previa",
        dados: { para: destino.id, numeros: selecionados.map((titulo) => titulo.numero) },
      };
      fx.db.cobranca_eventos.push(evento);
      if (p_enviar) {
        const grupo = doCliente.filter((titulo) => titulo.etapa_id === destino.id)
          .sort((a, b) => a.vencimento.localeCompare(b.vencimento) || a.id.localeCompare(b.id));
        const mensagem = renderizarMensagem(destino.mensagem, {
          nome: cliente.nome, empresa: "Agilsul", valor: total(grupo), vencimento: grupo[0].vencimento, titulos: grupo.length,
          lista_titulos: grupo.map(({ numero, vencimento, saldo }) => ({ numero, vencimento, valor: saldo })),
        });
        fx.db.cobranca_eventos.push({
          ...evento, id: evento.id + 1, tipo: "envio_simulado_previa",
          dados: { para: destino.id, nota: mensagem },
        });
      }
      return { envio_simulado: Boolean(p_enviar) };
    },
  };
}

function recusar(message) {
  return { __status: 400, body: { code: "P0001", message } };
}
