import { memo } from "react";
import type { NodeProps } from "@xyflow/react";
import { SquareCode } from "lucide-react";
import { BaseNode } from "./BaseNode";
import { discontinuedStepHint, isDiscontinuedNodeType } from "@/types/workflow";
import type { CodeJavascriptNodeData } from "@/types/workflow";

function buildSubtitle(nodeData: CodeJavascriptNodeData): string {
  const code = nodeData.code?.trim();
  if (!code) return "Configure o código";

  const linhas = `${code.split("\n").length} linha(s)`;
  return nodeData.outputVariable
    ? `${linhas} → {{${nodeData.outputVariable}}}`
    : linhas;
}

function CodeJavascriptNodeComponent({ id, data, selected }: NodeProps) {
  const nodeData = data as unknown as CodeJavascriptNodeData;

  return (
    <BaseNode
      nodeId={id}
      nodeType="code_javascript"
      icon={<SquareCode />}
      title={nodeData.label || "JavaScript"}
      subtitle={buildSubtitle(nodeData)}
      selected={selected}
      // O bloco saiu da paleta: o executor grava `skipped` e segue, então o
      // código nunca roda. Antes o card só dizia "Não executa nesta versão", sem
      // selo — nó salvo ficava com cara de nó saudável e a contagem da galeria
      // não o enxergava. Agora lê do mesmo registro dos outros 15 retirados.
      discontinued={isDiscontinuedNodeType("code_javascript")}
      discontinuedHint={discontinuedStepHint("code_javascript")}
    />
  );
}

export const CodeJavascriptNode = memo(CodeJavascriptNodeComponent);
