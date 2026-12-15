/**
 * Score/rating do lead descontinuados em Automações (CTO, 2026-10-02).
 *
 * Duas metades do mesmo contrato:
 *  1. Nenhuma superfície de CRIAÇÃO oferece mais os passos (catálogo de
 *     gatilhos, de ações, inseridor de variáveis, campo do condicional guiado).
 *  2. Workflow JÁ SALVO com esses passos continua renderizando — com o selo
 *     "Descontinuado" — em vez de quebrar ou ficar em branco.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import {
  ACTION_CATEGORIES,
  ACTION_LABELS,
  DISCONTINUED_ACTION_TYPES,
  DISCONTINUED_STEP_HINT,
  DISCONTINUED_STEP_HINTS,
  DISCONTINUED_TRIGGER_TYPES,
  TRIGGER_CATEGORIES,
  TRIGGER_LABELS,
  WORKFLOW_VARIABLES,
  discontinuedStepHint,
  getActionCategories,
  isDiscontinuedAction,
  isDiscontinuedNodeType,
  isDiscontinuedTrigger,
} from "@/types/workflow";
import { ADD_NODE_GROUPS } from "@/modules/workflows/lib/node-groups";
import { BUILTIN_TEMPLATES } from "@/contracts/workflows/builtin-templates";
import { FUNIL_A_TEMPLATES, FUNIL_B_TEMPLATES } from "@/contracts/workflows/funnel-templates";
import { DISCONTINUED_GUIDED_FIELDS, GUIDED_NUMBER_FIELDS } from "@/contracts/workflows/guided-fields";
import { countDiscontinuedSteps, isDiscontinuedNode } from "@/modules/workflows/lib/discontinued-steps";
import { summarizeGuidedCondition } from "@/modules/workflows/lib/guided-condition-summary";
import { TriggerNode } from "@/modules/workflows/components/nodes/TriggerNode";
import { ActionNode } from "@/modules/workflows/components/nodes/ActionNode";
import type { NodeProps } from "@xyflow/react";

vi.mock("@xyflow/react", async (orig) => ({
  ...(await orig<typeof import("@xyflow/react")>()),
  Handle: () => null,
}));

const nodeProps = (id: string, data: Record<string, unknown>) =>
  ({ id, data, selected: false, type: "x", dragging: false, zIndex: 0, isConnectable: true,
    positionAbsoluteX: 0, positionAbsoluteY: 0, selectable: true, deletable: true, draggable: true }) as unknown as NodeProps;

describe("catálogos de criação não oferecem score/rating", () => {
  it("gatilho Score Atingido saiu do catálogo, mas o rótulo segue resolvível", () => {
    const offered = TRIGGER_CATEGORIES.flatMap((c) => c.triggers);
    expect(offered).not.toContain("score_reached");
    expect(isDiscontinuedTrigger("score_reached")).toBe(true);
    expect(TRIGGER_LABELS.score_reached).toBeTruthy();
  });

  it("ações Atualizar Rating e Calcular Lead Score saíram dos dois regimes do picker", () => {
    for (const unified of [false, true]) {
      const offered = getActionCategories(unified).flatMap((c) => c.actions);
      expect(offered).not.toContain("update_rating");
      expect(offered).not.toContain("calculate_score");
    }
    expect(ACTION_CATEGORIES.flatMap((c) => c.actions)).not.toContain("update_rating");
    expect(isDiscontinuedAction("update_rating")).toBe(true);
    expect(isDiscontinuedAction("calculate_score")).toBe(true);
    expect(ACTION_LABELS.update_rating).toBeTruthy();
    expect(ACTION_LABELS.calculate_score).toBeTruthy();
  });

  it("inseridor de variáveis não oferece {{score}}, {{rating}} nem {{ai_temperatura}}", () => {
    const keys = WORKFLOW_VARIABLES.map((v) => v.key);
    expect(keys).not.toContain("{{score}}");
    expect(keys).not.toContain("{{rating}}");
    expect(keys).not.toContain("{{ai_temperatura}}");
  });

  it("campo guiado de score é descontinuado na UI, mas segue no contrato do executor", () => {
    expect(DISCONTINUED_GUIDED_FIELDS.has("lead.qualification_score")).toBe(true);
    // O executor importa este contrato e ainda avalia condições salvas.
    expect(GUIDED_NUMBER_FIELDS).toHaveProperty("lead.qualification_score");
  });
});

/**
 * O INVARIANTE DO PAR — a regra que este arquivo existe para defender.
 *
 * `ActionTypeSelector` e `TriggerPanel` montam o <Select> a partir dos
 * catálogos e só conseguem exibir um valor fora deles pelo ramo
 * `isDiscontinuedAction/Trigger`. Logo, todo identificador que a união conhece
 * precisa estar em UM dos dois lados — catálogo ou lista de descontinuados.
 * Quem cai no vão deixa o seletor EM BRANCO num nó já salvo, e o primeiro
 * clique reescreve o `config`.
 *
 * Aconteceu de verdade: `meeting_confirmed`/`meeting_not_confirmed` saíram do
 * catálogo e ninguém os registrou como descontinuados. Passou despercebido só
 * porque nenhum workflow em produção os usava — sorte, não desenho.
 *
 * A união some na compilação; o handle em runtime são os mapas de rótulo, que
 * o compilador já obriga a ser exaustivos (`Record<WorkflowTriggerType, …>`).
 */
