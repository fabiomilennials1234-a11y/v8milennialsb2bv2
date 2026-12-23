/**
 * Card "Conexão OAuth 2.1" do Toth.
 *
 * O vínculo é feito na tela de login do PRÓPRIO Toth: o botão navega o
 * navegador inteiro até lá e o ERP devolve a pessoa para `/configuracoes` com
 * `?toth=linked` ou `?toth=error&reason=…`. Este card lê esse retorno uma vez,
 * mostra o resultado (aviso no card + toast) e limpa a URL com `replace`.
 *
 * `client_secret` nunca é pré-preenchido nem ecoado: o servidor não o devolve e
 * o campo é esvaziado assim que o salvamento dá certo. O certificado também
 * não volta — a tela só sabe se há um salvo.
 */

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Link2,
  Loader2,
  PauseCircle,
  Unlink,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useIdentity } from "@/modules/identity";
import {
  useTothOAuthState,
  useSaveTothFxConfig,
  useStartTothOAuth,
  useResetTothBreaker,
  useUnlinkToth,
  readTothFxOrigin,
  readTothOAuthReturn,
  tothBreakerMessage,
  tothBreakerLabel,
  TOTH_OAUTH_RETURN_PARAMS,
  type TothOAuthPhase,
  type TothOAuthReturn,
} from "@/modules/integrations";

function formatDateTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : format(d, "dd/MM/yyyy 'às' HH:mm", { locale: ptBR });
}

function phaseLine(phase: TothOAuthPhase, linkedAt: string | null, reason: string | null) {
  const when = formatDateTime(linkedAt);
  switch (phase) {
    case "linked":
      return { Icon: CheckCircle2, tone: "text-success-strong", text: when ? `Vinculado em ${when}` : "Vinculado" };
    case "link_required":
      return { Icon: AlertTriangle, tone: "text-warning-strong", text: "Vínculo expirou — vincule de novo" };
    case "paused":
      return {
        Icon: PauseCircle,
        tone: "text-warning-strong",
        text: `Pausado: ${tothBreakerLabel(reason)}`,
      };
    default:
      return { Icon: XCircle, tone: "text-muted-foreground", text: "Não vinculado" };
  }
}

