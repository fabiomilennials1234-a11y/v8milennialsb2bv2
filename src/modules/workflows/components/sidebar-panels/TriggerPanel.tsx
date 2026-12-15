import { isPipelineVisible, sortPipelinesForNavigation } from "@/modules/pipelines";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Plus, Trash2 } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TRIGGER_CATEGORIES, TRIGGER_LABELS, isDiscontinuedTrigger, discontinuedStepHint } from "@/types/workflow";
import { DiscontinuedNotice } from "../DiscontinuedNotice";
import { useTeamMembers } from "@/modules/identity";
import { useOrgFeatures } from "@/contexts/OrgFeaturesContext";
import type { TriggerNodeData, WorkflowTriggerType, ScheduledDispatchItem } from "@/types/workflow";
import {
  useFunisDaOrg,
  useEtapasDoFunil,
  useAllPipelineStages,
} from "@/modules/pipelines";
import { useWhatsAppInstances } from "@/modules/communication";
import { useCampanhas, useCampanhaStages } from "@/modules/campaigns/hooks/useCampanhas";
import { useLeadOrigins, QUALIFICATION_TIERS, QUALIFICATION_TIER_CONFIG } from "@/modules/leads";
import { CampaignSelectorField } from "./CampaignSelectorField";

interface TriggerPanelProps {
  data: TriggerNodeData;
  onUpdate: (updates: Partial<TriggerNodeData>) => void;
}