describe("invariante: nada cai no vão entre catálogo e descontinuados", () => {
  it("todo gatilho da união está no catálogo OU marcado como descontinuado", () => {
    const ofertados = new Set(TRIGGER_CATEGORIES.flatMap((c) => c.triggers));
    const orfaos = Object.keys(TRIGGER_LABELS).filter(
      (t) => !ofertados.has(t as never) && !isDiscontinuedTrigger(t),
    );
    expect(orfaos).toEqual([]);
  });

  it("toda ação da união está em algum regime do picker OU marcada como descontinuada", () => {
    const ofertadas = new Set([
      ...getActionCategories(false).flatMap((c) => c.actions),
      ...getActionCategories(true).flatMap((c) => c.actions),
    ]);
    const orfas = Object.keys(ACTION_LABELS).filter(
      (a) => !ofertadas.has(a as never) && !isDiscontinuedAction(a),
    );
    expect(orfas).toEqual([]);
  });

  /**
   * A união dos dois regimes ESCONDE um vão real: `send_whatsapp_message` só
   * existe no regime ON da flag `unified_message_node`, então numa org que teve a
   * flag ligada, criou nós "Enviar Mensagem" e depois teve a flag desligada
   * (rollback de rollout), o <Select> do nó salvo fica EM BRANCO — exatamente o
   * estado que a regra do PAR existe para proibir. Ele não pode entrar em
   * DISCONTINUED_ACTION_TYPES: é o nó do FUTURO, não um aposentado.
   *
   * Este teste não conserta o vão — torna-o VISÍVEL e impede que cresça. Se
   * alguém acrescentar outra ação só-sob-flag sem resolver a recuperação do
   * valor salvo, isto fica vermelho e a decisão vira consciente.
   */
  it("o único id fora do seletor no regime OFF da flag é o nó unificado — e é sabido", () => {
    const ofertadasOff = new Set(getActionCategories(false).flatMap((c) => c.actions));
    const foraNoOff = Object.keys(ACTION_LABELS).filter(
      (a) => !ofertadasOff.has(a as never) && !isDiscontinuedAction(a),
    );
    expect(foraNoOff).toEqual(["send_whatsapp_message"]);
  });

  it("nada descontinuado volta a aparecer no catálogo, em nenhum regime", () => {
    const ofertadas = new Set([
      ...getActionCategories(false).flatMap((c) => c.actions),
      ...getActionCategories(true).flatMap((c) => c.actions),
    ]);
    for (const a of DISCONTINUED_ACTION_TYPES) expect(ofertadas.has(a)).toBe(false);
    const gatilhos = new Set(TRIGGER_CATEGORIES.flatMap((c) => c.triggers));
    for (const t of DISCONTINUED_TRIGGER_TYPES) expect(gatilhos.has(t)).toBe(false);
  });

  it("todo descontinuado tem rótulo resolvível — nó salvo nunca mostra o id cru", () => {
    for (const a of DISCONTINUED_ACTION_TYPES) expect(ACTION_LABELS[a]).toBeTruthy();
    for (const t of DISCONTINUED_TRIGGER_TYPES) expect(TRIGGER_LABELS[t]).toBeTruthy();
  });
});

