import type { GuidedDateComparison } from '@/contracts/workflows/guided-dates';
import type { GuidedResponsibleField, GuidedTextField, GuidedTextComparison, GuidedNumberField, GuidedNumberOperator } from '@/contracts/workflows/guided-fields';
import type { Node, Edge } from "@xyflow/react";
import type { QuestionImageAsset } from "@/contracts/workflows/question-image";

/**
 * A forma de um componente de template aprovado, como a listagem da Meta a
 * devolve (#1688).
 *
 * Declarada aqui, estruturalmente idêntica a `NotificameTemplateComponent` de
 * `modules/communication`, em vez de importada: `src/types/` é cross-cutting e
 * puxar o barrel de um módulo de domínio daqui cruzaria fronteira e convidaria
 * um ciclo. Sendo estrutural, os dois lados continuam atribuíveis um ao outro —
 * e um campo novo lá que este tipo não tenha simplesmente não é lido aqui.
 */
export interface WorkflowTemplateComponent {
  type: string;
  format?: string | null;
  text?: string | null;
  buttons?: unknown[] | null;
  example?: unknown;
}

// =====================================================
// ENUMS
// =====================================================

export type WorkflowTriggerType =
  | "lead_created"
  | "stage_changed"
  | "tag_added"
  | "score_reached"
  | "cron"
  // Novos triggers
  | "lead_replied"
  | "lead_no_reply"
  // Cliente escreveu e a empresa não respondeu por mão humana dentro do prazo.
  // Avaliado pelo cron (process-workflow-executions) com a RPC
  // find_leads_company_no_reply (20280120010000).
  | "company_no_reply"
  // ⚠️ MORTOS. Nunca dispararam: a função de banco foi escrita para
  // `pipe_confirmacao.is_confirmed` e `pipe_confirmacao` virou VIEW compat, então
  // nenhum trigger jamais esteve anexado. Medido em prod: 0 workflows usando os
  // dois. Ficam na união para que um workflow gravado no passado ainda renderize
  // um NOME em vez do identificador cru — mas saíram do seletor
  // (`TRIGGER_CATEGORIES`), para ninguém criar um nó novo que não faz nada.
  // Quem quer reagir a reunião usa `meeting_held` / `meeting_no_show`.
  | "meeting_confirmed"
  | "meeting_not_confirmed"
  // Comparecimento — disparados por `meeting_events` (20270907000040), que é
  // onde AS DUAS origens de desfecho desembocam: a Agenda e o movimento de card.
  | "meeting_held"
  | "meeting_no_show"
  | "proposal_accepted"
  | "proposal_lost"
  | "followup_overdue"
  | "webhook_received"
  | "lead_assigned"
  | "campaign_status_changed"
  | "lead_added_to_campaign"
  | "lead_removed_from_campaign"
  | "campaign_lead_replied"
  | "campaign_lead_no_reply"
  | "campaign_completed"
  | "field_changed"
  // Pré-qualificação (SDR) ou qualificação (vendedor) recebeu um nível.
  // Gatilho de banco: trg_workflow_qualification_changed (20280103000000).
  | "qualification_changed"
  | "scheduled_date"
  | "deal_created"
  // Ganhar e perder são MOVIMENTOS para a etapa terminal (ADR-0023 §4/§5), não
  // campos. Estes dois são DERIVADOS de `stage_changed` no servidor, pelo papel
  // da etapa de destino — não têm gatilho de banco próprio. `deals.won` não
  // serve de fonte: o backfill deixou 34.662 linhas com `won = false` que
  // ninguém perdeu, e ele é cego aos 26% de cards sem linha em `deals`.
  | "deal_won"
  | "deal_lost";

export type WorkflowNodeType =
  | "trigger"
  | "action"
  | "condition"
  | "delay"
  | "copilot"
  | "end"
  // Novos nós de controle de fluxo
  | "wait_response"
  | "question_buttons"
  | "split_ab"
  | "webhook_call"
  | "goto"
  | "wait_business_window"
  | "assign_responsible"
  // Nós de código
  | "code_json"
  | "code_javascript"
  | "code_https";

/**
 * Instance Routing Policy (PRD #1331) — a regra declarada no WhatsApp Message
 * Node para escolher a Instance de saída.
 *
 *   conversation — a Instance em que a conversa com o Lead está viva
 *   responsible  — a Instance vinculada ao responsável pelo Lead
 *   fixed        — a Instance nomeada no nó
 *
 * A leitura do nó legado e as transições vivem em
 * `modules/workflows/lib/instance-routing`.
 */
export type InstanceRoutingPolicy = "conversation" | "responsible" | "fixed";

export type MessageType =
  | "texto"
  | "imagem"
  | "video"
  | "audio"
  | "sticker"
  | "menu"
  | "pix";

export type WorkflowActionType =
  // Comunicação
  | "send_whatsapp_message" // node unificado (ADR-0012)
  | "send_whatsapp"
  | "send_whatsapp_audio"
  | "send_whatsapp_image"
  | "send_whatsapp_video"
  | "send_whatsapp_sticker"
  | "send_whatsapp_document"
  | "send_whatsapp_template"
  | "send_whatsapp_menu"
  | "send_whatsapp_pix_button"
  | "send_meta_message"
  | "send_semi_automatic"
  | "send_to_number"
  | "send_to_group"
  // Lead Management
  | "move_stage"
  | "add_tag"
  | "remove_tag"
  | "update_lead_field"
  | "update_custom_field"
  | "update_rating"
  | "calculate_score"
  | "duplicate_to_pipe"
  | "remove_from_pipe"
  | "mark_as_lost"
  // Campanhas
  | "add_to_campaign"
  | "remove_from_campaign"
  | "move_campaign_stage"
  | "send_campaign_message"
  | "pause_campaign_sequence"
  | "resume_campaign_sequence"
  // Agenda
  | "create_calendar_event"
  | "schedule_meeting"
  // Negócios
  | "create_deal"
  | "win_deal"
  | "lose_deal"
  | "set_deal_value"
  | "set_deal_owner"
  // TinyERP
  | "create_tinyerp_order"
  | "create_tinyerp_upsell_order"
  // Equipe
  | "assign_responsible"
  | "assign_sdr"
  | "assign_closer" // @deprecated — legado, mapeado para sale_responsible
  | "notify_team_member"
  // Follow-up
  | "create_followup"
  // Checklists
  | "apply_checklist"
  | "mark_checklist_item"
  // Copilot / IA
  | "generate_ai_message"
  | "summarize_conversation"
  | "evaluate_conversation";

export type WorkflowExecutionStatus =
  | "running"
  /** Reclamada pelo worker — estado transitório entre o claim e a escrita do executor. */
  | "processing"
  | "paused"
  | "completed"
  | "failed"
  /**
   * Terminal deliberado. Reusa o status que a UI já sabe exibir (badge + stat
   * card em AutomacoesExecucoes) em vez de inventar `expired`: `STATUS_CONFIG`
   * cai em `running` para status desconhecido, então um terminal novo
   * apareceria como "Executando" com spinner — eterno na tela.
   * O motivo específico vai no prefixo de `error` (`expired:*`).
   */
  | "cancelled"
  | "loop_limit_reached"
  | "waiting_response";

export type WorkflowStepStatus =
  | "success"
  | "failed"
  | "skipped";

export type ConditionOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "greater_than"
  | "less_than"
  | "greater_or_equal"
  | "less_or_equal"
  | "is_empty"
  | "is_not_empty"
  | "has_tag"
  | "not_has_tag"
  | "in_stage"
  | "not_in_stage"
  | "starts_with"
  | "ends_with"
  | "in_list"
  | "not_in_list"
  | "is_true"
  | "is_false"
  | "regex_match";

export type DelayUnit = "seconds" | "minutes" | "hours" | "days";

export type ConditionMode = "field" | "time_window";

export interface TimeWindowConfig {
  days: string[];           // ["seg","ter","qua","qui","sex"] — same format as followupSchedule
  startTime: string;        // "HH:MM" e.g. "08:00"
  endTime: string;          // "HH:MM" e.g. "18:00"
  timezone: string;         // e.g. "America/Sao_Paulo"
}

export const WEEKDAY_OPTIONS = [
  { value: "seg", label: "Seg" },
  { value: "ter", label: "Ter" },
  { value: "qua", label: "Qua" },
  { value: "qui", label: "Qui" },
  { value: "sex", label: "Sex" },
  { value: "sab", label: "Sab" },
  { value: "dom", label: "Dom" },
] as const;

// =====================================================
// TRIGGER CONFIG
// =====================================================

export interface TriggerConfigLeadCreated {
  filter_origin?: string;
  /** @deprecated Slug legado com/sem prefixo pipe_. */
  filter_pipe?: string;
  /** UUID de pipelines para qualquer funil. */
  filter_pipeline_id?: string;
}

export interface TriggerConfigStageChanged {
  /**
   * O funil (`pipelines.id`) — canônico para QUALQUER funil, sistema ou custom
   * (SCRUM-627). O editor grava sempre este; o par redundante com `pipe_type`
   * colapsou.
   */
  pipeline_id?: string;
  /**
   * @deprecated Legado (slug de funil de sistema, ex.: "whatsapp"). O editor
   * não grava mais; configs salvas continuam casando via o eco `pipe_type` do
   * contexto do gatilho até a W6. Medido em prod 2026-09-02: 67 ativos.
   */
  pipe_type?: string;
  campanha_id?: string;     // UUID for campaigns
  from_stage?: string;      // stage_key (id de etapa também é aceito pelo matcher)
  to_stage?: string;
  stages?: string[];        // multiple target stages (replaces to_stage for multi-select)
}

