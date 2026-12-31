/**
 * Duas regressões travadas aqui.
 *
 * 1) O chat "não carregava todas as mensagens". Causa: a mesma pessoa tem
 *    mensagens gravadas em >1 formato de `phone_number` (webhook inbound =
 *    `55…`; primeiro outbound = `lead.phone` cru, muitas vezes SEM `55`). A
 *    query antiga fazia `.eq("phone_number", phoneNumber)` — match EXATO — e
 *    devolvia só a metade da thread que casava o formato passado. Fix: filtrar
 *    por `normalized_phone` (identidade única).
 *
 * 2) O chat "não busca as mensagens anteriores". Causa: a query pedia
 *    `order(timestamp, asc)` SEM `.limit()`, e o PostgREST de prod
 *    (`max_rows = 1000`) cortava em silêncio — sobravam as 1000 mensagens mais
 *    ANTIGAS e a conversa congelava numa data passada. Fix: janela DESC +
 *    `.limit()` + reverse, ancorada na mensagem mais recente.
 *
 * 3) "As mensagens somem quando a instância é excluída". Causa: a FK era
 *    `ON DELETE SET NULL` e a query filtrava `.eq("instance_id", <viva>)`, então
 *    a conversa inteira saía da tela. Fix: filtrar pelo CONJUNTO de ids do chip
 *    — que depende da migration (apply manual) e degrada pra instância viva
 *    enquanto ela não estiver em prod. Os dois estados estão cobertos abaixo.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Builder supabase inspecionável — cadeia:
// from().select().eq().in().eq().order().order().limit()
const queryResult: { data: unknown[]; error: unknown } = { data: [], error: null };
const builder = {
  select: vi.fn(() => builder),
  eq: vi.fn(() => builder),
  in: vi.fn(() => builder),
  order: vi.fn(() => builder),
  limit: vi.fn(() => builder),
  or: vi.fn(() => builder),
  then: (resolve: (value: typeof queryResult) => unknown) => Promise.resolve(queryResult).then(resolve),
};
const fromMock = vi.fn((..._args: unknown[]) => builder);
const rpcResult: { data: unknown; error: unknown } = { data: null, error: null };
const rpcMock = vi.fn((..._args: unknown[]) => Promise.resolve(rpcResult));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (...a: unknown[]) => fromMock(...a),
    rpc: (...a: unknown[]) => rpcMock(...a),
  },
}));

const apagadoMock = vi.fn(async (..._a: unknown[]): Promise<string | null> => null);
vi.mock("./historicoApagado", async (original) => ({
  ...(await original<typeof import("./historicoApagado")>()),
  buscarHistoricoApagadoAte: (...a: unknown[]) => apagadoMock(...a),
}));

import {
  fetchConversationMessages,
  WHATSAPP_MESSAGE_COLUMNS,
  MESSAGE_PAGE_SIZE,
} from "./whatsappMessagesQuery";
import { clearChipInstanceIdsCache } from "./chipInstanceIds";

beforeEach(() => {
  queryResult.data = [];
  queryResult.error = null;
  rpcResult.data = null;
  rpcResult.error = null;
  fromMock.mockClear();
  rpcMock.mockClear();
  builder.select.mockClear();
  builder.eq.mockClear();
  builder.in.mockClear();
  builder.order.mockClear();
  builder.limit.mockClear();
  clearChipInstanceIdsCache();
});

/** Todos os `.eq(col, val)` chamados, como pares [col, val]. */
function eqCalls(): Array<[string, unknown]> {
  return builder.eq.mock.calls as Array<[string, unknown]>;
}

/** Valores passados no `.in("instance_id", …)`. */
function instanceIdFilter(): unknown {
  const call = (builder.in.mock.calls as Array<[string, unknown]>).find(
    ([col]) => col === "instance_id",
  );
  return call?.[1];
}

