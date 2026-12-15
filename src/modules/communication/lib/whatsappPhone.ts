/** DDDs que existem no Brasil (Anatel). Fora dessa lista não há como discar. */
const BR_AREA_CODES = new Set([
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

/** Flag de org `telefone_destino_correto` (Café Jurerê). Ver `supabase/functions/_shared/phone/destino-whatsapp.ts`. */
export const FLAG_TELEFONE_DESTINO_CORRETO = "telefone_destino_correto";

export interface OpcoesDeDestino {
  /** Com a flag ligada: número internacional deixa de ser recusado. */
  internacional?: boolean;
}

export type TipoDeTelefone = "celular" | "celular_antigo" | "fixo" | "internacional" | "invalido";

export interface AnaliseDeTelefone {
  tipo: TipoDeTelefone;
  destino: string | null;
}

/** Países aceitos SEM "+": DDI → tamanhos totais válidos. Espelho do backend. */
const PAISES_SEM_MAIS: ReadonlyArray<readonly [ddi: string, tamanhos: readonly number[]]> = [
  ['351', [12]], ['595', [12]], ['598', [11, 12]], ['591', [11]], ['593', [12]],
  ['54', [12, 13]], ['56', [11]], ['57', [12]], ['58', [12]], ['51', [11]],
  ['52', [12, 13]], ['34', [11]], ['44', [12]], ['49', [12, 13]], ['39', [11, 12]], ['33', [11]],
];
const NANP = /^1[2-9]\d{2}[2-9]\d{6}$/;
const INVALIDO: AnaliseDeTelefone = { tipo: 'invalido', destino: null };

function analisarBrasileiro(digitos: string): AnaliseDeTelefone {
  let d = digitos;
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) {
    if (!BR_AREA_CODES.has(Number(d.slice(0, 2)))) return INVALIDO;
    const primeiro = d[2];
    if (primeiro >= '2' && primeiro <= '5') return { tipo: 'fixo', destino: `55${d}` };
    if (primeiro >= '6' && primeiro <= '9') {
      return { tipo: 'celular_antigo', destino: `55${d.slice(0, 2)}9${d.slice(2)}` };
    }
    return INVALIDO;
  }
  if (d.length === 11) {
    if (!BR_AREA_CODES.has(Number(d.slice(0, 2))) || d[2] !== '9') return INVALIDO;
    return { tipo: 'celular', destino: `55${d}` };
  }
  return INVALIDO;
}

function analisarInternacional(digitos: string, comMais: boolean): AnaliseDeTelefone {
  if (comMais) {
    return digitos.length >= 8 && digitos.length <= 15 ? { tipo: 'internacional', destino: digitos } : INVALIDO;
  }
  if (NANP.test(digitos)) return { tipo: 'internacional', destino: digitos };
  for (const [ddi, tamanhos] of PAISES_SEM_MAIS) {
    if (digitos.startsWith(ddi) && tamanhos.includes(digitos.length)) {
      return { tipo: 'internacional', destino: digitos };
    }
  }
  return INVALIDO;
}

/**
 * Classifica o telefone e devolve o destino do WhatsApp: celular, celular antigo
 * (ganha o 9), fixo (NÃO ganha o 9) ou internacional (NÃO ganha o 55).
 * Mesma regra do backend; `tests/unit/telefone-destino.test.ts` garante a paridade.
 */
export function analisarTelefone(phone: string | null | undefined): AnaliseDeTelefone {
  if (!phone) return INVALIDO;
  const texto = String(phone).trim();
  const comMais = texto.startsWith('+');
  const digitos = texto.replace(/\D/g, '');
  if (!digitos) return INVALIDO;
  if (comMais && !digitos.startsWith('55')) return analisarInternacional(digitos, true);
  const br = analisarBrasileiro(digitos);
  if (br.destino) return br;
  if (comMais) return INVALIDO;
  return analisarInternacional(digitos, false);
}

/**
 * Normaliza para 55 + DDD + número (8 dígitos para fixos, 9 para celulares).
 * Retorna `null` quando o telefone não pode ser um número brasileiro.
 *
 * Por que validar em vez de só concatenar: o código antigo fazia
 * `return '55' + cleaned` incondicionalmente, então qualquer lixo de 11 dígitos
 * virava um número "válido" que só falhava lá na ponta, com a Uazapi
 * respondendo 500 "the number ... is not on WhatsApp" — que chegava no
 * operador como "Edge Function returned a non-2xx status code". Havia 159 leads
 * em 24 orgs nessa condição (levantamento 2026-07-29). Melhor recusar aqui, com
 * mensagem que aponta pro cadastro, do que fingir que dá e falhar opaco.
 *
 * Nota sobre o "55" do início: ele só é tratado como código de país quando o
 * comprimento total obriga (12 ou 13 dígitos). Um número local de 11 dígitos
 * começando com 55 é DDD 55 (Santa Maria/RS) — o código antigo decepava esses
 * dois dígitos e rejeitava o resto por ficar curto, quebrando 40 leads em 13
 * orgs que nunca conseguiram receber mensagem.
 */
export function formatPhoneForWhatsApp(phone: string | undefined, opts?: OpcoesDeDestino): string | null {
  if (!phone) return null;
  // Flag `telefone_destino_correto`: a regra nova também resolve internacional.
  if (opts?.internacional) return analisarTelefone(phone).destino;

  let cleaned = phone.replace(/\D/g, '');

  // "55" na frente só é DDI se o tamanho não couber num número local.
  // 12 = 55 + DDD + 8 dígitos; 13 = 55 + DDD + 9 dígitos.
  if (cleaned.startsWith('55') && (cleaned.length === 12 || cleaned.length === 13)) {
    cleaned = cleaned.substring(2);
  }

  // DDD às vezes vem discado como "011"
  if (cleaned.startsWith('0')) {
    cleaned = cleaned.substring(1);
  }

  // WhatsApp Business também usa fixos. Inserir 9 em um fixo muda o destino.
  if (cleaned.length === 10 && /^[2-5]/.test(cleaned.substring(2))) {
    return BR_AREA_CODES.has(Number(cleaned.substring(0, 2))) ? '55' + cleaned : null;
  }

  // Celular no formato antigo (DDD + 8 dígitos): recebe o nono dígito.
  if (cleaned.length === 10) {
    cleaned = cleaned.substring(0, 2) + '9' + cleaned.substring(2);
  }

  // A partir daqui só passa o que tem cara de celular BR de verdade.
  if (cleaned.length !== 11) return null;
  if (!BR_AREA_CODES.has(Number(cleaned.substring(0, 2)))) return null;
  // Celular no Brasil começa com 9 desde a migração do nono dígito (2016).
  if (cleaned[2] !== '9') return null;

  return '55' + cleaned;
}


/** Para onde um envio do chat vai: `number` vai ao provider, os outros à linha. */
export interface WhatsAppDestination {
  /** O que o proxy repassa à Uazapi: número BR ou JID completo do grupo. */
  number: string;
  remoteJid: string;
  /** Valor de `whatsapp_messages.phone_number` (parte local do JID). */
  phoneNumber: string;
}

/** Id de grupo: atual (`120363…`) ou legado (`<criador>-<timestamp>`). */
const GROUP_ID = /^\d+(-\d+)?$/;

/**
 * Resolve o destino de um envio do chat. Grupo é decidido pelo flag `is_group`
 * do contato, nunca pelo formato do id: um id de grupo não é telefone e não
 * pode passar pela normalização BR, e um "telefone" de 18 dígitos sem o flag
 * continua sendo lixo. O proxy repassa `number` cru, e a Uazapi entrega no
 * grupo quando recebe o JID `<id>@g.us` — o mesmo que o nó `send_to_group` usa.
 */
export function resolveWhatsAppDestination(
  phone: string | undefined,
  isGroup = false,
  opts?: OpcoesDeDestino,
): WhatsAppDestination | null {
  if (!isGroup) {
    const number = formatPhoneForWhatsApp(phone, opts);
    return number ? { number, remoteJid: `${number}@s.whatsapp.net`, phoneNumber: number } : null;
  }
  const id = phone?.trim().replace(/@g\.us$/, '');
  if (!id || !GROUP_ID.test(id)) return null;
  return { number: `${id}@g.us`, remoteJid: `${id}@g.us`, phoneNumber: id };
}