export interface TriggerConfigTagAdded {
  tag_id?: string;
  tag_name?: string;
}

export interface TriggerConfigScoreReached {
  min_score: number;
}

export interface TriggerConfigCron {
  cron_expression: string;
  description?: string;
}

/** O que conta como "responder". Ver `_shared/workflow-trigger.ts`. */
export type ReplyMode = "any" | "after_outbound" | "first_of_thread";

/** Origem da resposta. Hoje só Instance de WhatsApp; o contrato já cabe o resto. */
export type ReplySourceType = "whatsapp_instance";

export interface TriggerConfigLeadReplied {
  channel?: "whatsapp" | "meta" | "any";
  contains_text?: string;
  /**
   * Funis em que o lead precisa estar para o trigger disparar (`pipelines.id`).
   * Um campo só cobre funil padrão e custom — `pipelines` é a união dos dois.
   * Semântica OR; vazio/ausente = qualquer funil.
   */
  pipeline_ids?: string[];
  /**
   * Etapas em que o lead precisa ter card (`pipeline_stages.id`). Semântica OR;
   * vazio/ausente = qualquer etapa. Chave é o uuid e não o `stage_key`: o
   * apelido de etapa se repete entre funis, o uuid não.
   *
   * Filtro PURO: basta o lead ter ALGUM card numa das etapas. A execução não se
   * amarra ao Negócio que casou, e um lead com dois cards elegíveis gera UMA
   * execução (ADR-0023 + spec do gatilho).
   */
  stage_ids?: string[];
  /**
   * De qual das NOSSAS caixas a resposta precisa ter vindo. Existe para a org
   * com dois números falando com o mesmo lead: só o número escolhido conta.
   *
   * `source_type` já nasce como discriminador para o dia em que Instagram e
   * WhatsApp oficial entrarem — hoje só o ramo `whatsapp_instance` é avaliado.
   * Semântica OR; vazio/ausente = qualquer origem.
   */
  source_type?: ReplySourceType;
  source_ids?: string[];
  /** Padrão `any`. */
  reply_mode?: ReplyMode;
  /** Só em `after_outbound`: quanto tempo depois do nosso envio ainda conta. */
  reply_window_hours?: number;
  /** Só em `first_of_thread`: silêncio que faz a próxima mensagem virar conversa nova. */
  new_thread_after_hours?: number;
  /**
   * Freio. Mesmo workflow não roda duas vezes para o mesmo lead dentro da
   * janela. Padrão 60 — sem ele, a rajada normal do WhatsApp ("oi" + "tudo
   * bem?" + "?") dispara a automação três vezes em 40 segundos.
   */
  cooldown_minutes?: number;
}

export interface TriggerConfigLeadNoReply {
  timeout_hours: number;
  channel?: "whatsapp" | "meta" | "any";
}

export interface TriggerConfigMeetingConfirmed {
  pipe_type?: string;
}

export interface TriggerConfigMeetingNotConfirmed {
  hours_before: number;
}

export interface TriggerConfigProposalResult {
  result_type?: "vendido" | "perdido";
}

export interface TriggerConfigWebhookReceived {
  webhook_key: string;
  description?: string;
}

export interface TriggerConfigLeadAssigned {
  role?: "sdr" | "closer" | "sale" | "any";
}

export interface TriggerConfigCampaignStatus {
  campaign_id?: string;
  new_status?: "active" | "paused" | "completed";
}

export interface TriggerConfigFieldChanged {
  field_name: string;
  old_value?: string;
  new_value?: string;
}

/**
 * Trigger "Antes de uma data" (scheduled_date).
 *
 * Alvo = data da reunião marcada de cada lead (`pipeline_entries.metadata->>'meeting_date'`),
 * por-lead (não uma data global fixa). Audiência = 1 funil + etapa(s) + origem opcional.
 * Cada item de `dispatches` dispara uma vez por lead por reunião; remarcar re-arma todos os itens.
 */
export type ScheduledDispatchUnit = "days" | "hours" | "minutes";

/** Dispara assim que a reunião é marcada (Fatia 2). Repete a cada remarcação. */
export interface ScheduledDispatchOnBook {
  anchor: "ao_marcar";
  send_time?: string;       // "HH:MM" — opcional
}

/** Dispara `value` `unit` antes da reunião, no horário `send_time` (fuso da org). */
export interface ScheduledDispatchBefore {
  anchor: "antes_da_reuniao";
  value: number;
  unit: ScheduledDispatchUnit;
  send_time?: string;       // "HH:MM" — default "09:00"
}

export type ScheduledDispatchItem = ScheduledDispatchOnBook | ScheduledDispatchBefore;

export interface TriggerConfigScheduledDate {
  /** O funil (`pipelines.id`) — canônico para qualquer funil (SCRUM-627). */
  pipeline_id?: string;
  /** @deprecated Legado: slug do funil semeado. O editor não grava mais. */
  pipe_type?: string;
  /** UUIDs de pipeline_stages; stage_key legado também é aceito. */
  stages?: string[];
  filter_origin?: string;   // origem opcional
  dispatches: ScheduledDispatchItem[];
}

/**
 * deal_created — disparado quando a posição canônica do Negócio fica completa.
 * O lead do workflow é `deals.source_lead_id`.
 */
export interface TriggerConfigDealCreated {
  /** Funis de nascimento (`pipelines.id`); vazio/ausente = qualquer funil. */
  pipeline_ids?: string[];
  /** Etapas de nascimento (`pipeline_stages.id`); vazio = qualquer etapa dos funis. */
  stage_ids?: string[];
  /** Só dispara para negócios vinculados a um lead. Default: true (fail-closed —
   *  a maioria dos nós downstream precisa de lead). */
  require_lead?: boolean;
  /** Procedência do negócio — espelha `deals.source` (CHECK: human/workflow/api/import/backfill). */
  source?: "any" | "human" | "workflow" | "api" | "import";
  filter_owner_id?: string;
  /** Valor mínimo do negócio (R$) para disparar. */
  min_value?: number;
}

export type TriggerConfig =
  | TriggerConfigLeadCreated
  | TriggerConfigStageChanged
  | TriggerConfigTagAdded
  | TriggerConfigScoreReached
  | TriggerConfigCron
  | TriggerConfigLeadReplied
  | TriggerConfigLeadNoReply
  | TriggerConfigMeetingConfirmed
  | TriggerConfigMeetingNotConfirmed
  | TriggerConfigProposalResult
  | TriggerConfigWebhookReceived
  | TriggerConfigLeadAssigned
  | TriggerConfigCampaignStatus
  | TriggerConfigFieldChanged
  | TriggerConfigScheduledDate
  | TriggerConfigDealCreated;

// =====================================================
// NODE DATA
// =====================================================

export interface TriggerNodeData {
  type: "trigger";
  triggerType: WorkflowTriggerType;
  config: TriggerConfig;
  label: string;
  [key: string]: unknown;
}

