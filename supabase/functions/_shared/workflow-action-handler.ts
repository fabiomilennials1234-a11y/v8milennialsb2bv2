/**
 * Workflow Action Handler — implements all 30 workflow action types
 *
 * Each handler returns { success, message?, error?, data? }.
 * On success, logs to lead_history with source: 'automation'.
 * Uses existing shared modules (outbound-sender, audio-sender, etc.)
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { ActionInput } from "./action-handlers/types.ts";
import { getTimeBasedVariables } from "./time-variables.ts";
import { getPipeEntry } from "./pipeline-adapter.ts";
import { getStageDoNegocio, entryIdDoContexto, uniqueOpenWorkflowEntry } from "./negocio-subject.ts";
import { meetingTemplateVariables } from "./meeting-variables.ts";
import { personalizationName, personalizationFirstName, isPlaceholderLeadName, tidyEmptyVarGaps } from "./lead-name.ts";
import { moveStage as sharedMoveStage } from "./action-handlers/move-stage.ts";
import { moveCustomStageSafely } from "./action-handlers/move-stage-safe.ts";
import { addTag as sharedAddTag, removeTag as sharedRemoveTag } from "./action-handlers/tag-operations.ts";
import { updateLeadField as sharedUpdateLeadField, updateCustomField as sharedUpdateCustomField, updateRating as sharedUpdateRating } from "./action-handlers/lead-field-operations.ts";
import { duplicateToPipe as sharedDuplicateToPipe, removeFromPipe as sharedRemoveFromPipe, markAsLost as sharedMarkAsLost } from "./action-handlers/pipe-operations.ts";
import { sendWhatsApp as sharedSendWhatsApp } from "./action-handlers/send-whatsapp.ts";
import { sendWhatsAppAudio as sharedSendWhatsAppAudio, sendWhatsAppImage as sharedSendWhatsAppImage, sendWhatsAppSticker as sharedSendWhatsAppSticker, sendWhatsAppDocument as sharedSendWhatsAppDocument, sendWhatsAppVideo as sharedSendWhatsAppVideo } from "./action-handlers/send-whatsapp-media.ts";
import { sendWhatsAppTemplate as sharedSendWhatsAppTemplate, sendWhatsAppMenu as sharedSendWhatsAppMenu, sendWhatsAppPixButton as sharedSendWhatsAppPixButton } from "./action-handlers/send-whatsapp-rich.ts";
import { sendMetaMessage as sharedSendMetaMessage, sendSemiAutomatic as sharedSendSemiAutomatic } from "./action-handlers/send-meta.ts";
import { sendToNumber as sharedSendToNumber } from "./action-handlers/send-to-number.ts";
import { sendToGroup as sharedSendToGroup } from "./action-handlers/send-to-group.ts";
import { addToCampaign as sharedAddToCampaign, removeFromCampaign as sharedRemoveFromCampaign, moveCampaignStage as sharedMoveCampaignStage, pauseCampaignSequence as sharedPauseCampaignSequence, resumeCampaignSequence as sharedResumeCampaignSequence } from "./action-handlers/campaign-operations.ts";
import { createCalendarEvent as sharedCreateCalendarEvent } from "./action-handlers/calendar-operations.ts";
import {
  createDeal as sharedCreateDeal,
  winDeal as sharedWinDeal,
  loseDeal as sharedLoseDeal,
  setDealValue as sharedSetDealValue,
  setDealOwner as sharedSetDealOwner,
} from "./action-handlers/deal-operations.ts";
import { createTinyerpOrder as sharedCreateTinyerpOrder, createTinyerpUpsellOrder as sharedCreateTinyerpUpsellOrder } from "./action-handlers/tinyerp-operations.ts";
import { assignResponsible as sharedAssignResponsible, assignSdr as sharedAssignSdr, assignCloser as sharedAssignCloser, notifyTeamMember as sharedNotifyTeamMember } from "./action-handlers/team-operations.ts";
import { createFollowup as sharedCreateFollowup } from "./action-handlers/followup-operations.ts";
import { applyChecklist as sharedApplyChecklist } from "./action-handlers/checklist-operations.ts";
import { markChecklistItem as sharedMarkChecklistItem } from "./action-handlers/checklist-item-marker.ts";
import { sendCampaignMessage as sharedSendCampaignMessage } from "./action-handlers/send-campaign-message.ts";
import { generateAiMessage as sharedGenerateAiMessage, summarizeConversation as sharedSummarizeConversation, evaluateConversation as sharedEvaluateConversation, queueScheduleMeeting as sharedQueueScheduleMeeting } from "./action-handlers/ai-operations.ts";

/**
 * `type` e não `interface`, de propósito: só um alias de tipo ganha assinatura
 * de índice implícita, e é ela que torna `ActionResult` atribuível a
 * `Record<string, unknown>`. `sanitizeOutput`, no workflow-executor, recebe
 * exatamente essa união para gravar `output_data` do passo — com `interface` a
 * chamada era erro de tipo, embora enumerar as chaves de um `ActionResult` seja
 * a coisa mais banal do mundo em runtime. Os campos são os mesmos.
 */
export type ActionResult = {
  success: boolean;
  message?: string;
  error?: string;
  data?: Record<string, unknown>;
  retryable?: boolean;
  /** Governor deferred without sending. Resume this node at the supplied instant. */
  retryAt?: string;
};

