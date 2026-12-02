import type { ReactElement } from "react";

import { BuildingIcon } from "@/components/city/CityIcons";
import { TROOP_BUILDING, TROOP_KINDS, TROOP_LABEL, troopTotal, type TroopCounts } from "@/lib/city";

export function RosterTroops({ troops }: { troops: TroopCounts | null | undefined }): ReactElement {
  if (troops === null) return <span className="block text-xs text-[#796a52]">병력 정보 대기 중</span>;
  const total = troopTotal(troops);
  return (
    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-[#5a4b36]">
      <strong className="text-[#305448]">{total ? `병력 ${total.toLocaleString("ko-KR")}명` : "배치 병력 없음"}</strong>
      {troops && TROOP_KINDS.filter((kind) => troops[kind] > 0).map((kind) => (
        <span key={kind} title={TROOP_LABEL[kind]} className="inline-flex items-center gap-0.5 whitespace-nowrap">
          <BuildingIcon kind={TROOP_BUILDING[kind]} size={22} />
          <span className="sr-only">{TROOP_LABEL[kind]} </span>
          {troops[kind].toLocaleString("ko-KR")}명
        </span>
      ))}
    </span>
  );
}
