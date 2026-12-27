import { notFound } from "next/navigation";

import { CityDemo } from "@/components/city/CityDemo";
import type { CastleBurn } from "@/lib/castle-side";
import { chiLimit } from "@/lib/city";
import { HARBORS } from "@/lib/harbors";
import { placeAt } from "@/lib/mass-battle/terrain";

export const dynamic = "force-dynamic";

interface CityDemoPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** 개발용 성 안 장면 데모 (?lv=1~10, &build=1이면 모두 공사 중, &chi=1~2 치, &siege=1 공성 중, &burn=0~3 불길, &harbor=항구 이름, &station=1 역참). 운영에서는 404. */
export default async function CityDemoPage({ searchParams }: CityDemoPageProps) {
  if (process.env.NEXT_PUBLIC_STAGE === "production") {
    notFound();
  }
  const sp = await searchParams;
  const raw = Array.isArray(sp.lv) ? sp.lv[0] : sp.lv;
  const level = Math.min(10, Math.max(1, Number(raw) || 1));
  const build = (Array.isArray(sp.build) ? sp.build[0] : sp.build) === "1";
  const chi = Math.min(chiLimit(level), Math.max(0, Number(Array.isArray(sp.chi) ? sp.chi[0] : sp.chi) || 0));
  const siege = (Array.isArray(sp.siege) ? sp.siege[0] : sp.siege) === "1";
  const burn = Math.min(3, Math.max(0, Math.floor(Number(Array.isArray(sp.burn) ? sp.burn[0] : sp.burn) || 0))) as CastleBurn;
  const site = HARBORS.find(({ name }) => name === sp.harbor);
  return <CityDemo town={site ? "harbor" : sp.station === "1" ? "station" : undefined} place={site && placeAt(site.lat, site.lon)} level={level} building={build} chi={chi} siege={siege} burn={burn} />;
}
