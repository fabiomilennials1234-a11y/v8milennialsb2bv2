/**
 * Relatório do painel do Estúdio em PDF.
 *
 * Consome as MESMAS abas de `montarRelatorio` que alimentam a planilha — o
 * número que a pessoa vê no PDF é, por construção, o do XLSX. Aqui só muda a
 * apresentação: A4 paisagem, uma seção por aba, tabela com cabeçalho repetido
 * a cada página e rodapé numerado.
 *
 * `jspdf` e `jspdf-autotable` entram por `await import()` pelo mesmo motivo do
 * exceljs: não podem ir para o bundle inicial.
 */

import type { ReportSheet } from "./metrics-studio-report";

type Celula = string | number | null;

export interface PdfMeta {
  titulo: string;
  orgNome: string;
}

// Cores do documento (impresso é claro por definição; não segue o tema do app).
const TINTA: [number, number, number] = [24, 24, 27];
const TINTA_SUAVE: [number, number, number] = [113, 113, 122];
const CABECALHO_BG: [number, number, number] = [24, 24, 27];
const ZEBRA: [number, number, number] = [246, 246, 247];

const vazia = (linha: Celula[]) => linha.every((c) => c === null || c === "");

/** Desfaz o apóstrofo anti-fórmula da planilha: em PDF ele só vira ruído. */
function paraTexto(c: Celula): string {
  if (c === null) return "";
  if (typeof c === "number") return Number.isFinite(c) ? c.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) : "—";
  return c.replace(/^'(?=[=+\-@\t\r])/, "");
}

/**
 * Separa uma aba em "meta" (linhas de cabeçalho chave/valor) e "tabela".
 * O corte é a primeira linha em branco; sem ela, a aba inteira é tabela.
 */
export function dividirAba(linhas: Celula[][]): { meta: Celula[][]; tabela: Celula[][] } {
  const corte = linhas.findIndex(vazia);
  if (corte === -1) return { meta: [], tabela: linhas };
  return {
    meta: linhas.slice(0, corte),
    tabela: linhas.slice(corte + 1).filter((l) => !vazia(l)),
  };
}

export async function gerarPdfDoRelatorio(abas: ReportSheet[], meta: PdfMeta): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);

  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  doc.setProperties({ title: meta.titulo, subject: meta.orgNome });

  const largura = doc.internal.pageSize.getWidth();
  const margem = 40;
  let primeira = true;

  for (const aba of abas) {
    if (!primeira) doc.addPage();
    primeira = false;

    const { meta: cabecalho, tabela } = dividirAba(aba.linhas);
    let y = margem;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.setTextColor(...TINTA);
    // 1ª linha de meta é o título: "Relatório de Métricas" no Resumo,
    // "métrica / corte" nas abas de detalhe. Sem meta (abas só-tabela), o nome da aba.
    const titulo = (cabecalho[0] ?? []).map(paraTexto).filter(Boolean).join(" — ") || aba.nome;
    doc.text(titulo, margem, y + 12);
    y += 30;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(...TINTA_SUAVE);
    const pares = cabecalho.slice(1);
    for (const [chave, valor] of pares) {
      doc.text(`${paraTexto(chave)}${valor === null || valor === undefined ? "" : `: ${paraTexto(valor)}`}`, margem, y);
      y += 14;
    }
    if (pares.length > 0) y += 6;

    if (tabela.length === 0) continue;
    const [cab, ...corpo] = tabela;
    const colunas = cab.length;

    autoTable(doc, {
      startY: y,
      margin: { left: margem, right: margem, bottom: 40 },
      head: [cab.map(paraTexto)],
      body: corpo.map((l) => Array.from({ length: colunas }, (_, i) => paraTexto(l[i] ?? null))),
      theme: "plain",
      styles: { font: "helvetica", fontSize: 9, cellPadding: { top: 5, bottom: 5, left: 6, right: 6 }, textColor: TINTA, overflow: "linebreak" },
      headStyles: { fillColor: CABECALHO_BG, textColor: [255, 255, 255], fontStyle: "bold" },
      alternateRowStyles: { fillColor: ZEBRA },
      // Colunas numéricas à direita: valor, anterior, variação, participação.
      didParseCell: (d) => {
        if (d.column.index > 0 && d.column.index < Math.min(colunas, 5)) d.cell.styles.halign = "right";
      },
      tableWidth: largura - margem * 2,
    });
  }

  // Rodapé com numeração, depois que o total de páginas é conhecido.
  const total = doc.getNumberOfPages();
  const altura = doc.internal.pageSize.getHeight();
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...TINTA_SUAVE);
  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    doc.text(meta.orgNome, margem, altura - 20);
    doc.text(`Página ${p} de ${total}`, largura - margem, altura - 20, { align: "right" });
  }

  return doc.output("blob");
}
