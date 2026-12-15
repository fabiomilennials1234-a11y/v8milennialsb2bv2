import { useSyncExternalStore } from "react";

/**
 * Flag de org `telefone_destino_correto` como estado simples.
 *
 * Por que não `useFeatureFlag` em cada lugar: o envio (`useWhatsAppSend`) e os
 * botões de contato são usados por dezenas de telas e testes que montam só um
 * pedaço do app, sem organização nem QueryClient. Um hook de flag ali obrigaria
 * todos a prover o contexto inteiro. Aqui UM componente (`DestinoWhatsAppBridge`,
 * em App.tsx, onde a org já existe) lê a flag e grava neste estado; o resto lê
 * sem depender de provider. Padrão das pontes `MedicaoOrgBridge`/`ReportIdentityBridge`.
 *
 * Começa DESLIGADO: sem a ponte (testes, telas isoladas) vale o comportamento antigo.
 */
let ativo = false;
const ouvintes = new Set<() => void>();

export function definirDestinoCorreto(valor: boolean): void {
  if (ativo === valor) return;
  ativo = valor;
  ouvintes.forEach((avisar) => avisar());
}

/** Leitura pontual, para funções fora de React (mutações de envio). */
export function destinoCorretoAtivo(): boolean {
  return ativo;
}

function assinar(avisar: () => void): () => void {
  ouvintes.add(avisar);
  return () => ouvintes.delete(avisar);
}

/** Leitura reativa, para componentes: re-renderiza quando a flag carrega. */
export function useDestinoCorreto(): boolean {
  return useSyncExternalStore(assinar, destinoCorretoAtivo, () => false);
}
