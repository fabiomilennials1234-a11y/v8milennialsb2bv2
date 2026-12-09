import { describe, it, expect, vi } from "vitest";
import { PAGINA_IDS, lerTodosOsIds } from "./selecao-do-filtro";

/** Banco de mentira: `n` ids ordenados; devolve a fatia depois do cursor. */
function banco(n: number, tamanhoPagina = PAGINA_IDS) {
  const todos = Array.from({ length: n }, (_, i) => ({ id: `id-${String(i).padStart(6, "0")}` }));
  const chamadas: Array<string | null> = [];
  const buscar = vi.fn((depoisDe: string | null) => {
    chamadas.push(depoisDe);
    const inicio = depoisDe ? todos.findIndex((x) => x.id === depoisDe) + 1 : 0;
    return Promise.resolve({ data: todos.slice(inicio, inicio + tamanhoPagina), error: null });
  });
  return { buscar, chamadas, todos };
}

describe("lerTodosOsIds", () => {
  it("filtro vazio devolve lista vazia, sem truncar", async () => {
    const { buscar } = banco(0);
    expect(await lerTodosOsIds(buscar)).toEqual({ ids: [], truncado: false });
  });

  it("junta várias páginas por cursor, na ordem, sem repetir nem perder", async () => {
    const { buscar, chamadas, todos } = banco(2500);
    const r = await lerTodosOsIds(buscar);
    expect(r.truncado).toBe(false);
    expect(r.ids).toEqual(todos.map((x) => x.id));
    // 1ª sem cursor; as seguintes a partir do último id lido; a última, vazia.
    expect(chamadas).toEqual([null, "id-000999", "id-001999", "id-002499"]);
  });

  it("não para numa página curta: se o servidor cortar a página, continua até a vazia", async () => {
    const { buscar, todos } = banco(1200, 400);
    const r = await lerTodosOsIds(buscar);
    expect(r.ids).toHaveLength(1200);
    expect(r.ids).toEqual(todos.map((x) => x.id));
  });

  it("ignora id repetido entre páginas", async () => {
    const paginas = [
      [{ id: "a" }, { id: "b" }],
      [{ id: "b" }, { id: "c" }],
      [],
    ];
    const buscar = vi.fn(() => Promise.resolve({ data: paginas.shift()!, error: null }));
    expect((await lerTodosOsIds(buscar)).ids).toEqual(["a", "b", "c"]);
  });

  it("acima do teto corta nele e avisa que truncou", async () => {
    const { buscar } = banco(5000);
    const r = await lerTodosOsIds(buscar, { max: 2500 });
    expect(r.truncado).toBe(true);
    expect(r.ids).toHaveLength(2500);
  });

  it("exatamente no teto não é truncado", async () => {
    const { buscar } = banco(2000);
    const r = await lerTodosOsIds(buscar, { max: 2000 });
    expect(r).toMatchObject({ truncado: false });
    expect(r.ids).toHaveLength(2000);
  });

  it("relata o progresso a cada página, nunca acima do teto", async () => {
    const { buscar } = banco(2500);
    const progresso: number[] = [];
    await lerTodosOsIds(buscar, { max: 2200, onProgresso: (n) => progresso.push(n) });
    expect(progresso).toEqual([1000, 2000, 2200]);
  });

  it("erro do banco vira exceção — nunca uma seleção parcial", async () => {
    const buscar = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ id: "a" }], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "statement timeout" } });
    await expect(lerTodosOsIds(buscar)).rejects.toThrow("statement timeout");
  });

  it("cancelar entre páginas interrompe com AbortError", async () => {
    const { buscar } = banco(5000);
    const ctrl = new AbortController();
    const lendo = lerTodosOsIds(buscar, { sinal: ctrl.signal, onProgresso: () => ctrl.abort() });
    await expect(lendo).rejects.toMatchObject({ name: "AbortError" });
    expect(buscar).toHaveBeenCalledTimes(1);
  });
});