export function TothOAuthCard() {
  const { isAdmin } = useIdentity();
  const [searchParams, setSearchParams] = useSearchParams();
  const { data: state, isLoading, isError, refetch } = useTothOAuthState();
  const save = useSaveTothFxConfig();
  const start = useStartTothOAuth();
  const reset = useResetTothBreaker();
  const unlink = useUnlinkToth();

  const [origin, setOrigin] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [caPem, setCaPem] = useState("");
  const [removeCa, setRemoveCa] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [result, setResult] = useState<TothOAuthReturn | null>(null);

  // Retorno do callback: lê uma vez e tira os parâmetros da URL. A guarda por ref
  // evita o toast duplicado do StrictMode, já que a URL só muda no render seguinte.
  const handledReturn = useRef(false);
  useEffect(() => {
    if (handledReturn.current) return;
    const parsed = readTothOAuthReturn(searchParams);
    if (!parsed) return;
    handledReturn.current = true;
    setResult(parsed);
    if (parsed.kind === "linked") toast.success(parsed.message, { id: "toth-oauth-return" });
    else toast.error(parsed.message, { id: "toth-oauth-return" });
    const next = new URLSearchParams(searchParams);
    for (const key of TOTH_OAUTH_RETURN_PARAMS) next.delete(key);
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // O endereço salvo vem do servidor; o campo só o assume quando ele chega.
  const savedOrigin = state?.origin ?? "";
  useEffect(() => {
    setOrigin(savedOrigin);
  }, [savedOrigin]);

  if (!isAdmin) return null;

  const reading = readTothFxOrigin(origin);
  const originInvalid = origin.trim() !== "" && !reading.valid;
  const halfCredential = (clientId.trim() === "") !== (clientSecret === "");
  const canSave = reading.valid && !halfCredential && !save.isPending;
  const hasSavedOrigin = !!state?.origin;
  const phase = state?.phase ?? "unlinked";
  const paused = phase === "paused";
  const line = phaseLine(phase, state?.linkedAt ?? null, paused ? state?.breakerReason ?? null : null);
  const lastRefresh = formatDateTime(state?.lastRefreshAt ?? null);

  const handleSave = async () => {
    if (!canSave || !reading.origin) return;
    try {
      await save.mutateAsync({
        origin: reading.origin,
        ...(clientId.trim() && clientSecret
          ? { clientId: clientId.trim(), clientSecret }
          : {}),
        // Em branco mantém o salvo; o checkbox é o único caminho para remover.
        ...(removeCa ? { caPem: "" } : caPem.trim() ? { caPem: caPem.trim() } : {}),
      });
    } catch {
      // O toast de erro já saiu no onError da mutation.
      return;
    }
    setClientId("");
    setClientSecret("");
    setCaPem("");
    setRemoveCa(false);
  };

  return (
    <section aria-labelledby="toth-oauth-title" className="rounded-xl border bg-card/40 p-4 space-y-4">
      <div className="flex items-start gap-2">
        <KeyRound className="w-4 h-4 mt-0.5 shrink-0 text-insights" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <h4 id="toth-oauth-title" className="text-sm font-semibold">
            Conexão OAuth 2.1
          </h4>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            O login é feito na tela do próprio Toth. O Torque nunca vê a senha.
          </p>
        </div>
      </div>

      {isLoading && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          Carregando o estado do vínculo...
        </div>
      )}

      {isError && (
        <div className="flex items-start justify-between gap-2 rounded-lg bg-destructive/10 p-2 text-xs text-destructive" role="alert">
          <span className="flex items-start gap-2">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
            Não foi possível ler o estado do vínculo.
          </span>
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => refetch()}>
            Tentar de novo
          </Button>
        </div>
      )}

      {/* Resultado do retorno do Toth — região viva para leitor de tela */}
      <div role="status" aria-live="polite">
        {result && (
          <p
            className={
              result.kind === "linked"
                ? "flex items-start gap-2 rounded-lg bg-success/10 p-2 text-xs text-success-strong"
                : "flex items-start gap-2 rounded-lg bg-destructive/10 p-2 text-xs text-destructive"
            }
          >
            {result.kind === "linked" ? (
              <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
            )}
            <span>
              {result.kind === "linked" ? "Vínculo concluído. " : "Vínculo não concluído. "}
              {result.message}
            </span>
          </p>
        )}
      </div>

      {state && (
        <div className="space-y-2">
          <p className={`flex items-center gap-1.5 text-xs font-medium ${line.tone}`}>
            <line.Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            {line.text}
          </p>

          {paused && (
            <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 space-y-2">
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                A integração está pausada e não lê o ERP até ser reativada.{" "}
                {tothBreakerMessage(state.breakerReason)}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => reset.mutate()}
                disabled={reset.isPending}
              >
                {reset.isPending && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />}
                Reativar
              </Button>
            </div>
          )}

          {lastRefresh && (
            <p className="text-[11px] text-muted-foreground">Último refresh do acesso: {lastRefresh}</p>
          )}
          {state.lastError && (
            <div className="flex items-start gap-2 rounded-lg bg-destructive/10 p-2 text-xs text-destructive">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
              <span className="break-words">{state.lastError}</span>
            </div>
          )}
        </div>
      )}

      {/* Configuração */}
      <div className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor="toth-fx-origin" className="text-xs">
            Endereço do Toth
          </Label>
          <Input
            id="toth-fx-origin"
            type="url"
            inputMode="url"
            placeholder="https://host:8443"
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={originInvalid}
            aria-describedby={originInvalid ? "toth-fx-origin-erro" : undefined}
          />
          {originInvalid && (
            <p id="toth-fx-origin-erro" className="flex items-start gap-1 text-[11px] text-destructive">
              <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" aria-hidden="true" />
              {reading.message}
            </p>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="toth-fx-client-id" className="text-xs">
              client_id
            </Label>
            <Input
              id="toth-fx-client-id"
              placeholder="Identificador do aplicativo"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="toth-fx-client-secret" className="text-xs">
              client_secret
            </Label>
            <Input
              id="toth-fx-client-secret"
              type="password"
              placeholder="••••••••"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              autoComplete="new-password"
            />
          </div>
        </div>
        {halfCredential ? (
          <p className="flex items-start gap-1 text-[11px] text-warning-strong">
            <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" aria-hidden="true" />
            Preencha client_id e client_secret juntos — ou deixe os dois em branco para manter o que já está salvo.
          </p>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            As credenciais salvas não são exibidas. Em branco, o Torque mantém as atuais.
          </p>
        )}

        <div className="space-y-2">
          <Label htmlFor="toth-fx-ca" className="text-xs">
            Certificado do servidor (opcional, só se o Toth usar certificado próprio)
          </Label>
          <Textarea
            id="toth-fx-ca"
            className="min-h-[72px] text-xs"
            placeholder="-----BEGIN CERTIFICATE-----"
            value={caPem}
            onChange={(e) => setCaPem(e.target.value)}
            spellCheck={false}
            disabled={removeCa}
          />
          {state?.hasCa && (
            <label className="flex items-start gap-2 text-[11px] text-muted-foreground cursor-pointer">
              <Checkbox
                id="toth-fx-remove-ca"
                checked={removeCa}
                onCheckedChange={(v) => setRemoveCa(v === true)}
                className="mt-0.5"
              />
              <span>Há um certificado salvo. Em branco, ele é mantido; marque para removê-lo.</span>
            </label>
          )}
        </div>

        <Button onClick={handleSave} disabled={!canSave}>
          {save.isPending && <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />}
          Salvar
        </Button>
      </div>

      {/* Vínculo */}
      <div className="space-y-2 border-t pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={() => start.mutate()}
            disabled={!hasSavedOrigin || start.isPending}
            aria-describedby="toth-fx-link-hint"
          >
            {start.isPending ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />
            ) : (
              <Link2 className="w-4 h-4 mr-2" aria-hidden="true" />
            )}
            Vincular usuário do ERP
          </Button>
          {state?.linkStatus !== "unlinked" && (
            <Button
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={() => setConfirmUnlink(true)}
              disabled={unlink.isPending}
            >
              <Unlink className="w-4 h-4 mr-2" aria-hidden="true" />
              Desfazer vínculo
            </Button>
          )}
        </div>
        <p id="toth-fx-link-hint" className="text-[11px] text-muted-foreground leading-relaxed">
          {hasSavedOrigin
            ? "Você será levado ao login do Toth, entra com o usuário do ERP e volta para cá."
            : "Salve o endereço do Toth para poder vincular."}
        </p>
        <p className="text-[11px] text-muted-foreground">
          Este usuário pode gravar no ERP. O CRM só lê.
        </p>
      </div>

      <AlertDialog open={confirmUnlink} onOpenChange={setConfirmUnlink}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desfazer o vínculo com o Toth?</AlertDialogTitle>
            <AlertDialogDescription>
              O Torque para de ler o ERP e tenta revogar o acesso no Toth. Os dados já trazidos não
              são afetados. Para voltar, vincule o usuário de novo.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => unlink.mutate()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Desfazer vínculo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
