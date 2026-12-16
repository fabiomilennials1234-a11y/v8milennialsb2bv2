// @vitest-environment node
import { describe, it, expect } from "vitest";
import { createMockSupabase } from "../../helpers/supabase-mock";
import {
  updateLeadField,
  updateCustomField,
  updateRating,
} from "../../../supabase/functions/_shared/action-handlers/lead-field-operations";
import type { ActionInput } from "../../../supabase/functions/_shared/action-handlers/types";

function makeInput(params: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): ActionInput {
  const { sb } = createMockSupabase();
  return {
    supabase: sb,
    organizationId: "org-1",
    leadId: "lead-1",
    conversationId: null,
    params,
    ...overrides,
  };
}

// ─── updateLeadField ──────────────────────────────────────────────────────

describe("updateLeadField", () => {
  it("returns error when fieldName missing", async () => {
    const result = await updateLeadField(makeInput({ fieldValue: "foo" }));
    expect(result.success).toBe(false);
    expect(result.error).toContain("field");
  });

  it("returns error when leadId is null", async () => {
    const result = await updateLeadField(makeInput({ fieldName: "company", fieldValue: "Acme" }, { leadId: null }));
    expect(result.success).toBe(false);
  });

  it("updates the lead field and returns success", async () => {
    const { sb } = createMockSupabase();
    const result = await updateLeadField({
      supabase: sb,
      organizationId: "org-1",
      leadId: "lead-1",
      conversationId: null,
      params: { fieldName: "company", fieldValue: "Acme Corp" },
    });

    expect(result.success).toBe(true);
    expect(result.message).toContain("company");
    expect(result.data).toMatchObject({ fieldName: "company", fieldValue: "Acme Corp" });
  });

  it("handles empty fieldValue (sets to empty string)", async () => {
    const result = await updateLeadField(makeInput({ fieldName: "notes" }));
    expect(result.success).toBe(true);
    expect(result.data?.fieldValue).toBe("");
  });

  /**
   * A regressão que importa: `fieldName` vem da configuração do nó e vira NOME
   * DE COLUNA. Errar o nome é o caso comum, não o excepcional — e até 15/12/2026
   * o handler ignorava o `error` do UPDATE e devolvia `success: true` mesmo
   * assim. O passo ficava VERDE no histórico de execução sobre um lead que não
   * mudou: defeito sem sintoma nenhum para o cliente perceber.
   */
  it("devolve FALHA quando o UPDATE é recusado — nunca sucesso sobre nada", async () => {
    const { sb, mockUpdateError } = createMockSupabase();
    mockUpdateError("leads", { code: "42703", message: 'column "faturamnto" does not exist' });

    const result = await updateLeadField({
      supabase: sb,
      organizationId: "org-1",
      leadId: "lead-1",
      conversationId: null,
      params: { fieldName: "faturamnto", fieldValue: "100000" },
    });

    expect(result.success).toBe(false);
    // O nome do campo precisa estar na mensagem: é ele que o autor digitou errado.
    expect(result.error).toContain("faturamnto");
    expect(result.error).toContain("does not exist");
    // Coluna que não existe não passa a existir na 3ª tentativa: sem isto o
    // executor pendura a execução por ~6,5 min (30s/90s/270s) antes de matá-la.
    expect(result.retryable).toBe(false);
  });
});

// ─── updateCustomField ────────────────────────────────────────────────────

