import type { WorkflowTemplate } from "@/contracts/workflows/workflow-template";

/**
 * Templates embutidos da galeria de Automações.
 *
 * ⚠️ O nome diz "fallback", mas na prática este É o catálogo: `workflow_templates`
 * tem 0 linhas em produção, então o `dbTemplates.length > 0 ? dbTemplates :
 * BUILTIN_TEMPLATES` de `WorkflowTemplates` sempre cai aqui.
 *
 * Importa porque a galeria filtra por `countDiscontinuedSteps(t.definition) === 0`:
 * um passo descontinuado aqui dentro some o card EM SILÊNCIO, sem aviso nenhum na
 * tela. Este é o SEXTO armazém de definição de workflow — a auditoria de 15/12/2026
 * varreu os outros cinco (`workflows`, `workflow_guided_versions`,
 * `workflow_guided_drafts`, `workflow_templates`, `onboarding_automation_templates`)
 * mais os de Funil A/B e esqueceu justamente o único que a galeria usa de fato.
 *
 * Mora aqui, e não dentro do componente, por duas razões: `react-refresh` proíbe
 * export de valor em arquivo de componente, e o teste do invariante
 * (`tests/unit/workflow-discontinued-steps.test.tsx`) precisa importá-lo sem
 * arrastar a árvore de UI junto.
 */
export const BUILTIN_TEMPLATES: WorkflowTemplate[] = [
  {
    id: "tpl-welcome",
    name: "Sequência de boas-vindas",
    description: "Envia mensagem de boas-vindas quando o lead é criado",
    category: "engagement",
    tags: ["whatsapp", "boas-vindas"],
    popularity: 100,
    is_system: true,
    definition: {
      nodes: [
        { id: "trigger-1", type: "trigger", position: { x: 400, y: 50 }, data: { type: "trigger", triggerType: "lead_created", config: {}, label: "Lead criado" } },
        { id: "delay-1", type: "delay", position: { x: 400, y: 200 }, data: { type: "delay", label: "Espera 5min", amount: 5, unit: "minutes" } },
        { id: "action-1", type: "action", position: { x: 400, y: 350 }, data: { type: "action", actionType: "send_whatsapp", label: "Boas-vindas", config: { message: "Ola {{lead_name}}! Bem-vindo." } } },
        { id: "end-1", type: "end", position: { x: 400, y: 500 }, data: { type: "end", label: "Fim" } },
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "delay-1" },
        { id: "e2", source: "delay-1", target: "action-1" },
        { id: "e3", source: "action-1", target: "end-1" },
      ],
    },
  },
  {
    id: "tpl-followup-3d",
    name: "Follow-up após 3 dias sem resposta",
    description: "Envia lembrete quando lead não responde em 3 dias",
    category: "follow_up",
    tags: ["follow-up", "reengajamento"],
    popularity: 90,
    is_system: true,
    definition: {
      nodes: [
        { id: "trigger-1", type: "trigger", position: { x: 400, y: 50 }, data: { type: "trigger", triggerType: "lead_no_reply", config: { timeout_hours: 72 }, label: "Sem resposta 3d" } },
        { id: "action-1", type: "action", position: { x: 400, y: 200 }, data: { type: "action", actionType: "send_whatsapp", label: "Lembrete", config: { message: "Oi {{lead_name}}, percebi que nao recebemos retorno. Posso ajudar?" } } },
        { id: "wait-1", type: "wait_response", position: { x: 400, y: 350 }, data: { type: "wait_response", label: "Esperar resposta", timeoutHours: 48, timeoutMinutes: 0, channel: "any" } },
        { id: "end-1", type: "end", position: { x: 400, y: 500 }, data: { type: "end", label: "Fim" } },
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "action-1" },
        { id: "e2", source: "action-1", target: "wait-1" },
        { id: "e3", source: "wait-1", target: "end-1" },
      ],
    },
  },
  {
    id: "tpl-nps",
    name: "NPS pós-venda",
    description: "Envia pesquisa de satisfação 7 dias após venda",
    category: "post_sale",
    tags: ["nps", "pos-venda", "feedback"],
    popularity: 80,
    is_system: true,
    definition: {
      nodes: [
        { id: "trigger-1", type: "trigger", position: { x: 400, y: 50 }, data: { type: "trigger", triggerType: "stage_changed", config: { pipe_type: "propostas", stages: ["vendido"] }, label: "Vendido" } },
        { id: "delay-1", type: "delay", position: { x: 400, y: 200 }, data: { type: "delay", label: "Espera 7 dias", amount: 7, unit: "days" } },
        { id: "action-1", type: "action", position: { x: 400, y: 350 }, data: { type: "action", actionType: "send_whatsapp", label: "NPS", config: { message: "Oi {{lead_name}}! De 0 a 10, quanto voce recomendaria nossos servicos?" } } },
        { id: "end-1", type: "end", position: { x: 400, y: 500 }, data: { type: "end", label: "Fim" } },
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "delay-1" },
        { id: "e2", source: "delay-1", target: "action-1" },
        { id: "e3", source: "action-1", target: "end-1" },
      ],
    },
  },
  {
    id: "tpl-reengagement",
    name: "Reengajamento 30 dias",
    description: "Reativa leads inativos há mais de 30 dias",
    category: "engagement",
    tags: ["reengajamento", "inativo"],
    popularity: 70,
    is_system: true,
    definition: {
      nodes: [
        { id: "trigger-1", type: "trigger", position: { x: 400, y: 50 }, data: { type: "trigger", triggerType: "cron", config: { cron_expression: "0 10 * * 1", description: "Segunda 10h" }, label: "Semanal" } },
        { id: "condition-1", type: "condition", position: { x: 400, y: 200 }, data: { type: "condition", label: "Inativo >30d", field: "last_message_days", operator: "greater_than", value: "30", conditionMode: "field" } },
        { id: "action-1", type: "action", position: { x: 400, y: 350 }, data: { type: "action", actionType: "send_whatsapp", label: "Reativacao", config: { message: "Oi {{lead_name}}, faz tempo! Temos novidades. Quer saber mais?" } } },
        { id: "end-1", type: "end", position: { x: 400, y: 500 }, data: { type: "end", label: "Fim" } },
      ],
      edges: [
        { id: "e1", source: "trigger-1", target: "condition-1" },
        { id: "e2", source: "condition-1", target: "action-1", sourceHandle: "yes" },
        { id: "e3", source: "action-1", target: "end-1" },
      ],
    },
  },
];