export interface ActionNodeData {
  type: "action";
  actionType: WorkflowActionType;
  label: string;
  // Instance Routing Policy (PRD #1331) — de qual Instance a mensagem sai.
  // `whatsappInstanceId` é o campo legado e passa a ser a Instance da política
  // `fixed`; vazio significa `conversation`. Ver modules/workflows/lib/instance-routing.
  instanceRoutingPolicy?: InstanceRoutingPolicy;
  whatsappInstanceId?: string;
  whatsappInstanceName?: string;
  // Instance usada quando a política não resolve por ausência de conversa.
  fallbackInstanceId?: string;
  fallbackInstanceName?: string;
  // Unified "Enviar Mensagem" node (ADR-0012) — discriminator + semi-auto toggle
  messageType?: MessageType;
  semiAutomatic?: boolean;
  // Send WhatsApp (texto)
  messageTemplate?: string;
  /** @deprecated Legado do nó de template antigo. Ver `templateName` (#1688). */
  templateId?: string;
  // Send WhatsApp Template (canal oficial, #1688) — o nó guarda a FORMA do
  // template aprovado, não uma referência a catálogo local. Ver
  // `action-configs/TemplateNodeConfig.tsx`.
  templateName?: string;
  templateLanguage?: string;
  /** Os `components` como vieram da listagem da Meta — a forma, para o executor remontar. */
  templateComponents?: WorkflowTemplateComponent[];
  /**
   * Token do template → expressão do Torque. `{ "1": "{{nome}}" }`.
   * ⚠️ Dois namespaces: a chave é da Meta, o valor é nosso.
   */
  templateVariables?: Record<string, string>;
  /** Vazio significa "use o arquivo que veio aprovado com o template". */
  templateHeaderMediaUrl?: string;
  // ── Escape de janela do nó de TEXTO (canal oficial, #1689) ────────────────
  // Qual template usar quando a janela de 24h estiver fechada e a Meta recusar
  // mensagem livre. Campos SEPARADOS dos do nó de template de propósito: um nó
  // de texto pode ter os dois assuntos (o texto e o escape) e reaproveitar as
  // mesmas chaves faria um sobrescrever o outro. Sem `escapeTemplateName` o nó
  // falha com motivo legível — ver `_shared/decisao-de-envio.ts`.
  escapeTemplateName?: string;
  escapeTemplateLanguage?: string;
  escapeTemplateComponents?: WorkflowTemplateComponent[];
  escapeTemplateVariables?: Record<string, string>;
  escapeTemplateHeaderMediaUrl?: string;
  useTemplate?: boolean;
  templateMode?: "free" | "campaign_template" | "meta_template" | "ai";
  templateSourceId?: string;
  // Send WhatsApp (áudio)
  audioId?: string;
  audioName?: string;
  audioUrl?: string;
  audioMode?: "recorded" | "template";
  audioSourceId?: string;
  // Send WhatsApp (imagem)
  imageUrl?: string;
  imageCaption?: string;
  // Send WhatsApp (vídeo — MP4, até 16MB)
  videoUrl?: string;
  videoCaption?: string;
  /** Reservado p/ biblioteca de vídeos futura — sem UI hoje (sempre "upload"). */
  videoMode?: "upload" | "library";
  /** Reservado p/ biblioteca de vídeos futura — sem UI hoje. */
  videoSourceId?: string;
  // Send WhatsApp (figurinha)
  stickerUrl?: string;
  // Send WhatsApp (documento — PDF/DOC, até 16MB)
  documentUrl?: string;
  documentName?: string;
  documentCaption?: string;
  // Send WhatsApp Menu (Uazapi-only)
  menuType?: "button" | "list" | "poll" | "carousel";
  menuText?: string;
  menuFooter?: string;
  menuListButton?: string;
  menuChoices?: string[];
  menuSelectableCount?: number;
  // Send WhatsApp PIX Button (Uazapi-only)
  pixkey?: string;
  pixkeyType?: "cpf" | "cnpj" | "email" | "phone" | "random";
  pixAmount?: number;
  pixMerchantName?: string;
  pixText?: string;
  // Instagram Direct (`send_meta_message`)
  //
  // ⚠️ `metaChannel` é LEGADO da rota da Meta direta, que oferecia Messenger. O
  // nó é do Instagram e só; a tela não o oferece mais e o executor recusa
  // qualquer outro valor em vez de silenciosamente mandar pela caixa errada.
  /** @deprecated O nó é Instagram-only. Ver `_shared/instagram-node.ts`. */
  metaChannel?: "instagram";
  metaMessage?: string;
  /** Texto, imagem, vídeo ou áudio. Documento e figurinha não existem no Direct. */
  metaMessageType?: "texto" | "imagem" | "video" | "audio";
  /** URL https PÚBLICA — quem baixa o arquivo é o fornecedor, não nós. */
  metaMediaUrl?: string;
  metaCaption?: string;
  // Semi-automático
  semiAutoMessage?: string;
  semiAutoApprover?: string;
  // Enviar para número fixo (send_to_number) — destinos fixos, NÃO o número do lead.
  // messageTemplate (acima) carrega o texto; reusa o mesmo resolvedor de variáveis.
  notifyPhones?: string[];
  includeConversationSummary?: boolean;
  // Enviar para grupo (send_to_group) — UM grupo (`…@g.us`) da instância fixa
  // `whatsappInstanceId`. `groupName` é só rótulo; o executor usa `groupJid`.
  groupJid?: string;
  groupName?: string;
  // Move stage
  /** O funil de destino (`pipelines.id`) — canônico, qualquer funil (SCRUM-627). */
  pipelineId?: string;
  /**
   * @deprecated Legado dos nós salvos: slug de sistema ("whatsapp") OU uuid de
   * funil custom. O executor ainda aceita; o editor grava só `pipelineId`.
   */
  pipeType?: string;
  /** Etapa de destino: stage_key (legado) ou `pipeline_stages.id` — os dois valem. */
  targetStage?: string;
  /** Aguarda callbacks de entrega dos templates oficiais desta execução. */
  awaitDeliveryConfirmation?: boolean;
  // Tag
  tagId?: string;
  tagName?: string;
  // Update lead field
  fieldName?: string;
  fieldValue?: string;
  // Update custom field
  customFieldName?: string;
  customFieldValue?: string;
  // Update rating
  ratingValue?: number;
  // Duplicate to funnel — campos abaixo existem só para leitura de nós antigos.
  /** @deprecated Use `pipelineId`. */
  targetPipeType?: string;
  /** @deprecated Use `targetStage`. */
  targetPipeStage?: string;
  // Mark as lost
  lostReason?: string;
  // Campaign
  campaignId?: string;
  campaignName?: string;
  campaignStageId?: string;
  campaignStageName?: string;
  campaignTemplateId?: string;
  campaignTemplateName?: string;
  // Calendar
  eventTitle?: string;
  eventDescription?: string;
  eventDurationMinutes?: number;
  eventAttendeesField?: string;
  // Schedule meeting
  meetingDate?: string;
  meetingCloserId?: string;
  // Negócio (create_deal)
  dealTitleTemplate?: string;
  dealValueMode?: "fixed" | "proposal";
  dealValue?: number;
  dealProbability?: number;
  dealOwnerMode?: "lead_responsible" | "specific";
  dealOwnerId?: string;
  /** `lose_deal` — motivo gravado em `deals.loss_reason`. */
  lossReason?: string;
  dealOwnerName?: string;
  dealExpectedCloseDays?: number;
  dealNotes?: string;
  /** Não cria segundo negócio aberto para o mesmo lead. Default: true. */
  dealSkipIfOpenExists?: boolean;
  // TinyERP
  tinyProductId?: string;
  tinyProductName?: string;
  // Notify
  notifyMemberId?: string;
  notifyMemberName?: string;
  notifyMessage?: string;
  notifyChannel?: "app" | "whatsapp" | "both";
  // Follow-up
  followupTitle?: string;
  followupDescription?: string;
  followupPriority?: "low" | "medium" | "high";
  // Assign
  assigneeId?: string;
  assigneeName?: string;
  assignMode?: "specific" | "round_robin";
  // Checklist
  checklistTemplateId?: string;
  checklistTemplateName?: string;
  // Mark checklist item (ADR-0016): endereça o item pela linhagem do template.
  checklistItemTemplateId?: string;
  checklistItemTitle?: string;
  checklistItemAction?: "mark" | "unmark";
  // IA
  aiAgentId?: string;
  aiAgentName?: string;
  aiPrompt?: string;
  aiOutputVariable?: string;
  [key: string]: unknown;
}

/** Draft for the guided contract; server validates before evaluation. */
export type GuidedScalarRuleDraft = {
  version: 1;
  id: string;
  field: GuidedTextField;
} & GuidedTextComparison;

export type GuidedTagRuleDraft = {
  version: 1; id: string; field: 'lead.tags'; operator: 'has_tag' | 'not_has_tag'; tagId: string;
  /** Display hint only. The evaluator always resolves the current name by ID. */
  tagLabel?: string;
};
export type GuidedNumberRuleDraft = { version: 1; id: string; field: GuidedNumberField }
  & ({ operator: GuidedNumberOperator; value: number | '' } | { operator: 'is_empty' } | { operator: 'is_not_empty' });
export type GuidedOriginRuleDraft = { version: 1; id: string; field: 'lead.origin' }
  & ({ operator: 'equals' | 'not_equals'; originId: string; originLabel?: string } | { operator: 'is_empty' } | { operator: 'is_not_empty' });
export type GuidedResponsibleRuleDraft = { [Field in GuidedResponsibleField]: { version: 1; id: string; field: Field }
  & ({ operator: 'equals' | 'not_equals'; memberId: string; memberLabel?: string } | { operator: 'is_empty' } | { operator: 'is_not_empty' })
}[GuidedResponsibleField];
export type GuidedCustomTextRuleDraft = { version: 1; id: string; field: 'lead.custom'; fieldId: string; fieldType: 'text'; fieldLabel?: string } & GuidedTextComparison;
export type GuidedCustomNumberRuleDraft = { version: 1; id: string; field: 'lead.custom'; fieldId: string; fieldType: 'number'; fieldLabel?: string }
  & ({ operator: GuidedNumberOperator; value: number | '' } | { operator: 'is_empty' } | { operator: 'is_not_empty' });
export type GuidedCustomBooleanRuleDraft = { version: 1; id: string; field: 'lead.custom'; fieldId: string; fieldType: 'boolean'; fieldLabel?: string }
  & ({ operator: 'equals' | 'not_equals'; value: boolean | '' } | { operator: 'is_empty' } | { operator: 'is_not_empty' });
export type GuidedCustomDateRuleDraft = { version: 1; id: string; field: 'lead.custom'; fieldId: string; fieldType: 'date'; fieldLabel?: string } & GuidedDateComparison;
export type GuidedCustomSelectRuleDraft = { version: 1; id: string; field: 'lead.custom'; fieldId: string; fieldType: 'select'; fieldLabel?: string }
  & ({ operator: 'equals' | 'not_equals'; value: string } | { operator: 'is_empty' } | { operator: 'is_not_empty' });
export type GuidedTriggerBusinessStageRuleDraft = { version: 1; id: string; field: 'business.trigger.stage';
  operator: 'equals' | 'not_equals'; pipelineId: string; stageId: string; pipelineLabel?: string; stageLabel?: string };
