/**
 * Configurações do ERP Toth.
 *
 * Duas coisas separam esta tela da do Omie e da do Tiny, e as duas vêm da forma
 * do Toth — não de gosto:
 *
 *  1. **O endereço é do cliente.** O Toth roda dentro da rede de cada empresa,
 *     então não há "conta" a conectar: há um servidor a apontar. O campo de
 *     endereço é o primeiro da tela e dá leitura imediata do que foi digitado.
 *
 *  2. **O tráfego pode ser sem TLS.** O endereço entregue pela Café Jurerê é
 *     `http://`. Em vez de aceitar em silêncio ou barrar de vez, a tela mostra o
 *     risco no momento em que ele aparece e exige um aceite explícito — e depois
 *     mantém o aviso visível enquanto durar, porque quem abre a tela meses depois
 *     não é necessariamente quem configurou.
 */

import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import {
  Server,
  CheckCircle2,
  XCircle,
  Loader2,
  Link2,
  Unlink,
  Clock,
  RefreshCw,
  AlertTriangle,
  ShieldAlert,
  Lock,
  Users,
  Receipt,
  ShoppingCart,
  FlaskConical,
  Package,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  useTothStatus,
  useConnectToth,
  useDisconnectToth,
  useSyncTothClientes,
  useSyncTothCobrancas,
  useSyncTothPedidos,
  useUpdateTothSyncMode,
  useSimulateTothClientes,
  useUpdateTothActiveWindow,
  useUpdateTothEmpresa,
  useTothOAuthState,
  readTothEndpoint,
  canSubmitTothConnection,
  isFlowPartValid,
  TOTH_CAPABILITIES,
  type TothSyncMode,
  type TothDryRunResult,
} from "@/modules/integrations";
import { TothOAuthCard } from "./TothOAuthCard";
import { formatDistanceToNow } from "date-fns";
import { ptBR } from "date-fns/locale";

const SYNC_MODE_LABELS: Record<TothSyncMode, { label: string; hint: string }> = {
  off: {
    label: "Desligado",
    hint: "Mantém a conexão, mas não sincroniza dados de cliente.",
  },
  enrich_only: {
    label: "Enriquecer (recomendado)",
    hint: "O ERP só preenche campos vazios. Nome, responsável e tags do CRM nunca são sobrescritos.",
  },
  canonical: {
    label: "ERP canônico",
    hint: "O ERP sobrescreve os campos do cliente no CRM. Use só se confia mais no dado do ERP.",
  },
};

const PLACEHOLDER = "https://erp.suaempresa.com.br/toth/services";

/**
 * A lista sai do manifesto, não de texto solto: quando uma capacidade virar
 * `true`, a tela acompanha sozinha. Duas listas separadas divergem — e a que
 * mente é sempre a da tela, porque ninguém a relê.
 *
 * Pedidos é a exceção e por um motivo estrutural: não é uma capacidade do
 * provider, é uma capacidade **da instalação**. O serviço roda em outro
 * servidor, e ter ou não esse servidor publicado varia por organização — coisa
 * que um manifesto estático não consegue representar. Por isso a linha lê a
 * conexão, e o restante lê o manifesto.
 */
function capabilityLines(flowConfigurado: boolean) {
  return [
    { text: "Clientes do ERP, casados por CNPJ", live: TOTH_CAPABILITIES.syncClientes },
    { text: "Cobranças em aberto, pagas e atrasadas", live: TOTH_CAPABILITIES.receivables },
    { text: "Pedidos de venda (servidor separado)", live: flowConfigurado },
    { text: "Faturamento (NF-e)", live: TOTH_CAPABILITIES.fetchNfe },
  ];
}