interface ActionContext {
  supabase: SupabaseClient;
  organizationId: string;
  leadId: string;
  /** O Negócio que originou a execução — ver `ActionInput.entryId`. */
  entryId?: string | null;
  dealId?: string | null;
  nodeData: Record<string, unknown>;
  executionContext: Record<string, unknown>;
  /** Execução corrente — vira `metadata.workflow_execution_id` em create_deal
   *  (marca a origem do negócio e alimenta o guard de chain_depth do trigger deal_created).
   *  É a chave que `toActionInput` já lia como `_executionId` e que ninguém preenchia. */
  executionId?: string;
  nodeId?: string;
  retryAttempt?: number;
}

// ─── Variable substitution ──────────────────────────────────────────────────

/**
 * Substitui `{{variavel}}` pelo valor do lead / do contexto de execução.
 *
 * `opts.escape` existe para os nós de código: um lead chamado `Pneus "Bom Preço" Ltda`
 * quebra o `JSON.parse` do nó JSON, e um chamado `<script>alert(1)</script>` injeta no
 * HTML gerado. Sem o hook, os dois nós nasceriam com bug de dado real. Parâmetro
 * opcional de propósito — os call-sites de ação passam 4 argumentos e nada muda para eles.
 */
export async function resolveVariables(
  supabase: SupabaseClient,
  leadId: string,
  template: string,
  executionContext?: Record<string, unknown>,
  opts?: { escape?: (raw: string) => string },
): Promise<string> {
  if (!template || !template.includes("{{")) return template;

  const esc = opts?.escape ?? ((v: string) => v);

  /**
   * Substitui usando replacement de FUNÇÃO — nunca de string.
   *
   * `replaceAll(alvo, "texto")` roda GetSubstitution e interpreta `$$`, `$&`, "$`" e `$'`
   * DENTRO do valor. Como o valor aqui é dado do lead, isso atravessa o `esc`: `jsonEscape`
   * neutraliza `"` e `\`, mas não `$`. Medido: `notes` = `cliente disse: 'paguei US$' ontem`
   * quebrava o JSON estruturalmente (`$'` = "tudo depois do match") e derrubava a execução
   * inteira no `JSON.parse` do nó de código; `promo $$$` perdia um caractere em silêncio; e
   * `total $&` reinjetava o `{{placeholder}}` cru no payload enviado ao cliente.
   *
   * A forma de função devolve o texto literal. Vale também para os call-sites SEM escape
   * (mensagem de WhatsApp), onde a mesma corrupção já existia antes desta branch.
   */
  const sub = (haystack: string, needle: string, value: string): string =>
    haystack.replaceAll(needle, () => esc(value));

  // First pass: resolve execution context variables (e.g., {{ai_message}} from previous nodes)
  if (executionContext) {
    for (const [key, val] of Object.entries(executionContext)) {
      if (val !== null && val !== undefined && typeof val !== "object") {
        template = sub(template, `{{${key}}}`, String(val));
      }
    }
    // If all variables resolved, return early
    if (!template.includes("{{")) return template;
  }

  const { data: lead } = await supabase
    .from("leads")
    // Uma única string literal, não concatenação: `"a, " + "b"` tem tipo `string`
    // em TypeScript (o compilador não junta literais com `+`), e o parser de
    // tipos do postgrest-js só sabe ler um literal. Com `string` ele devolve
    // `ParserError`, a linha vira `GenericStringError` e TODO acesso a coluna
    // aqui embaixo virava um TS2339. O texto enviado ao servidor é idêntico.
    // SCRUM-202: `pipe_whatsapp` saiu desta lista. Ela era LIDA e nunca USADA —
    // `{{estagio}}` logo abaixo vem de `waEntry.stage_key`, não da coluna. Isto
    // é a SEGUNDA cópia do mesmo `resolveVariables`; a primeira
    // (`action-handlers/whatsapp-helpers.ts:287`) perdeu a coluna quando o
    // espelho deixou de ser fonte da etapa, e esta ficou para trás.
    //
    // Sobra de select não é inócua aqui: no DROP COLUMN da fatia 3 o PostgREST
    // devolve `column leads.pipe_whatsapp does not exist` e a query inteira
    // falha — ou seja, TODA resolução de variável de ação de workflow para de
    // funcionar por causa de uma coluna que ninguém lia. É a classe de sítio que
    // o SCRUM-202 existe para varrer, e o inventário de 8 não a continha.
    .select("name, company, email, phone, qualification_score, rating, sdr_id, closer_id, responsible_id, organization_id, faturamento, segment, urgency, notes, origin")
    .eq("id", leadId)
    .maybeSingle();

  if (!lead) return template;

  // ADR-0023 §10: `{estagio}` é a etapa do NEGÓCIO. Ver a nota longa em
  // `action-handlers/whatsapp-helpers.ts` — a coluna espelho congela no MOVE.
  //
  // E, desde a fatia 3 do sujeito da automação, é a etapa do negócio QUE
  // DISPAROU — lido do `context`, que é onde o gatilho de banco o deposita. O
  // funil `whatsapp` era CHUMBADO aqui: uma mensagem disparada por um workflow
  // de Orçamentos imprimia a etapa do card de Oportunidades, ou vazio quando
  // ele já não existia.
  const estagioDoNegocio = await getStageDoNegocio(
    supabase, leadId, lead.organization_id as string, entryIdDoContexto(executionContext),
  );

  let result = template;

  // Standard variables
  const vars: Record<string, string> = {
    nome:       personalizationName(lead.name),
    primeiro_nome: personalizationFirstName(lead.name),
    empresa:    lead.company || "",
    email:      lead.email || "",
    telefone:   lead.phone || "",
    estagio:    estagioDoNegocio,
    score:      String(lead.qualification_score ?? ""),
    rating:     String(lead.rating ?? ""),
    faturamento: String(lead.faturamento ?? ""),
    segmento:   lead.segment || "",
    urgencia:   lead.urgency || "",
    observacoes: lead.notes || "",
    origem:     lead.origin || "",
  };

  // Sistema: saudacao, data_hoje, hora_atual — resolved at send time with correct timezone
  if (template.includes("{{saudacao}}") || template.includes("{{data_hoje}}") || template.includes("{{hora_atual}}")) {
    const timeVars = getTimeBasedVariables();
    vars.saudacao = timeVars.saudacao;
    vars.data_hoje = timeVars.data;
    vars.hora_atual = timeVars.hora;
  }

  // SDR name (legado)
  if (template.includes("{{sdr}}") && lead.sdr_id) {
    const { data: member } = await supabase
      .from("team_members")
      .select("name")
      .eq("id", lead.sdr_id)
      .maybeSingle();
    vars.sdr = member?.name || "";
  }
  // Closer name (legado)
  if (template.includes("{{closer}}") && lead.closer_id) {
    const { data: member } = await supabase
      .from("team_members")
      .select("name")
      .eq("id", lead.closer_id)
      .maybeSingle();
    vars.closer = member?.name || "";
  }
  // Responsável (unified) — name and phone
  if (
    (template.includes("{{responsavel}}") ||
      template.includes("{{responsavel_telefone}}")) &&
    lead.responsible_id
  ) {
    const { data: member } = await supabase
      .from("team_members")
      .select("name, phone")
      .eq("id", lead.responsible_id)
      .maybeSingle();
    vars.responsavel = (member as { name?: string; phone?: string })?.name || "";
    vars.responsavel_telefone = (member as { name?: string; phone?: string })?.phone || "";
  }

  // Nome da empresa do CRM (organizations.name)
  if (template.includes("{{nome_empresa_crm}}") && lead.organization_id) {
    const { data: org } = await supabase
      .from("organizations")
      .select("name")
      .eq("id", lead.organization_id)
      .maybeSingle();
    vars.nome_empresa_crm = org?.name || "";
  }

  // Reunião: `{{dia_reuniao}}` e `{{hora_reuniao}}` vêm da agenda canônica
  // (`meetings`), preferindo a reunião do negócio que disparou. Ver
  // `meeting-variables.ts`.
  const reuniao = await meetingTemplateVariables(supabase, template, {
    leadId,
    organizationId: lead.organization_id as string,
    entryId: entryIdDoContexto(executionContext),
  });
  if (reuniao.dia_reuniao !== undefined) vars.dia_reuniao = reuniao.dia_reuniao;
  if (reuniao.hora_reuniao !== undefined) vars.hora_reuniao = reuniao.hora_reuniao;

  // `{{data_reuniao}}`: o caminho legado (funil `confirmacao`) continua tendo
  // precedência para não mudar mensagem já em produção; fora dele, a agenda.
  if (template.includes("{{data_reuniao}}")) {
    const confEntry = await getPipeEntry(supabase, leadId, lead.organization_id, "confirmacao");
    const rawDate = (confEntry?.metadata as Record<string, unknown>)?.meeting_date as string | undefined;
    vars.data_reuniao = rawDate
      ? new Date(rawDate).toLocaleDateString("pt-BR")
      : (reuniao.data_reuniao ?? "");
  }

  // Valor da proposta (pipeline_entries propostas → metadata.sale_value)
  if (template.includes("{{valor_proposta}}")) {
    const propEntry = await getPipeEntry(supabase, leadId, lead.organization_id, "propostas");
    const saleValue = (propEntry?.metadata as Record<string, unknown>)?.sale_value as number | undefined;
    vars.valor_proposta = saleValue != null
      ? new Intl.NumberFormat("pt-BR", {
          style: "currency",
          currency: "BRL",
        }).format(saleValue)
      : "";
  }

  for (const [key, val] of Object.entries(vars)) {
    result = sub(result, `{{${key}}}`, val);
  }

  // Campaign variables: {{campanha_nome}}, {{campanha_estagio}}
  if (template.includes("{{campanha_nome}}") || template.includes("{{campanha_estagio}}")) {
    const { data: campLead } = await supabase
      .from("campanha_leads")
      .select("campanha_id, stage_id, campanhas(name), campanha_stages(name)")
      .eq("lead_id", leadId)
      .limit(1)
      .maybeSingle();
    if (campLead) {
      vars.campanha_nome = (campLead as any).campanhas?.name || "";
      vars.campanha_estagio = (campLead as any).campanha_stages?.name || "";
    }
  }

  // AI variables: {{ai_resumo}}, {{ai_sentimento}}, {{ai_temperatura}}, {{ai_proxima_acao}}
  if (template.includes("{{ai_")) {
    const { data: aiSummary } = await supabase
      .from("conversation_summaries")
      .select("summary, sentiment, lead_temperature, next_action")
      .eq("lead_id", leadId)
      .maybeSingle();
    if (aiSummary) {
      vars.ai_resumo = (aiSummary as any).summary || "";
      vars.ai_sentimento = (aiSummary as any).sentiment || "";
      vars.ai_temperatura = (aiSummary as any).lead_temperature || "";
      vars.ai_proxima_acao = (aiSummary as any).next_action || "";
    }
  }

  // Second pass for late-bound vars (campaign + AI)
  for (const [key, val] of Object.entries(vars)) {
    result = sub(result, `{{${key}}}`, val);
  }

  // Custom fields: {{custom.campo}}
  const customMatches = result.match(/\{\{custom\.([^}]+)\}\}/g);
  if (customMatches) {
    const orgId = lead.organization_id;
    for (const match of customMatches) {
      const fieldName = match.replace("{{custom.", "").replace("}}", "");
      let val = "";
      if (orgId) {
        const { data: field } = await supabase
          .from("lead_custom_fields")
          .select("id")
          .eq("organization_id", orgId)
          .eq("field_name", fieldName)
          .maybeSingle();
        if (field) {
          const { data: fv } = await supabase
            .from("lead_custom_field_values")
            .select("value")
            .eq("lead_id", leadId)
            .eq("field_id", field.id)
            .maybeSingle();
          val = fv?.value || "";
        }
      }
      result = sub(result, match, val);
    }
  }

  // Tags: {{tag.<nome>}} → ecoa o nome quando o lead carrega a tag, senão "".
  //
  // Este bloco existia SÓ no gêmeo `action-handlers/whatsapp-helpers.ts`. Enquanto esta
  // função era alcançada apenas por notifyMessage/followupTitle/eventTitle/aiPrompt —
  // nenhum deles com seletor de variável na tela —, a divergência era invisível. Os
  // painéis dos nós de código são a primeira UI do repo a oferecer os chips de tag sobre
  // um campo resolvido por AQUI: sem este bloco, o operador clicava em `Ouro` e a API do
  // cliente recebia o literal `{{tag.Ouro}}`, com o passo gravado `success` e HTTP 200.
  const tagMatches = result.match(/\{\{tag\.([^}]+)\}\}/g);
  if (tagMatches) {
    const { data: leadTags } = await supabase
      .from("lead_tags")
      .select("tags(name)")
      .eq("lead_id", leadId);
    // Sem o `Database` gerado, o parser do postgrest-js chuta ARRAY para o embed
    // `tags(name)`. A relação é muitos-para-um (`lead_tags.tag_id → tags.id`) e o
    // PostgREST devolve OBJETO — asserção, e não `.returns<>()`, que é método de RUNTIME
    // do builder e quebraria os dublês de teste. Idem ao gêmeo.
    const tagRows = (leadTags ?? []) as unknown as Array<{ tags: { name: string | null } | null }>;
    const tagNames = new Set(
      tagRows
        .map((lt) => lt.tags?.name)
        .filter((n): n is string => Boolean(n)),
    );
    for (const match of tagMatches) {
      const tagName = match.replace("{{tag.", "").replace("}}", "");
      result = sub(result, match, tagNames.has(tagName) ? tagName : "");
    }
  }

  // A suppressed placeholder name (see personalizationName) leaves a punctuation
  // gap like "Boa tarde , tudo bem?" — clean it only when we actually blanked one.
  //
  // Nunca em nó de código: `tidyEmptyVarGaps` é limpeza de COPY de mensagem (come o espaço
  // antes da vírgula, colapsa espaço duplo), e os nós de código passam por aqui o documento
  // JSON inteiro — a limpeza reescreveria o texto DENTRO das strings, mudando o que chega
  // na API do cliente sem erro nenhum. `opts.escape` é o sinal de "isto é código, não copy".
  if (!opts?.escape && isPlaceholderLeadName(lead.name)) result = tidyEmptyVarGaps(result);

  return result;
}

