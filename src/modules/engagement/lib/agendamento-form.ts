/**
 * Regras do formulário do "Nova agenda", compartilhadas entre criar
 * (`AgendamentoDialog`) e editar (`EditarAgendamentoDialog`). Sem React.
 */

/** Valor do Select de funil para "nenhum" (Radix não aceita `""`). */
export const SEM_FUNIL = "__sem_funil__";

export interface OpcaoDeDuracao {
  value: string;
  label: string;
}

export const DURACOES: OpcaoDeDuracao[] = [
  { value: "30", label: "30 min" },
  { value: "60", label: "1 hora" },
  { value: "90", label: "1h30" },
  { value: "120", label: "2 horas" },
];

export const p2 = (n: number) => String(n).padStart(2, "0");

/** `Date` local → `YYYY-MM-DD`. */
export const paraDia = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

/** `YYYY-MM-DD` → meia-noite local, sem o deslize de UTC do `new Date("YYYY-MM-DD")`. */
export const diaLocal = (dia: string) => {
  const [a, m, d] = dia.split("-").map(Number);
  return new Date(a, (m ?? 1) - 1, d ?? 1);
};

/** `Date` local → `HH:mm`. */
export const paraHora = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;

/** Próxima hora cheia — o horário que o vendedor mais aceita sem mexer. */
export function proximaHoraCheia(base: Date): Date {
  const d = new Date(base);
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

/** "5 min", "1 hora", "1h05", "2 horas". */
export function rotuloDeDuracao(minutos: number): string {
  if (minutos < 60) return `${minutos} min`;
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  if (m === 0) return h === 1 ? "1 hora" : `${h} horas`;
  return `${h}h${p2(m)}`;
}

/**
 * As durações do Select, com a da reunião editada quando ela não é uma das
 * padrão. Na Café a maioria das reuniões tem 5 min ou 1 h (medido em 30/11):
 * sem isto, editar a hora encurtaria ou esticaria a reunião sem ninguém pedir.
 */
export function opcoesDeDuracao(atual?: number | null): OpcaoDeDuracao[] {
  if (atual == null || !Number.isFinite(atual) || atual <= 0) return DURACOES;
  const valor = String(Math.round(atual));
  if (DURACOES.some((d) => d.value === valor)) return DURACOES;
  return [...DURACOES, { value: valor, label: rotuloDeDuracao(Math.round(atual)) }].sort(
    (a, b) => Number(a.value) - Number(b.value),
  );
}

/** Minutos inteiros entre dois ISO; `null` se algum for inválido ou o fim não vier depois. */
export function minutosEntre(inicio: string, fim: string): number | null {
  const a = new Date(inicio).getTime();
  const b = new Date(fim).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a) return null;
  return Math.round((b - a) / 60_000);
}

/** Mesmo conjunto, ordem não importa. */
export function mesmosIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}
