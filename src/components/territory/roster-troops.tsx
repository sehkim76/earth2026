import type { ReactElement } from "react";

import { TroopIcon } from "@/components/city/CityIcons";
import { TROOP_KINDS, TROOP_LABEL, troopTotal, type TroopCounts } from "@/lib/city";

export function RosterTroops({ troops }: { troops: TroopCounts | null | undefined }): ReactElement {
  if (troops === null) return <span className="block text-sm text-[#796a52]">…</span>;
  const total = troopTotal(troops);
  if (!total || !troops) return <span className="block text-sm text-[#b3401f]">병력 없음</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-base tabular-nums text-[#5a3613]">
      {TROOP_KINDS.filter((kind) => troops[kind] > 0).map((kind) => (
        <span key={kind} title={TROOP_LABEL[kind]} className="inline-flex items-center whitespace-nowrap">
          <TroopIcon kind={kind} size={30} />
          <span className="sr-only">{TROOP_LABEL[kind]} </span>
          {troops[kind].toLocaleString("ko-KR")}
        </span>
      ))}
    </span>
  );
}
