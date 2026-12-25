import { MassPractice } from "@/components/battle/mass/MassPractice";
import { BATTLE_TERRAINS } from "@/lib/mass-battle/terrain";

export const dynamic = "force-dynamic";

interface MassBattleDemoPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/**
 * 대규모 전투 모의전 (?n=병사 수 합계, &dpr=해상도 배율 상한, &siege=1 성벽 전장, &chi=1 치, &fine=0 가벼운 예전 병사, &terrain=field|forest|town|coast 배경).
 * 브라우저 안에서만 돌고 DB·로그인을 쓰지 않아, 휴대폰 성능 확인용으로 운영에도 열어 둔다.
 */
export default async function MassBattleDemoPage({ searchParams }: MassBattleDemoPageProps) {
  const sp = await searchParams;
  const total = Math.min(4000, Math.max(100, Math.round(Number(one(sp.n)) || 800)));
  const dpr = Math.min(3, Math.max(0.5, Number(one(sp.dpr)) || 2));
  const terrain = BATTLE_TERRAINS.find((t) => t === one(sp.terrain));
  return <MassPractice terrain={terrain} total={total} dpr={dpr} siege={one(sp.siege) === "1"} chi={one(sp.chi) === "1" ? 1 : 0} fine={one(sp.fine) !== "0"} />;
}
