/**
 * Destino de um envio de WhatsApp — a regra única do BACKEND.
 *
 * Por que existe: `normalizeBrazilianPhone` (whatsapp-dispatch) só fazia
 * `if (!startsWith("55")) "55" + n`. Isso acerta celular com 9 e fixo, mas:
 *   - número INTERNACIONAL (+1, +351, +595, +54…) ganhava um 55 na frente e virava
 *     outro número, brasileiro e errado;
 *   - celular ANTIGO (DDD + 8 dígitos começando em 6–9) saía sem o nono dígito;
 *   - celular de DDD 55 (Santa Maria/RS, 11 dígitos começando em 55) não ganhava o
 *     DDI, por a regra decidir pelo prefixo e não pelo comprimento.
 *
 * O front (`formatPhoneForWhatsApp`) já acertava os três primeiros, mas recusava
 * internacional. Esta função é a mesma regra, com o internacional resolvido.
 * Há teste de paridade com o front (tests/unit/telefone-destino-paridade.test.ts).
 *
 * ⚠️ NÃO é a chave de busca. `normalize_brazilian_phone` (SQL) e seus espelhos
 * continuam como estão: a chave põe um 9 em todo número de 10 dígitos, mas é
 * consistente em todas as tabelas, então o casamento funciona. Mudá-la pede
 * backfill global (~45 funções, 8 índices únicos). Aqui se decide só PARA ONDE
 * a mensagem vai.
 */

/** DDDs que existem no Brasil (Anatel). Mesma lista do front. */
const DDDS_BR = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19,
  21, 22, 24, 27, 28,
  31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48, 49,
  51, 53, 54, 55,
  61, 62, 63, 64, 65, 66, 67, 68, 69,
  71, 73, 74, 75, 77, 79,
  81, 82, 83, 84, 85, 86, 87, 88, 89,
  91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/**
 * Países aceitos SEM o "+": DDI → comprimentos totais válidos (DDI + nacional).
 * Sem o "+" o número é ambíguo, então só entra quem tem DDI e tamanho de país
 * conhecido; o resto cai no caminho de hoje. Com "+" vale qualquer DDI (E.164).
 */
const PAISES_SEM_MAIS: ReadonlyArray<readonly [ddi: string, tamanhos: readonly number[]]> = [
  ["351", [12]], // Portugal
  ["595", [12]], // Paraguai
  ["598", [11, 12]], // Uruguai
  ["591", [11]], // Bolívia
  ["593", [12]], // Equador
  ["54", [12, 13]], // Argentina (13 com o 9 do móvel)
  ["56", [11]], // Chile
  ["57", [12]], // Colômbia
  ["58", [12]], // Venezuela
  ["51", [11]], // Peru
  ["52", [12, 13]], // México
  ["34", [11]], // Espanha
  ["44", [12]], // Reino Unido
  ["49", [12, 13]], // Alemanha
  ["39", [11, 12]], // Itália
  ["33", [11]], // França
];

/** EUA/Canadá sem "+": 1 + código de área (2–9…) + 7 dígitos. */
const NANP = /^1[2-9]\d{2}[2-9]\d{6}$/;

export type TipoDeTelefone = "celular" | "celular_antigo" | "fixo" | "internacional" | "invalido";

export interface AnaliseDeTelefone {
  tipo: TipoDeTelefone;
  /** Dígitos para o provider (`55…` no BR, o número inteiro no internacional); `null` se inválido. */
  destino: string | null;
}

const INVALIDO: AnaliseDeTelefone = { tipo: "invalido", destino: null };

function analisarBrasileiro(digitos: string): AnaliseDeTelefone {
  let d = digitos;
  // "55" na frente só é DDI quando o tamanho não cabe num número local:
  // 12 = 55 + DDD + 8; 13 = 55 + DDD + 9. Com 11 dígitos é DDD 55.
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) d = d.slice(2);
  // DDD às vezes vem discado como "011".
  if (d.startsWith("0")) d = d.slice(1);

  if (d.length === 10) {
    if (!DDDS_BR.has(Number(d.slice(0, 2)))) return INVALIDO;
    const primeiro = d[2];
    // Fixo (2–5): o 9 mudaria o destino. WhatsApp Business também roda em fixo.
    if (primeiro >= "2" && primeiro <= "5") return { tipo: "fixo", destino: `55${d}` };
    // Celular no formato antigo (6–9): recebe o nono dígito.
    if (primeiro >= "6" && primeiro <= "9") {
      return { tipo: "celular_antigo", destino: `55${d.slice(0, 2)}9${d.slice(2)}` };
    }
    return INVALIDO;
  }
  if (d.length === 11) {
    if (!DDDS_BR.has(Number(d.slice(0, 2))) || d[2] !== "9") return INVALIDO;
    return { tipo: "celular", destino: `55${d}` };
  }
  return INVALIDO;
}