export type GuidedTriggerBusinessValueRuleDraft = { version: 1; id: string; field: 'business.trigger.value' }
  & ({ operator: GuidedNumberOperator; value: number | '' } | { operator: 'is_empty' } | { operator: 'is_not_empty' });
export type GuidedTriggerBusinessStageElapsedRuleDraft = { version: 1; id: string; field: 'business.trigger.stage_elapsed';
  operator: GuidedNumberOperator; value: number | ''; unit: 'minutes' | 'hours' | 'days' };
export type GuidedLastWonDateRuleDraft = { version: 1; id: string; field: 'business.last_won_date' } & GuidedDateComparison;
export type GuidedTriggerMessageTextRuleDraft = { version: 1; id: string; field: 'message.trigger.text';
  conversation: { kind: 'trigger' } | { kind: 'explicit'; storage: 'whatsapp_messages' | 'channel_messages'; boxId: string; provider: string; boxLabel?: string } }
  & GuidedTextComparison;
export type GuidedMessagePeriodRuleDraft = { version: 1; id: string; field: 'message.period.exists';
  conversation: { kind: 'trigger' } | { kind: 'explicit'; storage: 'whatsapp_messages' | 'channel_messages'; boxId: string; provider: string; boxLabel?: string };
  operator: 'exists' | 'not_exists'; from: string; to: string };
export type GuidedMessageSearchRuleDraft = { version: 1; id: string; field: 'message.search.text';
  conversation: { kind: 'trigger' } | { kind: 'explicit'; storage: 'whatsapp_messages' | 'channel_messages'; boxId: string; provider: string; boxLabel?: string };
  source: { kind: 'trigger' } | { kind: 'last_received' } | { kind: 'period'; from: string; to: string };
  operator: 'matches' | 'not_matches'; expressionMatch: 'any' | 'all'; matchMode: 'whole_phrase' | 'substring'; expressions: string[] };
export type GuidedMessageWaitingRuleDraft = { version: 1; id: string; field: 'message.waiting.elapsed';
  conversation: { kind: 'trigger' } | { kind: 'explicit'; storage: 'whatsapp_messages' | 'channel_messages'; boxId: string; provider: string; boxLabel?: string };
  waitingFor: 'lead' | 'company'; operator: GuidedNumberOperator; value: number | ''; unit: 'minutes' | 'hours' | 'days' };
export type GuidedFollowUpRuleDraft = { version: 1; id: string; field: 'activity.follow_up';
  relation: 'lead' | 'trigger_business'; state: 'pending' | 'completed'; operator: 'exists' | 'not_exists';
  dateOperator: 'any' | Exclude<GuidedDateComparison['operator'], 'is_empty' | 'is_not_empty'>; date?: string };
export type GuidedProductRuleDraft = { version: 1; id: string; field: 'product.relationship';
  relation: 'trigger_business_item' | 'lead_association' | 'won_deal_history';
  productId: string; productLabel?: string; operator: 'has_product' | 'not_has_product' };
export type GuidedBusinessExistenceChildDraft =
  | { version: 1; id: string; field: 'business.stage'; operator: 'equals' | 'not_equals'; pipelineId: string; stageId: string; pipelineLabel?: string; stageLabel?: string }
  | ({ version: 1; id: string; field: 'business.value' }
    & ({ operator: GuidedNumberOperator; value: number | '' } | { operator: 'is_empty' } | { operator: 'is_not_empty' }));
export type GuidedBusinessExistenceDraft = { version: 1; id: string; kind: 'business_exists';
  lifecycle: 'open' | 'won' | 'lost' | 'all'; match: 'all' | 'any'; children: GuidedBusinessExistenceChildDraft[] };
export type GuidedRuleDraft = GuidedProductRuleDraft | GuidedFollowUpRuleDraft | GuidedMessageWaitingRuleDraft | GuidedMessageSearchRuleDraft | GuidedMessagePeriodRuleDraft | GuidedTriggerMessageTextRuleDraft | GuidedLastWonDateRuleDraft | GuidedTriggerBusinessStageElapsedRuleDraft | GuidedTriggerBusinessValueRuleDraft | GuidedTriggerBusinessStageRuleDraft | GuidedCustomSelectRuleDraft | GuidedCustomDateRuleDraft | GuidedCustomBooleanRuleDraft | GuidedCustomNumberRuleDraft | GuidedCustomTextRuleDraft | GuidedResponsibleRuleDraft | GuidedOriginRuleDraft | GuidedScalarRuleDraft | GuidedTagRuleDraft | GuidedNumberRuleDraft;

export type GuidedConditionDraft = GuidedRuleDraft | GuidedBusinessExistenceDraft | {
  version: 1; id: string; kind: 'group'; match: 'all' | 'any'; children: GuidedConditionDraft[];
};

export interface ConditionNodeData {
  type: "condition";
  label: string;
  field: string;
  operator: ConditionOperator;
  value: string;
  conditionMode?: ConditionMode;
  timeWindow?: TimeWindowConfig;
  guidedCondition?: GuidedConditionDraft;
  [key: string]: unknown;
}

export interface DelayNodeData {
  type: "delay";
  label: string;
  amount: number;
  unit: DelayUnit;
  randomized?: boolean;
  amountMin?: number;
  amountMax?: number;
  [key: string]: unknown;
}

export interface CopilotNodeData {
  type: "copilot";
  label: string;
  agentId: string;
  agentName?: string;
  [key: string]: unknown;
}

export interface EndNodeData {
  type: "end";
  label: string;
  [key: string]: unknown;
}

export interface WaitResponseNodeData {
  type: "wait_response";
  label: string;
  timeoutHours: number;
  timeoutMinutes: number;
  channel: "whatsapp" | "meta" | "any";
  [key: string]: unknown;
}

export interface SplitVariant {
  id: string;
  label: string;
  percentage: number;
  /**
   * Optional tag names (case-insensitive) that force a lead into this path.
   * Stored by NAME (not id) so they travel through export/import in the
   * definition jsonb and degrade safely if the destination org lacks the tag.
   * Tag match has PRIORITY over the weighted random roll.
   */
  tags?: string[];
}

export interface SplitAbNodeData {
  type: "split_ab";
  label: string;
  variants: SplitVariant[];
  // Legacy fields — kept optional for migration from old workflows
  splitPercentA?: number;
  variantALabel?: string;
  variantBLabel?: string;
  [key: string]: unknown;
}

/** Converts legacy A/B-only data to the new variants[] format */
export function migrateSplitAbData(data: Record<string, unknown>): SplitAbNodeData {
  // Already migrated
  if (Array.isArray(data.variants) && data.variants.length > 0) {
    return data as unknown as SplitAbNodeData;
  }

  // Legacy format: splitPercentA / variantALabel / variantBLabel
  const percentA = Number(data.splitPercentA) || 50;
  const percentB = 100 - percentA;

  return {
    type: "split_ab",
    label: (data.label as string) || "Split A/B",
    variants: [
      { id: "a", label: (data.variantALabel as string) || "A", percentage: percentA },
      { id: "b", label: (data.variantBLabel as string) || "B", percentage: percentB },
    ],
  };
}

/** Distributes percentages evenly across N variants, ensuring sum === 100 */
export function distributePercentages(count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor((100 / count) * 100) / 100; // 2 decimal places
  const percentages = Array(count).fill(base);
  // Assign remainder to the last variant so sum === 100
  const remainder = 100 - base * count;
  percentages[count - 1] = Math.round((percentages[count - 1] + remainder) * 100) / 100;
  return percentages;
}

/** Metrics returned by get_split_ab_metrics RPC */
export interface SplitAbVariantMetrics {
  variant_id: string;
  variant_label: string;
  total_leads: number;
  total_executions: number;
  messages_sent: number;
  completed: number;
  failed: number;
  waiting_response: number;
  in_progress: number;
}

export interface WebhookCallNodeData {
  type: "webhook_call";
  label: string;
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH";
  headers?: Record<string, string>;
  bodyTemplate?: string;
  outputVariable?: string;
  [key: string]: unknown;
}

export interface GotoNodeData {
  type: "goto";
  label: string;
  targetNodeId: string;
  targetNodeLabel?: string;
  [key: string]: unknown;
}

export type AssignMode = "round_robin" | "random" | "manual";
export type AssignTarget = "responsible" | "sdr" | "closer" | "sale";

/**
 * Time-Aware Workflow Window.
 *
 * Semântica (CTO 2026-08-19): **a janela desenhada é o horário em que a
 * mensagem dispara.** Dentro de uma janela de envio o fluxo segue; fora de toda
 * janela, dorme até a próxima abrir.
 *
 * Ações que a UI grava HOJE:
 *   - "pass": esta janela é horário de envio — o fluxo continua pela edge default
 *   - "route:branchKey": sai pela edge cujo sourceHandle === branchKey
 *
 * O literal `"pass"` NÃO é renomeado por decisão: o rótulo na UI mudou
 * ("Enviar nesta janela"), o valor gravado não. Renomear arriscaria 8 workflows
 * vivos e não compraria nada.
 */
export type WindowAction =
  | "pass"
  | `route:${string}`;