describe("retirada de 15/12/2026 — o que saiu e por quê", () => {
  const ACOES_RETIRADAS = [
    "send_whatsapp_pix_button",
    "send_semi_automatic",
    "create_calendar_event",
    "add_to_campaign",
    "remove_from_campaign",
    "move_campaign_stage",
    "send_campaign_message",
    "pause_campaign_sequence",
    "resume_campaign_sequence",
  ] as const;

  const GATILHOS_RETIRADOS = [
    "lead_added_to_campaign",
    "lead_removed_from_campaign",
    "campaign_status_changed",
    "campaign_lead_replied",
    "campaign_lead_no_reply",
    "campaign_completed",
  ] as const;

  it("as 9 ações saíram do picker nos dois regimes e entraram em descontinuadas", () => {
    for (const unified of [false, true]) {
      const ofertadas = getActionCategories(unified).flatMap((c) => c.actions);
      for (const a of ACOES_RETIRADAS) expect(ofertadas).not.toContain(a);
    }
    for (const a of ACOES_RETIRADAS) expect(isDiscontinuedAction(a)).toBe(true);
  });

  it("os 7 gatilhos saíram do catálogo e entraram em descontinuados", () => {
    const ofertados = TRIGGER_CATEGORIES.flatMap((c) => c.triggers);
    for (const t of GATILHOS_RETIRADOS) expect(ofertados).not.toContain(t);
    for (const t of GATILHOS_RETIRADOS) expect(isDiscontinuedTrigger(t)).toBe(true);
  });

  it("a categoria Campanhas sumiu inteira das duas listas", () => {
    expect(ACTION_CATEGORIES.map((c) => c.label)).not.toContain("Campanhas");
    expect(TRIGGER_CATEGORIES.map((c) => c.label)).not.toContain("Campanhas");
  });

  it("Agenda sobrevive só com Agendar Reunião", () => {
    const agenda = ACTION_CATEGORIES.find((c) => c.label === "Agenda");
    expect(agenda?.actions).toEqual(["schedule_meeting"]);
  });

  it("cada retirada tem a dica do SEU motivo, não a de score/rating", () => {
    for (const chave of [...ACOES_RETIRADAS, ...GATILHOS_RETIRADOS]) {
      const dica = discontinuedStepHint(chave);
      expect(dica).not.toBe(DISCONTINUED_STEP_HINT);
      expect(dica.length).toBeGreaterThan(20);
    }
    expect(discontinuedStepHint("move_campaign_stage")).toMatch(/Campanhas/);
    // Tipo que não foi retirado cai na frase genérica.
    expect(discontinuedStepHint("send_whatsapp")).toBe(DISCONTINUED_STEP_HINT);
  });

  /**
   * Campanhas precisa de DUAS frases. "Apague-o" é instrução válida para a AÇÃO e
   * IMPOSSÍVEL para o GATILHO: `WorkflowCanvas` tem `onBeforeDelete` que filtra
   * `n.type !== "trigger"` e devolve `false` quando só o gatilho foi marcado.
   * Mandar apagar o que não dá para apagar é pior do que não dar dica.
   */
  it("a dica de Campanha não manda apagar um nó de GATILHO, que é indeletável", () => {
    const acoesCampanha = [
      "add_to_campaign",
      "remove_from_campaign",
      "move_campaign_stage",
      "send_campaign_message",
      "pause_campaign_sequence",
      "resume_campaign_sequence",
    ];
    const gatilhosCampanha = [
      "lead_added_to_campaign",
      "lead_removed_from_campaign",
      "campaign_status_changed",
      "campaign_lead_replied",
      "campaign_lead_no_reply",
      "campaign_completed",
    ];
    for (const a of acoesCampanha) expect(discontinuedStepHint(a)).toMatch(/apague-o/i);
    for (const t of gatilhosCampanha) {
      const dica = discontinuedStepHint(t);
      expect(dica).not.toMatch(/apague/i);
      expect(dica).toMatch(/troque o gatilho|desative/i);
    }
    // Nenhum gatilho descontinuado pode mandar apagar o nó.
    for (const t of DISCONTINUED_TRIGGER_TYPES) {
      if (DISCONTINUED_STEP_HINTS[t]) expect(DISCONTINUED_STEP_HINTS[t]).not.toMatch(/apague/i);
    }
  });

  /**
   * O SEXTO armazém de definição, esquecido na varredura original: `BUILTIN_TEMPLATES`
   * é o que a galeria de fato usa (`workflow_templates` tem 0 linhas em produção).
   * `WorkflowTemplates` filtra por `countDiscontinuedSteps(...) === 0`, então um id
   * descontinuado aqui dentro some o card EM SILÊNCIO — sem aviso nenhum na tela.
   */
  it("nenhum template embutido usa passo descontinuado — senão o card some da galeria", () => {
    const embutidos = [...BUILTIN_TEMPLATES, ...FUNIL_A_TEMPLATES, ...FUNIL_B_TEMPLATES];
    expect(embutidos.length).toBeGreaterThan(0);
    for (const t of embutidos) {
      expect(
        countDiscontinuedSteps(t.definition),
        `template "${t.name}" sumiria da galeria`,
      ).toBe(0);
    }
  });

  it("o bloco JavaScript saiu da paleta — o executor nunca rodou o código dele", () => {
    const tipos = ADD_NODE_GROUPS.flatMap((g) => g.options.map((o) => o.type));
    expect(tipos).not.toContain("code_javascript");
    // Os dois irmãos de código ficam: HTTPS roda em produção, JSON está íntegro.
    expect(tipos).toContain("code_https");
    expect(tipos).toContain("code_json");
  });

  /**
   * O PAR também vale para BLOCO. `code_javascript` saiu da paleta sem entrar em
   * lado nenhum de leitura: ação e gatilho tinham lista de descontinuados, bloco
   * não tinha nenhuma. Resultado: nó salvo sem selo e invisível para
   * `countDiscontinuedSteps` — a assimetria com os outros 15 retirados.
   */
  it("bloco JavaScript fecha o par: tem lista, dica e é contado na definição", () => {
    expect(isDiscontinuedNodeType("code_javascript")).toBe(true);
    expect(discontinuedStepHint("code_javascript")).not.toBe(DISCONTINUED_STEP_HINT);
    // Os irmãos vivos não podem ser arrastados junto.
    expect(isDiscontinuedNodeType("code_https")).toBe(false);
    expect(isDiscontinuedNodeType("code_json")).toBe(false);
    // E a definição salva precisa CONTAR o bloco, senão a galeria não o enxerga.
    expect(
      countDiscontinuedSteps({
        nodes: [
          { id: "t", type: "trigger", data: { type: "trigger", triggerType: "lead_created" } },
          { id: "js", type: "code_javascript", data: { type: "code_javascript", code: "return 1" } },
        ],
      }),
    ).toBe(1);
  });

  it("Enviar Menu WhatsApp FICA: é a única rampa de entrada da Pergunta com botões", () => {
    // Regressão de um engano real desta auditoria: o painel só-leitura parece um
    // beco sem saída, mas escolher a ação e converter é o caminho documentado em
    // `convertLegacyMenuNode` — e são 2.309 passos de botão em 30 dias.
    expect(ACTION_CATEGORIES.flatMap((c) => c.actions)).toContain("send_whatsapp_menu");
    expect(isDiscontinuedAction("send_whatsapp_menu")).toBe(false);
    // Regime OFF (141 de 142 orgs): vem direto do catálogo.
    expect(getActionCategories(false).flatMap((c) => c.actions)).toContain("send_whatsapp_menu");
    // Regime ON: `getActionCategories` TIRA o menu junto com os outros envios
    // legados — quem o devolve é o `ActionTypeSelector`, de propósito ("padrão
    // para toda org, inclusive com o nó unificado"). O contrato é esse: a função
    // pura não garante o menu, o componente garante.
    expect(getActionCategories(true).flatMap((c) => c.actions)).not.toContain("send_whatsapp_menu");
  });
});