describe("fetchConversationMessages — filtro por telefone normalizado", () => {
  it("filtra por normalized_phone e NUNCA por phone_number cru", async () => {
    await fetchConversationMessages({
      organizationId: "org-1",
      instanceId: "inst-1",
      phoneNumber: "5515992486581",
    });

    expect(fromMock).toHaveBeenCalledWith("whatsapp_messages");
    expect(builder.select).toHaveBeenCalledWith(WHATSAPP_MESSAGE_COLUMNS);

    const cols = eqCalls().map(([c]) => c);
    expect(cols).toContain("normalized_phone");
    // O bug era filtrar por phone_number exato — garante que não volta.
    expect(cols).not.toContain("phone_number");
    expect(eqCalls()).toContainEqual(["organization_id", "org-1"]);
    // Instância saiu do `.eq` e virou conjunto — nunca pode voltar pro igual.
    expect(cols).not.toContain("instance_id");
    expect(instanceIdFilter()).toEqual(["inst-1"]);
  });

  it("formatos divergentes (com/sem 55, com/sem 9º dígito) colapsam no MESMO filtro", async () => {
    const formats = [
      "5515992486581", // 55 + DDD + 9 + número (webhook)
      "15992486581", // sem 55 (lead.phone cru)
      "+55 (15) 99248-6581", // formatado
      "1592486581", // 10 dígitos, sem o 9º → normaliza pra 15992486581
    ];

    const normalizedValues: unknown[] = [];
    for (const phone of formats) {
      builder.eq.mockClear();
      await fetchConversationMessages({
        organizationId: "org-1",
        instanceId: "inst-1",
        phoneNumber: phone,
      });
      const normEq = eqCalls().find(([c]) => c === "normalized_phone");
      normalizedValues.push(normEq?.[1]);
    }

    // Todos os formatos precisam produzir o mesmo valor de filtro.
    expect(new Set(normalizedValues).size).toBe(1);
    expect(normalizedValues[0]).toBe("15992486581");
  });

  it("telefone vazio/inválido não consulta e devolve []", async () => {
    const res = await fetchConversationMessages({
      organizationId: "org-1",
      instanceId: "inst-1",
      phoneNumber: "   ",
    });
    expect(res).toEqual([]);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("propaga erro do supabase", async () => {
    queryResult.error = new Error("boom");
    await expect(
      fetchConversationMessages({
        organizationId: "org-1",
        instanceId: "inst-1",
        phoneNumber: "5515992486581",
      }),
    ).rejects.toThrow("boom");
  });
});

describe("fetchConversationMessages — janela ancorada nas mensagens recentes", () => {
  it("pede DESC com limite explícito (o teto do PostgREST não pode ser implícito)", async () => {
    await fetchConversationMessages({
      organizationId: "org-1",
      instanceId: "inst-1",
      phoneNumber: "5515992486581",
    });

    // O bug era `ascending: true` sem limite: o gateway cortava em 1000 e
    // sobravam as MAIS ANTIGAS.
    expect(builder.order).toHaveBeenCalledWith("timestamp", { ascending: false });
    expect(builder.order).not.toHaveBeenCalledWith("timestamp", { ascending: true });
    expect(builder.limit).toHaveBeenCalledWith(MESSAGE_PAGE_SIZE);
    expect(MESSAGE_PAGE_SIZE).toBeLessThanOrEqual(1000);
  });

  it("desempata por id — sem isso a fronteira da janela varia entre refetches", async () => {
    await fetchConversationMessages({
      organizationId: "org-1",
      instanceId: "inst-1",
      phoneNumber: "5515992486581",
    });

    expect(builder.order).toHaveBeenCalledWith("id", { ascending: false });
    // A ordem dos critérios importa: timestamp primeiro, id desempata.
    const orderedCols = builder.order.mock.calls.map((c) => (c as unknown[])[0]);
    expect(orderedCols).toEqual(["timestamp", "id"]);
  });

  it("devolve em ordem ascendente — a UI assume cronológico", async () => {
    // O servidor devolve DESC (mais recente primeiro).
    queryResult.data = [
      { id: "c", timestamp: "2026-08-06T10:00:00Z" },
      { id: "b", timestamp: "2026-08-05T10:00:00Z" },
      { id: "a", timestamp: "2026-08-04T10:00:00Z" },
    ];

    const res = await fetchConversationMessages({
      organizationId: "org-1",
      instanceId: "inst-1",
      phoneNumber: "5515992486581",
    });

    expect(res.map((m) => (m as unknown as { id: string }).id)).toEqual(["a", "b", "c"]);
  });

  it("data nula não explode", async () => {
    queryResult.data = null as unknown as unknown[];
    const res = await fetchConversationMessages({
      organizationId: "org-1",
      instanceId: "inst-1",
      phoneNumber: "5515992486581",
    });
    expect(res).toEqual([]);
  });
});

describe("fetchConversationMessages — thread por chip, não por instância", () => {
  it("varre a instância viva MAIS as excluídas do mesmo chip", async () => {
    rpcResult.data = ["inst-1", "morta-a", "morta-b"];

    await fetchConversationMessages({
      organizationId: "org-1",
      instanceId: "inst-1",
      phoneNumber: "5515992486581",
    });

    expect(rpcMock).toHaveBeenCalledWith("whatsapp_chip_instance_ids", {
      p_org: "org-1",
      p_instance: "inst-1",
    });
    expect(instanceIdFilter()).toEqual(["inst-1", "morta-a", "morta-b"]);
  });

  it("RPC ausente em prod (deploy-order) NÃO derruba a thread — cai na instância viva", async () => {
    // É o estado real entre o merge do front e o apply manual da migration.
    rpcResult.error = { message: 'function whatsapp_chip_instance_ids does not exist' };
    queryResult.data = [{ id: "a", timestamp: "2026-08-04T10:00:00Z" }];

    const res = await fetchConversationMessages({
      organizationId: "org-1",
      instanceId: "inst-1",
      phoneNumber: "5515992486581",
    });

    expect(instanceIdFilter()).toEqual(["inst-1"]);
    expect(res).toHaveLength(1);
  });

  it("tolerar a falha do chip não pode virar tolerar falha de mensagem", async () => {
    rpcResult.error = { message: "boom" };
    queryResult.error = new Error("query morreu");

    await expect(
      fetchConversationMessages({
        organizationId: "org-1",
        instanceId: "inst-1",
        phoneNumber: "5515992486581",
      }),
    ).rejects.toThrow("query morreu");
  });
});

describe('UAZAPI persisted message actions', () => {
  it('requests the metadata needed after reload, not only realtime updates', async () => {
    queryResult.data = [{ id: 'reaction-row', timestamp: '2026-09-11T12:00:00Z', reactions: [{ emoji: '🧪', from: 'me', count: 1 }], edited: true }];
    queryResult.error = null;
    const rows = await fetchConversationMessages({ organizationId: 'org', instanceId: 'instance', phoneNumber: '5511999999999' });
    for (const column of ['reactions', 'edited', 'pinned_at', 'deleted_at']) expect(WHATSAPP_MESSAGE_COLUMNS.split(', ').includes(column)).toBe(true);
    expect(rows[0]).toMatchObject({ reactions: [{ emoji: '🧪', from: 'me', count: 1 }], edited: true });
  });
});

describe('nome original do documento (Chamado f6fc3c9e)', () => {
  it('projeta media_file_name: o raw_payload some em 14 dias, a coluna não', () => {
    expect(WHATSAPP_MESSAGE_COLUMNS.split(', ')).toContain('media_file_name');
  });
});

describe('menção em grupo (Chamado 6885e65d)', () => {
  it('projeta os LIDs citados e o LID do remetente, sem trazer o raw_payload inteiro', () => {
    const columns = WHATSAPP_MESSAGE_COLUMNS.split(', ');
    expect(columns).toContain('uazapi_mentioned_jids:raw_payload->content->contextInfo->mentionedJID');
    expect(columns).toContain('uazapi_sender_lid:raw_payload->>sender_lid');
    expect(columns).not.toContain('raw_payload');
  });
});

describe('cursor pagination', () => {
  it('preserves microseconds and applies a strict UUID tie-breaker', async () => {
    const timestamp = '2026-09-11T12:00:00.123456+00:00';
    const id = '11111111-1111-4111-8111-111111111111';
    await fetchConversationMessages({ organizationId: 'org', instanceId: 'chip', phoneNumber: '4891005289', before: { timestamp, id } });
    expect(builder.or).toHaveBeenLastCalledWith(`timestamp.lt.${timestamp},and(timestamp.eq.${timestamp},id.lt.${id})`);
  });
  it('rejects filter injection in a cursor', async () => {
    await expect(fetchConversationMessages({ organizationId: 'org', instanceId: 'chip', phoneNumber: '4891005289', before: { timestamp: '2026-09-11),id.gt.0', id: '11111111-1111-4111-8111-111111111111' } })).rejects.toThrow('Cursor inválido');
  });
});

describe("conversa apagada que voltou", () => {
  const params = { organizationId: "org-1", instanceId: "inst-1", phoneNumber: "5515992486581" };
  const antiga = { id: "a", timestamp: "2026-12-01T10:00:00Z" };
  const nova = { id: "b", timestamp: "2026-12-03T10:00:00Z" };

  it("mostra só o que chegou depois da exclusão", async () => {
    queryResult.data = [nova, antiga];
    apagadoMock.mockResolvedValueOnce("2026-12-02T00:00:00Z");
    expect((await fetchConversationMessages(params)).map((m) => m.id)).toEqual(["b"]);
  });

  it("se a data da exclusão não puder ser lida, falha em vez de mostrar o apagado", async () => {
    queryResult.data = [nova, antiga];
    apagadoMock.mockRejectedValueOnce(new Error("rede"));
    await expect(fetchConversationMessages(params)).rejects.toThrow("rede");
  });
});