/**
 * Vocabulário legado, ainda presente em definições gravadas — **lido, nunca
 * escrito**. `hold_until:` com alvo VAZIO é interpretado como janela de envio
 * (a UI antiga oferecia o alvo e nunca o exigia); com alvo NOMEADO é bloqueio
 * deliberado. O intérprete único vive em
 * `supabase/functions/_shared/workflow-window-role.ts`.
 */
export type LegacyWindowAction = `hold_until:${string}`;

/** O que pode aparecer numa definição salva: o vocabulário novo mais o legado. */
export type StoredWindowAction = WindowAction | LegacyWindowAction;

export interface WorkflowBehaviorWindow {
  id: string;
  name: string;
  /** Subset of "mon"|"tue"|"wed"|"thu"|"fri"|"sat"|"sun" */
  days: string[];
  /** "HH:MM" */
  start: string;
  /** "HH:MM" */
  end: string;
  action: StoredWindowAction;
}

export interface WaitBusinessWindowNodeData {
  type: "wait_business_window";
  label: string;
  /** Legacy (retrocompat — usado se windows[] vazio): janela única hold-only. */
  days?: string[];
  startTime?: string;
  endTime?: string;
  timezone?: string;
  /** Até 6 janelas customizáveis. First-match wins. */
  windows?: WorkflowBehaviorWindow[];
  /**
   * @deprecated Decorativo — **nunca lido em runtime**. O executor só o ecoava
   * no payload do step; o comportamento sempre veio de `windows[].action`. O
   * campo permanece no tipo para que definições antigas round-trippem intactas
   * ao salvar, e sumiu da UI.
   */
  mode?: "hold" | "route" | "hybrid";
  [key: string]: unknown;
}

export interface AssignResponsibleNodeData {
  type: "assign_responsible";
  label: string;
  assignMode: AssignMode;
  assignTarget: AssignTarget;
  assigneeId?: string;      // manual mode
  assigneeName?: string;    // manual mode display
  memberIds?: string[];     // subset filter for round_robin/random (empty = all active)
  [key: string]: unknown;
}

// =====================================================
// NÓS DE CÓDIGO (JSON / JavaScript / HTTPS)
// =====================================================

/** O que o nó faz quando o próprio nó falha (parse inválido, fonte vazio, timeout). */
export type CodeErrorPolicy = "fail" | "continue";

/**
 * Teto de bytes do campo de código, POR NÓ. 64 KB ≈ 4× a maior `definition` de
 * produção hoje (17 KB) — o blob viaja em todo tick do cron e é reserializado em
 * todo save, por isso o teto é baixo.
 */
export const CODE_SOURCE_MAX_BYTES = 65_536; // 64 KB

/** Teto somado dos fontes de TODOS os nós de código de um workflow. */
export const CODE_WORKFLOW_MAX_BYTES = 196_608; // 192 KB = 3 × 64 KB

/** Teto de caracteres gravados em `context[outputVariable]` pelos nós de código. */
export const CODE_OUTPUT_MAX_CHARS = 16_000;

/**
 * Feature flag (organizations.feature_flags) que libera o nó JavaScript.
 * Fase 1: controla apenas a VISIBILIDADE na toolbar. Fase 2 passa a controlar
 * também a execução em `run-user-code`. Fail-closed.
 */
export const CODE_JS_NODE_FLAG = "workflow_code_js";

export interface CodeJsonNodeData {
  type: "code_json";
  label: string;
  /** Template JSON com `{{variaveis}}`. Vazio é permitido no save, falha no runtime. */
  code: string;
  /** Nome da chave gravada no `context`. Obrigatório para o nó ter efeito. */
  outputVariable: string;
  /** Chaves de PRIMEIRO NÍVEL que precisam existir no objeto resultante. Vazio = sem checagem. */
  requiredKeys?: string[];
  /** Default "fail". */
  onError?: CodeErrorPolicy;
  [key: string]: unknown;
}

export interface CodeJavascriptNodeData {
  type: "code_javascript";
  label: string;
  /** Fonte JS. Fase 1: só armazenado e exibido — NÃO executado. */
  code: string;
  outputVariable: string;
  /** Teto de wall-clock por execução, em ms. Só tem efeito na Fase 2. Default 500, teto 2000. */
  timeoutMs?: number;
  onError?: CodeErrorPolicy;
  [key: string]: unknown;
}

/**
 * Nó HTTPS — a requisição INTEIRA é escrita à mão como um único JSON em `code`
 * (`method`, `url`, `headers`, `body`, `timeoutMs`). A `url` precisa começar com
 * `https://`: `http://` é recusado na validação, é o que dá nome ao nó.
 *
 * 🚨 O `input_data` do passo NUNCA carrega `headers` (levam `Authorization`), o
 * `code`, nem a query string da `url` — `workflow_execution_steps` é legível por
 * qualquer membro da org.
 */
export interface CodeHttpsNodeData {
  type: "code_https";
  label: string;
  /** JSON que descreve a requisição inteira. Aceita {{variaveis}}. */
  code: string;
  outputVariable: string;
  onError?: CodeErrorPolicy;
  [key: string]: unknown;
}

export interface QuestionButtonsNodeData {
  type: "question_buttons";
  label?: string;
  text: string;
  buttons: { id: string; label: string }[];
  timeoutHours: number;
  instanceId?: string | null;
  image?: QuestionImageAsset | null;
  [key: string]: unknown;
}

export type WorkflowNodeData =
  | QuestionButtonsNodeData
  | TriggerNodeData
  | ActionNodeData
  | ConditionNodeData
  | DelayNodeData
  | CopilotNodeData
  | EndNodeData
  | WaitResponseNodeData
  | SplitAbNodeData
  | WebhookCallNodeData
  | GotoNodeData
  | WaitBusinessWindowNodeData
  | AssignResponsibleNodeData
  | CodeJsonNodeData
  | CodeJavascriptNodeData
  | CodeHttpsNodeData;

// =====================================================
// REACT FLOW NODE/EDGE TYPES
// =====================================================

export type WorkflowNode = Node<WorkflowNodeData, WorkflowNodeType>;
export type WorkflowEdge = Edge & {
  data?: {
    loopLimit?: number;
  };
};