function analisarInternacional(digitos: string, comMais: boolean): AnaliseDeTelefone {
  if (comMais) {
    // E.164: no máximo 15 dígitos; menos de 8 não é número de lugar nenhum.
    return digitos.length >= 8 && digitos.length <= 15 ? { tipo: "internacional", destino: digitos } : INVALIDO;
  }
  if (NANP.test(digitos)) return { tipo: "internacional", destino: digitos };
  for (const [ddi, tamanhos] of PAISES_SEM_MAIS) {
    if (digitos.startsWith(ddi) && tamanhos.includes(digitos.length)) {
      return { tipo: "internacional", destino: digitos };
    }
  }
  return INVALIDO;
}

/** Classifica o número e devolve o destino. Nunca lança; lixo vira `invalido`. */
export function analisarTelefone(raw: string | null | undefined): AnaliseDeTelefone {
  if (!raw) return INVALIDO;
  const texto = String(raw).trim();
  const comMais = texto.startsWith("+");
  const digitos = texto.replace(/\D/g, "");
  if (!digitos) return INVALIDO;

  // "+55…" é Brasil; qualquer outro "+" é internacional e não passa pela regra BR.
  if (comMais && !digitos.startsWith("55")) return analisarInternacional(digitos, true);

  const br = analisarBrasileiro(digitos);
  if (br.destino) return br;
  // "+55" que não fecha como número BR é inválido, não internacional.
  if (comMais) return INVALIDO;
  return analisarInternacional(digitos, false);
}

/** Atalho: só o destino (`null` quando o número não fecha em nenhuma regra). */
export function destinoWhatsApp(raw: string | null | undefined): string | null {
  return analisarTelefone(raw).destino;
}

// ─── Flag por org ──────────────────────────────────────────────────────────

/** `organizations.feature_flags`: liga a regra nova de destino para a org. */
export const FLAG_TELEFONE_DESTINO_CORRETO = "telefone_destino_correto";

/** O pedaço do cliente Supabase que a leitura usa (aceita o real e os falsos de teste). */
interface ClienteDeFlags {
  from(tabela: string): {
    select(colunas: string): {
      eq(coluna: string, valor: string): { maybeSingle(): PromiseLike<{ data: unknown }> };
    };
  };
}

const TTL_MS = 60_000;
const cache = new Map<string, { valor: boolean; ate: number }>();

/** Só para teste. */
export function limparCacheDaFlagDeDestino(): void {
  cache.clear();
}

/**
 * A org usa a regra nova de destino? `=== true` ESTRITO e fail-closed: sem
 * `organizationId`, com erro de leitura ou com a chave ausente, vale a regra de
 * sempre. Cache de 60 s por org: o worker de agendadas e os disparos chamam isto
 * por mensagem, e uma ida ao banco por envio não se justifica para uma flag.
 */
export async function destinoCorretoAtivo(
  supabase: unknown,
  organizationId: string | null | undefined,
  agora: number = Date.now(),
): Promise<boolean> {
  if (!organizationId) return false;
  const hit = cache.get(organizationId);
  if (hit && hit.ate > agora) return hit.valor;
  let valor = false;
  try {
    const { data } = await (supabase as ClienteDeFlags)
      .from("organizations")
      .select("feature_flags")
      .eq("id", organizationId)
      .maybeSingle();
    const flags = ((data as { feature_flags?: unknown } | null)?.feature_flags ?? {}) as Record<string, unknown>;
    valor = flags[FLAG_TELEFONE_DESTINO_CORRETO] === true;
  } catch (err) {
    console.warn("[destino-whatsapp] leitura da flag falhou:", (err as Error)?.message);
    return false;
  }
  cache.set(organizationId, { valor, ate: agora + TTL_MS });
  return valor;
}

/**
 * Destino do envio para esta org. Com a flag ligada usa a regra nova; se ela não
 * fecha o número (lixo), devolve o que `legado` daria — a regra nova nunca
 * piora um envio que hoje sai, só corrige os que saem errados.
 */
export async function resolverDestino(
  supabase: unknown,
  organizationId: string | null | undefined,
  raw: string | null | undefined,
  legado: (raw: string | null | undefined) => string | null,
): Promise<string | null> {
  // Sem um dígito não há número a corrigir: recusa pela regra antiga, sem ir ao
  // banco (lead sem telefone é recusado "sem tocar no banco" — contrato testado).
  if (!raw || !/\d/.test(raw)) return legado(raw);
  if (await destinoCorretoAtivo(supabase, organizationId)) {
    const novo = destinoWhatsApp(raw);
    if (novo) return novo;
  }
  return legado(raw);
}