export function TothSettings() {
  const [endpoint, setEndpoint] = useState("");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [acceptedInsecure, setAcceptedInsecure] = useState(false);
  // Serviço de pedidos (Flow) — outro servidor do mesmo ERP, credencial própria.
  const [flowEndpoint, setFlowEndpoint] = useState("");
  const [flowClientId, setFlowClientId] = useState("");
  const [flowClientSecret, setFlowClientSecret] = useState("");
  const [confirmCanonical, setConfirmCanonical] = useState(false);
  const [janela, setJanela] = useState("");
  const [marcas, setMarcas] = useState("");
  const [somenteComCompra, setSomenteComCompra] = useState(false);
  const [empresa, setEmpresa] = useState("");
  const [incluirSemEmpresa, setIncluirSemEmpresa] = useState(false);
  const [simulacao, setSimulacao] = useState<TothDryRunResult | null>(null);

  const { data: status, isLoading } = useTothStatus();
  const { data: oauth } = useTothOAuthState();
  const connect = useConnectToth();
  const disconnect = useDisconnectToth();
  const syncClientes = useSyncTothClientes();
  const syncCobrancas = useSyncTothCobrancas();
  const syncPedidos = useSyncTothPedidos();
  const updateSyncMode = useUpdateTothSyncMode();
  const simular = useSimulateTothClientes();
  const updateJanela = useUpdateTothActiveWindow();
  const updateEmpresa = useUpdateTothEmpresa();

  // A janela vem do servidor; o input só assume o controle depois que o valor
  // salvo chega, senão o campo pisca vazio e parece que não havia configuração.
  const janelaSalva = status?.clientes_dias_compras != null
    ? String(status.clientes_dias_compras)
    : "";
  const marcasSalvas = status?.clientes_marcas ?? "";
  const somenteComCompraSalvo = status?.clientes_somente_com_compra === true;
  useEffect(() => {
    setJanela(janelaSalva);
    setMarcas(marcasSalvas);
    setSomenteComCompra(somenteComCompraSalvo);
  }, [janelaSalva, marcasSalvas, somenteComCompraSalvo]);

  /** O ERP aceita só dígitos e vírgulas em `marcas`. */
  const marcasInvalidas = marcas.trim() !== "" && !/^\d+(,\d+)*$/.test(marcas.trim());
  const recorteMudou =
    janela !== janelaSalva ||
    marcas.trim() !== marcasSalvas ||
    somenteComCompra !== somenteComCompraSalvo;
  /**
   * Janela gravada sem marcas: o número está lá e não recorta nada. É o estado
   * que a tela precisa denunciar — foi ele que fez a carteira da Café Jurerê
   * receber doze mil clientes com uma "janela de 150 dias" configurada.
   */
  const janelaInerte = status?.clientes_dias_compras != null && !status?.clientes_marcas;

  // Mesmo padrão da janela: o input só assume o controle quando o valor salvo
  // chega, senão pisca vazio e parece que não havia configuração.
  const empresaSalva = status?.clientes_empresa ?? "";
  const incluirSalvo = status?.clientes_incluir_sem_empresa === true;
  useEffect(() => {
    setEmpresa(empresaSalva);
    setIncluirSemEmpresa(incluirSalvo);
  }, [empresaSalva, incluirSalvo]);

  const empresaMudou = empresa.trim() !== empresaSalva || incluirSemEmpresa !== incluirSalvo;

  const handleSaveEmpresa = async () => {
    const nome = empresa.trim();
    await updateEmpresa.mutateAsync({
      empresa: nome === "" ? null : nome,
      // Sem filtro de empresa a opção não tem sentido: "quem não tem empresa"
      // já entra junto com todo mundo.
      incluirSemEmpresa: nome === "" ? false : incluirSemEmpresa,
    });
    setSimulacao(null);
  };

  const handleSaveJanela = async () => {
    const parsed = janela.trim() === "" ? null : Number(janela);
    if (parsed !== null && (!Number.isFinite(parsed) || parsed <= 0)) return;
    if (marcasInvalidas) return;
    await updateJanela.mutateAsync({
      dias: parsed,
      marcas: marcas.trim() === "" ? null : marcas.trim(),
      somenteComCompra,
    });
    // A simulação anterior descreve outro recorte — mantê-la na tela seria
    // mostrar um número que não corresponde mais à configuração.
    setSimulacao(null);
  };

  const handleSimular = async () => {
    setSimulacao(null);
    setSimulacao(await simular.mutateAsync({}));
  };

  const reading = readTothEndpoint(endpoint);
  const flowReading = readTothEndpoint(flowEndpoint);
  const canSubmit = canSubmitTothConnection({
    endpoint,
    user,
    password,
    acceptedInsecure,
    flowEndpoint,
    flowClientId,
    flowClientSecret,
  });
  const isConnected = status?.connected ?? false;

  const handleConnect = async () => {
    if (!canSubmit) return;
    await connect.mutateAsync({
      baseUrl: endpoint.trim(),
      user: user.trim(),
      password,
      // Um aceite só para os dois serviços: mesma máquina, mesma rede, mesmo
      // risco. `flowReading.insecure` entra no OU porque o admin pode apontar o
      // principal para https e o de pedidos para http.
      allowInsecureTransport: reading.insecure || flowReading.insecure,
      ...(flowEndpoint.trim()
        ? {
            flowBaseUrl: flowEndpoint.trim(),
            flowClientId: flowClientId.trim(),
            flowClientSecret,
          }
        : {}),
    });
    setEndpoint("");
    setUser("");
    setPassword("");
    setAcceptedInsecure(false);
    setFlowEndpoint("");
    setFlowClientId("");
    setFlowClientSecret("");
  };

  // Cobranças são consultadas por CNPJ de cliente já casado, então a ordem
  // importa de verdade: sem clientes sincronizados, não há de quem cobrar.
  const handleSyncAll = async () => {
    await syncClientes.mutateAsync();
    await syncCobrancas.mutateAsync();
  };

  const handleSyncModeChange = (v: TothSyncMode) => {
    if (v === "canonical" && status?.erp_sync_mode !== "canonical") setConfirmCanonical(true);
    else updateSyncMode.mutate(v);
  };

  const isSyncing = syncClientes.isPending || syncCobrancas.isPending;
  const neverSyncedClients = !status?.last_clientes_sync_at;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const oauthActive = oauth?.authMode === "oauth_fx";

  const legacyConnection = (
    <>
      {/* ─── Não conectado ─────────────────────────────────────────────── */}
      {!isConnected && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="border-2 border-dashed border-muted-foreground/25 rounded-xl p-6 space-y-4"
        >
          <div className="text-center space-y-2">
            <Server className="w-8 h-8 mx-auto text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              Aponte o Torque para o endereço do seu Toth e traga clientes e cobranças para a
              Carteira.
            </p>
          </div>

          {/* Endereço — o campo que não existe nos outros ERPs */}
          <div className="space-y-2">
            <Label htmlFor="toth-endpoint" className="text-xs">
              Endereço da API
            </Label>
            <Input
              id="toth-endpoint"
              type="url"
              inputMode="url"
              placeholder={PLACEHOLDER}
              value={endpoint}
              onChange={(e) => {
                setEndpoint(e.target.value);
                // Trocar o endereço invalida o aceite: quem consentiu com um
                // servidor sem TLS não consentiu com outro qualquer.
                setAcceptedInsecure(false);
              }}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={reading.verdict === "invalido"}
              className={cn(
                reading.verdict === "invalido" && "border-destructive focus-visible:ring-destructive",
                reading.verdict === "inseguro" && "border-warning/60 focus-visible:ring-warning",
                reading.verdict === "ok" && "border-success/50",
              )}
            />
            {reading.verdict === "ok" && (
              <p className="text-[11px] text-success-strong flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Conexão criptografada com {reading.host}
              </p>
            )}
            {reading.verdict === "invalido" && (
              <p className="text-[11px] text-destructive flex items-start gap-1">
                <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                {reading.message}
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="toth-user" className="text-xs">
                Usuário
              </Label>
              <Input
                id="toth-user"
                placeholder="Usuário da integração"
                value={user}
                onChange={(e) => setUser(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="toth-password" className="text-xs">
                Senha
              </Label>
              <Input
                id="toth-password"
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleConnect()}
                autoComplete="off"
              />
            </div>
          </div>

          {/* Serviço de pedidos — servidor separado, credencial separada.
              Fica depois das credenciais principais porque é opcional: só a
              org que tem o Flow publicado preenche. */}
          <div className="rounded-lg border border-border/60 p-3 space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-medium flex items-center gap-1.5">
                <Package className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                Serviço de pedidos (opcional)
              </p>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Pedidos de venda vêm de um <span className="text-foreground">servidor separado</span>{" "}
                do Toth, com endereço e credencial próprios. Deixe em branco se o seu ERP não tem
                esse serviço publicado.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="toth-flow-endpoint" className="text-xs">
                Endereço do serviço de pedidos
              </Label>
              <Input
                id="toth-flow-endpoint"
                type="url"
                inputMode="url"
                placeholder="http://seu-erp.ddns.net:3000/flow/crm"
                value={flowEndpoint}
                onChange={(e) => {
                  setFlowEndpoint(e.target.value);
                  setAcceptedInsecure(false);
                }}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={flowReading.verdict === "invalido"}
                className={cn(
                  flowReading.verdict === "invalido" &&
                    "border-destructive focus-visible:ring-destructive",
                  flowReading.verdict === "inseguro" &&
                    "border-warning/60 focus-visible:ring-warning",
                )}
              />
              {flowReading.verdict === "invalido" && (
                <p className="text-[11px] text-destructive flex items-start gap-1">
                  <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                  {flowReading.message}
                </p>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="toth-flow-client-id" className="text-xs">
                  client_id
                </Label>
                <Input
                  id="toth-flow-client-id"
                  placeholder="Identificador da integração"
                  value={flowClientId}
                  onChange={(e) => setFlowClientId(e.target.value)}
                  autoComplete="off"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="toth-flow-client-secret" className="text-xs">
                  client_secret
                </Label>
                <Input
                  id="toth-flow-client-secret"
                  type="password"
                  placeholder="••••••••"
                  value={flowClientSecret}
                  onChange={(e) => setFlowClientSecret(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleConnect()}
                  autoComplete="off"
                />
              </div>
            </div>

            {!isFlowPartValid({ flowEndpoint, flowClientId, flowClientSecret }) && (
              <p className="text-[11px] text-warning-strong flex items-start gap-1">
                <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                Preencha os três campos do serviço de pedidos — ou deixe os três em branco.
              </p>
            )}
          </div>

          {/* Aceite de tráfego sem TLS — aparece quando QUALQUER um dos dois
              endereços vai sem criptografia. Cobrar um aceite só é decisão: é a
              mesma máquina e a mesma rede; dois consentimentos para o mesmo
              fato seriam duas chances de divergir. */}
          {(reading.verdict === "inseguro" || flowReading.verdict === "inseguro") && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              className="rounded-lg border border-warning/30 bg-warning/10 p-3 space-y-2.5 overflow-hidden"
            >
              <p className="text-xs font-medium text-warning-strong flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                Este endereço não usa criptografia
              </p>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {(reading.insecure ? reading : flowReading).message} Peça ao responsável pela rede um
                endereço{" "}
                <span className="font-medium text-foreground">https://</span> — um túnel reverso ou
                um proxy com certificado resolve sem abrir porta no firewall.
              </p>
              <label className="flex items-start gap-2 cursor-pointer group">
                <Checkbox
                  id="toth-accept-insecure"
                  checked={acceptedInsecure}
                  onCheckedChange={(v) => setAcceptedInsecure(v === true)}
                  className="mt-0.5 data-[state=checked]:bg-warning data-[state=checked]:border-warning"
                />
                <span className="text-[11px] text-muted-foreground group-hover:text-foreground transition-colors">
                  Entendo o risco e autorizo a conexão sem criptografia
                </span>
              </label>
            </motion.div>
          )}

          <Button onClick={handleConnect} disabled={!canSubmit || connect.isPending} className="w-full">
            {connect.isPending ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Testando o acesso ao ERP...
              </>
            ) : (
              <>
                <Link2 className="w-4 h-4 mr-2" />
                Validar e Conectar
              </>
            )}
          </Button>
          <p className="text-[11px] text-muted-foreground text-center">
            O Torque faz um login de teste antes de salvar. As credenciais ficam criptografadas e
            nunca voltam ao navegador.
          </p>
        </motion.div>
      )}

      {/* ─── Conectado ─────────────────────────────────────────────────── */}
      {isConnected && (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">
          {/* Aviso permanente — não some depois do dia da configuração */}
          {status?.insecure_transport && (
            <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-warning-strong mt-0.5 shrink-0" />
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-warning-strong">Conexão sem criptografia</p>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  Este ERP responde em <code className="text-foreground">http://</code>, então a
                  senha e o token trafegam em texto claro. Assim que houver um endereço{" "}
                  <span className="text-foreground">https://</span>, reconecte usando ele.
                </p>
              </div>
            </div>
          )}

          <div className="bg-muted/30 rounded-xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium text-sm truncate" title={status?.base_url ?? undefined}>
                  {status?.base_url ?? "Toth"}
                </p>
                {status?.connected_at && (
                  <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                    <Clock className="w-3 h-3" />
                    Conectado{" "}
                    {formatDistanceToNow(new Date(status.connected_at), {
                      addSuffix: true,
                      locale: ptBR,
                    })}
                  </p>
                )}
              </div>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:text-destructive shrink-0"
                  >
                    <Unlink className="w-3.5 h-3.5 mr-1.5" />
                    Desconectar
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Desconectar o Toth?</AlertDialogTitle>
                    <AlertDialogDescription>
                      A sincronização para e as credenciais são apagadas do cofre. Os clientes e as
                      cobranças já trazidos para a Carteira não são afetados.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancelar</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => disconnect.mutate()}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    >
                      Desconectar
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>

            {status?.last_error && (
              <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 rounded-lg p-2">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span className="break-words">{status.last_error}</span>
              </div>
            )}
          </div>

          {/* Quem entra na carteira */}
          <div className="rounded-lg border bg-card/40 p-3 space-y-2">
            <Label htmlFor="toth-janela" className="text-xs">
              Considerar cliente ativo
            </Label>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">comprou nos últimos</span>
              <Input
                id="toth-janela"
                type="number"
                min={1}
                inputMode="numeric"
                className="h-8 w-24"
                value={janela}
                onChange={(e) => setJanela(e.target.value)}
                // Sem número no placeholder. `placeholder="150"` fez a janela
                // parecer configurada quando estava vazia, e a primeira carga
                // rodou sem filtro nenhum sem que ninguém notasse.
                placeholder="—"
              />
              <span className="text-xs text-muted-foreground">dias</span>
            </div>

            {/* 🔑 As marcas moram DENTRO deste bloco de propósito: sem elas, o
                ERP ignora a janela e devolve a base inteira (medido em 25/08 —
                12.633 linhas com `diasCompras=60` sozinho, 550 com as marcas).
                Separá-las em outro cartão convidaria a configurar uma sem a
                outra, que é exatamente o estado que não funciona. */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground shrink-0">das marcas</span>
              <Input
                id="toth-marcas"
                className="h-8"
                inputMode="numeric"
                value={marcas}
                onChange={(e) => setMarcas(e.target.value)}
                placeholder="1,2,3,4,5,6"
                aria-label="Códigos de marca do ERP, separados por vírgula"
              />
            </div>

            <label className="flex items-start gap-2 text-[11px] text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={somenteComCompra}
                onChange={(e) => setSomenteComCompra(e.target.checked)}
              />
              <span>
                Só quem já faturou alguma coisa. Dentro da janela existe quem fez pedido e
                ainda não faturou — 131 dos 550 na última medição.
              </span>
            </label>

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-[11px] ml-auto"
                onClick={handleSaveJanela}
                disabled={updateJanela.isPending || !recorteMudou || marcasInvalidas}
              >
                {updateJanela.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : "Salvar"}
              </Button>
            </div>

            {marcasInvalidas ? (
              <p className="text-[11px] text-destructive leading-relaxed flex items-start gap-1">
                <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                Só números separados por vírgula — é o formato que o ERP aceita em `marcas`.
              </p>
            ) : (
              <p
                className={`text-[11px] leading-relaxed flex items-start gap-1 ${
                  janelaInerte || status?.clientes_dias_compras == null
                    ? "text-warning-strong"
                    : "text-muted-foreground"
                }`}
              >
                {(janelaInerte || status?.clientes_dias_compras == null) && (
                  <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                )}
                {status?.clientes_dias_compras == null
                  ? "Sem janela definida: a carga traz o cadastro inteiro do ERP, histórico incluído."
                  : janelaInerte
                    ? "A janela só vale acompanhada das marcas — sem elas o ERP devolve a base inteira, medido em 25/08. Preencha as marcas ou o número acima não recorta nada."
                    : `Entram os clientes que compraram das marcas ${status?.clientes_marcas} nos últimos ${status?.clientes_dias_compras} dias.`}
              </p>
            )}
          </div>

          {/* Empresa do grupo */}
          <div className="rounded-lg border bg-card/40 p-3 space-y-2">
            <Label htmlFor="toth-empresa" className="text-xs">
              Empresa do grupo
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="toth-empresa"
                className="h-8"
                value={empresa}
                onChange={(e) => setEmpresa(e.target.value)}
                placeholder="Todas as empresas"
              />
              <Button
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-[11px] shrink-0"
                onClick={handleSaveEmpresa}
                disabled={updateEmpresa.isPending || !empresaMudou}
              >
                {updateEmpresa.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : "Salvar"}
              </Button>
            </div>

            {empresa.trim() !== "" && (
              <label className="flex items-start gap-2 text-[11px] text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={incluirSemEmpresa}
                  onChange={(e) => setIncluirSemEmpresa(e.target.checked)}
                />
                <span>
                  Trazer também quem não tem atendimento em empresa nenhuma — não é desta
                  empresa, mas também não é de outra.
                </span>
              </label>
            )}

            <p className="text-[11px] text-muted-foreground leading-relaxed">
              {status?.clientes_empresa
                ? `Só entram os clientes atendidos por "${status.clientes_empresa}".`
                : "O ERP devolve as empresas do grupo na mesma resposta e não aceita filtro por empresa — sem escolher uma, a carteira recebe clientes de todas."}
            </p>
          </div>

          {/* Sincronização — a ordem é parte da informação */}
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                variant="outline"
                onClick={handleSimular}
                disabled={isSyncing || simular.isPending}
              >
                {simular.isPending ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <FlaskConical className="w-4 h-4 mr-2" />
                )}
                Simular
              </Button>
              <Button variant="outline" onClick={handleSyncAll} disabled={isSyncing || simular.isPending}>
                {isSyncing ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <RefreshCw className="w-4 h-4 mr-2" />
                )}
                Sincronizar agora
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Simular lê do ERP e mostra o que aconteceria, sem gravar nada.
            </p>

            {simulacao && <DryRunReport data={simulacao} />}

            <div className="grid gap-2 sm:grid-cols-2">
              <SyncRow
                icon={<Users className="w-3.5 h-3.5" />}
                label="Clientes"
                at={status?.last_clientes_sync_at ?? null}
                busy={syncClientes.isPending}
                onRun={() => syncClientes.mutate()}
                disabled={isSyncing}
              />
              <SyncRow
                icon={<Receipt className="w-3.5 h-3.5" />}
                label="Cobranças"
                at={status?.last_cobrancas_sync_at ?? null}
                busy={syncCobrancas.isPending}
                onRun={() => syncCobrancas.mutate()}
                disabled={isSyncing || neverSyncedClients}
                note={
                  neverSyncedClients
                    ? "Sincronize os clientes primeiro — as cobranças são buscadas por CNPJ."
                    : undefined
                }
              />
              {/* Gate por CONFIGURAÇÃO, não por manifesto estático.
                  Pedidos vêm de um servidor separado que a maioria das orgs não
                  tem — o manifesto não sabe disso, a conexão sabe. Mostrar a
                  linha só para quem configurou o Flow é a diferença entre um
                  botão que funciona e um que só sabe falhar. */}
              {status?.flow_base_url && (
                <SyncRow
                  icon={<ShoppingCart className="w-3.5 h-3.5" />}
                  label="Pedidos"
                  at={status?.last_pedidos_sync_at ?? null}
                  busy={syncPedidos.isPending}
                  onRun={() => syncPedidos.mutate({})}
                  disabled={isSyncing || neverSyncedClients}
                  note={
                    neverSyncedClients
                      ? "Sincronize os clientes primeiro — o pedido é ligado ao cliente pelo CNPJ."
                      : undefined
                  }
                />
              )}
            </div>
          </div>

          {/* Modo de sincronização */}
          <div className="space-y-2 border-t pt-4">
            <Label className="text-sm">Modo de sincronização de cliente</Label>
            <Select
              value={status?.erp_sync_mode ?? "enrich_only"}
              onValueChange={(v) => handleSyncModeChange(v as TothSyncMode)}
              disabled={updateSyncMode.isPending}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(SYNC_MODE_LABELS) as TothSyncMode[]).map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {SYNC_MODE_LABELS[mode].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p
              className={cn(
                "text-[11px]",
                status?.erp_sync_mode === "canonical"
                  ? "text-warning-strong flex items-start gap-1"
                  : "text-muted-foreground",
              )}
            >
              {status?.erp_sync_mode === "canonical" && (
                <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
              )}
              {SYNC_MODE_LABELS[status?.erp_sync_mode ?? "enrich_only"].hint}
            </p>
          </div>

          <AlertDialog open={confirmCanonical} onOpenChange={setConfirmCanonical}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Ativar modo ERP canônico?</AlertDialogTitle>
                <AlertDialogDescription>
                  O ERP passa a{" "}
                  <strong>
                    sobrescrever nome, telefone, e-mail e empresa de TODOS os clientes
                  </strong>{" "}
                  da carteira com o dado do Toth, e <strong>cria leads-stub</strong> para clientes
                  do ERP que ainda não existem no CRM. A curadoria feita pela equipe é substituída.{" "}
                  <strong>Não há como desfazer.</strong>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancelar</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    updateSyncMode.mutate("canonical");
                    setConfirmCanonical(false);
                  }}
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                >
                  Ativar canônico
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          {/* O que entra, e o que ainda não dá para saber */}
          <div className="bg-insights/5 border border-insights/20 rounded-lg p-3 text-xs text-muted-foreground space-y-2">
            <p className="font-medium text-insights">O que o Toth traz para a Carteira:</p>
            <ul className="space-y-1">
              {capabilityLines(Boolean(status?.flow_base_url)).map((line) => (
                <li key={line.text} className="flex items-start gap-1.5">
                  <span className={line.live ? "text-insights" : "text-muted-foreground/40"}>•</span>
                  <span className={line.live ? "" : "text-muted-foreground/60"}>
                    {line.text}
                    {!line.live && (
                      <span className="ml-1 text-[10px] uppercase tracking-wide text-muted-foreground/50">
                        · falta o endpoint no ERP
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[11px] leading-relaxed border-t border-insights/15 pt-2">
              <span className="text-foreground">Limitação atual do ERP:</span> as cobranças chegam
              sem a data do pagamento, então ainda não é possível medir prazo médio de recebimento.
              O saldo em aberto e o atraso são confiáveis — um pagamento parcial reduz o valor
              devido em vez de sumir da lista.
            </p>
          </div>
        </motion.div>
      )}
    </>
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-lg bg-insights/10 flex items-center justify-center">
          <Server className="w-5 h-5 text-insights" />
        </div>
        <div className="min-w-0">
          <h3 className="font-semibold">Toth</h3>
          <p className="text-sm text-muted-foreground">
            ERP instalado no servidor da sua empresa
          </p>
        </div>
        <Badge variant={isConnected ? "default" : "secondary"} className="ml-auto shrink-0">
          {isConnected ? (
            <>
              <CheckCircle2 className="w-3 h-3 mr-1" />
              Conectado
            </>
          ) : (
            <>
              <XCircle className="w-3 h-3 mr-1" />
              Desconectado
            </>
          )}
        </Badge>
      </div>

      <TothOAuthCard />

      {/* Conexão legada (usuário e senha): com OAuth 2.1 o endpoint antigo está fora
          do ar. Fica recolhida, não apagada — org em `legacy` segue como estava. */}
      {oauthActive ? (
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
            Conexão legada (usuário e senha) — fora do ar
          </summary>
          <div className="mt-4 space-y-6">{legacyConnection}</div>
        </details>
      ) : (
        legacyConnection
      )}
    </div>
  );
}

/**
 * Relatório do ensaio.
 *
 * A ordem das informações é deliberada: primeiro o que ENTRARIA (é o que se
 * quer saber), depois o efeito colateral sobre conversas (é o que ninguém
 * lembra de perguntar), e por último a amostra para conferência humana.
 *
 * O aviso de "nada foi gravado" fica no topo porque um painel cheio de números
 * grandes é lido como "aconteceu".
 */
function DryRunReport({ data }: { data: TothDryRunResult }) {
  const t = data.totais;
  const adocao = data.adocao_de_conversas;

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="rounded-lg border bg-muted/20 p-3 space-y-3"
    >
      <div className="flex items-center gap-2 flex-wrap">
        <FlaskConical className="w-3.5 h-3.5 text-insights shrink-0" />
        <span className="text-xs font-medium">Simulação — nada foi gravado</span>
        <div className="ml-auto flex items-center gap-1">
          {data.empresa && (
            <Badge variant="secondary" className="text-[10px]">
              {data.empresa}
            </Badge>
          )}
          {data.janela_dias_compras && (
            <Badge
              variant={data.janela_inerte ? "outline" : "secondary"}
              className={`text-[10px] ${data.janela_inerte ? "text-warning-strong border-warning/40" : ""}`}
            >
              últimos {data.janela_dias_compras} dias
              {data.janela_inerte ? " · sem efeito" : ""}
            </Badge>
          )}
          {data.marcas && (
            <Badge variant="secondary" className="text-[10px]">
              marcas {data.marcas}
            </Badge>
          )}
        </div>
      </div>

      {/* A janela sem marcas devolve a base inteira. Sem este aviso, a
          simulação mostra doze mil clientes e parece que o recorte está errado,
          quando o que está faltando é o parâmetro que o liga. */}
      {data.janela_inerte && (
        <p className="text-[11px] text-warning-strong leading-relaxed">
          A janela de {data.janela_dias_compras} dias não filtrou nada: o ERP só a aplica
          acompanhada das marcas.
        </p>
      )}

      {/* Quantos vieram sem último pedido faturado. É o número que diz quanto
          da carteira nunca comprou — e ele muda a leitura de qualquer média. */}
      {(data.sem_ultima_compra?.recebidos > 0 || data.sem_ultima_compra?.descartados > 0) && (
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          <span className="font-medium text-foreground">
            {(
              data.sem_ultima_compra.recebidos + data.sem_ultima_compra.descartados
            ).toLocaleString("pt-BR")}
          </span>{" "}
          sem data de último pedido faturado no ERP
          {data.somente_com_compra
            ? ` — ${data.sem_ultima_compra.descartados.toLocaleString("pt-BR")} deixados de fora pelo recorte estrito.`
            : " — entram assim mesmo; são clientes que pediram e ainda não faturaram."}
        </p>
      )}

      {/* O que o filtro de empresa descartou. Silenciar isso faria a queda na
          contagem parecer erro de leitura do ERP. */}
      {data.fora_do_filtro_de_empresa?.total > 0 && (
        <div className="rounded-md bg-background/60 p-2 space-y-1">
          <p className="text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">
              {data.fora_do_filtro_de_empresa.total.toLocaleString("pt-BR")}
            </span>{" "}
            de fora por não serem de {data.empresa}:
          </p>
          <div className="flex flex-wrap gap-1">
            {Object.entries(data.fora_do_filtro_de_empresa.por_empresa).map(([nome, n]) => (
              <Badge key={nome} variant="outline" className="text-[10px] font-normal">
                {nome} · {n.toLocaleString("pt-BR")}
              </Badge>
            ))}
            {data.fora_do_filtro_de_empresa.sem_empresa > 0 && (
              <Badge variant="outline" className="text-[10px] font-normal">
                sem atendimento ·{" "}
                {data.fora_do_filtro_de_empresa.sem_empresa.toLocaleString("pt-BR")}
              </Badge>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 text-center">
        <Stat label="Recebidos do ERP" value={data.linhas_recebidas} />
        <Stat label="Seriam criados" value={t.wouldCreate} accent={t.wouldCreate > 0} />
        <Stat label="Seriam enriquecidos" value={t.wouldEnrich} />
      </div>

      {t.wouldCreate === 0 && t.wouldEnrich === 0 && (
        <p className="text-[11px] text-warning-strong leading-relaxed">
          Nada entraria. No modo <strong>{data.modo}</strong> o ERP só preenche cliente que já
          existe na carteira — e ela está vazia. Para popular, troque para “ERP canônico”.
        </p>
      )}

      <div className="grid grid-cols-3 gap-2 text-center border-t pt-2">
        <Stat label="Com CNPJ" value={t.withCnpj} />
        <Stat label="Com telefone" value={t.withPhone} />
        <Stat label="Com e-mail" value={t.withEmail} />
      </div>

      {adocao.mensagens > 0 && (
        <div className="rounded border border-warning/30 bg-warning/10 p-2 space-y-1">
          <p className="text-[11px] font-medium text-warning-strong">
            {adocao.mensagens} mensagem(ns) de WhatsApp seriam vinculadas
          </p>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            Conversas hoje sem dono, em {adocao.telefones_que_casariam} telefone(s) que batem com
            clientes do ERP. Não envia nada — é vínculo de dado, e é reversível.
          </p>
        </div>
      )}

      {data.sem_identificador > 0 && (
        <p className="text-[11px] text-destructive">
          {data.sem_identificador} registro(s) sem identificador seriam ignorados.
        </p>
      )}

      {data.amostra.length > 0 && (
        <div className="space-y-1 border-t pt-2">
          <p className="text-[11px] font-medium">Amostra para conferência</p>
          <div className="space-y-1">
            {data.amostra.map((c, i) => (
              <div key={i} className="text-[11px] text-muted-foreground truncate">
                <span className="text-foreground">{String(c.nome ?? "—")}</span>
                {c.cnpj ? ` · ${String(c.cnpj)}` : ""}
                {c.telefone_normalizado ? ` · ${String(c.telefone_normalizado)}` : ""}
              </div>
            ))}
          </div>
        </div>
      )}
    </motion.div>
  );
}

function Stat({ label, value, accent }: { label: string; value: number; accent?: boolean }) {
  return (
    <div className="rounded bg-card/60 py-2">
      <p className={cn("text-base font-semibold", accent && "text-insights")}>
        {value.toLocaleString("pt-BR")}
      </p>
      <p className="text-[10px] text-muted-foreground leading-tight">{label}</p>
    </div>
  );
}

function SyncRow({
  icon,
  label,
  at,
  busy,
  onRun,
  disabled,
  note,
}: {
  icon: React.ReactNode;
  label: string;
  at: string | null;
  busy: boolean;
  onRun: () => void;
  disabled?: boolean;
  note?: string;
}) {
  return (
    <div className="rounded-lg border bg-card/40 p-3 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium flex items-center gap-1.5">
          {icon}
          {label}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-[11px]"
          onClick={onRun}
          disabled={disabled || busy}
        >
          {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : "Sincronizar"}
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {at
          ? formatDistanceToNow(new Date(at), { addSuffix: true, locale: ptBR })
          : "Nunca sincronizado"}
      </p>
      {note && <p className="text-[11px] text-warning-strong/80 leading-snug">{note}</p>}
    </div>
  );
}