export interface WorkflowDefinition {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

// =====================================================
// DATABASE TYPES
// =====================================================

export interface Workflow {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  is_active: boolean;
  trigger_type: WorkflowTriggerType;
  trigger_config: TriggerConfig;
  definition: WorkflowDefinition;
  loop_limit: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface WorkflowInsert {
  name: string;
  description?: string | null;
  is_active?: boolean;
  trigger_type: WorkflowTriggerType;
  trigger_config: TriggerConfig;
  definition: WorkflowDefinition;
  loop_limit?: number;
}

export interface WorkflowUpdate {
  name?: string;
  description?: string | null;
  is_active?: boolean;
  trigger_type?: WorkflowTriggerType;
  trigger_config?: TriggerConfig;
  definition?: WorkflowDefinition;
  loop_limit?: number;
}

export interface WorkflowExecution {
  id: string;
  workflow_id: string;
  organization_id: string;
  lead_id: string;
  status: WorkflowExecutionStatus;
  current_node_id: string | null;
  loop_counters: Record<string, number>;
  context: Record<string, unknown>;
  started_at: string;
  completed_at: string | null;
  error: string | null;
}

export interface WorkflowExecutionStep {
  id: string;
  execution_id: string;
  node_id: string;
  node_type: WorkflowNodeType;
  node_label: string;
  status: WorkflowStepStatus;
  input_data: Record<string, unknown> | null;
  output_data: Record<string, unknown> | null;
  error: string | null;
  executed_at: string;
}

/** Server-filtered history. It intentionally has no execution context/input. */
export interface WorkflowExecutionHistoryItem {
  id: string;
  workflow_id: string;
  status: WorkflowExecutionStatus;
  started_at: string;
  completed_at: string | null;
  retry_of: string | null;
  guided_version_id: string | null;
  version_number: number | null;
  version_published_at: string | null;
  data_visible: boolean;
  lead_id: string | null;
  lead_name: string | null;
  current_node_id: string | null;
  error_code: string | null;
  can_retry: boolean;
}

/** Server-filtered step. Input payloads never cross the API boundary. */
export interface WorkflowExecutionHistoryStep {
  id: string;
  execution_id: string;
  node_id: string;
  node_type: WorkflowNodeType;
  node_label: string;
  status: WorkflowStepStatus;
  output_data: Record<string, unknown> | null;
  error_code: string | null;
  executed_at: string;
  data_visible: true;
}

// =====================================================
// UI HELPERS
// =====================================================

/**
 * Matiz de cada tipo de nó no canvas (V5). O cartão do nó é branco; só o chip
 * do ícone carrega a cor — é categoria, como série de gráfico, por isso o matiz
 * é literal e cada texto tem o par do escuro. O gatilho é o nó de tinta e o seu
 * chip é ouro (ver BaseNode).
 */
export const NODE_COLORS: Record<WorkflowNodeType, { chip: string }> = {
  trigger:               { chip: "bg-primary text-primary-foreground" },
  action:                { chip: "bg-green-500/15 text-green-700 dark:text-green-400" },
  condition:             { chip: "bg-yellow-500/20 text-yellow-700 dark:text-yellow-400" },
  delay:                 { chip: "bg-purple-500/15 text-purple-700 dark:text-purple-400" },
  copilot:               { chip: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-400" },
  end:                   { chip: "bg-muted text-foreground/60" },
  question_buttons:      { chip: "bg-primary-soft text-primary-soft-foreground" },
  wait_response:         { chip: "bg-orange-500/15 text-orange-700 dark:text-orange-400" },
  split_ab:              { chip: "bg-pink-500/15 text-pink-700 dark:text-pink-400" },
  webhook_call:          { chip: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-400" },
  goto:                  { chip: "bg-teal-500/15 text-teal-700 dark:text-teal-400" },
  wait_business_window:  { chip: "bg-amber-500/15 text-amber-700 dark:text-amber-400" },
  assign_responsible:    { chip: "bg-rose-500/15 text-rose-700 dark:text-rose-400" },
  code_json:             { chip: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
  code_javascript:       { chip: "bg-sky-500/15 text-sky-700 dark:text-sky-400" },
  code_https:            { chip: "bg-violet-500/15 text-violet-700 dark:text-violet-400" },
};

export const NODE_LABELS: Record<WorkflowNodeType, string> = {
  trigger: "Trigger",
  action: "Ação",
  condition: "Condição",
  delay: "Delay",
  copilot: "Copilot",
  end: "Fim",
  question_buttons: "Pergunta com botões",
  wait_response: "Esperar Resposta",
  split_ab: "Split A/B",
  webhook_call: "Webhook",
  goto: "Ir Para",
  wait_business_window: "Janela Comercial",
  assign_responsible: "Definir Responsável",
  code_json: "JSON",
  code_javascript: "JavaScript",
  code_https: "HTTPS",
};

export const ACTION_LABELS: Record<WorkflowActionType, string> = {
  // Comunicação
  send_whatsapp_message: "Enviar Mensagem",
  send_whatsapp: "Enviar WhatsApp (Texto)",
  send_whatsapp_audio: "Enviar WhatsApp (Áudio)",
  send_whatsapp_image: "Enviar WhatsApp (Imagem)",
  send_whatsapp_video: "Enviar WhatsApp (Vídeo)",
  send_whatsapp_sticker: "Enviar WhatsApp (Figurinha)",
  send_whatsapp_document: "Enviar WhatsApp (Documento)",
  send_whatsapp_template: "Enviar Template WhatsApp",
  send_whatsapp_menu: "WhatsApp Menu",
  send_whatsapp_pix_button: "Enviar Botão PIX (Uazapi)",
  send_meta_message: "Enviar Mensagem no Instagram",
  send_semi_automatic: "Envio Semi-Automático",
  send_to_number: "Enviar p/ número fixo",
  send_to_group: "Enviar p/ grupo",
  // Lead Management
  move_stage: "Mover para Etapa",
  add_tag: "Adicionar Tag",
  remove_tag: "Remover Tag",
  update_lead_field: "Atualizar Campo do Lead",
  update_custom_field: "Atualizar Campo Customizado",
  // Descontinuadas (ver DISCONTINUED_ACTION_TYPES): o rótulo fica para que o
  // nó já salvo continue legível no canvas e nas execuções.
  update_rating: "Atualizar Rating",
  calculate_score: "Calcular Lead Score (IA)",
  duplicate_to_pipe: "Adicionar a Outro Funil",
  remove_from_pipe: "Remover do Funil",
  mark_as_lost: "Marcar como Perdido",
  // Campanhas
  add_to_campaign: "Adicionar à Campanha",
  remove_from_campaign: "Remover da Campanha",
  move_campaign_stage: "Mover Etapa na Campanha",
  send_campaign_message: "Enviar Mensagem da Campanha",
  pause_campaign_sequence: "Pausar Sequência da Campanha",
  resume_campaign_sequence: "Retomar Sequência da Campanha",
  // Agenda
  create_calendar_event: "Criar Evento no Calendar",
  schedule_meeting: "Agendar Reunião",
  // Negócios
  create_deal: "Criar Negócio",
  win_deal: "Ganhar Negócio",
  lose_deal: "Perder Negócio",
  set_deal_value: "Definir Valor do Negócio",
  set_deal_owner: "Definir Dono do Negócio",
  // TinyERP
  create_tinyerp_order: "Criar Pedido TinyERP",
  create_tinyerp_upsell_order: "Criar Pedido Upsell TinyERP",
  // Equipe
  assign_responsible: "Atribuir Responsável",
  assign_sdr: "Atribuir Pré-Venda",
  assign_closer: "Atribuir Vendedor",
  notify_team_member: "Notificar Membro da Equipe",
  // Follow-up
  create_followup: "Criar Follow-up",
  // Checklists
  apply_checklist: "Aplicar Checklist",
  mark_checklist_item: "Marcar Item do Checklist",
  // IA
  generate_ai_message: "Gerar Mensagem com IA",
  summarize_conversation: "Resumir Conversa (IA)",
  evaluate_conversation: "Avaliar Conversa (IA)",
};

export const TRIGGER_LABELS: Record<WorkflowTriggerType, string> = {
  lead_created: "Lead Criado",
  stage_changed: "Mudança de Etapa",
  tag_added: "Tag Adicionada",
  score_reached: "Score Atingido", // descontinuado — ver DISCONTINUED_TRIGGER_TYPES
  cron: "Agendamento (Cron)",
  lead_replied: "Lead Respondeu",
  lead_no_reply: "Lead Não Respondeu",
  company_no_reply: "Cliente Aguardando Resposta",
  meeting_confirmed: "Reunião Confirmada",
  meeting_not_confirmed: "Reunião Não Confirmada",
  meeting_held: "Compareceu à Reunião",
  meeting_no_show: "Não Compareceu à Reunião",
  proposal_accepted: "Proposta Aceita",
  proposal_lost: "Proposta Perdida",
  followup_overdue: "Follow-up Vencido",
  webhook_received: "Webhook Recebido",
  lead_assigned: "Lead Atribuído",
  campaign_status_changed: "Status de Campanha Mudou",
  lead_added_to_campaign: "Lead Entrou na Campanha",
  lead_removed_from_campaign: "Lead Saiu da Campanha",
  campaign_lead_replied: "Lead Respondeu na Campanha",
  campaign_lead_no_reply: "Lead Não Respondeu na Campanha",
  campaign_completed: "Lead Concluiu a Campanha",
  field_changed: "Campo do Lead Alterado",
  qualification_changed: "Qualificação Alterada",
  scheduled_date: "Antes de uma data",
  deal_created: "Negócio Criado",
  deal_won: "Negócio Ganho",
  deal_lost: "Negócio Perdido",
};

export const CONDITION_OPERATOR_LABELS: Record<ConditionOperator, string> = {
  equals: "Igual a",
  not_equals: "Diferente de",
  contains: "Contém",
  not_contains: "Não contém",
  greater_than: "Maior que",
  less_than: "Menor que",
  greater_or_equal: "Maior ou igual a",
  less_or_equal: "Menor ou igual a",
  is_empty: "Está vazio",
  is_not_empty: "Não está vazio",
  has_tag: "Tem a tag",
  not_has_tag: "Não tem a tag",
  in_stage: "Está na etapa",
  not_in_stage: "Não está na etapa",
  starts_with: "Começa com",
  ends_with: "Termina com",
  in_list: "Está na lista",
  not_in_list: "Não está na lista",
  is_true: "É verdadeiro",
  is_false: "É falso",
  regex_match: "Regex (padrão)",
};

// =====================================================
// DESCONTINUADOS (CTO, 2026-10-02)
// =====================================================
//
// Score e rating do lead saíram do produto (rating/calor em 03/09, score em
// 01/10). Saem de TODA superfície de criação — catálogo de gatilhos, de ações,
// inseridor de variáveis — mas os identificadores continuam na união de tipos e
// nos mapas de rótulo: workflows já salvos em produção podem conter estes
// passos, e o editor, a lista e as execuções precisam continuar renderizando
// (com o selo "Descontinuado") e permitindo apagar. O executor nas edge
// functions é um passo separado — nada aqui muda o que roda.
//
// ⚠️ SAIR DO CATÁLOGO E ENTRAR AQUI É UM PAR — NUNCA UMA COISA SÓ.
// `ActionTypeSelector` e `TriggerPanel` montam o <Select> a partir de
// ACTION_CATEGORIES/TRIGGER_CATEGORIES e só recuperam um valor fora da lista
// pelo ramo `isDiscontinuedAction/Trigger`. Tirar do catálogo sem registrar
// aqui deixa o seletor EM BRANCO no nó já salvo — e, pior, o primeiro clique
// nele reescreve `config: {}`. Medido em produção: `meeting_confirmed` e
// `meeting_not_confirmed` saíram do catálogo em 2026 sem entrar nesta lista e
// ficaram nesse estado (sem vítima só porque nenhum workflow os usava).
//
// ─── Retirada de 2026-12-15, por prova em produção ─────────────────────────
// Varredura de `workflows`, `workflow_guided_versions`, `workflow_guided_drafts`,
// `workflow_templates`, `onboarding_automation_templates` e dos templates
// embutidos (`contracts/workflows/funnel-templates`) antes de mexer:
//
//   · Campanhas (6 ações + 6 gatilhos) — a rota `/campanhas` redireciona para
//     `/funis` desde que o kanban legado foi retirado. `campanha_leads` parou em
//     26/03/2026. Só 1 workflow ativo toca o assunto ("Piloto The Good Balloon",
//     53 execuções, 53 falhas, última em 26/03).
//   · `create_calendar_event` — manda SERVICE_ROLE_KEY para
//     `google-calendar-events`, que exige JWT de USUÁRIO: 4 tentativas, 4 falhas
//     com `JWT inválido ou ausente`. E o painel nunca teve campo de data, que a
//     função exige (`start_at`/`end_at`). Não é regressão: nunca funcionou.
//   · `send_semi_automatic` — grava `scheduled_pipe_messages.status =
//     'waiting_approval'` e NENHUM consumidor tira a mensagem desse estado: não
//     existe tela de aprovação. O único leitor da string no repositório é o
//     auto-teste `test-workflow-system/index.ts:981`, que AFIRMA que ela segue
//     parada — ou seja, confirma o beco em vez de desmenti-lo. Fila sem porta
//     de saída.
//   · `send_whatsapp_pix_button` — o editor só tem painel de PIX dentro do nó
//     unificado (`messageType: "pix"`), e a migração preguiçosa que levaria o nó
//     legado até lá é gateada pela flag `unified_message_node` (1 de 142 orgs).
//     Nas outras 141 a ação aparece no seletor e abre um painel SEM CAMPO ALGUM.
//
// NÃO entrou: `scheduled_date`. A auditoria o tinha classificado como morto —
// 0 execuções na história inteira — mas a causa era INFRAESTRUTURA, não código:
// `processScheduledDateTriggers` grava no ledger de dedup antes de criar a
// execução e faz `if (logErr) continue`, e a tabela `scheduled_date_dispatch_log`
// não existia em produção (a migration tinha ficado em `migrations/archive/`).
// O avaliador já rodava 1×/min (job `cron-dispatch-minute`) e o código já estava
// no bundle vivo da edge fn: faltava a tabela. Ela foi criada em 16/12/2026
// (`20280222000000`), então o gatilho FICA no catálogo — é um recurso que
// funciona, não um beco sem saída. Os 5 workflows ativos (Basic4u, TorqueCRM)
// passam a disparar de verdade.
//
// NÃO entrou: `send_whatsapp_menu`. Parece um beco sem saída (painel só de
// leitura, nó novo nasce "Sem texto"), mas é a ÚNICA rampa de entrada da
// "Pergunta com botões" — escolher a ação e converter é o caminho documentado em
// `convertLegacyMenuNode`, e um menu vazio converte para um botão "Opção 1".
// São 2.309 passos de botão em 30 dias (Rodrigo Gipp, Riofix, JR Tex). Tirar a
// ação do seletor tiraria do produto a capacidade de criar o nó.

export const DISCONTINUED_TRIGGER_TYPES: ReadonlySet<WorkflowTriggerType> = new Set<WorkflowTriggerType>([
  "score_reached",
  // Nunca dispararam: a função de banco foi escrita para
  // `pipe_confirmacao.is_confirmed` e `pipe_confirmacao` virou view compat.
  // Já estavam fora de TRIGGER_CATEGORIES; entram aqui para fechar o par.
  "meeting_confirmed",
  "meeting_not_confirmed",
  // Módulo de Campanhas retirado da UI.
  "lead_added_to_campaign",
  "lead_removed_from_campaign",
  "campaign_status_changed",
  "campaign_lead_replied",
  "campaign_lead_no_reply",
  "campaign_completed",
]);
export const DISCONTINUED_ACTION_TYPES: ReadonlySet<WorkflowActionType> = new Set<WorkflowActionType>([
  "update_rating",
  "calculate_score",
  // Impossível de configurar ou de entregar — ver o bloco acima.
  "send_whatsapp_pix_button",
  "send_semi_automatic",
  "create_calendar_event",
  // Módulo de Campanhas retirado da UI.
  "add_to_campaign",
  "remove_from_campaign",
  "move_campaign_stage",
  "send_campaign_message",
  "pause_campaign_sequence",
  "resume_campaign_sequence",
  // Substituídos por `assign_responsible` em bf170f6a2 (27/03/2026). ERAM
  // oferecidos: a categoria "Equipe" tinha `["assign_sdr", "assign_closer",
  // "notify_team_member"]` antes daquele commit, que trocou a linha inteira sem
  // registrar os dois aqui — o mesmo vão de `meeting_confirmed`, descoberto na
  // auditoria desta branch. 0 nós nos 5 armazéns de definição em produção, então
  // fechar o par agora é de risco nulo; o executor segue atendendo (ActionPanel
  // ainda desenha os campos de responsável para os dois ids).
  "assign_sdr",
  "assign_closer",
]);
/** Variáveis que o inseridor não oferece mais. Mensagens antigas que as usam seguem resolvendo no executor. */
export const DISCONTINUED_VARIABLE_KEYS: ReadonlySet<string> = new Set(["{{score}}", "{{rating}}", "{{ai_temperatura}}"]);
export const DISCONTINUED_STEP_HINT = "Este passo não é mais oferecido. Remova-o ou troque por Qualificação.";

/**
 * A frase muda com o motivo da retirada. Uma só não serve: "troque por
 * Qualificação" é verdade para score/rating e mentira para um nó de Campanha.
 * Chave ausente cai em DISCONTINUED_STEP_HINT.
 */
export const DISCONTINUED_STEP_HINTS: Readonly<Record<string, string>> = {
  send_whatsapp_pix_button:
    "O botão PIX só é configurável dentro de Enviar Mensagem, no tipo PIX. Apague este passo e use aquele.",
  send_semi_automatic:
    "Não existe tela de aprovação: a mensagem ficaria parada na fila para sempre. Apague este passo e use Enviar WhatsApp.",
  create_calendar_event:
    "Nunca funcionou: a automação não tem um usuário para autenticar no Google, e o passo não pede data. Apague-o e use Agendar Reunião.",
  assign_sdr: "Pré-Venda e Closer viraram um passo só. Apague este e use Atribuir Responsável.",
  assign_closer: "Pré-Venda e Closer viraram um passo só. Apague este e use Atribuir Responsável.",
  code_javascript:
    "O código nunca chegou a rodar: o executor pula este bloco e segue. Apague-o e use Requisição HTTPS, que roda em produção.",
};

/**
 * Tipos de BLOCO retirados do catálogo.
 *
 * Existe porque ação e gatilho têm cada um a sua lista, e bloco não tinha
 * nenhuma — `code_javascript` saiu da paleta (`ADD_NODE_GROUPS`) sem entrar em
 * lado nenhum de leitura, então um nó salvo não ganhava selo e
 * `countDiscontinuedSteps` não o contava. Era a assimetria com os outros 15.
 */
export const DISCONTINUED_NODE_TYPES: ReadonlySet<string> = new Set(["code_javascript"]);

export function isDiscontinuedNodeType(type: string | null | undefined): boolean {
  return !!type && DISCONTINUED_NODE_TYPES.has(type);
}

// ⚠️ Campanhas precisa de DUAS frases, não de uma. "Apague-o" é instrução válida
// para a AÇÃO, mas impossível para o GATILHO: `WorkflowCanvas` tem
// `onBeforeDelete` que filtra `n.type !== "trigger"` e devolve `false` quando só
// o gatilho foi marcado — o nó de gatilho não se apaga, por desenho. Mandar o
// cliente apagar o que não dá para apagar é pior do que não dar dica nenhuma.
const HINT_CAMPANHAS_ACAO =
  "O módulo de Campanhas foi retirado do produto. Este passo não tem efeito — apague-o.";
const HINT_CAMPANHAS_GATILHO =
  "O módulo de Campanhas foi retirado do produto. Esta automação nunca vai disparar — troque o gatilho ou desative a automação.";
for (const chave of [
  "add_to_campaign",
  "remove_from_campaign",
  "move_campaign_stage",
  "send_campaign_message",
  "pause_campaign_sequence",
  "resume_campaign_sequence",
]) {
  (DISCONTINUED_STEP_HINTS as Record<string, string>)[chave] = HINT_CAMPANHAS_ACAO;
}
for (const chave of [
  "lead_added_to_campaign",
  "lead_removed_from_campaign",
  "campaign_status_changed",
  "campaign_lead_replied",
  "campaign_lead_no_reply",
  "campaign_completed",
]) {
  (DISCONTINUED_STEP_HINTS as Record<string, string>)[chave] = HINT_CAMPANHAS_GATILHO;
}

const HINT_REUNIAO_LEGADA =
  "Este gatilho nunca disparou — a tabela que ele observava virou view. Use Compareceu à Reunião ou Não Compareceu à Reunião.";
(DISCONTINUED_STEP_HINTS as Record<string, string>).meeting_confirmed = HINT_REUNIAO_LEGADA;
(DISCONTINUED_STEP_HINTS as Record<string, string>).meeting_not_confirmed = HINT_REUNIAO_LEGADA;

/** A frase para um passo descontinuado, específica quando houver. */
export function discontinuedStepHint(type: string | null | undefined): string {
  return (type && DISCONTINUED_STEP_HINTS[type]) || DISCONTINUED_STEP_HINT;
}

export function isDiscontinuedTrigger(type: string | null | undefined): boolean {
  return !!type && DISCONTINUED_TRIGGER_TYPES.has(type as WorkflowTriggerType);
}

export function isDiscontinuedAction(type: string | null | undefined): boolean {
  return !!type && DISCONTINUED_ACTION_TYPES.has(type as WorkflowActionType);
}

// =====================================================
// ACTION CATEGORIES (para UI de seleção agrupada)
// =====================================================

export interface ActionCategory {
  label: string;
  actions: WorkflowActionType[];
}

export const ACTION_CATEGORIES: ActionCategory[] = [
  {
    label: "Comunicação",
    actions: [
      "send_whatsapp",
      "send_whatsapp_audio",
      "send_whatsapp_image",
      "send_whatsapp_video",
      "send_whatsapp_sticker",
      "send_whatsapp_document",
      "send_whatsapp_template",
      // `send_whatsapp_menu` FICA: é a rampa de entrada da "Pergunta com
      // botões" (escolher aqui → converter). Ver DISCONTINUED_ACTION_TYPES.
      "send_whatsapp_menu",
      "send_meta_message",
      "send_to_number",
      "send_to_group",
    ],
  },
  {
    label: "Lead",
    actions: [
      "move_stage",
      "add_tag",
      "remove_tag",
      "update_lead_field",
      "update_custom_field",
      "duplicate_to_pipe",
      "remove_from_pipe",
      "mark_as_lost",
      "apply_checklist",
      "mark_checklist_item",
    ],
  },
  // "Campanhas" saiu inteira (6 ações) — o módulo não existe mais na UI.
  // "Agenda" perdeu `create_calendar_event` e ficou só com `schedule_meeting`.
  // Os identificadores seguem na união e em ACTION_LABELS: ver
  // DISCONTINUED_ACTION_TYPES para o porquê de cada um.
  {
    label: "Agenda",
    actions: ["schedule_meeting"],
  },
  {
    label: "Negócios",
    actions: ["create_deal", "win_deal", "lose_deal", "set_deal_value", "set_deal_owner"],
  },
  {
    label: "TinyERP",
    actions: ["create_tinyerp_order", "create_tinyerp_upsell_order"],
  },
  {
    label: "Equipe",
    actions: ["assign_responsible", "notify_team_member"],
  },
  {
    label: "Follow-up",
    actions: ["create_followup"],
  },
  {
    label: "Inteligência Artificial",
    actions: ["generate_ai_message", "summarize_conversation", "evaluate_conversation"],
  },
];

/**
 * Feature flag (organizations.feature_flags) que libera o node unificado
 * "Enviar Mensagem" (ADR-0012). Rollout por org; fail-closed.
 */
export const UNIFIED_MESSAGE_NODE_FLAG = "unified_message_node";

/**
 * Os envios WhatsApp colapsados pelo node unificado quando a flag está ON.
 *
 * `send_whatsapp_pix_button` continua listado mesmo tendo saído do catálogo: é
 * ele que o nó unificado absorve como `messageType: "pix"`, e é por isso que a
 * org COM a flag nunca viu a ação legada — só as 141 SEM a flag viam, e viam um
 * painel vazio. Tirar daqui não mudaria nada no filtro e apagaria a explicação.
 */
const LEGACY_WHATSAPP_SEND_ACTIONS: WorkflowActionType[] = [
  "send_whatsapp",
  "send_whatsapp_audio",
  "send_whatsapp_image",
  "send_whatsapp_video",
  "send_whatsapp_sticker",
  "send_whatsapp_menu",
  "send_whatsapp_pix_button",
];

/**
 * Categorias do picker conforme a flag do node unificado.
 * - OFF (default / fail-closed): lista legada, exatamente como antes.
 * - ON: os envios de WhatsApp viram a única entrada `send_whatsapp_message`.
 * Os labels legados seguem em ACTION_LABELS para nós já salvos.
 */
export function getActionCategories(unifiedEnabled: boolean): ActionCategory[] {
  if (!unifiedEnabled) return ACTION_CATEGORIES;
  return ACTION_CATEGORIES.map((cat) =>
    cat.label !== "Comunicação"
      ? cat
      : {
          ...cat,
          actions: [
            "send_whatsapp_message",
            ...cat.actions.filter((a) => !LEGACY_WHATSAPP_SEND_ACTIONS.includes(a)),
          ],
        },
  );
}

// =====================================================
// TRIGGER CATEGORIES (para UI de seleção agrupada)
// =====================================================

export interface TriggerCategory {
  label: string;
  triggers: WorkflowTriggerType[];
}

// =====================================================
// WORKFLOW VARIABLES (for UI + documentation)
// =====================================================

export interface WorkflowVariable {
  key: string;
  label: string;
  category: string;
}

export const WORKFLOW_VARIABLES: WorkflowVariable[] = [
  // Lead
  { key: "{{nome}}",          label: "Nome do lead",                  category: "Lead" },
  { key: "{{primeiro_nome}}", label: "Primeiro nome do lead",         category: "Lead" },
  { key: "{{empresa}}",       label: "Empresa",                       category: "Lead" },
  { key: "{{email}}",         label: "Email",                         category: "Lead" },
  { key: "{{telefone}}",      label: "Telefone",                      category: "Lead" },
  { key: "{{faturamento}}",   label: "Faturamento",                   category: "Lead" },
  { key: "{{segmento}}",      label: "Segmento",                      category: "Lead" },
  { key: "{{origem}}",        label: "Origem do lead",                category: "Lead" },
  { key: "{{urgencia}}",      label: "Urgência",                      category: "Lead" },
  { key: "{{observacoes}}",   label: "Observações",                   category: "Lead" },
  // Funil
  { key: "{{estagio}}",       label: "Etapa atual no funil",          category: "Funil" },
  { key: "{{data_reuniao}}",  label: "Data da reunião",               category: "Funil" },
  { key: "{{dia_reuniao}}",   label: "Dia da reunião (hoje, amanhã, quinta)", category: "Funil" },
  { key: "{{hora_reuniao}}",  label: "Hora da reunião (15h, 15h30)",  category: "Funil" },
  { key: "{{valor_proposta}}",label: "Valor da proposta",             category: "Funil" },
  // Responsável
  { key: "{{responsavel}}",            label: "Nome do responsável",          category: "Responsável" },
  { key: "{{responsavel_telefone}}",   label: "Telefone do responsável",      category: "Responsável" },
  { key: "{{sdr}}",                    label: "SDR (legado)",                 category: "Responsável" },
  { key: "{{closer}}",                 label: "Vendedor (legado)",            category: "Responsável" },
  // Campanha
  // Negócio (trigger deal_created / nó Criar Negócio)
  { key: "{{negocio_id}}",       label: "ID do negócio",       category: "Negócio" },
  { key: "{{negocio_titulo}}",   label: "Título do negócio",   category: "Negócio" },
  { key: "{{negocio_valor}}",    label: "Valor do negócio",    category: "Negócio" },
  { key: "{{campanha_nome}}",    label: "Nome da campanha",    category: "Campanha" },
  { key: "{{campanha_estagio}}", label: "Etapa na campanha", category: "Campanha" },
  // I.A.
  { key: "{{ai_resumo}}",        label: "Resumo da conversa (I.A.)",       category: "I.A." },
  { key: "{{ai_sentimento}}",    label: "Sentimento (positive/neutral/negative)", category: "I.A." },
  { key: "{{ai_proxima_acao}}",  label: "Próxima ação sugerida (I.A.)",    category: "I.A." },
  // Personalizado + Tags: injetados dinamicamente em VariableInserter via
  // useLeadCustomFields() / useTags() (categorias "Campos Personalizados" e "Tags").
  // Sistema
  { key: "{{saudacao}}",          label: "Saudação (Bom dia/Boa tarde/Boa noite)", category: "Sistema" },
  { key: "{{data_hoje}}",         label: "Data de hoje",           category: "Sistema" },
  { key: "{{hora_atual}}",        label: "Hora atual",             category: "Sistema" },
  { key: "{{nome_empresa_crm}}", label: "Nome da sua empresa",    category: "Sistema" },
];

export const TRIGGER_CATEGORIES: TriggerCategory[] = [
  {
    label: "Lead",
    triggers: ["lead_created", "lead_assigned", "qualification_changed", "field_changed", "tag_added"],
  },
  {
    label: "Comunicação",
    triggers: ["lead_replied", "lead_no_reply", "company_no_reply"],
  },
  {
    label: "Funil",
    // `meeting_confirmed`/`meeting_not_confirmed` SAÍRAM daqui: nunca
    // dispararam (ver a nota na união de tipos) e ofereciam um nó que não faz
    // nada, ao lado de dois que fazem.
    // `scheduled_date` FICA. A auditoria de 15/12/2026 quase o retirou (0
    // execuções na história inteira), mas a causa era a tabela de dedup ausente
    // em produção, não o código — ela foi criada em 16/12 (`20280222000000`) e o
    // gatilho passou a disparar. Ver DISCONTINUED_TRIGGER_TYPES.
    triggers: ["stage_changed", "meeting_held", "meeting_no_show", "scheduled_date", "proposal_accepted", "proposal_lost"],
  },
  // "Campanhas" saiu inteira (6 gatilhos) junto com as 6 ações: a rota
  // `/campanhas` redireciona para `/funis`. Ver DISCONTINUED_TRIGGER_TYPES.
  {
    label: "Negócios",
    triggers: ["deal_created", "deal_won", "deal_lost"],
  },
  {
    label: "Automação",
    triggers: ["followup_overdue", "cron", "webhook_received"],
  },
];
