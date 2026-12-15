/**
 * Destino do envio de WhatsApp (flag `telefone_destino_correto`).
 *
 * A tabela abaixo é a ESPECIFICAÇÃO pedida pela Café Jurerê:
 *   - celular atualizado (com o 9): fica como está;
 *   - celular desatualizado (DDD + 8 dígitos, 6–9): ganha o 9;
 *   - fixo (2–5): NÃO ganha o 9;
 *   - internacional: NÃO ganha o 55 e não vira número brasileiro.
 *
 * Front e backend são cópias declaradas da mesma regra; o bloco de paridade
 * derruba o teste se uma delas mudar sozinha.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import "../../tests/helpers/deno-mock";
import {
  analisarTelefone,
  destinoCorretoAtivo,
  destinoWhatsApp,
  limparCacheDaFlagDeDestino,
  resolverDestino,
} from "../../supabase/functions/_shared/phone/destino-whatsapp";
import { analisarTelefone as analisarFront, formatPhoneForWhatsApp } from "../../src/modules/communication/lib/whatsappPhone";

type Caso = { entrada: string | null | undefined; tipo: string; destino: string | null; nota: string };

const CASOS: Caso[] = [
  // ── celular atualizado ──
  { entrada: "(48) 99965-0685", tipo: "celular", destino: "5548999650685", nota: "celular com 9, formatado" },
  { entrada: "48999650685", tipo: "celular", destino: "5548999650685", nota: "celular com 9, sem DDI" },
  { entrada: "5548999650685", tipo: "celular", destino: "5548999650685", nota: "celular com 9 e DDI" },
  { entrada: "+55 48 99965-0685", tipo: "celular", destino: "5548999650685", nota: "+55 explícito" },
  // ── celular desatualizado: ganha o 9 ──
  { entrada: "(48) 8965-0685", tipo: "celular_antigo", destino: "5548989650685", nota: "DDD + 8 dígitos começando em 8" },
  { entrada: "4896506850", tipo: "celular_antigo", destino: "5548996506850", nota: "começando em 9 com 10 dígitos" },
  { entrada: "554876543210", tipo: "celular_antigo", destino: "5548976543210", nota: "com DDI, sem o 9" },
  { entrada: "1166665555", tipo: "celular_antigo", destino: "5511966665555", nota: "começando em 6" },
  // ── fixo: NÃO ganha o 9 ──
  { entrada: "(19) 3471-2121", tipo: "fixo", destino: "551934712121", nota: "fixo formatado" },
  { entrada: "4830343555", tipo: "fixo", destino: "554830343555", nota: "fixo da base real (virava 48930343555)" },
  { entrada: "551131819829", tipo: "fixo", destino: "551131819829", nota: "fixo com DDI" },
  { entrada: "1133334444", tipo: "fixo", destino: "551133334444", nota: "fixo SP" },
  { entrada: "(019) 3471-2121", tipo: "fixo", destino: "551934712121", nota: "DDD discado com 0" },
  // ── DDD 55 (Santa Maria/RS) ──
  { entrada: "55999887766", tipo: "celular", destino: "5555999887766", nota: "11 dígitos começando em 55 é DDD 55, não DDI" },
  { entrada: "5555999887766", tipo: "celular", destino: "5555999887766", nota: "DDD 55 com DDI" },
  // ── internacional: NÃO ganha o 55 ──
  { entrada: "+34 669 200 959", tipo: "internacional", destino: "34669200959", nota: "Espanha com +" },
  { entrada: "+1 (415) 555-0123", tipo: "internacional", destino: "14155550123", nota: "EUA com +" },
  { entrada: "+351 912 345 678", tipo: "internacional", destino: "351912345678", nota: "Portugal com +" },
  { entrada: "+54 9 11 3042-1119", tipo: "internacional", destino: "5491130421119", nota: "Argentina com +" },
  { entrada: "351912345678", tipo: "internacional", destino: "351912345678", nota: "Portugal sem +" },
  { entrada: "595974357742", tipo: "internacional", destino: "595974357742", nota: "Paraguai sem +" },
  { entrada: "5491130421119", tipo: "internacional", destino: "5491130421119", nota: "Argentina sem +" },
  { entrada: "14155550123", tipo: "internacional", destino: "14155550123", nota: "EUA sem +" },
  { entrada: "+44 7911 123456", tipo: "internacional", destino: "447911123456", nota: "Reino Unido com +" },
  // ── lixo: sem destino (o chamador cai na regra antiga) ──
  { entrada: "008007796761", tipo: "invalido", destino: null, nota: "0800" },
  { entrada: "484832636888", tipo: "invalido", destino: null, nota: "12 dígitos com DDD repetido (não é país conhecido)" },
  { entrada: "119938071987198", tipo: "invalido", destino: null, nota: "15 dígitos sem +" },
  { entrada: "0000000000", tipo: "invalido", destino: null, nota: "zeros" },
  { entrada: "+55 99", tipo: "invalido", destino: null, nota: "+55 que não fecha não vira internacional" },
  { entrada: "+1", tipo: "invalido", destino: null, nota: "+ curto demais" },
  { entrada: "abc", tipo: "invalido", destino: null, nota: "sem dígitos" },
  { entrada: "", tipo: "invalido", destino: null, nota: "vazio" },
  { entrada: null, tipo: "invalido", destino: null, nota: "null" },
  { entrada: undefined, tipo: "invalido", destino: null, nota: "undefined" },
  { entrada: "2155456654654654", tipo: "invalido", destino: null, nota: "16 dígitos" },
  { entrada: "(11) 1111-0000", tipo: "invalido", destino: null, nota: "assinante começando em 1 não existe" },
  { entrada: "(10) 3333-4444", tipo: "invalido", destino: null, nota: "DDD 10 não existe" },
];

describe("analisarTelefone (backend) — tabela de casos", () => {
  it.each(CASOS)("$nota: $entrada", ({ entrada, tipo, destino }) => {
    expect(analisarTelefone(entrada)).toEqual({ tipo, destino });
  });

  it("destinoWhatsApp devolve só o destino", () => {
    expect(destinoWhatsApp("4830343555")).toBe("554830343555");
    expect(destinoWhatsApp("lixo")).toBeNull();
  });
});

describe("paridade front ↔ backend", () => {
  it.each(CASOS)("$nota: $entrada", ({ entrada }) => {
    expect(analisarFront(entrada)).toEqual(analisarTelefone(entrada));
  });

  it("formatPhoneForWhatsApp SEM a opção segue recusando internacional (flag desligada = igual a hoje)", () => {
    expect(formatPhoneForWhatsApp("+351 912 345 678")).toBeNull();
    expect(formatPhoneForWhatsApp("351912345678")).toBeNull();
  });

  it("formatPhoneForWhatsApp COM a opção resolve internacional e mantém o fixo", () => {
    expect(formatPhoneForWhatsApp("+351 912 345 678", { internacional: true })).toBe("351912345678");
    expect(formatPhoneForWhatsApp("(19) 3471-2121", { internacional: true })).toBe("551934712121");
  });

  it("para número brasileiro bem formado a regra antiga e a nova dão o mesmo destino", () => {
    for (const n of ["(48) 99965-0685", "5548999650685", "(19) 3471-2121", "4896506850", "55999887766"]) {
      expect(formatPhoneForWhatsApp(n, { internacional: true })).toBe(formatPhoneForWhatsApp(n));
    }
  });
});

describe("flag telefone_destino_correto (fail-closed, por org)", () => {
  const ORG = "4922638c-4909-494e-ba10-12282ec0b161";

  function supabaseCom(flags: unknown, opts: { erro?: boolean } = {}) {
    const maybeSingle = vi.fn(async () => {
      if (opts.erro) throw new Error("db fora");
      return { data: flags === undefined ? null : { feature_flags: flags }, error: null };
    });
    const eq = vi.fn(() => ({ maybeSingle }));
    const select = vi.fn(() => ({ eq }));
    const from = vi.fn(() => ({ select }));
    return { from, maybeSingle };
  }
  const legado = (raw: string | null | undefined) => (raw ? `LEGADO:${raw}` : null);

  beforeEach(() => limparCacheDaFlagDeDestino());

  it("só liga com `true` estrito", async () => {
    expect(await destinoCorretoAtivo(supabaseCom({ telefone_destino_correto: true }), ORG)).toBe(true);
    limparCacheDaFlagDeDestino();
    expect(await destinoCorretoAtivo(supabaseCom({ telefone_destino_correto: "true" }), ORG)).toBe(false);
    limparCacheDaFlagDeDestino();
    expect(await destinoCorretoAtivo(supabaseCom({}), ORG)).toBe(false);
    limparCacheDaFlagDeDestino();
    expect(await destinoCorretoAtivo(supabaseCom(undefined), ORG)).toBe(false);
  });

  it("sem org ou com erro de leitura, vale a regra de sempre", async () => {
    expect(await destinoCorretoAtivo(supabaseCom({ telefone_destino_correto: true }), null)).toBe(false);
    expect(await destinoCorretoAtivo(supabaseCom({ telefone_destino_correto: true }, { erro: true }), ORG)).toBe(false);
  });

  it("cacheia por org por 60 s (uma ida ao banco por janela, não por mensagem)", async () => {
    const db = supabaseCom({ telefone_destino_correto: true });
    const t0 = 1_000_000;
    await destinoCorretoAtivo(db, ORG, t0);
    await destinoCorretoAtivo(db, ORG, t0 + 30_000);
    expect(db.from).toHaveBeenCalledTimes(1);
    await destinoCorretoAtivo(db, ORG, t0 + 61_000);
    expect(db.from).toHaveBeenCalledTimes(2);
  });

  it("flag desligada: usa SEMPRE a regra antiga (comportamento idêntico ao de hoje)", async () => {
    const db = supabaseCom({});
    expect(await resolverDestino(db, ORG, "4830343555", legado)).toBe("LEGADO:4830343555");
    expect(await resolverDestino(db, ORG, "+351 912 345 678", legado)).toBe("LEGADO:+351 912 345 678");
  });

  it("flag ligada: corrige o que a regra antiga erra", async () => {
    const db = supabaseCom({ telefone_destino_correto: true });
    expect(await resolverDestino(db, ORG, "+351 912 345 678", legado)).toBe("351912345678");
    expect(await resolverDestino(db, ORG, "(48) 8965-0685", legado)).toBe("5548989650685");
    expect(await resolverDestino(db, ORG, "4830343555", legado)).toBe("554830343555");
  });

  it("sem dígito algum não consulta o banco (contrato: lead sem telefone é recusado sem tocar no banco)", async () => {
    const db = supabaseCom({ telefone_destino_correto: true });
    for (const raw of [null, undefined, "", "   ", "@handle"]) {
      await resolverDestino(db, ORG, raw as string | null | undefined, legado);
    }
    expect(db.from).not.toHaveBeenCalled();
  });

  it("flag ligada: lixo cai na regra antiga, nunca piora um envio que hoje sai", async () => {
    const db = supabaseCom({ telefone_destino_correto: true });
    expect(await resolverDestino(db, ORG, "008007796761", legado)).toBe("LEGADO:008007796761");
  });
});
