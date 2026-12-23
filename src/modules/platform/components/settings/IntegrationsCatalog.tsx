import { useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import {
  ArrowRight,
  CheckCircle2,
  Circle,
  Plug,
  Search,
  Phone,
  Settings2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { FocusCard, FocusTile, InkRow, InkSplit } from "@/components/ui/bento";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { SlotDeAcoesProvider } from "./settings-ui";
import { botaoNoOuroPrimario } from "./settings-classes";

// Componentes de configuração existentes (reaproveitados integralmente)
// `InstagramSettings` (Graph) SAIU do catálogo — decisão do CTO em 14/08/2026.
// O Instagram passa a ter UM caminho só: `InstagramChannelSettings`, pelo
// NotificaMe. O componente continua exportado por MetaSettings porque compartilha
// corpo com o Facebook, que fica; só a porta de entrada dele deixa de existir.
import { FacebookSettings } from "./MetaSettings";
import { GoogleCalendarSettings } from "./GoogleCalendarSettings";
import { TinyErpSettings } from "./TinyErpSettings";
import { OmieSettings } from "./OmieSettings";
import { TothSettings } from "./TothSettings";
import { ElevenLabsSettings } from "./ElevenLabsSettings";
import { WhatsAppSettings } from "./WhatsAppSettings";
import { TorqueCallsSettings } from "./TorqueCallsSettings";
import { InstagramChannelSettings } from "./InstagramChannelSettings";

// Hooks de status
import { useMetaConnectionStatusByType } from "@/modules/communication/hooks/useMetaConnection";
import { useGoogleCalendarStatus } from "@/modules/integrations/hooks/useGoogleCalendar";
import { useTinyErpStatus } from "@/modules/carteira/hooks/useTinyErp";
import { useOmieStatus, useTothStatus } from "@/modules/integrations";
import { useWhatsAppInstances, useVoipSessions } from "@/modules/communication";
// Import direto do módulo do hook, e não do barrel, pelo MESMO motivo do
// `useMetaConnection` logo acima: a suíte deste arquivo mocka
// `@/modules/communication` de forma exaustiva, e um export a mais no barrel
// deixaria o CI vermelho por um símbolo que o mock não conhece — não por
// defeito. Aqui não entra hook nenhum: só a função de leitura e a chave.
import {
  fetchMessagingChannels,
  messagingChannelsQueryKey,
} from "@/modules/communication/hooks/useMessagingChannels";
import { useOrganization } from "@/modules/identity";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useOrgFeatures } from "@/contexts/OrgFeaturesContext";
import { useFeatureFlag } from "@/modules/platform/hooks/useFeatureFlag";
import type { FeatureKey } from "@/modules/platform/lib/feature-registry";

// ─── Brand Logos (SVG inline para visual premium) ───────

function WhatsAppLogo() {
  return (
    <svg viewBox="0 0 48 48" className="w-full h-full">
      <rect width="48" height="48" rx="12" fill="#25D366" />
      <path
        d="M34.6 13.4C32.1 10.9 28.7 9.5 25.1 9.5c-7.5 0-13.6 6.1-13.6 13.6 0 2.4.6 4.7 1.8 6.8L11.4 37l7.3-1.9c2 1.1 4.2 1.6 6.4 1.6 7.5 0 13.6-6.1 13.6-13.6 0-3.6-1.4-7.1-4.1-9.7zM25.1 34.3c-2 0-4-.5-5.7-1.6l-.4-.2-4.2 1.1 1.1-4.1-.3-.4c-1.1-1.8-1.7-3.9-1.7-6 0-6.2 5.1-11.3 11.3-11.3 3 0 5.8 1.2 8 3.3 2.1 2.1 3.3 5 3.3 8-.1 6.3-5.2 11.2-11.4 11.2zm6.2-8.4c-.3-.2-2-1-2.3-1.1-.3-.1-.5-.2-.7.2s-.8 1.1-1 1.3c-.2.2-.3.2-.6.1-.3-.2-1.4-.5-2.6-1.6-1-.9-1.6-2-1.8-2.3-.2-.3 0-.5.1-.7.1-.1.3-.4.4-.5.1-.2.2-.3.3-.5.1-.2 0-.4 0-.5-.1-.2-.7-1.7-1-2.3-.3-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.5s1.1 2.9 1.2 3.1c.2.2 2.1 3.2 5.1 4.5.7.3 1.3.5 1.7.6.7.2 1.4.2 1.9.1.6-.1 1.8-.7 2-1.4.3-.7.3-1.3.2-1.4-.1-.2-.3-.3-.6-.4z"
        fill="white"
      />
    </svg>
  );
}

function FacebookLogo() {
  return (
    <svg viewBox="0 0 48 48" className="w-full h-full">
      <rect width="48" height="48" rx="12" fill="#1877F2" />
      <path
        d="M29.5 25.5l.7-4.5h-4.3V18c0-1.2.6-2.4 2.5-2.4h2V11.8s-1.8-.3-3.5-.3c-3.6 0-5.9 2.2-5.9 6.1V21h-4v4.5h4V38h4.9V25.5h3.6z"
        fill="white"
      />
    </svg>
  );
}

function InstagramLogo() {
  return (
    <svg viewBox="0 0 48 48" className="w-full h-full">
      <defs>
        <linearGradient id="ig-grad" x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#FFDC80" />
          <stop offset="25%" stopColor="#F77737" />
          <stop offset="50%" stopColor="#E1306C" />
          <stop offset="75%" stopColor="#C13584" />
          <stop offset="100%" stopColor="#833AB4" />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="12" fill="url(#ig-grad)" />
      <rect x="14" y="14" width="20" height="20" rx="6" stroke="white" strokeWidth="2.5" fill="none" />
      <circle cx="24" cy="24" r="5" stroke="white" strokeWidth="2.5" fill="none" />
      <circle cx="30.5" cy="17.5" r="1.8" fill="white" />
    </svg>
  );
}

function GoogleCalendarLogo() {
  return (
    <svg viewBox="0 0 48 48" className="w-full h-full">
      <rect width="48" height="48" rx="12" fill="#4285F4" />
      <rect x="13" y="11" width="22" height="26" rx="3" fill="white" />
      <rect x="13" y="11" width="22" height="8" rx="3" fill="#EA4335" />
      <rect x="17" y="22" width="4" height="4" rx="0.5" fill="#4285F4" />
      <rect x="22" y="22" width="4" height="4" rx="0.5" fill="#4285F4" />
      <rect x="27" y="22" width="4" height="4" rx="0.5" fill="#4285F4" />
      <rect x="17" y="28" width="4" height="4" rx="0.5" fill="#4285F4" />
      <rect x="22" y="28" width="4" height="4" rx="0.5" fill="#4285F4" />
      <line x1="19" y1="9" x2="19" y2="14" stroke="#616161" strokeWidth="2" strokeLinecap="round" />
      <line x1="29" y1="9" x2="29" y2="14" stroke="#616161" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function TinyErpLogo() {
  return (
    <svg viewBox="0 0 48 48" className="w-full h-full">
      <rect width="48" height="48" rx="12" fill="#7C3AED" />
      <path d="M15 16h18v3H15zM15 22h12v3H15zM15 28h15v3H15z" fill="white" opacity="0.9" />
      <circle cx="33" cy="31" r="4" fill="#A78BFA" />
      <path d="M31.5 31l1.2 1.2 2.3-2.3" stroke="white" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function OmieLogo() {
  return (
    <svg viewBox="0 0 48 48" className="w-full h-full">
      <rect width="48" height="48" rx="12" fill="#00A868" />
      <circle cx="24" cy="24" r="10" stroke="white" strokeWidth="3" fill="none" />
      <circle cx="24" cy="24" r="3.5" fill="white" />
    </svg>
  );
}

function TothLogo() {
  // ERP on-premise: a marca visual é o servidor da própria empresa, não uma nuvem.
  return (
    <svg viewBox="0 0 48 48" className="w-full h-full">
      <rect width="48" height="48" rx="12" fill="#0EA5E9" />
      <rect x="13" y="13" width="22" height="8" rx="2" fill="white" opacity="0.95" />
      <rect x="13" y="27" width="22" height="8" rx="2" fill="white" opacity="0.7" />
      <circle cx="17.5" cy="17" r="1.5" fill="#0EA5E9" />
      <circle cx="17.5" cy="31" r="1.5" fill="#0EA5E9" />
    </svg>
  );
}

function ElevenLabsLogo() {
  return (
    <svg viewBox="0 0 48 48" className="w-full h-full">
      <rect width="48" height="48" rx="12" fill="#0F0F0F" />
      <rect x="18" y="13" width="4" height="22" rx="2" fill="white" />
      <rect x="26" y="13" width="4" height="22" rx="2" fill="white" />
    </svg>
  );
}

// TorqueCalls é produto próprio (não uma marca externa) — por isso, ao
// contrário dos logos acima, usa o token `primary` do tema em vez de um hex
// de marca. Cor literal aqui seria bug (CLAUDE.md), e uma marca de terceiro
// não existe para copiar.
function TorqueCallsLogo() {
  return (
    <div className="flex h-full w-full items-center justify-center rounded-xl bg-primary">
      <Phone className="h-6 w-6 text-primary-foreground" />
    </div>
  );
}

// ─── Types ──────────────────────────────────────────────

type IntegrationCategory = "messaging" | "crm" | "calendar" | "ai" | "marketing";

interface IntegrationDef {
  id: string;
  name: string;
  description: string;
  longDescription: string;
  category: IntegrationCategory;
  logo: ReactNode;
  features: string[];
  /** ID do componente de settings a renderizar no modal */
  settingsId: string;
  /** Quando presente, o cartão só aparece se a organização tiver a feature. */
  featureKey?: FeatureKey;
  /**
   * Quando presente, o cartão só aparece se a flag jsonb homônima estiver
   * ligada em `organizations.feature_flags`.
   *
   * DIFERENTE de `featureKey`, e de propósito: `featureKey` é PLANO (o que a org
   * paga, tipado no catálogo de features), esta é ROLLOUT (o que já está pronto
   * para esta org, ligado por UPDATE direto). Um canal em rollout não vira item
   * de plano até existir de verdade — e enquanto não vira, não aparece no
   * BillingOverrideModal. Aceito conscientemente.
   */
  flagKey?: string;
}

const CATEGORY_LABELS: Record<IntegrationCategory, string> = {
  messaging: "Mensagens",
  marketing: "Marketing & Redes Sociais",
  calendar: "Calendário",
  crm: "CRM & ERP",
  ai: "Inteligência Artificial",
};

const CATEGORY_ORDER: IntegrationCategory[] = ["messaging", "marketing", "calendar", "crm", "ai"];

// ─── Integration Definitions ────────────────────────────

const INTEGRATIONS: IntegrationDef[] = [
  {
    id: "whatsapp",
    name: "WhatsApp Business",
    description: "Conecte números para envio e recebimento de mensagens automatizadas.",
    longDescription: "Conecte números de WhatsApp via QR Code para habilitar envio de mensagens automáticas pelo Copilot, disparos em campanhas e atendimento integrado ao chat do Torque.",
    category: "messaging",
    logo: <WhatsAppLogo />,
    features: ["Múltiplas instâncias", "QR Code", "Disparos automatizados", "Chat integrado"],
    settingsId: "whatsapp",
  },
  {
    id: "torquecalls",
    name: "TorqueCalls",
    description: "Ligue por WhatsApp direto do CRM, sem sair da conversa.",
    longDescription: "Ative chamada de voz num número de WhatsApp que você já conectou. O vendedor liga pelo chat do lead, e a ligação sai pelo próprio WhatsApp da empresa.",
    category: "messaging",
    logo: <TorqueCallsLogo />,
    features: ["Chamada pelo chat", "Usa o número que já existe", "Histórico no lead"],
    settingsId: "torquecalls",
    featureKey: "voice_calls",
  },
  {
    // Instagram como CANAL DE ATENDIMENTO, pelo NotificaMe — prateleira
    // diferente do card "Instagram" de marketing, que é o caminho antigo pela
    // Graph API e continua existindo por mais uma fatia (é ele que tem caixa de
    // entrada hoje). Dois caminhos, dois rótulos, nunca "Instagram" duas vezes
    // com o mesmo nome na mesma prateleira.
    id: "instagram_oficial",
    name: "Instagram (oficial)",
    description: "Conecte a conta profissional com verificação da Meta.",
    longDescription:
      "Conecte a conta profissional do Instagram pelo login da Meta, sem depender de um app próprio. Esta etapa entrega a conexão da conta; o recebimento de mensagens diretas no Torque entra em seguida.",
    category: "messaging",
    logo: <InstagramLogo />,
    features: ["Conta profissional", "Login pela Meta", "Direct — em breve"],
    settingsId: "instagram_oficial",
    flagKey: "notificame_instagram",
  },
  {
    id: "facebook",
    name: "Meta — Facebook e Instagram",
    description: "Mensagens, leads e resultados das suas contas Meta.",
    longDescription: "Conecte páginas, Instagram profissional e contas de anúncios para reunir Messenger, Direct, leads e métricas de campanhas no Torque.",
    category: "marketing",
    logo: <FacebookLogo />,
    features: ["Lead Ads automático", "Messenger e Direct", "Métricas de anúncios", "Múltiplos ativos"],
    settingsId: "facebook",
  },
  // O card "Instagram" do caminho Graph foi REMOVIDO em 14/08/2026 (decisão do
  // CTO). Ele levava ao OAuth do nosso próprio app Meta, que não tem App Review:
  // a Meta respondia "esse app não está disponível" e o fluxo morria ali. Instagram
  // agora tem uma porta só, `instagram_oficial`, pelo NotificaMe.
  //
  // `meta_connections` e `meta_pages` NÃO foram tocadas: os mesmos registros
  // alimentam Lead Ads e o card de Facebook, que continuam de pé. O que saiu é a
  // porta de entrada, não o dado.
  {
    id: "google_calendar",
    name: "Google Calendar",
    description: "Sincronize reuniões e gere links do Google Meet automaticamente.",
    longDescription: "Conecte sua conta Google para criar eventos automaticamente ao agendar reuniões no Torque, com geração automática de links do Google Meet e sincronização bidirecional.",
    category: "calendar",
    logo: <GoogleCalendarLogo />,
    features: ["Criação automática de eventos", "Links do Google Meet", "Sincronização bidirecional"],
    settingsId: "google_calendar",
  },
  {
    id: "tinyerp",
    name: "TinyERP",
    description: "Sincronize produtos e pedidos com seu sistema de gestão.",
    longDescription: "Conecte o TinyERP para sincronizar seu catálogo de produtos, gerar pedidos automaticamente ao fechar vendas e manter o estoque atualizado entre os dois sistemas.",
    category: "crm",
    logo: <TinyErpLogo />,
    features: ["Sync de produtos", "Pedidos automáticos", "Catálogo unificado"],
    settingsId: "tinyerp",
  },
  {
    id: "omie",
    name: "Omie",
    description: "Traga faturamento e contas a receber do ERP para a Carteira.",
    longDescription: "Conecte a Omie para casar clientes e pedidos por CNPJ, acompanhar faturamento (NF-e) e contas a receber, e enxergar inadimplência e receita em risco direto na Carteira. O ERP é a fonte da verdade do dinheiro; o CRM, da relação.",
    category: "crm",
    logo: <OmieLogo />,
    features: ["Clientes", "Pedidos", "Faturamento — em breve", "Contas a receber — em breve"],
    settingsId: "omie",
  },
  {
    id: "toth",
    name: "Toth",
    description: "Conecte o Toth instalado no servidor da sua empresa.",
    longDescription: "O Toth roda dentro da rede da sua empresa, então a conexão é feita apontando o Torque para o endereço do seu servidor. Traz o cadastro de clientes, casado por CNPJ, e as cobranças em aberto, pagas e atrasadas — o que alimenta inadimplência e receita em risco na Carteira.",
    category: "crm",
    logo: <TothLogo />,
    features: ["Clientes por CNPJ", "Cobranças", "Pedidos — em breve"],
    settingsId: "toth",
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    description: "Habilite voz com IA para o Copilot enviar áudios naturais.",
    longDescription: "Configure a API da ElevenLabs para que o Copilot possa gerar e enviar mensagens de áudio com voz natural via WhatsApp, melhorando a experiência de atendimento automatizado.",
    category: "ai",
    logo: <ElevenLabsLogo />,
    features: ["Áudios com IA", "Vozes naturais", "Integração com Copilot"],
    settingsId: "elevenlabs",
  },
];

// ─── Status Hook ────────────────────────────────────────

function useIntegrationStatuses() {
  const { isConnected: fbConnected } = useMetaConnectionStatusByType("facebook");
  // Sem consulta de status de Instagram pelo Graph: o card que a consumia saiu.
  // O status do Instagram agora vem de `messaging_channels` (connectedInstagram).
  const { data: calendarStatus } = useGoogleCalendarStatus();
  const { data: tinyStatus } = useTinyErpStatus();
  const { data: omieStatus } = useOmieStatus();
  const { data: tothStatus } = useTothStatus();
  const { data: whatsappInstances = [] } = useWhatsAppInstances();
  const { data: voipSessions = [] } = useVoipSessions();
  const { organizationId } = useOrganization();

  // Estado REAL do canal novo. Antes era `connected: false` chumbado: o cartão
  // de uma org COM Instagram conectado dizia "não conectado" e não entrava na
  // contagem — um número errado no lugar mais visível da tela.
  //
  // A queryKey é a MESMA de `useMessagingChannels`, de propósito: o
  // `invalidateQueries` que roda no fim da conexão atualiza este selo sem
  // precisar saber que ele existe. Duas chaves diferentes deixariam o badge
  // parado até o próximo F5.
  //
  // `enabled` pela flag pelo mesmo motivo do card: a tabela só existe depois da
  // migration desta fatia, e a flag desligada é exatamente o período em que ela
  // pode não existir no ambiente.
  const notificameInstagramFlag = useFeatureFlag("notificame_instagram");
  const { data: messagingChannels = [] } = useQuery({
    queryKey: messagingChannelsQueryKey(organizationId),
    enabled: notificameInstagramFlag.enabled && !!organizationId,
    queryFn: () => fetchMessagingChannels(organizationId as string),
  });

  const { data: orgData } = useQuery({
    queryKey: ["org-elevenlabs-key", organizationId],
    queryFn: async () => {
      if (!organizationId) return null;
      const { data } = await supabase
        .from("organizations")
        .select("elevenlabs_api_key")
        .eq("id", organizationId)
        .single();
      return data;
    },
    enabled: !!organizationId,
    staleTime: 5 * 60 * 1000,
  });

  const connectedInstances = whatsappInstances.filter(
    (i: any) => i.status === "connected" || i.status === "open"
  );
  // `open`, e não `!== "closed"`. Este badge é EXIBIÇÃO, e exibição segue o
  // que o resto do sistema exige para deixar ligar: `fn_voip_call_reserve` e
  // `call-plane.ts` recusam qualquer sessão que não esteja `open`, com
  // `session_not_open`.
  //
  // O predicado `!== "closed"` continua certo — mas para o TETO, em
  // `TorqueCallsSettings`, onde a pergunta é outra: sessão `pending` já ocupa
  // websocket e memória na VPS. Os dois predicados divergem de propósito; ver
  // o comentário longo lá.
  const activeVoiceSessions = voipSessions.filter((s) => s.status === "open");

  // `status === "connected"` e não "existe uma linha": um perfil que caiu
  // continua na tabela como `disconnected`, e chamar isso de conectado é a mesma
  // mentira que o badge do TorqueCalls contava com sessão `pending`.
  const connectedInstagram = messagingChannels.filter(
    (c) => c.channel_type === "instagram" && c.status === "connected",
  );

  return {
    whatsapp: {
      connected: connectedInstances.length > 0,
      detail: connectedInstances.length > 0
        ? `${connectedInstances.length} instância(s)`
        : undefined,
    },
    torquecalls: {
      connected: activeVoiceSessions.length > 0,
      detail: activeVoiceSessions.length > 0
        ? `${activeVoiceSessions.length} número(s) com voz`
        : undefined,
    },
    facebook: {
      connected: !!fbConnected,
      detail: fbConnected ? "Páginas conectadas" : undefined,
    },
    instagram_oficial: {
      connected: connectedInstagram.length > 0,
      // O @ da conta quando é uma só — é o que o usuário reconhece. Sem handle
      // (o fornecedor nem sempre manda), o nome do perfil; nunca um telefone,
      // porque perfil de Instagram não tem um.
      detail:
        connectedInstagram.length === 1
          ? connectedInstagram[0].handle
            ? `@${connectedInstagram[0].handle}`
            : connectedInstagram[0].display_name
          : connectedInstagram.length > 1
            ? `${connectedInstagram.length} contas`
            : undefined,
    },
    google_calendar: {
      connected: !!calendarStatus?.connected,
      detail: calendarStatus?.google_email || undefined,
    },
    tinyerp: {
      connected: !!tinyStatus?.connected,
      detail: tinyStatus?.connected ? "API conectada" : undefined,
    },
    omie: {
      connected: !!omieStatus?.connected,
      detail: omieStatus?.connected ? "Conectado" : undefined,
    },
    toth: {
      connected: !!tothStatus?.connected,
      // O card do catálogo já denuncia a falta de TLS — quem varre a lista de
      // integrações vê o risco sem precisar abrir a tela de configuração.
      detail: tothStatus?.connected
        ? tothStatus.insecure_transport
          ? "Conectado · sem criptografia"
          : "Conectado"
        : undefined,
    },
    elevenlabs: {
      connected: !!orgData?.elevenlabs_api_key,
      detail: orgData?.elevenlabs_api_key ? "Chave configurada" : undefined,
    },
  };
}

type StatusMap = ReturnType<typeof useIntegrationStatuses>;

// ─── Integration Card ───────────────────────────────────

/**
 * Cartão do catálogo (V5): ícone, estado em pílula, nome, descrição e um
 * rodapé com a linha de estado conhecida + "Configurar →". O cartão inteiro
 * abre o modal com o mouse; o botão do rodapé é o alvo de teclado.
 */
function IntegrationCard({
  integration,
  status,
  onClick,
  index,
}: {
  integration: IntegrationDef;
  status: { connected: boolean; detail?: string };
  onClick: () => void;
  index: number;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.03, duration: 0.25 }}
      className="h-full"
    >
      <div
        onClick={onClick}
        className="group flex h-full cursor-pointer flex-col rounded-[18px] border border-border bg-card p-4 transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-foreground/15 hover:shadow-relevo-alto motion-reduce:transition-none"
      >
        <div className="flex items-start justify-between gap-3">
          {/* Logo de marca de terceiro — cor literal é a marca, não tema. */}
          <div className="h-10 w-10 shrink-0 overflow-hidden rounded-xl shadow-sm">{integration.logo}</div>
          {status.connected ? (
            <Badge variant="success" className="shrink-0 gap-1.5">
              <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-success" />
              Conectado
            </Badge>
          ) : (
            <Badge variant="outline" className="shrink-0 font-semibold text-muted-foreground">
              Disponível
            </Badge>
          )}
        </div>

        <div className="mt-3 min-w-0 flex-1">
          <h3 className="text-[15px] font-bold tracking-tight">{integration.name}</h3>
          <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground">
            {integration.description}
          </p>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-border pt-3">
          <span className="min-w-0 truncate text-[11.5px] text-muted-foreground">
            {status.connected ? status.detail ?? "Conectado" : "Não conectado"}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClick();
            }}
            aria-label={`${status.connected ? "Configurar" : "Conectar"} ${integration.name}`}
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[12px] font-bold text-foreground transition-colors hover:text-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {status.connected ? "Configurar" : "Conectar"}
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </button>
        </div>
      </div>
    </motion.div>
  );
}

// ─── Integration Modal ──────────────────────────────────

function IntegrationModal({
  integration,
  status,
  open,
  onClose,
}: {
  integration: IntegrationDef;
  status: { connected: boolean; detail?: string };
  open: boolean;
  onClose: () => void;
}) {
  const SettingsComponent = getSettingsComponent(integration.settingsId);

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl gap-0 overflow-hidden p-0">
        {/* Header */}
        <div className="border-b border-border px-6 pb-4 pt-6">
          <DialogHeader>
            <div className="flex items-center gap-4 pr-6">
              <div className="h-12 w-12 shrink-0 overflow-hidden rounded-xl shadow-sm">
                {integration.logo}
              </div>
              <div className="min-w-0 flex-1">
                <DialogTitle className="text-lg font-extrabold tracking-[-0.02em]">{integration.name}</DialogTitle>
                <p className="mt-0.5 text-[11px] font-bold uppercase tracking-[.06em] text-muted-foreground">
                  {CATEGORY_LABELS[integration.category]}
                </p>
              </div>
              {status.connected ? (
                <Badge variant="success" className="shrink-0">
                  <CheckCircle2 className="mr-1 h-3 w-3" />
                  Conectado
                </Badge>
              ) : (
                <Badge variant="soft" className="shrink-0">
                  <Circle className="mr-1 h-3 w-3" />
                  Disponível
                </Badge>
              )}
            </div>
          </DialogHeader>
        </div>

        {/* Body */}
        <ScrollArea className="max-h-[calc(85vh-120px)]">
          <div className="space-y-6 px-6 py-5">
            {/* About */}
            <div>
              <h4 className="mb-2 text-[11px] font-bold uppercase tracking-[.06em] text-muted-foreground">Sobre esta integração</h4>
              <p className="text-sm leading-relaxed text-foreground/80">
                {integration.longDescription}
              </p>
            </div>

            {/* Features */}
            <div>
              <h4 className="mb-2 text-[11px] font-bold uppercase tracking-[.06em] text-muted-foreground">Recursos</h4>
              <div className="flex flex-wrap gap-2">
                {integration.features.map((f) => (
                  <Badge key={f} variant="soft" className="text-xs font-medium">
                    {f}
                  </Badge>
                ))}
              </div>
            </div>

            {/* Settings Component */}
            <div className="border-t border-border pt-5">
              <h4 className="mb-4 text-[11px] font-bold uppercase tracking-[.06em] text-muted-foreground">Configuração</h4>
              {/* O painel dentro do modal não publica ação no cabeçalho da
                  página: o botão fica junto dele. */}
              <SlotDeAcoesProvider value={null}>
                {SettingsComponent && <SettingsComponent />}
              </SlotDeAcoesProvider>
            </div>
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

/** No modal não cabe lista + foco lado a lado — o painel empilha. */
function WhatsAppEmbutido() {
  return <WhatsAppSettings embedded />;
}

function getSettingsComponent(settingsId: string): React.FC | null {
  switch (settingsId) {
    case "whatsapp":
      return WhatsAppEmbutido;
    case "torquecalls":
      return TorqueCallsSettings;
    case "facebook":
      return FacebookSettings;
    // `case "instagram"` (Graph) foi removido junto com o card. Não existe mais
    // porta para ele: Instagram tem um caminho só, e é este.
    case "instagram_oficial":
      return InstagramChannelSettings;
    case "google_calendar":
      return GoogleCalendarSettings;
    case "tinyerp":
      return TinyErpSettings;
    case "omie":
      return OmieSettings;
    case "toth":
      return TothSettings;
    case "elevenlabs":
      return ElevenLabsSettings;
    default:
      return null;
  }
}

// ─── Main Catalog ───────────────────────────────────────

export default function IntegrationsCatalog() {
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    // `?toth=` é o retorno do login no ERP: abre o cartão onde o resultado aparece.
    if (params.has("meta")) return "facebook";
    return params.has("toth") ? "toth" : params.get("integracao");
  });
  const [focoId, setFocoId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterCategory, setFilterCategory] = useState<IntegrationCategory | "all">("all");
  const statuses = useIntegrationStatuses();
  const { hasFeature } = useOrgFeatures();
  // Rollout por org, jsonb `organizations.feature_flags`. Fail-closed: enquanto
  // carrega, o cartão não aparece — nunca piscar uma porta que pode não existir.
  const notificameInstagramFlag = useFeatureFlag("notificame_instagram");
  const ROLLOUT_FLAGS: Record<string, boolean> = {
    notificame_instagram: notificameInstagramFlag.enabled,
  };

  // Gate de interface — o servidor já checa a mesma feature em torquecalls-control;
  // isto só evita mostrar um cartão que o plano da organização não paga. O gate
  // de `flagKey` é outra pergunta (rollout, não plano) e some junto com a flag.
  const visibleIntegrations = INTEGRATIONS.filter(
    (i) =>
      (!i.featureKey || hasFeature(i.featureKey)) &&
      (!i.flagKey || ROLLOUT_FLAGS[i.flagKey] === true),
  );

  const statusOf = (i: IntegrationDef) => statuses[i.id as keyof StatusMap];
  const conectadas = visibleIntegrations.filter((i) => statusOf(i)?.connected);
  const connectedCount = conectadas.length;
  const totalCount = visibleIntegrations.length;

  const filtered = visibleIntegrations.filter((i) => {
    const matchesSearch =
      search === "" ||
      i.name.toLowerCase().includes(search.toLowerCase()) ||
      i.description.toLowerCase().includes(search.toLowerCase());
    const matchesCategory = filterCategory === "all" || i.category === filterCategory;
    return matchesSearch && matchesCategory;
  });

  // V5: o catálogo sai agrupado por categoria sempre ("MENSAGENS (3)" + grade).
  const grupos = CATEGORY_ORDER.map((cat) => ({
    cat,
    itens: filtered.filter((i) => i.category === cat),
  })).filter((g) => g.itens.length > 0);

  const selected = visibleIntegrations.find((i) => i.id === selectedId);
  const foco = conectadas.find((i) => i.id === focoId) ?? conectadas[0] ?? null;

  const chipClass = (active: boolean) =>
    cn(
      "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-[background-color,color,box-shadow] duration-150",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      active
        ? "bg-tinta text-tinta-foreground shadow-relevo-tinta dark:bg-foreground dark:text-background"
        : "border border-card-border bg-card text-muted-foreground shadow-relevo hover:text-foreground",
    );

  return (
    <div className="space-y-5">
      {/* Filtros: categorias à esquerda (a faixa rola no celular), busca à direita. */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="-mx-4 flex min-w-0 flex-1 gap-2 overflow-x-auto px-4 pb-1 scrollbar-hide sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
          <button
            onClick={() => setFilterCategory("all")}
            aria-pressed={filterCategory === "all"}
            className={chipClass(filterCategory === "all")}
          >
            Todos
          </button>
          {CATEGORY_ORDER.map((cat) => (
            <button
              key={cat}
              onClick={() => setFilterCategory(cat)}
              aria-pressed={filterCategory === cat}
              className={chipClass(filterCategory === cat)}
            >
              {CATEGORY_LABELS[cat]}
            </button>
          ))}
          {/* ⚠️ HERDADO: "Conectadas" não filtra — volta para "Todos". Fica
              assim até decisão; o restyle só trocou a forma. */}
          <button
            onClick={() => setFilterCategory("all")}
            className={chipClass(false)}
          >
            <CheckCircle2 className="h-3 w-3 text-success-strong" />
            Conectadas
          </button>
        </div>

        <div className="relative w-full lg:w-64">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Buscar integração..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-10 rounded-full pl-10"
          />
        </div>
      </div>

      {/* Conectadas agora: lista em tinta + o detalhe da selecionada. Só existe
          quando há o que listar — sem conexão, o catálogo já diz tudo. */}
      {foco && (
        <InkSplit
          title="Conectadas agora"
          count={`${connectedCount} ${connectedCount === 1 ? "ativa" : "ativas"}`}
          actions={
            <span className="hidden text-[11.5px] text-tinta-muted sm:inline">
              Selecione para ver recursos e configuração
            </span>
          }
          list={conectadas.map((integration) => {
            const status = statusOf(integration);
            const selecionada = integration.id === foco.id;
            return (
              <InkRow key={integration.id} selected={selecionada} onClick={() => setFocoId(integration.id)}>
                <span className="h-[34px] w-[34px] shrink-0 overflow-hidden rounded-[11px]">{integration.logo}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-bold">{integration.name}</span>
                  <span
                    className={cn(
                      "mt-0.5 block truncate text-[11.5px]",
                      selecionada ? "text-primary-foreground/70" : "text-tinta-muted",
                    )}
                  >
                    {status?.detail ?? "Conectado"}
                  </span>
                </span>
              </InkRow>
            );
          })}
          detail={
            <FocusCard className="h-full gap-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <Badge variant="ink" className="gap-1.5">
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-success" />
                    {CATEGORY_LABELS[foco.category]}
                  </Badge>
                  <h3 className="mt-2.5 text-[1.45rem] font-extrabold leading-[1.12] tracking-[-0.035em] max-sm:text-[1.25rem]">
                    {foco.name}
                  </h3>
                  <p className="mt-1.5 max-w-[60ch] text-[13px] leading-relaxed text-primary-foreground/75">
                    {foco.longDescription}
                  </p>
                </div>
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-xl shadow-sm">{foco.logo}</div>
              </div>

              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                <FocusTile>
                  <p className="text-[11px] font-bold text-primary-foreground/65">Estado</p>
                  <p className="mt-1 truncate text-[1rem] font-extrabold tracking-[-0.02em]">
                    {statusOf(foco)?.detail ?? "Conectado"}
                  </p>
                </FocusTile>
                <FocusTile>
                  <p className="text-[11px] font-bold text-primary-foreground/65">Recursos</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {foco.features.map((f) => (
                      <span key={f} className="rounded-full bg-primary-foreground/[.12] px-2.5 py-0.5 text-[11px] font-bold">
                        {f}
                      </span>
                    ))}
                  </div>
                </FocusTile>
              </div>

              <div className="mt-auto flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedId(foco.id)}
                  className={botaoNoOuroPrimario}
                >
                  <Settings2 />
                  Configurar {foco.name}
                </button>
              </div>
            </FocusCard>
          }
        />
      )}

      {/* Catálogo agrupado por categoria */}
      <section
        aria-labelledby="catalogo-integracoes-titulo"
        className="rounded-card border border-card-border bg-card p-5 text-card-foreground shadow-relevo sm:p-6"
      >
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="catalogo-integracoes-titulo" className="text-base font-bold tracking-tight">
              Catálogo de integrações
            </h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">
              {filtered.length} de {totalCount}
              {filterCategory === "all" ? " · todas as categorias" : ` · ${CATEGORY_LABELS[filterCategory]}`}
            </p>
          </div>
          <Badge variant={connectedCount > 0 ? "success" : "soft"} className="tabular-nums">
            {connectedCount}/{totalCount} conectadas
          </Badge>
        </div>

        <div className="space-y-6">
          {grupos.map(({ cat, itens }) => (
            <div key={cat}>
              <h3 className="mb-3 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.06em] text-muted-foreground">
                {CATEGORY_LABELS[cat]}
                <span className="rounded-full bg-muted px-1.5 py-px text-[10px] tabular-nums text-foreground/70">
                  {itens.length}
                </span>
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {itens.map((integration, index) => (
                  <IntegrationCard
                    key={integration.id}
                    integration={integration}
                    status={statusOf(integration)}
                    onClick={() => setSelectedId(integration.id)}
                    index={index}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>

        {filtered.length === 0 && (
          <div className="rounded-card border border-dashed border-border py-12 text-center text-muted-foreground">
            <Plug className="mx-auto mb-2 h-8 w-8 opacity-40" />
            <p className="text-sm">Nenhuma integração encontrada</p>
          </div>
        )}
      </section>

      {/* Modal */}
      {selected && (
        <IntegrationModal
          integration={selected}
          status={statuses[selected.id as keyof StatusMap]}
          open={!!selectedId}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}