describe("workflow salvo com passos descontinuados continua legível", () => {
  const definition = {
    nodes: [
      { id: "t", type: "trigger", data: { type: "trigger", triggerType: "score_reached", config: { min_score: 50 } } },
      { id: "a1", type: "action", data: { type: "action", actionType: "update_rating", ratingValue: 8 } },
      { id: "a2", type: "action", data: { type: "action", actionType: "calculate_score" } },
      { id: "c1", type: "condition", data: { type: "condition", field: "score", operator: "greater_than", value: "50" } },
      { id: "c2", type: "condition", data: { type: "condition", guidedCondition: { version: 1, id: "g", kind: "group", match: "all",
        children: [{ version: 1, id: "r", field: "lead.qualification_score", operator: "greater_than", value: 70 }] } } },
      { id: "ok", type: "action", data: { type: "action", actionType: "add_tag" } },
    ],
    edges: [],
  };

  it("conta os cinco passos descontinuados e ignora o resto", () => {
    expect(countDiscontinuedSteps(definition)).toBe(5);
    expect(isDiscontinuedNode(definition.nodes[5])).toBe(false);
    expect(countDiscontinuedSteps(null)).toBe(0);
    expect(countDiscontinuedSteps({ nodes: "lixo" })).toBe(0);
  });

  it("o resumo do condicional guiado marca o campo como descontinuado", () => {
    expect(summarizeGuidedCondition({ version: 1, id: "r", field: "lead.qualification_score", operator: "greater_than", value: 70 } as never))
      .toContain("(descontinuado)");
  });

  it("nó de gatilho Score Atingido renderiza com selo e dica", () => {
    render(<ReactFlowProvider><TriggerNode {...nodeProps("t", { triggerType: "score_reached", label: "Gatilho" })} /></ReactFlowProvider>);
    expect(screen.getByText("Score Atingido")).toBeInTheDocument();
    expect(screen.getByText("Descontinuado")).toBeInTheDocument();
    expect(screen.getByText(DISCONTINUED_STEP_HINT)).toBeInTheDocument();
  });

  it("gatilho Antes de uma data NÃO é descontinuado — a infra voltou, ele dispara", () => {
    // A auditoria de 15/12/2026 quase o retirou por "0 execuções na história
    // inteira". A causa era a tabela de dedup ausente em produção, criada em
    // 16/12 (`20280222000000`): o avaliador já rodava 1×/min e o código já estava
    // no bundle vivo. Este teste existe para que uma próxima auditoria não o
    // retire de novo só pelo número de execuções — são 5 workflows ATIVOS
    // (Basic4u, TorqueCRM) que passaram a disparar de verdade.
    expect(isDiscontinuedTrigger("scheduled_date")).toBe(false);
    expect(TRIGGER_CATEGORIES.flatMap((c) => c.triggers)).toContain("scheduled_date");
    // Sem chave própria em DISCONTINUED_STEP_HINTS: não há dica a dar.
    expect(discontinuedStepHint("scheduled_date")).toBe(DISCONTINUED_STEP_HINT);

    render(<ReactFlowProvider><TriggerNode {...nodeProps("sd", { triggerType: "scheduled_date", label: "Lembrete D-1" })} /></ReactFlowProvider>);
    expect(screen.getByText("Lembrete D-1")).toBeInTheDocument();
    expect(screen.getByText("Antes de uma data")).toBeInTheDocument();
    expect(screen.queryByText("Descontinuado")).not.toBeInTheDocument();
  });

  it("nó de Campanha salvo renderiza com a dica de Campanhas, não a de score", () => {
    render(<ReactFlowProvider><ActionNode {...nodeProps("mc", { actionType: "move_campaign_stage", label: "Etapa na campanha" })} /></ReactFlowProvider>);
    expect(screen.getByText("Mover Etapa na Campanha")).toBeInTheDocument();
    expect(screen.getByText(/módulo de Campanhas foi retirado/)).toBeInTheDocument();
  });

  it("nó de ação Atualizar Rating renderiza com selo; ação ativa não ganha selo", () => {
    const { unmount } = render(<ReactFlowProvider><ActionNode {...nodeProps("a1", { actionType: "update_rating", label: "Rating" })} /></ReactFlowProvider>);
    expect(screen.getByText("Atualizar Rating")).toBeInTheDocument();
    expect(screen.getByText("Descontinuado")).toBeInTheDocument();
    unmount();
    render(<ReactFlowProvider><ActionNode {...nodeProps("ok", { actionType: "add_tag", label: "Tag" })} /></ReactFlowProvider>);
    expect(screen.queryByText("Descontinuado")).not.toBeInTheDocument();
  });
});
