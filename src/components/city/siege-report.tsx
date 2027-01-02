"use client";

import { type ReactElement } from "react";
import { BrickWall, Clock, Flame, HeartCrack } from "lucide-react";

import { TroopIcon } from "@/components/city/CityIcons";
import { GameResultPanel } from "@/components/game-result-panel";
import { GameButton } from "@/components/ui/game-ui";
import { TROOP_KINDS, TROOP_LABEL, type CitySiege, type SiegeTroops } from "@/lib/city";

interface SiegeReportProps {
  siege: CitySiege;
  onClose: () => void;
}

function TroopColumn({ title, troops, side }: { title: string; troops: SiegeTroops; side: "mine" | "foe" }): ReactElement {
  const rows = TROOP_KINDS.flatMap((kind) => {
    const row = troops[kind];
    return row && row[0] > 0 ? [{ kind, all: row[0], fallen: row[1] }] : [];
  });
  return (
    <section className="min-w-0 flex-1 rounded-2xl bg-[#fffaf0] p-2 shadow-[inset_0_0_0_2px_#d8b877]">
      <h3 className={`truncate rounded-xl px-2 py-0.5 text-base text-white ${side === "mine" ? "bg-[#2f6fae]" : "bg-[#c23b3b]"}`}>{title}</h3>
      {rows.length ? rows.map(({ kind, all, fallen }) => (
        <p key={kind} className="mt-1 flex items-center gap-1" aria-label={`${TROOP_LABEL[kind]} ${all}명 중 ${fallen}명 쓰러짐`}>
          <TroopIcon kind={kind} size={30} />
          <span className="min-w-0 flex-1 text-right">{all - fallen}<small className="text-[#7a5a34]">/{all}</small></span>
          <span className="min-w-7 text-right text-base text-[#b3261e]">{fallen ? `-${fallen}` : "0"}</span>
        </p>
      )) : <p className="mt-1 text-base text-[#7a5a34]">병력 없음</p>}
    </section>
  );
}

/** 내 성이 공격받은 전투의 결과 보고 */
export function SiegeReport({ siege, onClose }: SiegeReportProps): ReactElement {
  const { report } = siege;
  const time = new Date(siege.at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
  return (
    <GameResultPanel
      outcome={siege.defended ? "victory" : "defeat"}
      title={siege.defended ? "방어 성공!" : "방어 실패"}
      subject={`${siege.by}님의 공격 · ${time}`}
      onDismiss={onClose}
      actions={<GameButton onClick={onClose}>확인</GameButton>}
    >
      {report ? (
        <>
          <div className="flex gap-2">
            <TroopColumn title="우리 성" troops={report.defender} side="mine" />
            <TroopColumn title={siege.by} troops={report.attacker} side="foe" />
          </div>
          <ul className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-base [&>li]:flex [&>li]:items-center [&>li]:gap-1">
            <li><Clock aria-hidden="true" size={20} />{Math.floor(report.seconds / 60)}분 {report.seconds % 60}초</li>
            <li><Flame aria-hidden="true" size={20} className="text-[#d9480f]" />공성 {report.gauge}%</li>
            {report.lost > 0 ? <li><HeartCrack aria-hidden="true" size={20} className="text-[#b3261e]" />잃은 병력 {report.lost}명</li> : null}
            {report.wallBroken ? <li><BrickWall aria-hidden="true" size={20} className="text-[#b3261e]" />성벽 뚫림</li> : null}
          </ul>
          {report.lost > 0 ? <p className="mt-1 text-sm text-[#7a5a34]">나머지 쓰러진 병사는 치료받고 돌아왔습니다.</p> : null}
        </>
      ) : <p>이 전투는 병력 기록이 남아 있지 않습니다.</p>}
    </GameResultPanel>
  );
}