// getWhatsAppInstance, getLeadPhone, enforceWhatsAppRateLimit — REMOVED: now in action-handlers/whatsapp-helpers.ts

// ─── Lead history logger ────────────────────────────────────────────────────

async function logToHistory(
  supabase: SupabaseClient,
  leadId: string,
  organizationId: string,
  action: string,
  description: string,
  metadata?: Record<string, unknown>,
): Promise<void> {
  try {
    await supabase.from("lead_history").insert({
      lead_id: leadId,
      organization_id: organizationId,
      action,
      description: `Workflow: ${description}`,
      source: "automation",
      metadata: metadata || null,
      created_by: null,
    });
  } catch (err) {
    console.warn("[workflow-action] Failed to log history:", err);
  }
}

// ─── Context → ActionInput adapter ─────────────────────────────────────────

// Retorno anotado como `ActionInput` — que é o contrato que o adapter existe
// para produzir e o que TODOS os handlers recebem. Sem a anotação, o spread de
// `ctx.nodeData` (um `Record<string, unknown>`) num literal de objeto perde a
// assinatura de índice, e `params` era inferido como
// `{ _executionId: string | undefined }`: escrever `params.aiPrompt` ou
// `params.semiAutoMessage` logo abaixo virava TS2339, sendo que em runtime a
// chave sempre coube. Só a anotação faltava.
/**
 * A ÚNICA porta de `ActionContext` para `ActionInput`.
 *
 * Os 25 call-sites abaixo montavam o objeto à mão (`supabase, organizationId,
 * leadId, conversationId: null`) e por isso ficaram para trás quando o contrato
 * ganhou o sujeito do Negócio: cada literal era um lugar a mais para esquecer
 * de repassar `entryId`. Agora todos espalham daqui e sobrescrevem só `params`.
 */
