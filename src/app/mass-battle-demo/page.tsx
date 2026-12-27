import { MassPractice, type SeaPracticeKind } from "@/components/battle/mass/MassPractice";
import { placeAt } from "@/lib/mass-battle/terrain";
import { weatherAt } from "@/lib/sea-weather";
import { loadSeaWeather } from "@/lib/sea-weather-server";

export const dynamic = "force-dynamic";

interface MassBattleDemoPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

const SEA_KINDS: readonly SeaPracticeKind[] = ["infantry", "archer", "cannon", "mix"];

function fleet(list: string | undefined): SeaPracticeKind[] {
  const picked = (list ?? "").split(",").filter((kind): kind is SeaPracticeKind => (SEA_KINDS as readonly string[]).includes(kind)).slice(0, 5);
  return picked.length ? picked : ["infantry", "archer", "cannon"];
}

/**
 * 대규모 전투 모의전 (?n=병사 수 합계, &dpr=해상도 배율 상한, &siege=1 성벽 전장, &harbor=1 항구 성, &station=1 역참, &chi=1 치, &fine=0 가벼운 예전 병사, &at=위도,경도 그 자리의 지형).
 * 해상전은 ?sea=1 (&mine=infantry,archer,cannon &enemy=mix,mix 처럼 배마다 태울 병종을 고른다. 한쪽 5척까지). 그 자리의 지금 조류와 날씨로 싸우며, &storm=1이면 비바람으로 바꿔 본다.
 * 브라우저 안에서만 돌고 DB·로그인을 쓰지 않아, 휴대폰 성능 확인용으로 운영에도 열어 둔다.
 */
export default async function MassBattleDemoPage({ searchParams }: MassBattleDemoPageProps) {
  const sp = await searchParams;
  const total = Math.min(4000, Math.max(100, Math.round(Number(one(sp.n)) || 800)));
  const dpr = Math.min(3, Math.max(0.5, Number(one(sp.dpr)) || 2));
  const [lat, lon] = (one(sp.at) ?? "").split(",").map(Number);
  const atSea = one(sp.sea) === "1";
  // 바다는 어디나 같아 자리를 적지 않으면 부산 앞바다로 본다
  const spot: [number, number] | null = lat && lon ? [lat, lon] : atSea ? [35.05, 129.1] : null;
  const place = spot ? { ...placeAt(...spot), ...(atSea ? { sea: true as const } : {}) } : undefined;
  const sea = atSea ? { mine: fleet(one(sp.mine)), enemy: fleet(one(sp.enemy)) } : undefined;
  const grid = atSea ? await loadSeaWeather() : null;
  const now = grid && spot ? weatherAt(grid, ...spot) : null;
  const weather = one(sp.storm) === "1" ? { wind: [9, -7] as [number, number], current: now?.current ?? [0.8, 0.5] as [number, number], wave: 2.6, rain: 8, cloud: 100 } : now ?? undefined;
  return <MassPractice weather={weather} place={place} sea={sea} total={total} dpr={dpr} siege={one(sp.siege) === "1"} harbor={one(sp.harbor) === "1"} station={one(sp.station) === "1"} chi={one(sp.chi) === "1" ? 1 : 0} fine={one(sp.fine) !== "0"} />;
}
