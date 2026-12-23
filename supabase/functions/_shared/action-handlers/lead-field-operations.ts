import type { ActionInput, ActionResult } from "./types.ts";

/**
 * Update a standard lead field (name, company, phone, etc.).
 * Expects params.fieldName and params.fieldValue (pre-resolved if using variable templates).
 */
export async function updateLeadField(input: ActionInput): Promise<ActionResult> {
  const { supabase, leadId, params } = input;

  if (!leadId) {
    return { success: false, error: "leadId is required for updateLeadField" };
  }

  const fieldName = params.fieldName as string | undefined;
  const fieldValue = (params.fieldValue as string) ?? "";

  if (!fieldName) {
    return { success: false, error: "No field name configured" };
  }

  // 🚨 O `error` PRECISA ser conferido. Sem isso o passo gravava `success` mesmo
  // quando o UPDATE era recusado — coluna inexistente, tipo incompatível, RLS —
  // e o histórico de execução mostrava verde sobre um lead que não mudou. É a
  // pior classe de defeito de automação: não há sintoma nenhum para o cliente
  // perceber. `fieldName` vem da configuração do nó e vira nome de coluna, então
  // erro de digitação é o caso COMUM, não o excepcional.
  //
  // ⚠️ `retryable: false` é deliberado. O executor trata `retryable !== false`
  // como "tentar de novo" (3 vezes, 30s/90s/270s) antes de matar a execução —
  // e nenhuma dessas causas melhora com espera: coluna que não existe continua
  // não existindo. Sem este campo, um nome de coluna errado penduraria a
  // execução por ~6,5 min antes de falhar. Falhar na hora deixa o motivo no
  // histórico imediatamente.
  const { error } = await supabase
    .from("leads")
    .update({ [fieldName]: fieldValue })
    .eq("id", leadId);

  if (error) {
    return {
      success: false,
      retryable: false,
      error: `Campo "${fieldName}" não foi atualizado: ${error.message}`,
    };
  }

  return {
    success: true,
    message: `Field "${fieldName}" updated`,
    data: { fieldName, fieldValue },
  };
}

/**
 * Update a custom field value for a lead.
 * Expects params.customFieldName and params.customFieldValue (pre-resolved).
 */
export async function updateCustomField(input: ActionInput): Promise<ActionResult> {
  const { supabase, organizationId, leadId, params } = input;

  if (!leadId) {
    return { success: false, error: "leadId is required for updateCustomField" };
  }

  const fieldName = params.customFieldName as string | undefined;
  const fieldValue = (params.customFieldValue as string) ?? "";

  if (!fieldName) {
    return { success: false, error: "No custom field name configured" };
  }

  // Find custom field definition for this org
  const { data: field } = await supabase
    .from("lead_custom_fields")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("field_name", fieldName)
    .maybeSingle();

  if (!field) {
    return { success: false, error: `Custom field "${fieldName}" not found` };
  }

  // Mesmo defeito de `updateLeadField`, e este é o que TEM usuário: em produção
  // `update_custom_field` aparece em 2 workflows (1 ATIVO) e `update_lead_field`
  // em nenhum. Conferir só a existência da definição do campo (acima) não basta
  // — o upsert ainda pode ser recusado por RLS ou por tipo, e sem ler o `error`
  // o passo ficava VERDE sobre um valor que não foi gravado.
  const { error } = await supabase.from("lead_custom_field_values").upsert(
    {
      lead_id: leadId,
      field_id: field.id,
      value: fieldValue,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "lead_id,field_id" },
  );

  if (error) {
    return {
      success: false,
      retryable: false,
      error: `Campo personalizado "${fieldName}" não foi gravado: ${error.message}`,
    };
  }

  return { success: true, message: `Custom field "${fieldName}" updated to "${fieldValue}"` };
}

/**
 * Update lead rating (0-10 clamped).
 * Expects params.ratingValue (number or string).
 */
export async function updateRating(input: ActionInput): Promise<ActionResult> {
  const { supabase, leadId, params } = input;

  if (!leadId) {
    return { success: false, error: "leadId is required for updateRating" };
  }

  const rating = Number(params.ratingValue ?? 0);
  const clamped = Math.min(10, Math.max(0, rating));

  // Terceiro irmão com o mesmo buraco. A ação está DESCONTINUADA no catálogo
  // (`update_rating`), mas o executor continua atendendo nó já salvo — então
  // enquanto ele responde, tem de responder a verdade.
  const { error } = await supabase.from("leads").update({ rating: clamped }).eq("id", leadId);

  if (error) {
    return { success: false, retryable: false, error: `Rating não foi atualizado: ${error.message}` };
  }

  return { success: true, message: `Rating updated to ${clamped}` };
}