function toActionInput(ctx: ActionContext): ActionInput {
  return {
    supabase: ctx.supabase,
    organizationId: ctx.organizationId,
    leadId: ctx.leadId,
    entryId: ctx.entryId ?? (ctx.executionContext._closing_subject_inferred === true ? entryIdDoContexto(ctx.executionContext) : null),
    dealId: ctx.dealId ?? (ctx.executionContext._closing_subject_inferred === true && typeof ctx.executionContext.deal_id === "string" ? ctx.executionContext.deal_id : null),
    conversationId: null as string | null,
    params: {
      ...ctx.nodeData,
      _executionId: ctx.executionId,
      _nodeId: ctx.nodeId,
      _retryAttempt: ctx.retryAttempt,
    },
    executionContext: ctx.executionContext,
  };
}

// ─── Main Router ────────────────────────────────────────────────────────────

export async function executeWorkflowAction(ctx: ActionContext): Promise<ActionResult> {
  const actionType = ctx.nodeData.actionType as string;

  let result: ActionResult;

  switch (actionType) {
    // ── Communication (delegated to action-handlers/) ──
    case "send_whatsapp":
      result = await sharedSendWhatsApp(toActionInput(ctx));
      break;
    case "send_whatsapp_audio":
      result = await sharedSendWhatsAppAudio(toActionInput(ctx));
      break;
    case "send_whatsapp_image":
      result = await sharedSendWhatsAppImage(toActionInput(ctx));
      break;
    case "send_whatsapp_video":
      result = await sharedSendWhatsAppVideo(toActionInput(ctx));
      break;
    case "send_whatsapp_sticker":
      result = await sharedSendWhatsAppSticker(toActionInput(ctx));
      break;
    case "send_whatsapp_document":
      result = await sharedSendWhatsAppDocument(toActionInput(ctx));
      break;
    case "send_whatsapp_template":
      result = await sharedSendWhatsAppTemplate(toActionInput(ctx));
      break;
    case "send_meta_message":
      result = await sharedSendMetaMessage(toActionInput(ctx));
      break;
    case "send_semi_automatic":
      result = await sharedSendSemiAutomatic(toActionInput(ctx));
      break;
    case "send_to_number":
      result = await sharedSendToNumber(toActionInput(ctx));
      break;
    case "send_to_group":
      result = await sharedSendToGroup(toActionInput(ctx));
      break;

    // ── Unified "Enviar Mensagem" node — dispatch by messageType (ADR-0012) ──
    case "send_whatsapp_message": {
      // Semi-automatic: route the whole message through SDR approval before send
      // instead of auto-sending (ADR-0012).
      if (ctx.nodeData.semiAutomatic) {
        const semiInput = toActionInput(ctx);
        semiInput.params.semiAutoMessage =
          (ctx.nodeData.semiAutoMessage as string) ||
          (ctx.nodeData.messageTemplate as string) ||
          (ctx.nodeData.imageCaption as string) ||
          (ctx.nodeData.videoCaption as string) ||
          "";
        result = await sharedSendSemiAutomatic(semiInput);
        break;
      }
      const messageType = (ctx.nodeData.messageType as string) || "texto";
      switch (messageType) {
        case "texto": {
          // "Gerar com IA" mode: generate into a variable first, then send the
          // resolved text in the same node (ADR-0012). Mirrors generate_ai_message.
          if ((ctx.nodeData.templateMode as string) === "ai") {
            const aiInput = toActionInput(ctx);
            const aiPromptRaw = (ctx.nodeData.aiPrompt as string) || "";
            if (aiPromptRaw && ctx.leadId) {
              aiInput.params.aiPrompt = await resolveVariables(ctx.supabase, ctx.leadId, aiPromptRaw, ctx.executionContext);
            }
            const aiResult = await sharedGenerateAiMessage(aiInput);
            if (!aiResult.success) { result = aiResult; break; }
            const outputVar = (ctx.nodeData.aiOutputVariable as string) || "ai_message";
            if (aiResult.data && aiResult.data[outputVar] != null) {
              ctx.executionContext[outputVar] = aiResult.data[outputVar];
            }
          }
          result = await sharedSendWhatsApp(toActionInput(ctx));
          break;
        }
        case "imagem":
          result = await sharedSendWhatsAppImage(toActionInput(ctx));
          break;
        case "video":
          result = await sharedSendWhatsAppVideo(toActionInput(ctx));
          break;
        case "audio":
          result = await sharedSendWhatsAppAudio(toActionInput(ctx));
          break;
        case "sticker":
          result = await sharedSendWhatsAppSticker(toActionInput(ctx));
          break;
        case "menu":
          result = await sharedSendWhatsAppMenu(toActionInput(ctx));
          break;
        case "pix":
          result = await sharedSendWhatsAppPixButton(toActionInput(ctx));
          break;
        default:
          return { success: false, error: `Unknown message type: ${messageType}`, retryable: false };
      }
      break;
    }

    // ── Uazapi-only interactive messages (delegated to action-handlers/) ──
    case "send_whatsapp_menu":
      result = await sharedSendWhatsAppMenu(toActionInput(ctx));
      break;
    case "send_whatsapp_pix_button":
      result = await sharedSendWhatsAppPixButton(toActionInput(ctx));
      break;

    // ── Lead Management ──
    case "move_stage": {
      if (ctx.nodeData.awaitDeliveryConfirmation === true) {
        if (!ctx.executionId) return { success: false, error: "Execução ausente ao verificar entrega", retryable: false };
        const { guardWorkflowDelivery } = await import("./workflow-delivery-guard.ts");
        const delivery = await guardWorkflowDelivery(ctx.supabase, ctx.organizationId, ctx.executionId);
        if (delivery) return delivery;
      }
      // UUID canônico; slug/uuid em pipeType sobrevive só para nós antigos.
      const pipeRef = (ctx.nodeData.pipelineId as string)
        || (ctx.nodeData.pipeType as string);
      if (!pipeRef) { result = { success: false, error: "No target funnel configured" }; break; }
      const targetStage = ctx.nodeData.targetStage as string;
      if (!targetStage) { result = { success: false, error: "No target stage configured" }; break; }
      const safe = ctx.nodeData.safeCustomMove === true;
      result = await (safe ? moveCustomStageSafely : sharedMoveStage)({
        ...toActionInput(ctx),
        params: {
          target_stage: targetStage,
          target_pipe: pipeRef,
          ...(safe ? { expected_stage_ids: ctx.nodeData.expectedStageIds } : {}),
        },
      });
      if (result.success && result.data) {
        result.data = { ...(safe ? result.data : {}), pipeType: pipeRef, targetStage: result.data.target_stage };
      }
      break;
    }
    case "add_tag":
      result = await sharedAddTag({
        ...toActionInput(ctx),
        params: { tagId: ctx.nodeData.tagId, tagName: ctx.nodeData.tagName },
      });
      break;
    case "remove_tag":
      result = await sharedRemoveTag({
        ...toActionInput(ctx),
        params: { tagId: ctx.nodeData.tagId, tagName: ctx.nodeData.tagName },
      });
      break;
    case "update_lead_field": {
      const ulfFieldValue = ctx.nodeData.fieldValue as string || "";
      const ulfResolved = await resolveVariables(ctx.supabase, ctx.leadId, ulfFieldValue);
      result = await sharedUpdateLeadField({
        ...toActionInput(ctx),
        params: { fieldName: ctx.nodeData.fieldName, fieldValue: ulfResolved },
      });
      break;
    }
    case "update_custom_field": {
      const ucfFieldValue = ctx.nodeData.customFieldValue as string || "";
      const ucfResolved = await resolveVariables(ctx.supabase, ctx.leadId, ucfFieldValue);
      result = await sharedUpdateCustomField({
        ...toActionInput(ctx),
        params: { customFieldName: ctx.nodeData.customFieldName, customFieldValue: ucfResolved },
      });
      break;
    }
    case "update_rating":
      result = await sharedUpdateRating({
        ...toActionInput(ctx),
        params: { ratingValue: ctx.nodeData.ratingValue },
      });
      break;
    case "calculate_score":
      result = await handleCalculateScore(ctx);
      break;
    case "duplicate_to_pipe":
      result = await sharedDuplicateToPipe({
        ...toActionInput(ctx),
        params: {
          pipelineId: ctx.nodeData.pipelineId,
          targetStage: ctx.nodeData.targetStage,
          targetPipeType: ctx.nodeData.targetPipeType,
          targetPipeStage: ctx.nodeData.targetPipeStage,
        },
      });
      break;
    case "remove_from_pipe":
      result = await sharedRemoveFromPipe({
        ...toActionInput(ctx),
        params: { pipelineId: ctx.nodeData.pipelineId, pipeType: ctx.nodeData.pipeType },
      });
      break;
    case "mark_as_lost":
      result = await sharedMarkAsLost({
        ...toActionInput(ctx),
        params: {
          pipelineId: ctx.nodeData.pipelineId,
          pipeType: ctx.nodeData.pipeType,
          lostReason: ctx.nodeData.lostReason,
        },
      });
      break;

    // ── Campaigns ──
    case "add_to_campaign":
      result = await sharedAddToCampaign({
        ...toActionInput(ctx),
        params: { campaignId: ctx.nodeData.campaignId, campaignName: ctx.nodeData.campaignName },
      });
      break;
    case "remove_from_campaign":
      result = await sharedRemoveFromCampaign({
        ...toActionInput(ctx),
        params: { campaignId: ctx.nodeData.campaignId },
      });
      break;
    case "move_campaign_stage":
      result = await sharedMoveCampaignStage({
        ...toActionInput(ctx),
        params: { campaignId: ctx.nodeData.campaignId, campaignStageName: ctx.nodeData.campaignStageName, campaignStageId: ctx.nodeData.campaignStageId },
      });
      break;
    case "send_campaign_message":
      result = await sharedSendCampaignMessage(toActionInput(ctx));
      break;
    case "pause_campaign_sequence":
      result = await sharedPauseCampaignSequence({
        ...toActionInput(ctx),
        params: { campaignId: ctx.nodeData.campaignId },
      });
      break;
    case "resume_campaign_sequence":
      result = await sharedResumeCampaignSequence({
        ...toActionInput(ctx),
        params: { campaignId: ctx.nodeData.campaignId },
      });
      break;

    // ── Calendar ──
    case "create_calendar_event": {
      const evtTitle = await resolveVariables(ctx.supabase, ctx.leadId, ctx.nodeData.eventTitle as string || "Evento");
      const evtDesc = await resolveVariables(ctx.supabase, ctx.leadId, ctx.nodeData.eventDescription as string || "");
      result = await sharedCreateCalendarEvent({
        ...toActionInput(ctx),
        params: { eventTitle: evtTitle, eventDescription: evtDesc, eventDurationMinutes: ctx.nodeData.eventDurationMinutes },
      });
      break;
    }
    case "schedule_meeting":
      result = await sharedQueueScheduleMeeting(toActionInput(ctx));
      break;

    // ── Negócios ──
    case "win_deal":
    case "lose_deal": {
      const input = toActionInput(ctx);
      if (!input.entryId && !input.dealId) {
        let subject;
        try {
          subject = await uniqueOpenWorkflowEntry(ctx.supabase, ctx.organizationId, ctx.leadId);
        } catch (error) {
          result = { success: false, error: `Falha ao resolver negócio: ${(error as Error).message}`, retryable: true };
          break;
        }
        if (!subject) {
          result = { success: false, error: "Não há um único negócio aberto para encerrar; informe o negócio no gatilho", retryable: false };
          break;
        }
        // Vincular ANTES do desfecho: depois da perda o card deixa de ser um
        // candidato aberto. Um retry ou o próximo move_stage precisa do mesmo id.
        if (!ctx.executionId) {
          result = { success: false, error: "Execução obrigatória para vincular o negócio", retryable: false };
          break;
        }
        const nextContext = { ...ctx.executionContext, pipeline_entry_id: subject.id,
          deal_id: subject.deal_id, _closing_subject_inferred: true };
        const { data: bound, error: bindError } = await ctx.supabase.from("workflow_executions")
          .update({ pipeline_entry_id: subject.id, deal_id: subject.deal_id, context: nextContext })
          .eq("id", ctx.executionId).eq("organization_id", ctx.organizationId).eq("lead_id", ctx.leadId)
          .is("pipeline_entry_id", null).is("deal_id", null).select("id").maybeSingle();
        if (bindError || !bound) {
          result = { success: false, error: `Falha ao vincular negócio à execução: ${bindError?.message ?? "contexto alterado"}`, retryable: true };
          break;
        }
        Object.assign(ctx.executionContext, nextContext);
        input.entryId = subject.id;
        input.dealId = subject.deal_id;
      }
      result = actionType === "win_deal" ? await sharedWinDeal(input) : await sharedLoseDeal(input);
      break;
    }
    case "set_deal_value":
      result = await sharedSetDealValue(toActionInput(ctx));
      break;
    case "set_deal_owner":
      result = await sharedSetDealOwner(toActionInput(ctx));
      break;
    case "create_deal": {
      const dealTitle = await resolveVariables(
        ctx.supabase,
        ctx.leadId,
        (ctx.nodeData.dealTitleTemplate as string) || "Negócio — {{nome}}",
        ctx.executionContext,
      );
      const dealNotes = ctx.nodeData.dealNotes
        ? await resolveVariables(ctx.supabase, ctx.leadId, ctx.nodeData.dealNotes as string, ctx.executionContext)
        : null;

      result = await sharedCreateDeal({
        ...toActionInput(ctx),
        params: {
          ...ctx.nodeData,
          dealTitleTemplate: dealTitle,
          dealNotes,
          _executionId: ctx.executionId,
        },
        executionContext: ctx.executionContext,
      });

      // Expõe o negócio para os nós seguintes ({{negocio_id}}, {{negocio_titulo}}, {{negocio_valor}})
      if (result.success && result.data) {
        for (const key of ["deal_id", "negocio_id", "negocio_titulo", "negocio_valor"]) {
          if (result.data[key] != null) ctx.executionContext[key] = result.data[key];
        }
      }
      break;
    }

    // ── TinyERP ──
    case "create_tinyerp_order":
      result = await sharedCreateTinyerpOrder({
        ...toActionInput(ctx),
        params: { tinyProductId: ctx.nodeData.tinyProductId },
      });
      break;
    case "create_tinyerp_upsell_order":
      result = await sharedCreateTinyerpUpsellOrder({
        ...toActionInput(ctx),
        params: { tinyProductId: ctx.nodeData.tinyProductId },
      });
      break;

    // ── Team ──
    case "assign_responsible":
      result = await sharedAssignResponsible({
        ...toActionInput(ctx),
        params: { assigneeId: ctx.nodeData.assigneeId, assignMode: ctx.nodeData.assignMode },
      });
      break;
    case "assign_sdr":
      result = await sharedAssignSdr({
        ...toActionInput(ctx),
        params: { assigneeId: ctx.nodeData.assigneeId, assignMode: ctx.nodeData.assignMode, campaignId: ctx.nodeData.campaignId, pipeType: ctx.nodeData.pipeType },
      });
      break;
    case "assign_closer":
      result = await sharedAssignCloser({
        ...toActionInput(ctx),
        params: { assigneeId: ctx.nodeData.assigneeId, assignMode: ctx.nodeData.assignMode, campaignId: ctx.nodeData.campaignId, pipeType: ctx.nodeData.pipeType },
      });
      break;
    case "notify_team_member": {
      const notifyMsg = await resolveVariables(ctx.supabase, ctx.leadId, ctx.nodeData.notifyMessage as string || "");
      result = await sharedNotifyTeamMember({
        ...toActionInput(ctx),
        params: {
          notifyMemberId: ctx.nodeData.notifyMemberId,
          notifyMessage: notifyMsg,
          notifyChannel: ctx.nodeData.notifyChannel,
          whatsappInstanceId: ctx.nodeData.whatsappInstanceId,
        },
      });
      break;
    }

    // ── Follow-up ──
    case "create_followup": {
      const fuTitle = await resolveVariables(ctx.supabase, ctx.leadId, ctx.nodeData.followupTitle as string || "Follow-up");
      const fuDesc = await resolveVariables(ctx.supabase, ctx.leadId, ctx.nodeData.followupDescription as string || "");
      result = await sharedCreateFollowup({
        ...toActionInput(ctx),
        params: { followupTitle: fuTitle, followupDescription: fuDesc, followupPriority: ctx.nodeData.followupPriority },
      });
      break;
    }

    // ── Checklists ──
    case "apply_checklist":
      result = await sharedApplyChecklist({
        ...toActionInput(ctx),
        params: { checklistTemplateId: ctx.nodeData.checklistTemplateId },
      });
      break;

    case "mark_checklist_item":
      result = await sharedMarkChecklistItem({
        ...toActionInput(ctx),
        params: {
          templateItemId: ctx.nodeData.checklistItemTemplateId,
          action: ctx.nodeData.checklistItemAction ?? "mark",
        },
      });
      break;

    // ── AI (delegated to action-handlers/ai-operations.ts) ──
    case "generate_ai_message": {
      const aiInput = toActionInput(ctx);
      // Pre-resolve variables in aiPrompt before passing to handler
      const aiPromptRaw = (ctx.nodeData.aiPrompt as string) || "";
      if (aiPromptRaw && ctx.leadId) {
        aiInput.params.aiPrompt = await resolveVariables(ctx.supabase, ctx.leadId, aiPromptRaw, ctx.executionContext);
      }
      result = await sharedGenerateAiMessage(aiInput);
      // Propagate output variable to execution context
      if (result.success && result.data) {
        const outputVar = (ctx.nodeData.aiOutputVariable as string) || "ai_message";
        if (result.data[outputVar]) {
          ctx.executionContext[outputVar] = result.data[outputVar];
        }
      }
      break;
    }
    case "summarize_conversation":
      result = await sharedSummarizeConversation(toActionInput(ctx));
      // Store AI summary variables in execution context for downstream nodes
      if (result.success && result.data) {
        const d = result.data as Record<string, unknown>;
        if (d.summary) ctx.executionContext.ai_resumo = d.summary;
        if (d.sentiment) ctx.executionContext.ai_sentimento = d.sentiment;
        if (d.lead_temperature) ctx.executionContext.ai_temperatura = d.lead_temperature;
        if (d.next_action) ctx.executionContext.ai_proxima_acao = d.next_action;
      }
      break;
    case "evaluate_conversation":
      result = await sharedEvaluateConversation(toActionInput(ctx));
      break;

    default:
      return { success: false, error: `Unknown action type: ${actionType}`, retryable: false };
  }

  // Log to lead_history on success
  // Skip for stage-related actions — PG triggers (trg_pipe_*_stage_change) handle these
  const STAGE_ACTIONS = ["move_stage", "duplicate_to_pipe", "remove_from_pipe", "mark_as_lost"];
  if (result.success && !STAGE_ACTIONS.includes(actionType)) {
    await logToHistory(
      ctx.supabase,
      ctx.leadId,
      ctx.organizationId,
      actionType,
      result.message || actionType,
      { action_type: actionType, ...(result.data || {}) },
    );
  }

  return result;
}