describe("updateCustomField", () => {
  it("returns error when customFieldName missing", async () => {
    const result = await updateCustomField(makeInput({ customFieldValue: "bar" }));
    expect(result.success).toBe(false);
    expect(result.error).toContain("field");
  });

  it("returns error when leadId is null", async () => {
    const result = await updateCustomField(makeInput({ customFieldName: "cargo" }, { leadId: null }));
    expect(result.success).toBe(false);
  });

  it("returns error when custom field definition not found in org", async () => {
    const { sb, mockTable } = createMockSupabase();
    mockTable("lead_custom_fields", []);

    const result = await updateCustomField({
      supabase: sb,
      organizationId: "org-1",
      leadId: "lead-1",
      conversationId: null,
      params: { customFieldName: "cargo", customFieldValue: "CTO" },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("cargo");
    expect(result.error).toContain("not found");
  });

  it("upserts custom field value when field definition exists", async () => {
    const { sb, mockTable, getInserted } = createMockSupabase();
    mockTable("lead_custom_fields", [
      { id: "cf-1", organization_id: "org-1", field_name: "cargo" },
    ]);

    const result = await updateCustomField({
      supabase: sb,
      organizationId: "org-1",
      leadId: "lead-1",
      conversationId: null,
      params: { customFieldName: "cargo", customFieldValue: "CTO" },
    });

    expect(result.success).toBe(true);
    expect(result.message).toContain("cargo");
    const upserted = getInserted("lead_custom_field_values");
    expect(upserted.length).toBe(1);
    expect(upserted[0]).toMatchObject({ lead_id: "lead-1", field_id: "cf-1", value: "CTO" });
  });

  /**
   * O MESMO defeito de `updateLeadField`, e este é o que tem usuário: em
   * produção `update_custom_field` aparece em 2 workflows (1 ATIVO) e
   * `update_lead_field` em nenhum. Achar a definição do campo não prova que o
   * valor foi gravado — RLS ou tipo ainda recusam o upsert, e sem ler o `error`
   * o passo ficava VERDE sobre um valor que não entrou.
   */
  it("devolve FALHA quando o upsert é recusado — achar o campo não é gravar", async () => {
    const { sb, mockTable, mockInsertError } = createMockSupabase();
    mockTable("lead_custom_fields", [
      { id: "cf-1", organization_id: "org-1", field_name: "cargo" },
    ]);
    mockInsertError("lead_custom_field_values", {
      code: "42501",
      message: "new row violates row-level security policy",
    });

    const result = await updateCustomField({
      supabase: sb,
      organizationId: "org-1",
      leadId: "lead-1",
      conversationId: null,
      params: { customFieldName: "cargo", customFieldValue: "CTO" },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("cargo");
    expect(result.error).toContain("row-level security");
    expect(result.retryable).toBe(false);
  });
});

// ─── updateRating ─────────────────────────────────────────────────────────

describe("updateRating", () => {
  it("returns error when leadId is null", async () => {
    const result = await updateRating(makeInput({ ratingValue: 5 }, { leadId: null }));
    expect(result.success).toBe(false);
  });

  it("updates rating and returns success", async () => {
    const { sb } = createMockSupabase();
    const result = await updateRating({
      supabase: sb,
      organizationId: "org-1",
      leadId: "lead-1",
      conversationId: null,
      params: { ratingValue: 7 },
    });

    expect(result.success).toBe(true);
    expect(result.message).toContain("7");
  });

  it("clamps rating to 0-10 range — above 10", async () => {
    const result = await updateRating(makeInput({ ratingValue: 15 }));
    expect(result.success).toBe(true);
    expect(result.message).toContain("10");
  });

  it("clamps rating to 0-10 range — below 0", async () => {
    const result = await updateRating(makeInput({ ratingValue: -3 }));
    expect(result.success).toBe(true);
    expect(result.message).toContain("0");
  });

  it("defaults to 0 when ratingValue is undefined", async () => {
    const result = await updateRating(makeInput({}));
    expect(result.success).toBe(true);
    expect(result.message).toContain("0");
  });

  /**
   * Terceiro irmão com o mesmo buraco. A ação está descontinuada no catálogo,
   * mas o executor continua atendendo nó já salvo — e enquanto responde, tem de
   * responder a verdade.
   */
  it("devolve FALHA quando o UPDATE do rating é recusado", async () => {
    const { sb, mockUpdateError } = createMockSupabase();
    mockUpdateError("leads", { code: "42501", message: "permission denied for table leads" });

    const result = await updateRating({
      supabase: sb,
      organizationId: "org-1",
      leadId: "lead-1",
      conversationId: null,
      params: { ratingValue: 7 },
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain("permission denied");
    expect(result.retryable).toBe(false);
  });
});
