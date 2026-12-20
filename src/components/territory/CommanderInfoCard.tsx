"use client";

import { useEffect, useState } from "react";
import { Bandage } from "lucide-react";

import { GameBar, LevelBadge } from "@/components/ui/game-ui";
import { CommanderPortrait } from "@/components/territory/commander-portrait";

import type { LordId } from "@/lib/lord-roster";
import { RosterTroops } from "@/components/territory/roster-troops";
import { COMMANDER_KIND_LABEL } from "@/lib/battle";
import type { CommanderListItem, CommandersResponse } from "@/lib/battle";

const STATE_LABEL: Readonly<Record<CommanderListItem["state"], string>> = {
  field: "출전 가능",
  training: "육성 중",
  garrisoned: "주둔 중",
  dead: "전사",
};

interface CommanderInfoCardProps {
  /** "lord" 또는 부대 id */
  commanderId: string;
  lordCharacter: LordId;
  /** 영주의 계급 id (slave·commoner…) */
  lordClass?: string | null;
  /** 이동 중이면 상태 칸에 표시 */
  moving?: boolean;
  /** 값이 바뀌면 다시 불러온다 (전투 후 등) */
  refreshKey?: number;
}

interface Loaded {
  item: CommanderListItem;
  /** 서버 시각 → 내 기기 시각 보정 */
  skew: number;
}

/** 영주·부대 선택 창의 병종·계급, 레벨·경험치, 상태(부상 남은 시간) */
export function CommanderInfoCard({ commanderId, lordCharacter, lordClass, moving, refreshKey }: CommanderInfoCardProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    void fetch("/api/battle/commanders", { credentials: "include", cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<CommandersResponse>) : null))
      .then((body) => {
        if (!alive) return;
        const key = commanderId === "lord" ? "lord" : commanderId;
        const item = body?.ok ? body.commanders.find((c) => c.id === key) : undefined;
        if (!body || !item) {
          setFailed(true);
          return;
        }
        setFailed(false);
        setLoaded({ item, skew: Date.now() - body.serverNow });
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [commanderId, refreshKey]);

  // 부상 남은 시간 갱신
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  if (!loaded) {
    return <div className="gx-card mb-2 px-3 py-2 text-base">{failed ? "정보를 불러오지 못했습니다." : "불러오는 중…"}</div>;
  }

  const { item, skew } = loaded;
  const injuredUntil = item.injuredUntil === null ? null : item.injuredUntil + skew;
  const injured = injuredUntil !== null && injuredUntil > now;
  const xp = item.xp ?? 0;
  const start = item.levelXpStart ?? 0;
  const next = item.nextLevelXp ?? null;
  const pct = next === null ? 100 : Math.max(0, Math.min(100, ((xp - start) / Math.max(1, next - start)) * 100));
  const kindLabel = item.id === "lord" ? (lordClass ?? "부족장") : COMMANDER_KIND_LABEL[item.kind];
  const status = injured
    ? `부상 ${Math.max(1, Math.ceil(((injuredUntil as number) - now) / 60_000))}분`
    : item.returning ? "귀환 중" : moving
      ? "이동 중"
      : item.id === "lord" && item.troopCount === 0 ? "병력 없음" : STATE_LABEL[item.state];

  return (
    <div className="gx-card mb-2 p-2">
      <div className="flex items-center gap-2.5">
        <span className="relative shrink-0">
          <CommanderPortrait name={item.name} seed={item.id} lordCharacter={item.id === "lord" ? lordCharacter : undefined} />
          <LevelBadge level={item.level} className="absolute -right-2 -bottom-2" />
        </span>
        <div className="min-w-0 flex-1 pl-1">
          <p className="flex items-center gap-1.5 text-base">
            <span className="truncate" title={kindLabel}>{item.name}</span>
            <span className={`ml-auto flex shrink-0 items-center gap-1 text-sm ${injured ? "text-[#c0301d]" : item.available ? "text-[#2f8a1c]" : "text-[#7a5a34]"}`}>
              {injured ? <Bandage aria-hidden="true" size={18} /> : null}{status}
            </span>
          </p>
          <GameBar value={pct} label="경험치" tone="gold" className="mt-1 h-5">{next === null ? "최고" : `${xp - start}/${next - start}`}</GameBar>
        </div>
      </div>
      {item.id === "lord" && <div className="mt-1.5"><RosterTroops troops={item.troops ?? null} /></div>}
    </div>
  );
}