// ─── Communication Handlers ─────────────────────────────────────────────────
// handleSendWhatsApp — REMOVED: replaced by sharedSendWhatsApp (action-handlers/send-whatsapp.ts)

// handleSendWhatsAppAudio — REMOVED: replaced by sharedSendWhatsAppAudio (action-handlers/send-whatsapp-media.ts)
// handleSendWhatsAppImage — REMOVED: replaced by sharedSendWhatsAppImage (action-handlers/send-whatsapp-media.ts)
// handleSendWhatsAppSticker — REMOVED: replaced by sharedSendWhatsAppSticker (action-handlers/send-whatsapp-media.ts)
// handleSendWhatsAppTemplate — REMOVED: replaced by sharedSendWhatsAppTemplate (action-handlers/send-whatsapp-rich.ts)
// handleSendWhatsAppMenu — REMOVED: replaced by sharedSendWhatsAppMenu (action-handlers/send-whatsapp-rich.ts)
// handleSendWhatsAppPixButton — REMOVED: replaced by sharedSendWhatsAppPixButton (action-handlers/send-whatsapp-rich.ts)
// handleSendMetaMessage — REMOVED: replaced by sharedSendMetaMessage (action-handlers/send-meta.ts)
// handleSendSemiAutomatic — REMOVED: replaced by sharedSendSemiAutomatic (action-handlers/send-meta.ts)

