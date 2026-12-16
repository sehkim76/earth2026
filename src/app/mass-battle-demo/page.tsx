import MassBattleDemo from "@/components/battle/mass/MassBattleDemo";

export const dynamic = "force-dynamic";

interface MassBattleDemoPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/**
 * 대규모 부대 전투 시제품 (?n=병사 수 합계, &dpr=해상도 배율 상한, &zoom=카메라 거리, &lineup=1 병종 보기).
 * 브라우저 안에서만 돌고 DB·로그인을 쓰지 않아, 휴대폰 성능 확인용으로 운영에도 열어 둔다.
 */
export default async function MassBattleDemoPage({ searchParams }: MassBattleDemoPageProps) {
  const sp = await searchParams;
  const total = Math.min(8000, Math.max(100, Math.round(Number(one(sp.n)) || 1000)));
  const dpr = Math.min(3, Math.max(0.5, Number(one(sp.dpr)) || 2));
  const zoom = Math.min(260, Math.max(18, Number(one(sp.zoom)) || 95));
  const lineup = one(sp.lineup) === "1";
  return <MassBattleDemo total={total} dpr={dpr} zoom={zoom} lineup={lineup} />;
}
