import { lazy, Suspense, type ComponentProps } from "react";
import { useNavigate } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentTeamMember, useFeaturePermission } from "@/modules/identity";
import { useOrgFeaturesOptional } from "@/contexts/OrgFeaturesContext";
import type { FixedCardContext } from "@/modules/analytics/lib/metrics-studio-fixed-card-contract";
import { useVendedorFiltro } from "@/modules/analytics/hooks/useVendedorFiltro";

const Overview = lazy(() => import("../dashboard/v2/TabVisaoGeralV2").then((m) => ({ default: m.TabVisaoGeralV2 })));
const Performance = lazy(() => import("../dashboard/v2/TabPerformanceV2").then((m) => ({ default: m.TabPerformanceV2 })));
const Health = lazy(() => import("../dashboard/TabSaude").then((m) => ({ default: m.TabSaude })));
const Map = lazy(() => import("../dashboard/v2/TabMapa").then((m) => ({ default: m.TabMapa })));

type OverviewSection = ComponentProps<typeof Overview>["section"];
type PerformanceSection = ComponentProps<typeof Performance>["section"];

function OverviewCard(props: FixedCardContext & { section: OverviewSection }) {
  const { data: member } = useCurrentTeamMember();
  // `null` = equipe inteira. Só os cards marcados `filtraPorVendedor` no
  // registry recortam de verdade; a meta do mês é da organização e a janela
  // avisa nos que ficam de fora.
  const vendedorId = useVendedorFiltro();
  return <Suspense fallback={<Skeleton className="h-40 w-full rounded-2xl" />}><Overview {...props} filterMemberId={vendedorId}isAdmin={member?.role === "admin"} onAskOraculo={() => { /* O briefing tem adaptador próprio abaixo. */ }} /></Suspense>;
}
function PerformanceCard(props: FixedCardContext & { section: PerformanceSection }) {
  const { allowed, isLoading } = useFeaturePermission("performance.view");
  if (isLoading) return <Skeleton className="h-40 w-full rounded-2xl" />;
  if (!allowed) return <p className="py-4 text-[13px] text-muted-foreground">Você não tem permissão para ver a performance da equipe.</p>;
  return <Suspense fallback={<Skeleton className="h-40 w-full rounded-2xl" />}><Performance {...props} /></Suspense>;
}
export function MetaMensalCard(props: FixedCardContext) { return <OverviewCard {...props} section="meta" />; }
export function IndicadoresCard(props: FixedCardContext) { return <OverviewCard {...props} section="kpis" />; }
export function ReceitaAcumuladaCard(props: FixedCardContext) { return <OverviewCard {...props} section="receita" />; }
export function FunilCard(props: FixedCardContext) { return <OverviewCard {...props} section="funil" />; }
export function OperacaoCard(props: FixedCardContext) { return <OverviewCard {...props} section="feed" />; }
export function AtividadeEquipeCard(props: FixedCardContext) { return <PerformanceCard {...props} section="atividade" />; }
export function JornadaCard(props: FixedCardContext) { return <PerformanceCard {...props} section="jornada" />; }
export function MetasEquipeCard(props: FixedCardContext) { return <PerformanceCard {...props} section="metas-equipe" />; }
export function MetasIndividuaisCard(props: FixedCardContext) { return <PerformanceCard {...props} section="metas-individuais" />; }
export function PerdasCard(props: FixedCardContext) { return <PerformanceCard {...props} section="perdas" />; }
export function RealEsperadoCard(props: FixedCardContext) { return <PerformanceCard {...props} section="real-esperado" />; }
export function SaudeCard({ range }: FixedCardContext) { return <Suspense fallback={<Skeleton className="h-64 w-full rounded-2xl" />}><Health range={range} /></Suspense>; }
export function MapaCard() { return <Suspense fallback={<Skeleton className="h-64 w-full rounded-2xl" />}><Map /></Suspense>; }

export function BriefingCard(props: FixedCardContext) {
  const features = useOrgFeaturesOptional();
  const enabled = features ? features.hasFeature("oraculo") : true;
  const { data: member } = useCurrentTeamMember();
  const navigate = useNavigate();
  if (!enabled) return <p className="py-4 text-[13px] text-muted-foreground">O Oráculo não está incluído no plano desta organização.</p>;
  return <Suspense fallback={<Skeleton className="h-40 w-full rounded-2xl" />}>
    <Overview {...props} section="oraculo" isAdmin={member?.role === "admin"} onAskOraculo={() => navigate("/oraculo")} />
  </Suspense>;
}