// ─── Lead Management Handlers ───────────────────────────────────────────────
// handleMoveStage — REMOVED: replaced by sharedMoveStage (action-handlers/move-stage.ts)
// handleAddTag — REMOVED: replaced by sharedAddTag (action-handlers/tag-operations.ts)
// handleRemoveTag — REMOVED: replaced by sharedRemoveTag (action-handlers/tag-operations.ts)
// handleUpdateLeadField — REMOVED: replaced by sharedUpdateLeadField (action-handlers/lead-field-operations.ts)
// handleUpdateCustomField — REMOVED: replaced by sharedUpdateCustomField (action-handlers/lead-field-operations.ts)
// handleUpdateRating — REMOVED: replaced by sharedUpdateRating (action-handlers/lead-field-operations.ts)
// handleDuplicateToPipe — REMOVED: replaced by sharedDuplicateToPipe (action-handlers/pipe-operations.ts)
// handleRemoveFromPipe — REMOVED: replaced by sharedRemoveFromPipe (action-handlers/pipe-operations.ts)
// handleMarkAsLost — REMOVED: replaced by sharedMarkAsLost (action-handlers/pipe-operations.ts)

async function handleCalculateScore(ctx: ActionContext): Promise<ActionResult> {
  const { error } = await ctx.supabase.from("pending_ai_actions").insert({
    organization_id: ctx.organizationId,
    lead_id: ctx.leadId,
    action_type: "update_qualification_score",
    payload: { source: "workflow" },
    status: "pending",
  });

  if (error) return { success: false, error: error.message };
  return { success: true, message: "Score calculation queued" };
}

// handleSendCampaignMessage — REMOVED: replaced by sharedSendCampaignMessage (action-handlers/send-campaign-message.ts)
// handleScheduleMeeting — REMOVED: replaced by sharedQueueScheduleMeeting (action-handlers/ai-operations.ts)
// handleGenerateAiMessage — REMOVED: replaced by sharedGenerateAiMessage (action-handlers/ai-operations.ts)
// handleInvokeEdgeFunction (summarize/evaluate) — REMOVED: replaced by sharedSummarizeConversation / sharedEvaluateConversation (action-handlers/ai-operations.ts)