export function TriggerPanel({ data, onUpdate }: TriggerPanelProps) {
  const cfg = (data.config || {}) as Record<string, unknown>;
  const { hasFeature } = useOrgFeatures();
  // Categoria Negócios só aparece para org com o módulo ligado (feature `deals`).
  const triggerCategories = TRIGGER_CATEGORIES.filter(
    (c) => c.label !== "Negócios" || hasFeature("deals"),
  );

  const updateConfig = (updates: Record<string, unknown>) => {
    onUpdate({ config: { ...cfg, ...updates } as any });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>Nome</Label>
        <Input
          value={data.label || ""}
          onChange={(e) => onUpdate({ label: e.target.value })}
          placeholder="Ex: Quando lead é criado"
        />
      </div>

      <div className="space-y-2">
        <Label>Tipo de Trigger</Label>
        <Select
          value={data.triggerType}
          onValueChange={(v) =>
            onUpdate({ triggerType: v as WorkflowTriggerType, config: {} as any })
          }
        >
          <SelectTrigger>
            <SelectValue placeholder="Selecione o trigger" />
          </SelectTrigger>
          <SelectContent>
            {triggerCategories.map((cat) => (
              <SelectGroup key={cat.label}>
                <SelectLabel className="text-xs font-semibold text-muted-foreground uppercase">
                  {cat.label}
                </SelectLabel>
                {cat.triggers.map((t) => (
                  <SelectItem key={t} value={t}>
                    {/* We import TRIGGER_LABELS inline to avoid circular deps */}
                    {t === "lead_created" ? "Lead Criado" :
                     t === "stage_changed" ? "Mudança de Etapa" :
                     t === "tag_added" ? "Tag Adicionada" :
                     t === "cron" ? "Agendamento (Cron)" :
                     t === "lead_replied" ? "Lead Respondeu" :
                     t === "lead_no_reply" ? "Lead Não Respondeu" :
                     t === "company_no_reply" ? "Cliente Aguardando Resposta" :
                     t === "meeting_confirmed" ? "Reunião Confirmada" :
                     t === "meeting_not_confirmed" ? "Reunião Não Confirmada" :
                     t === "meeting_held" ? "Compareceu à Reunião" :
                     t === "meeting_no_show" ? "Não Compareceu à Reunião" :
                     t === "proposal_accepted" ? "Proposta Aceita" :
                     t === "proposal_lost" ? "Proposta Perdida" :
                     t === "followup_overdue" ? "Follow-up Vencido" :
                     t === "webhook_received" ? "Webhook Recebido" :
                     t === "lead_assigned" ? "Lead Atribuído" :
                     t === "campaign_status_changed" ? "Status de Campanha Mudou" :
                     t === "lead_added_to_campaign" ? "Lead Entrou na Campanha" :
                     t === "lead_removed_from_campaign" ? "Lead Saiu da Campanha" :
                     t === "campaign_lead_replied" ? "Lead Respondeu na Campanha" :
                     t === "campaign_lead_no_reply" ? "Lead Não Respondeu na Campanha" :
                     t === "campaign_completed" ? "Lead Concluiu a Campanha" :
                     t === "field_changed" ? "Campo do Lead Alterado" :
                     t === "qualification_changed" ? "Qualificação Alterada" :
                     t === "scheduled_date" ? "Antes de uma data" :
                     t === "deal_created" ? "Negócio Criado" :
                     t === "deal_won" ? "Negócio Ganho" :
                     t === "deal_lost" ? "Negócio Perdido" :
                     t}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
            {/* Gatilho descontinuado só aparece quando já é o salvo — sem ele o
                seletor ficaria em branco num workflow de produção, e o primeiro
                clique reescreveria `config: {}`. É a outra metade do par
                descrito em DISCONTINUED_TRIGGER_TYPES. */}
            {isDiscontinuedTrigger(data.triggerType) && (
              <SelectGroup>
                <SelectLabel className="text-xs font-semibold text-muted-foreground uppercase">
                  Descontinuado
                </SelectLabel>
                <SelectItem value={data.triggerType}>{TRIGGER_LABELS[data.triggerType]}</SelectItem>
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
        {isDiscontinuedTrigger(data.triggerType) && (
          <DiscontinuedNotice hint={discontinuedStepHint(data.triggerType)} />
        )}
      </div>

      {/* ── lead_created ── */}
      {data.triggerType === "lead_created" && (
        <LeadCreatedConfig cfg={cfg} updateConfig={updateConfig} />
      )}

      {/* ── stage_changed ── */}
      {data.triggerType === "stage_changed" && (
        <StageChangedConfig cfg={cfg} updateConfig={updateConfig} />
      )}

      {/* ── tag_added ── */}
      {data.triggerType === "tag_added" && (
        <div className="space-y-2">
          <Label>Nome da Tag</Label>
          <Input
            value={(cfg.tag_name as string) || ""}
            onChange={(e) => updateConfig({ tag_name: e.target.value })}
            placeholder="Ex: cliente-vip"
          />
        </div>
      )}

      {/* ── score_reached (descontinuado) ── sem campo de edição: o valor salvo
          só é mostrado para quem precisa reconstruir o gatilho por outro. */}
      {data.triggerType === "score_reached" && typeof cfg.min_score === "number" && (
        <p className="text-xs text-muted-foreground">
          Configuração salva: score mínimo <span className="font-semibold tabular-nums text-foreground">{cfg.min_score}</span>
        </p>
      )}

      {/* ── cron ── */}
      {data.triggerType === "cron" && (
        <>
          <div className="space-y-2">
            <Label>Expressão Cron</Label>
            <Input
              value={(cfg.cron_expression as string) || ""}
              onChange={(e) => updateConfig({ cron_expression: e.target.value })}
              placeholder="Ex: 0 9 * * 1-5"
            />
            <p className="text-xs text-muted-foreground">
              Formato: minuto hora dia mês dia-da-semana
            </p>
          </div>
          <div className="space-y-2">
            <Label>Descrição (opcional)</Label>
            <Input
              value={(cfg.description as string) || ""}
              onChange={(e) => updateConfig({ description: e.target.value })}
              placeholder="Ex: Seg-Sex às 9h"
            />
          </div>
        </>
      )}

      {/* ── lead_replied ── */}
      {data.triggerType === "lead_replied" && (
        <LeadRepliedConfig cfg={cfg} updateConfig={updateConfig} />
      )}

      {/* ── lead_no_reply ── */}
      {data.triggerType === "lead_no_reply" && (
        <>
          <div className="space-y-2">
            <Label>Timeout (horas)</Label>
            <Input
              type="number"
              min={1}
              value={(cfg.timeout_hours as number) ?? ""}
              onChange={(e) => updateConfig({ timeout_hours: Number(e.target.value) })}
              placeholder="Ex: 24"
            />
          </div>
          <div className="space-y-2">
            <Label>Canal</Label>
            <Select
              value={(cfg.channel as string) || "any"}
              onValueChange={(v) => updateConfig({ channel: v })}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">Qualquer canal</SelectItem>
                <SelectItem value="whatsapp">WhatsApp</SelectItem>
                <SelectItem value="meta">Meta (IG/FB)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </>
      )}

      {/* ── company_no_reply ── */}
      {data.triggerType === "company_no_reply" && (
        <CompanyNoReplyConfig cfg={cfg} updateConfig={updateConfig} />
      )}

      {/* Compatibilidade visual para definitions antigas. Estes dois tipos
          nunca tiveram uma fonte de evento válida e já saíram do catálogo. */}
      {["meeting_confirmed", "meeting_not_confirmed"].includes(data.triggerType) && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs">
          Este gatilho foi descontinuado porque não executava. Escolha
          “Compareceu à Reunião” ou “Não Compareceu à Reunião”.
        </div>
      )}

      {/* ── proposal_accepted / proposal_lost ── */}
      {(data.triggerType === "proposal_accepted" || data.triggerType === "proposal_lost") && (
        <div className="p-3 rounded-lg bg-muted text-xs text-muted-foreground">
          Dispara quando uma proposta é marcada como "{data.triggerType === "proposal_accepted" ? "vendida" : "perdida"}".
        </div>
      )}

      {/* ── followup_overdue ── */}
      {data.triggerType === "followup_overdue" && (
        <div className="p-3 rounded-lg bg-muted text-xs text-muted-foreground">
          Dispara quando um follow-up automático passa do prazo sem ser concluído.
        </div>
      )}

      {/* ── webhook_received ── */}
      {data.triggerType === "webhook_received" && (
        <>
          <div className="space-y-2">
            <Label>Chave do Webhook</Label>
            <Input
              value={(cfg.webhook_key as string) || ""}
              onChange={(e) => updateConfig({ webhook_key: e.target.value })}
              placeholder="Ex: meu-evento-externo"
            />
            <p className="text-xs text-muted-foreground">
              Identificador único para receber eventos via POST
            </p>
          </div>
          <div className="space-y-2">
            <Label>Descrição (opcional)</Label>
            <Input
              value={(cfg.description as string) || ""}
              onChange={(e) => updateConfig({ description: e.target.value })}
              placeholder="Ex: Pagamento confirmado no Stripe"
            />
          </div>
        </>
      )}

      {/* ── lead_assigned ── */}
      {data.triggerType === "lead_assigned" && (
        <div className="space-y-2">
          <Label>Tipo de atribuição</Label>
          <Select
            value={(cfg.role as string) || "any"}
            onValueChange={(v) => updateConfig({ role: v })}
          >
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Qualquer</SelectItem>
              <SelectItem value="sdr">Pré-venda (SDR)</SelectItem>
              <SelectItem value="sale">Vendedor</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {/* ── campaign_status_changed ── */}
      {data.triggerType === "campaign_status_changed" && (
        <>
          <CampaignSelectorField
            campaignId={(cfg.campaign_id as string) || ""}
            onSelect={(id) => updateConfig({ campaign_id: id || "" })}
            optional
          />
          <div className="space-y-2">
            <Label>Novo status</Label>
            <Select
              value={(cfg.new_status as string) || "__any__"}
              onValueChange={(v) => updateConfig({ new_status: v === "__any__" ? "" : v })}
            >
              <SelectTrigger><SelectValue placeholder="Qualquer" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__any__">Qualquer</SelectItem>
                <SelectItem value="active">Ativada</SelectItem>
                <SelectItem value="paused">Pausada</SelectItem>
                <SelectItem value="completed">Encerrada</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </>
      )}

      {/* ── new campaign triggers ── */}
      {["lead_added_to_campaign", "lead_removed_from_campaign",
        "campaign_lead_replied", "campaign_lead_no_reply", "campaign_completed",
      ].includes(data.triggerType) && (
        <>
          <CampaignSelectorField
            campaignId={(cfg.campaign_id as string) || ""}
            onSelect={(id) => updateConfig({ campaign_id: id || "" })}
            optional
          />
          <p className="text-xs text-muted-foreground">
            {data.triggerType === "lead_added_to_campaign" && "Dispara quando um lead é adicionado à campanha."}
            {data.triggerType === "lead_removed_from_campaign" && "Dispara quando um lead é removido da campanha."}
            {data.triggerType === "campaign_lead_replied" && "Dispara quando o lead responde uma mensagem da campanha."}
            {data.triggerType === "campaign_lead_no_reply" && "Dispara quando o timeout de espera de resposta expira sem resposta."}
            {data.triggerType === "campaign_completed" && "Dispara quando o lead chega na última etapa da campanha."}
          </p>
        </>
      )}

      {/* ── scheduled_date ── */}
      {data.triggerType === "scheduled_date" && (
        <ScheduledDateConfig cfg={cfg} updateConfig={updateConfig} />
      )}

      {/* ── field_changed ── */}
      {data.triggerType === "field_changed" && (
        <>
          <div className="space-y-2">
            <Label>Nome do Campo</Label>
            <Input
              value={(cfg.field_name as string) || ""}
              onChange={(e) => updateConfig({ field_name: e.target.value })}
              placeholder="Ex: faturamento, segment, email"
            />
          </div>
          <div className="space-y-2">
            <Label>Valor anterior (opcional)</Label>
            <Input
              value={(cfg.old_value as string) || ""}
              onChange={(e) => updateConfig({ old_value: e.target.value })}
              placeholder="Qualquer valor anterior"
            />
          </div>
          <div className="space-y-2">
            <Label>Novo valor (opcional)</Label>
            <Input
              value={(cfg.new_value as string) || ""}
              onChange={(e) => updateConfig({ new_value: e.target.value })}
              placeholder="Qualquer novo valor"
            />
          </div>
        </>
      )}
      {/* ── deal_won / deal_lost ──
          Sem configuração: são derivados de `stage_changed` pelo PAPEL da etapa
          de destino (ADR-0023 §4/§5). Filtrar por funil aqui seria oferecer um
          controle que o servidor não lê. */}
      {(data.triggerType === "deal_won" || data.triggerType === "deal_lost") && (
        <p className="rounded-lg border border-dashed border-border px-3 py-2 text-[12px] text-muted-foreground">
          Dispara quando um negócio chega à etapa de{" "}
          {data.triggerType === "deal_won" ? "ganho" : "perda"} de qualquer funil.
          O negócio segue para os nós seguintes — as ações de funil agem sobre ele.
        </p>
      )}

      {/* ── deal_created ── */}
      {data.triggerType === "deal_created" && (
        <DealCreatedConfig cfg={cfg} updateConfig={updateConfig} />
      )}

      {/* ── qualification_changed ── */}
      {data.triggerType === "qualification_changed" && (
        <QualificationChangedConfig cfg={cfg} updateConfig={updateConfig} />
      )}
    </div>
  );
}

// ── Sub-componente para deal_created (Negócios) ──

/** Lista de strings da config; `null` quando a chave existe com tipo inválido. */
function readStringList(cfg: Record<string, unknown>, key: string): string[] | null {
  if (!Object.prototype.hasOwnProperty.call(cfg, key)) return [];
  const v = cfg[key];
  return Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "")
    ? (v as string[])
    : null;
}

const QUALIFICATION_FIELDS = [
  { value: "pre_qualification_tier", label: "Pré-qualificação", hint: "Pré-venda · SDR" },
  { value: "qualification_tier", label: "Qualificação", hint: "Vendedor" },
] as const;

/**
 * Config de `qualification_changed`. O servidor (matches_workflow_trigger_config)
 * lê `fields`, `tiers` e `stage_ids`; lista vazia = qualquer. Dispara quando o
 * nível MUDA para um valor (limpar o nível não dispara).
 */
function QualificationChangedConfig({
  cfg,
  updateConfig,
}: {
  cfg: Record<string, unknown>;
  updateConfig: (updates: Record<string, unknown>) => void;
}) {
  const { data: pipelines } = useFunisDaOrg();
  const { data: allStages } = useAllPipelineStages();
  const fields = readStringList(cfg, "fields");
  const tiers = readStringList(cfg, "tiers");
  const stageIds = readStringList(cfg, "stage_ids");
  const invalid = fields === null || tiers === null || stageIds === null;
  const selFields = fields ?? [];
  const selTiers = tiers ?? [];
  const selStages = stageIds ?? [];

  const toggle = (key: string, list: string[], value: string, checked: boolean) =>
    updateConfig({ [key]: checked ? [...list, value] : list.filter((v) => v !== value) });

  const visiblePipelines = sortPipelinesForNavigation(pipelines || []).filter(
    (pipeline) =>
      (pipeline.is_active && isPipelineVisible(pipeline)) ||
      (allStages || []).some((st) => st.pipeline_id === pipeline.id && selStages.includes(st.id)),
  );

  return (
    <>
      {invalid && (
        <p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          Configuração inválida. Revise a seleção antes de ativar.
        </p>
      )}

      <div className="space-y-2">
        <Label>Campo</Label>
        <div className="space-y-1 rounded-md border border-border/60 p-2">
          {QUALIFICATION_FIELDS.map((f) => (
            <label
              key={f.value}
              className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-muted/50"
            >
              <Checkbox
                checked={selFields.includes(f.value)}
                onCheckedChange={(c) => toggle("fields", selFields, f.value, c === true)}
              />
              {f.label}
              <span className="text-xs text-muted-foreground">{f.hint}</span>
            </label>
          ))}
        </div>
        {selFields.length === 0 && (
          <p className="text-xs text-muted-foreground">Nenhum marcado = qualquer um dos dois</p>
        )}
      </div>

      <div className="space-y-2">
        <Label>Novo nível</Label>
        <div className="space-y-1 rounded-md border border-border/60 p-2">
          {QUALIFICATION_TIERS.map((tier) => (
            <label
              key={tier}
              className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-muted/50"
            >
              <Checkbox
                checked={selTiers.includes(tier)}
                onCheckedChange={(c) => toggle("tiers", selTiers, tier, c === true)}
              />
              {QUALIFICATION_TIER_CONFIG[tier].label}
            </label>
          ))}
        </div>
        {selTiers.length === 0 && (
          <p className="text-xs text-muted-foreground">Nenhum marcado = qualquer nível</p>
        )}
      </div>

      <div className="space-y-2">
        <Label>Só leads nestas etapas (opcional)</Label>
        <div className="max-h-60 space-y-3 overflow-y-auto rounded-md border border-border/60 p-2">
          {visiblePipelines.map((pipeline) => {
            const stages = (allStages || []).filter(
              (stage) =>
                stage.pipeline_id === pipeline.id &&
                (stage.is_active || selStages.includes(stage.id)),
            );
            if (stages.length === 0) return null;
            return (
              <div key={pipeline.id} className="space-y-1">
                <p className="px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {pipeline.label}
                </p>
                {stages.map((stage) => (
                  <label
                    key={stage.id}
                    className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-muted/50"
                  >
                    <Checkbox
                      checked={selStages.includes(stage.id)}
                      onCheckedChange={(c) => toggle("stage_ids", selStages, stage.id, c === true)}
                    />
                    {stage.name}
                    {!stage.is_active && (
                      <span className="text-xs text-muted-foreground">(desativada)</span>
                    )}
                  </label>
                ))}
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          {selStages.length === 0
            ? "Nenhuma marcada = lead em qualquer etapa"
            : `Lead precisa estar em ${selStages.length === 1 ? "esta etapa" : "uma destas etapas"} quando o nível mudar`}
        </p>
      </div>
    </>
  );
}

function DealCreatedConfig({
  cfg,
  updateConfig,
}: {
  cfg: Record<string, unknown>;
  updateConfig: (updates: Record<string, unknown>) => void;
}) {
  const { data: members = [] } = useTeamMembers();
  const { data: pipelines } = useFunisDaOrg();
  const { data: allStages } = useAllPipelineStages();
  const activeMembers = members.filter((m) => m.is_active);
  const requireLead = cfg.require_lead !== false;
  const pipelineConfigIsValid =
    !Object.prototype.hasOwnProperty.call(cfg, "pipeline_ids") ||
    (Array.isArray(cfg.pipeline_ids) &&
      cfg.pipeline_ids.every((id) => typeof id === "string" && id.trim() !== ""));
  const selectedPipelineIds = pipelineConfigIsValid && Array.isArray(cfg.pipeline_ids)
    ? (cfg.pipeline_ids as string[])
    : [];
  const stageConfigIsValid =
    !Object.prototype.hasOwnProperty.call(cfg, "stage_ids") ||
    (Array.isArray(cfg.stage_ids) &&
      cfg.stage_ids.every((id) => typeof id === "string" && id.trim() !== ""));
  const selectedStageIds = stageConfigIsValid && Array.isArray(cfg.stage_ids)
    ? (cfg.stage_ids as string[])
    : [];
  const visiblePipelines = sortPipelinesForNavigation(pipelines || []).filter(
    (pipeline) => (pipeline.is_active && isPipelineVisible(pipeline)) || selectedPipelineIds.includes(pipeline.id),
  );

  const togglePipeline = (pipelineId: string, checked: boolean) => {
    const nextPipelineIds = checked
      ? [...selectedPipelineIds, pipelineId]
      : selectedPipelineIds.filter((id) => id !== pipelineId);
    const nextStageIds = selectedStageIds.filter((stageId) =>
      (allStages || []).some(
        (stage) => stage.id === stageId && stage.pipeline_id != null && nextPipelineIds.includes(stage.pipeline_id),
      ),
    );
    updateConfig({
      pipeline_ids: nextPipelineIds,
      stage_ids: nextStageIds,
    });
  };

  const toggleStage = (stageId: string, checked: boolean) => {
    updateConfig({
      stage_ids: checked
        ? [...selectedStageIds, stageId]
        : selectedStageIds.filter((id) => id !== stageId),
    });
  };

  return (
    <>
      <div className="flex items-center justify-between rounded-md border border-border/60 p-3">
        <div className="space-y-0.5 pr-3">
          <Label className="text-sm">Só negócios com lead</Label>
          <p className="text-xs text-muted-foreground">
            Negócio sem lead vinculado não tem quem receber mensagem, tag ou etapa.
          </p>
        </div>
        <Switch
          checked={requireLead}
          onCheckedChange={(v) => updateConfig({ require_lead: v })}
        />
      </div>

      <div className="space-y-2">
        <Label>Procedência do negócio</Label>
        <Select
          value={(cfg.source as string) || "any"}
          onValueChange={(v) => updateConfig({ source: v })}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Qualquer procedência</SelectItem>
            <SelectItem value="human">Criado por pessoa</SelectItem>
            <SelectItem value="workflow">Criado por automação</SelectItem>
            <SelectItem value="api">Criado pela API</SelectItem>
            <SelectItem value="import">Importação</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label>Valor mínimo (R$)</Label>
        <Input
          type="number"
          min={0}
          step={0.01}
          value={(cfg.min_value as number) ?? ""}
          onChange={(e) =>
            updateConfig({ min_value: e.target.value === "" ? undefined : Number(e.target.value) })
          }
          placeholder="Vazio = qualquer valor"
        />
      </div>

      <div className="space-y-2">
        <Label>Responsável do negócio</Label>
        <Select
          value={(cfg.filter_owner_id as string) || "__any__"}
          onValueChange={(v) =>
            updateConfig({ filter_owner_id: v === "__any__" ? "" : v })
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__any__">Qualquer responsável</SelectItem>
            {activeMembers.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label>Funis de nascimento (opcional)</Label>
        {!pipelineConfigIsValid && (
          <p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            Configuração de funis inválida. Revise a seleção antes de ativar.
          </p>
        )}
        {visiblePipelines.length > 0 ? (
          <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-border/60 p-2">
            {visiblePipelines.map((pipeline) => (
              <label
                key={pipeline.id}
                className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-muted/50"
              >
                <Checkbox
                  checked={selectedPipelineIds.includes(pipeline.id)}
                  onCheckedChange={(checked) => togglePipeline(pipeline.id, checked === true)}
                />
                {pipeline.label}
                {!pipeline.is_active && (
                  <span className="text-xs text-muted-foreground">(desativado)</span>
                )}
              </label>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Nenhum funil encontrado.</p>
        )}
        {selectedPipelineIds.length === 0 && (
          <p className="text-xs text-muted-foreground">
            Nenhum funil marcado = qualquer funil
          </p>
        )}
      </div>

      {selectedPipelineIds.length > 0 && (
        <div className="space-y-2">
          <Label>Etapas de nascimento (opcional)</Label>
          {!stageConfigIsValid && (
            <p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              Configuração de etapas inválida. Revise a seleção antes de ativar.
            </p>
          )}
          <div className="max-h-60 space-y-3 overflow-y-auto rounded-md border border-border/60 p-2">
            {visiblePipelines
              .filter((pipeline) => selectedPipelineIds.includes(pipeline.id))
              .map((pipeline) => {
                const stages = (allStages || []).filter(
                  (stage) =>
                    stage.pipeline_id === pipeline.id &&
                    (stage.is_active || selectedStageIds.includes(stage.id)),
                );
                return (
                  <div key={pipeline.id} className="space-y-1">
                    <p className="px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      Etapas em {pipeline.label}
                    </p>
                    {stages.length > 0 ? stages.map((stage) => (
                      <label
                        key={stage.id}
                        className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-muted/50"
                      >
                        <Checkbox
                          checked={selectedStageIds.includes(stage.id)}
                          onCheckedChange={(checked) => toggleStage(stage.id, checked === true)}
                        />
                        {stage.name}
                        {!stage.is_active && (
                          <span className="text-xs text-muted-foreground">(desativada)</span>
                        )}
                      </label>
                    )) : (
                      <p className="px-1 text-xs text-muted-foreground">Nenhuma etapa ativa.</p>
                    )}
                  </div>
                );
              })}
          </div>
          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            {selectedPipelineIds.length} {selectedPipelineIds.length === 1 ? "funil" : "funis"} ·{" "}
            {selectedStageIds.length === 0
              ? "qualquer etapa"
              : `${selectedStageIds.length} ${selectedStageIds.length === 1 ? "etapa específica" : "etapas específicas"}`}
          </p>
        </div>
      )}

      <div className="p-3 rounded-lg bg-muted text-xs text-muted-foreground">
        Dispara quando o negócio entra no funil e recebe sua primeira etapa.
        O lead do workflow é o lead vinculado ao negócio.
      </div>
    </>
  );
}

// ── Sub-componente para lead_replied: canal + funis + texto ──
//
// O filtro por funil usa `pipeline_ids` (lista de `pipelines.id`). Um campo só
// dá conta de funil padrão E custom porque a tabela `pipelines` é a união dos
// dois — o funil custom é espelhado nela com o MESMO uuid. Por isso NÃO
// repetimos aqui a dualidade `filter_pipe` (slug) + `filter_pipeline_id` (uuid)
// que o lead_created carrega.

function LeadRepliedConfig({
  cfg,
  updateConfig,
}: {
  cfg: Record<string, unknown>;
  updateConfig: (updates: Record<string, unknown>) => void;
}) {
  // `useFunisDaOrg` e não `usePipelines`: o funil aparece com o nome que a ORG
  // usa, não com o seed do banco (#1992). O resto do painel já faz assim.
  const { data: pipelines } = useFunisDaOrg();
  const { data: todasAsEtapas } = useAllPipelineStages();
  const { data: instancias } = useWhatsAppInstances();

  const selectedIds = Array.isArray(cfg.pipeline_ids) ? (cfg.pipeline_ids as string[]) : [];
  const etapasMarcadas = Array.isArray(cfg.stage_ids) ? (cfg.stage_ids as string[]) : [];
  const origensMarcadas = Array.isArray(cfg.source_ids) ? (cfg.source_ids as string[]) : [];
  const modo = (cfg.reply_mode as string) || "any";

  // Funil desativado some da lista, mas se ele ainda estiver salvo no filtro
  // precisa continuar visível — senão o usuário vê "0 funis" numa automação
  // que na verdade está restrita, e desmarcar vira impossível.
  const visiblePipelines = sortPipelinesForNavigation(pipelines || []).filter(
    (p) => (p.is_active && isPipelineVisible(p)) || selectedIds.includes(p.id),
  );
  // Etapas visíveis são só as dos funis marcados: etapa é um recorte DENTRO do
  // funil, e mostrar as 4.759 etapas da base inteira não seria uma escolha, era
  // uma lista telefônica.
  const etapasDosFunisMarcados = (todasAsEtapas || []).filter(
    (e) => e.pipeline_id != null && selectedIds.includes(e.pipeline_id),
  );

  const togglePipeline = (pipelineId: string, checked: boolean) => {
    const next = checked
      ? [...selectedIds, pipelineId]
      : selectedIds.filter((id) => id !== pipelineId);

    // Desmarcar o funil leva junto as etapas dele. Sem isso o filtro ficaria
    // restrito a uma etapa que sumiu da tela — invisível e indesmarcável.
    const etapasQueSobrevivem = etapasMarcadas.filter((etapaId) =>
      (todasAsEtapas || []).some(
        (e) => e.id === etapaId && e.pipeline_id != null && next.includes(e.pipeline_id),
      ),
    );

    updateConfig({ pipeline_ids: next, stage_ids: etapasQueSobrevivem });
  };

  const toggleEtapa = (etapaId: string, checked: boolean) => {
    updateConfig({
      stage_ids: checked
        ? [...etapasMarcadas, etapaId]
        : etapasMarcadas.filter((id) => id !== etapaId),
    });
  };

  const toggleOrigem = (instanceId: string, checked: boolean) => {
    updateConfig({
      source_type: "whatsapp_instance",
      source_ids: checked
        ? [...origensMarcadas, instanceId]
        : origensMarcadas.filter((id) => id !== instanceId),
    });
  };

  // Lista única: quem marca um filtro escolhe o funil pelo nome, sem categoria
  // derivada do antigo `p.type`.
  const renderPipelines = (items: typeof visiblePipelines) => (
    <div className="space-y-1">
      {items.map((p) => (
        <label
          key={p.id}
          className="flex items-center gap-2 text-sm cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5"
        >
          <Checkbox
            checked={selectedIds.includes(p.id)}
            onCheckedChange={(checked) => togglePipeline(p.id, checked === true)}
          />
          {p.label}
          {!p.is_active && (
            <span className="text-xs text-muted-foreground">(desativado)</span>
          )}
        </label>
      ))}
    </div>
  );

  return (
    <>
      <div className="space-y-2">
        <Label>Quando contar como resposta</Label>
        <Select value={modo} onValueChange={(v) => updateConfig({ reply_mode: v })}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Qualquer mensagem do lead</SelectItem>
            <SelectItem value="after_outbound">Só se respondeu algo que enviamos</SelectItem>
            <SelectItem value="first_of_thread">Só a primeira da conversa</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {modo === "after_outbound" && (
        <div className="space-y-2">
          <Label htmlFor="reply-window">Dentro de (horas)</Label>
          <Input
            id="reply-window"
            type="number"
            min={1}
            value={(cfg.reply_window_hours as number) ?? 48}
            onChange={(e) => updateConfig({ reply_window_hours: Number(e.target.value) })}
          />
          <p className="text-xs text-muted-foreground">
            Depois desse prazo, a mensagem do lead conta como conversa nova, não
            como resposta.
          </p>
        </div>
      )}

      {modo === "first_of_thread" && (
        <div className="space-y-2">
          <Label htmlFor="new-thread">Conversa nova após (horas de silêncio)</Label>
          <Input
            id="new-thread"
            type="number"
            min={1}
            value={(cfg.new_thread_after_hours as number) ?? 24}
            onChange={(e) => updateConfig({ new_thread_after_hours: Number(e.target.value) })}
          />
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="cooldown">Não repetir por (minutos)</Label>
        <Input
          id="cooldown"
          type="number"
          min={1}
          value={(cfg.cooldown_minutes as number) ?? 60}
          onChange={(e) => updateConfig({ cooldown_minutes: Number(e.target.value) })}
        />
        <p className="text-xs text-muted-foreground">
          Freio contra rajada: três mensagens seguidas do lead não viram três
          automações.
        </p>
      </div>

      {/* A escolha de número só existe para quem TEM escolha: 43 das 62 orgs
          com chip têm um número só. */}
      {(instancias || []).length > 1 && (
        <div className="space-y-2">
          <Label>De onde</Label>
          <p className="text-xs text-muted-foreground">
            Dispara só quando a resposta chegar em um dos números marcados.
            Nenhum marcado = qualquer número.
          </p>
          <div className="space-y-1 max-h-40 overflow-y-auto rounded-md border p-3">
            {(instancias || []).map((i: { id: string; instance_name?: string | null }) => (
              <label
                key={i.id}
                className="flex items-center gap-2 text-sm cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5"
              >
                <Checkbox
                  checked={origensMarcadas.includes(i.id)}
                  onCheckedChange={(checked) => toggleOrigem(i.id, checked === true)}
                />
                {i.instance_name || i.id}
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <Label>Canal</Label>
        <Select
          value={(cfg.channel as string) || "any"}
          onValueChange={(v) => updateConfig({ channel: v })}
        >
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Qualquer canal</SelectItem>
            <SelectItem value="whatsapp">WhatsApp</SelectItem>
            <SelectItem value="meta">Meta (IG/FB)</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label>Funis (opcional)</Label>
        <p className="text-xs text-muted-foreground">
          Dispara só quando o lead estiver em um dos funis marcados. Nenhum
          marcado = qualquer funil.
        </p>
        {visiblePipelines.length > 0 ? (
          <div className="space-y-3 max-h-48 overflow-y-auto rounded-md border p-3">
            {renderPipelines(visiblePipelines)}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Nenhum funil encontrado.</p>
        )}
        {selectedIds.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {selectedIds.length} funil(is) selecionado(s)
          </p>
        )}
      </div>

      {/* Etapa é recorte dentro do funil — sem funil marcado, não há o que
          recortar, e a lista não aparece. */}
      {selectedIds.length > 0 && etapasDosFunisMarcados.length > 0 && (
        <div className="space-y-2">
          <Label>Etapas (opcional)</Label>
          <p className="text-xs text-muted-foreground">
            Dispara só quando o lead tiver card em uma das etapas marcadas.
            Nenhuma marcada = qualquer etapa do funil.
          </p>
          <div className="space-y-1 max-h-48 overflow-y-auto rounded-md border p-3">
            {etapasDosFunisMarcados.map((e: { id: string; name: string }) => (
              <label
                key={e.id}
                className="flex items-center gap-2 text-sm cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5"
              >
                <Checkbox
                  checked={etapasMarcadas.includes(e.id)}
                  onCheckedChange={(checked) => toggleEtapa(e.id, checked === true)}
                />
                {e.name}
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <Label>Contém texto (opcional)</Label>
        <Input
          value={(cfg.contains_text as string) || ""}
          onChange={(e) => updateConfig({ contains_text: e.target.value })}
          placeholder="Ex: confirmo, sim"
        />
        <p className="text-xs text-muted-foreground">
          Refina ainda mais: além do funil, a resposta precisa conter este texto.
        </p>
      </div>
    </>
  );
}

// ── Sub-componente para lead_created ──

function LeadCreatedConfig({
  cfg,
  updateConfig,
}: {
  cfg: Record<string, unknown>;
  updateConfig: (updates: Record<string, unknown>) => void;
}) {
  const { data: pipelines = [] } = useFunisDaOrg();
  const { origins: leadOrigins } = useLeadOrigins();

  // Catálogo dinâmico de origens (built-ins globais + custom da org, via lead_origins).
  // Garante que o valor já salvo continue selecionável mesmo se a origem sumiu do
  // catálogo (senão o Select fica vazio).
  const filterOrigin = (cfg.filter_origin as string) || "";
  const originItems = leadOrigins.map((o) => ({ value: o.slug, label: o.label }));
  if (filterOrigin && !originItems.some((o) => o.value === filterOrigin)) {
    originItems.unshift({ value: filterOrigin, label: filterOrigin });
  }

  const filterPipe = (cfg.filter_pipe as string) || "";
  const filterPipelineId = (cfg.filter_pipeline_id as string) || "";

  const legacySlug = filterPipe.replace(/^pipe_/, "");
  const resolvedLegacyId = pipelines.find(
    (pipeline) => pipeline.id === filterPipe || pipeline.slug === legacySlug,
  )?.id;
  const currentPipeValue = filterPipelineId || resolvedLegacyId || "__any__";
  const visiblePipelines = sortPipelinesForNavigation(pipelines).filter(
    (pipeline) => (pipeline.is_active && isPipelineVisible(pipeline)) || pipeline.id === currentPipeValue,
  );

  const handlePipeChange = (value: string) => {
    if (value === "__any__") {
      updateConfig({ filter_pipe: "", filter_pipeline_id: "" });
    } else {
      // Escrita canônica para qualquer funil. `filter_pipe` fica só na leitura
      // de definições antigas e é removido na primeira alteração.
      updateConfig({ filter_pipe: "", filter_pipeline_id: value });
    }
  };

  return (
    <>
      <div className="space-y-2">
        <Label>Filtrar por origem (opcional)</Label>
        <Select
          value={filterOrigin || "__any__"}
          onValueChange={(v) => updateConfig({ filter_origin: v === "__any__" ? "" : v })}
        >
          <SelectTrigger><SelectValue placeholder="Qualquer origem" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__any__">Qualquer origem</SelectItem>
            {originItems.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label>Filtrar por funil (opcional)</Label>
        <Select
          value={currentPipeValue}
          onValueChange={handlePipeChange}
        >
          <SelectTrigger><SelectValue placeholder="Qualquer funil" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__any__">Qualquer funil</SelectItem>
            <SelectGroup>
              <SelectLabel className="text-xs font-semibold text-muted-foreground uppercase">
                Funis
              </SelectLabel>
              {visiblePipelines.map((pipeline) => (
                <SelectItem key={pipeline.id} value={pipeline.id} disabled={!isPipelineVisible(pipeline)}>
                  {pipeline.label}
                  {!pipeline.is_active ? " (desativado)" : ""}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      {currentPipeValue !== "__any__" && (
        <div className="p-3 rounded-lg bg-muted text-xs text-muted-foreground">
          Dispara quando um lead é adicionado a este funil.
        </div>
      )}
    </>
  );
}

// ── Sub-componente para stage_changed com carregamento dinâmico de etapas ──

// SCRUM-627: o seletor opera por FUNIL REAL — a lista de `pipelines` da org
// (sistema + custom, um grupo só), gravando sempre `pipeline_id`. O par
// redundante pipe_type/pipeline_id colapsou: `pipe_type` sobrevive só como
// LEITURA legada (config antiga com slug resolve para o funil da org com
// aquele slug), e o fallback silencioso "whatsapp" morreu — sem funil
// escolhido, nenhuma etapa é carregada.
// (SCRUM-618: upsell_* fora — Carteira não é funil, o board dela não escreve
// em pipeline_entries.)
function StageChangedConfig({
  cfg,
  updateConfig,
}: {
  cfg: Record<string, unknown>;
  updateConfig: (updates: Record<string, unknown>) => void;
}) {
  const campanhaId = (cfg.campanha_id as string) || "";
  const selectedStages = (cfg.stages as string[]) || [];
  const isCampaign = !!campanhaId;

  const { data: pipelines } = useFunisDaOrg();
  const { data: campanhas } = useCampanhas();

  const legacySlug = ((cfg.pipe_type as string) || "").replace(/^pipe_/, "");
  const pipelineId =
    ((cfg.pipeline_id as string) || "") ||
    (legacySlug ? pipelines?.find((p) => p.slug === legacySlug)?.id ?? "" : "");

  const funis = sortPipelinesForNavigation(pipelines ?? []).filter((p) => (p.is_active !== false && isPipelineVisible(p)) || p.id === pipelineId);

  const { etapas } = useEtapasDoFunil(!isCampaign && pipelineId ? pipelineId : null);
  const { data: campanhaStages } = useCampanhaStages(
    isCampaign ? campanhaId : undefined
  );

  const stages = isCampaign
    ? (campanhaStages || []).map((s) => ({ id: s.id, legacyKey: s.id, name: s.name }))
    : etapas.map((e) => ({ id: e.id, legacyKey: e.stageKey, name: e.label }));

  const handlePipeChange = (value: string) => {
    const isCampanhaPipe = campanhas?.some((c) => c.id === value);
    if (isCampanhaPipe) {
      updateConfig({ pipe_type: "", pipeline_id: "", campanha_id: value, stages: [], from_stage: "", to_stage: "" });
    } else {
      // Sempre pipeline_id — funil de sistema incluso. `pipe_type` zera para a
      // config legada não continuar mandando um slug que pode divergir.
      updateConfig({ pipe_type: "", pipeline_id: value, campanha_id: "", stages: [], from_stage: "", to_stage: "" });
    }
  };

  const handleStageToggle = (stageId: string, legacyKey: string, checked: boolean) => {
    const current = selectedStages.filter((ref) => ref !== stageId && ref !== legacyKey);
    if (checked) {
      current.push(stageId);
    }
    updateConfig({ stages: current });
  };

  const currentPipeValue = isCampaign ? campanhaId : pipelineId || "__none__";

  return (
    <>
      <div className="space-y-2">
        <Label>Funil</Label>
        <Select
          value={currentPipeValue}
          onValueChange={handlePipeChange}
        >
          <SelectTrigger>
            <SelectValue placeholder="Selecione o funil" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel className="text-xs font-semibold text-muted-foreground uppercase">
                Funis
              </SelectLabel>
              {funis.map((p) => (
                <SelectItem key={p.id} value={p.id} disabled={!isPipelineVisible(p)}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectGroup>
            {campanhas && campanhas.length > 0 && (
              <SelectGroup>
                <SelectLabel className="text-xs font-semibold text-muted-foreground uppercase">
                  Campanhas
                </SelectLabel>
                {campanhas.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
      </div>

      {stages.length > 0 && (
        <div className="space-y-2">
          <Label>Etapas (selecione uma ou mais)</Label>
          <p className="text-xs text-muted-foreground">
            Se nenhuma for selecionada, dispara em qualquer etapa deste funil.
          </p>
          <div className="space-y-2 max-h-48 overflow-y-auto rounded-md border p-3">
            {stages.map((s) => (
              <label
                key={s.id}
                className="flex items-center gap-2 text-sm cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5"
              >
                <Checkbox
                  checked={selectedStages.includes(s.id) || selectedStages.includes(s.legacyKey)}
                  onCheckedChange={(checked) =>
                    handleStageToggle(s.id, s.legacyKey, checked === true)
                  }
                />
                {s.name}
              </label>
            ))}
          </div>
          {selectedStages.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {selectedStages.length} etapa(s) selecionada(s)
            </p>
          )}
        </div>
      )}

      <div className="p-3 rounded-lg bg-muted text-xs text-muted-foreground">
        Esta automação dispara quando um negócio entrar nas etapas selecionadas deste funil.
      </div>
    </>
  );
}

// ── Sub-componente para scheduled_date ("Antes de uma data") ──
// Alvo = data da reunião marcada de cada lead. Audiência = 1 pipe + etapa(s) + lista de disparos.

// SCRUM-627: mesmo colapso do StageChangedConfig — seletor por funil real
// (`pipelines` da org), gravando `pipeline_id`; `pipe_type` é só leitura
// legada e o fallback silencioso ("confirmacao" aqui) morreu.
function ScheduledDateConfig({
  cfg,
  updateConfig,
}: {
  cfg: Record<string, unknown>;
  updateConfig: (updates: Record<string, unknown>) => void;
}) {
  const selectedStages = (cfg.stages as string[]) || [];
  const dispatches = (cfg.dispatches as ScheduledDispatchItem[]) || [];

  const { data: pipelines } = useFunisDaOrg();

  const legacySlug = ((cfg.pipe_type as string) || "").replace(/^pipe_/, "");
  const pipelineId =
    ((cfg.pipeline_id as string) || "") ||
    (legacySlug ? pipelines?.find((p) => p.slug === legacySlug)?.id ?? "" : "");

  const funis = sortPipelinesForNavigation(pipelines ?? []).filter((p) => (p.is_active !== false && isPipelineVisible(p)) || p.id === pipelineId);

  const { etapas } = useEtapasDoFunil(pipelineId || null);
  const stages = etapas.map((e) => ({ id: e.id, legacyKey: e.stageKey, name: e.label }));

  const handlePipeChange = (value: string) => {
    updateConfig({ pipe_type: "", pipeline_id: value, stages: [] });
  };

  const handleStageToggle = (stageId: string, legacyKey: string, checked: boolean) => {
    const current = selectedStages.filter((ref) => ref !== stageId && ref !== legacyKey);
    if (checked) {
      current.push(stageId);
    }
    updateConfig({ stages: current });
  };

  const updateDispatch = (index: number, patch: Partial<ScheduledDispatchItem>) => {
    const next = dispatches.map((d, i) => (i === index ? { ...d, ...patch } : d));
    updateConfig({ dispatches: next });
  };

  const addDispatch = () => {
    const next: ScheduledDispatchItem[] = [
      ...dispatches,
      { anchor: "antes_da_reuniao", value: 1, unit: "days", send_time: "09:00" },
    ];
    updateConfig({ dispatches: next });
  };

  const removeDispatch = (index: number) => {
    updateConfig({ dispatches: dispatches.filter((_, i) => i !== index) });
  };

  const currentPipeValue = pipelineId || "__none__";

  return (
    <>
      <div className="space-y-2">
        <Label>Funil</Label>
        <Select value={currentPipeValue} onValueChange={handlePipeChange}>
          <SelectTrigger>
            <SelectValue placeholder="Selecione o funil" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel className="text-xs font-semibold text-muted-foreground uppercase">
                Funis
              </SelectLabel>
              {funis.map((p) => (
                <SelectItem key={p.id} value={p.id} disabled={!isPipelineVisible(p)}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>

      {stages.length > 0 && (
        <div className="space-y-2">
          <Label>Etapas (selecione uma ou mais)</Label>
          <p className="text-xs text-muted-foreground">
            Só leads nessas etapas, com reunião marcada, recebem. Vazio = qualquer etapa.
          </p>
          <div className="space-y-2 max-h-48 overflow-y-auto rounded-md border p-3">
            {stages.map((s) => (
              <label
                key={s.id}
                className="flex items-center gap-2 text-sm cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5"
              >
                <Checkbox
                  checked={selectedStages.includes(s.id) || selectedStages.includes(s.legacyKey)}
                  onCheckedChange={(checked) => handleStageToggle(s.id, s.legacyKey, checked === true)}
                />
                {s.name}
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <Label>Disparos</Label>
        <p className="text-xs text-muted-foreground">
          Cada disparo envia uma vez por lead, antes da reunião marcada dele.
        </p>
        <div className="space-y-2">
          {dispatches.map((d, i) => (
            <div key={i} className="flex items-end gap-2 rounded-md border p-2">
              <div className="space-y-1">
                <Label className="text-xs">Dias antes</Label>
                <Input
                  type="number"
                  min={0}
                  className="w-20"
                  value={d.anchor === "antes_da_reuniao" ? (d.value ?? "") : ""}
                  onChange={(e) =>
                    updateDispatch(i, { value: Number(e.target.value), unit: "days" })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Às</Label>
                <Input
                  type="time"
                  className="w-28"
                  value={d.send_time || "09:00"}
                  onChange={(e) => updateDispatch(i, { send_time: e.target.value })}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="ml-auto text-muted-foreground hover:text-destructive"
                onClick={() => removeDispatch(i)}
                aria-label="Remover disparo"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
        <Button type="button" variant="outline" size="sm" onClick={addDispatch} className="w-full">
          <Plus className="h-4 w-4 mr-1" /> Adicionar disparo
        </Button>
      </div>
    </>
  );
}

/** Dias da semana na ordem de leitura do Brasil (seg → dom). */
const DIAS_UTEIS: { key: string; label: string }[] = [
  { key: "seg", label: "Seg" },
  { key: "ter", label: "Ter" },
  { key: "qua", label: "Qua" },
  { key: "qui", label: "Qui" },
  { key: "sex", label: "Sex" },
  { key: "sab", label: "Sáb" },
  { key: "dom", label: "Dom" },
];

const HORARIO_COMERCIAL_PADRAO = {
  days: ["seg", "ter", "qua", "qui", "sex"],
  startTime: "08:00",
  endTime: "18:00",
  timezone: "America/Sao_Paulo",
};

/**
 * "Cliente aguardando resposta" — espelho do "Lead Não Respondeu" do lado da
 * empresa. A config é lida no servidor por `parseCompanyNoReplyConfig`
 * (supabase/functions/_shared/company-no-reply.ts), que FALHA FECHADO em
 * config incoerente: este painel só grava formas que aquele parser aceita.
 */
function CompanyNoReplyConfig({
  cfg,
  updateConfig,
}: {
  cfg: Record<string, unknown>;
  updateConfig: (updates: Record<string, unknown>) => void;
}) {
  const { data: pipelines } = useFunisDaOrg();
  const selectedIds = Array.isArray(cfg.pipeline_ids) ? (cfg.pipeline_ids as string[]) : [];
  const visiblePipelines = sortPipelinesForNavigation(pipelines || []).filter(
    (p) => (p.is_active && isPipelineVisible(p)) || selectedIds.includes(p.id),
  );
  const businessOnly = cfg.business_hours_only === true;
  const bh = {
    ...HORARIO_COMERCIAL_PADRAO,
    ...((cfg.business_hours && typeof cfg.business_hours === "object"
      ? cfg.business_hours
      : {}) as Partial<typeof HORARIO_COMERCIAL_PADRAO>),
  };
  const horarioInvalido = businessOnly && (bh.days.length === 0 || bh.startTime >= bh.endTime);

  const togglePipeline = (pipelineId: string, checked: boolean) => {
    updateConfig({
      pipeline_ids: checked
        ? [...selectedIds, pipelineId]
        : selectedIds.filter((id) => id !== pipelineId),
    });
  };
  const updateHours = (patch: Partial<typeof HORARIO_COMERCIAL_PADRAO>) =>
    updateConfig({ business_hours: { ...bh, ...patch } });
  const toggleDay = (day: string, checked: boolean) =>
    updateHours({
      days: checked
        ? DIAS_UTEIS.map((d) => d.key).filter((k) => k === day || bh.days.includes(k))
        : bh.days.filter((d) => d !== day),
    });

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="company-no-reply-timeout">Sem resposta há (horas)</Label>
        <Input
          id="company-no-reply-timeout"
          type="number"
          min={0.25}
          step={0.25}
          value={(cfg.timeout_hours as number) ?? 3}
          onChange={(e) => updateConfig({ timeout_hours: Number(e.target.value) })}
        />
        <p className="text-xs text-muted-foreground">
          Dispara quando o cliente escreveu e ninguém da equipe respondeu nesse
          prazo. Mensagem de automação, da IA ou que falhou no envio não conta
          como resposta. Se o cliente escrever de novo depois de respondido,
          começa uma nova espera.
        </p>
      </div>

      <div className="flex items-start justify-between gap-3 rounded-md border p-3">
        <div className="space-y-1">
          <Label htmlFor="company-no-reply-business">Contar só horário comercial</Label>
          <p className="text-xs text-muted-foreground">
            O prazo corre só dentro da janela abaixo. Ex.: 3h úteis a partir de
            sexta 17h vencem segunda 10h.
          </p>
        </div>
        <Switch
          id="company-no-reply-business"
          checked={businessOnly}
          onCheckedChange={(checked) =>
            updateConfig({
              business_hours_only: checked,
              ...(checked && !cfg.business_hours ? { business_hours: HORARIO_COMERCIAL_PADRAO } : {}),
            })
          }
        />
      </div>

      {businessOnly && (
        <div className="space-y-3 rounded-md border p-3">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Dias de atendimento">
            {DIAS_UTEIS.map((d) => (
              <label
                key={d.key}
                className="flex items-center gap-1.5 text-xs cursor-pointer rounded px-1.5 py-1 hover:bg-muted/50"
              >
                <Checkbox
                  checked={bh.days.includes(d.key)}
                  onCheckedChange={(checked) => toggleDay(d.key, checked === true)}
                  aria-label={d.label}
                />
                {d.label}
              </label>
            ))}
          </div>
          <div className="flex items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor="company-no-reply-start" className="text-xs">Das</Label>
              <Input
                id="company-no-reply-start"
                type="time"
                className="w-28"
                value={bh.startTime}
                onChange={(e) => updateHours({ startTime: e.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="company-no-reply-end" className="text-xs">Até</Label>
              <Input
                id="company-no-reply-end"
                type="time"
                className="w-28"
                value={bh.endTime}
                onChange={(e) => updateHours({ endTime: e.target.value })}
              />
            </div>
          </div>
          {horarioInvalido && (
            <p className="text-xs text-destructive" role="alert">
              Marque ao menos um dia e um horário de início antes do fim — com a
              janela inválida a automação não dispara.
            </p>
          )}
        </div>
      )}

      <div className="space-y-2">
        <Label>Funis (opcional)</Label>
        <p className="text-xs text-muted-foreground">
          Dispara só para leads com card em um dos funis marcados. Nenhum
          marcado = qualquer funil.
        </p>
        {visiblePipelines.length > 0 ? (
          <div className="space-y-1 max-h-48 overflow-y-auto rounded-md border p-3">
            {visiblePipelines.map((p) => (
              <label
                key={p.id}
                className="flex items-center gap-2 text-sm cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5"
              >
                <Checkbox
                  checked={selectedIds.includes(p.id)}
                  onCheckedChange={(checked) => togglePipeline(p.id, checked === true)}
                />
                {p.label}
                {!p.is_active && (
                  <span className="text-xs text-muted-foreground">(desativado)</span>
                )}
              </label>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Nenhum funil encontrado.</p>
        )}
      </div>
    </>
  );
}
