"use client";

import { useCallback, useEffect, useState, type ReactElement } from "react";

import { GameButton, HelpTip } from "@/components/ui/game-ui";

interface Relation {
  id: string;
  fromNationId: string;
  toNationId: string;
  type: "nap" | "alliance" | "tribute" | "war";
  status: "pending" | "active";
  expiresAt: string | null;
}

interface DiplomacySnapshot {
  nationId: string;
  nations: { id: string; name: string; members: number }[];
  diplomacy: Relation[];
}

const TYPE_LABEL: Record<Relation["type"], string> = { alliance: "동맹", nap: "불가침", tribute: "조공", war: "전쟁" };
const ERROR_LABEL: Record<string, string> = {
  exists: "이미 약속을 맺었거나 답을 기다리는 제안이 있습니다.",
  alliance_full: "동맹은 세 나라까지만 맺을 수 있습니다.",
  forbidden: "국왕만 할 수 있습니다.",
  not_found: "이미 끝난 제안이거나 사라진 나라입니다.",
};

/** 다른 나라와의 관계. 국왕은 동맹·불가침을 제안하고, 받은 제안에 답하고, 약속을 깰 수 있다. */
export function NationDiplomacy({ isKing, onChanged, onAllyCastle }: { onAllyCastle: (nationId: string) => void; isKing: boolean; onChanged: () => Promise<void> }): ReactElement {
  const [snapshot, setSnapshot] = useState<DiplomacySnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [breaking, setBreaking] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch("/api/diplomacy", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.nations)) throw new Error();
      setSnapshot(data);
    } catch {
      setMessage("외교 소식을 불러오지 못했습니다. 창을 닫았다 다시 열어 주세요.");
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const send = async (path: string, body: object, done: string): Promise<void> => {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(`/api/diplomacy${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const data = await res.json();
      setMessage(res.ok ? done : ERROR_LABEL[data.code] ?? "처리하지 못했습니다. 다시 시도해 주세요.");
      window.dispatchEvent(new Event("nation-territory-changed"));
    } catch {
      setMessage("연결을 확인해 주세요.");
    }
    setBreaking(null);
    await Promise.all([load(), onChanged()]);
    setBusy(false);
  };

  return (
    <section className="mt-3">
      <h4 className="flex flex-wrap items-center gap-2 text-lg">외교 <HelpTip>동맹을 맺으면 서로 공격하지 못하고 상대의 성을 지나갈 수 있습니다. 세 나라까지 맺을 수 있습니다. 불가침은 48시간 동안 서로 공격하지 못합니다. 약속을 먼저 깨면 가진 금의 20%를 잃습니다.</HelpTip></h4>
      {!snapshot && !message ? <p role="status">불러오는 중…</p> : null}
      {snapshot && !snapshot.nations.length ? <p className="text-base">아직 다른 나라가 없습니다.</p> : null}
      {snapshot?.nations.map((nation) => {
        const relations = snapshot.diplomacy.filter((r) => r.fromNationId === nation.id || r.toNationId === nation.id);
        const pending = relations.find((r) => r.status === "pending");
        const active = relations.filter((r) => r.status === "active");
        const has = (type: Relation["type"]): boolean => active.some((r) => r.type === type);
        return (
          <article key={nation.id} className="gx-card mt-2 px-3 py-2 text-base">
            <div className="flex items-start justify-between gap-2">
              <strong className="break-all">{nation.name}</strong>
              <span className="shrink-0 text-sm text-[#7a5a34]">{nation.members}명 · {active.length ? active.map((r) => TYPE_LABEL[r.type]).join(", ") : "관계 없음"}</span>
            </div>
            {has("alliance") ? <GameButton size="sm" tone="blue" className="mt-1" onClick={() => onAllyCastle(nation.id)}>원군 보낼 성 보기</GameButton> : null}
            {active.map((r) => (
              <div key={r.id} className="mt-1">
                {r.expiresAt ? <p className="text-sm text-[#7a5a34]">{TYPE_LABEL[r.type]} {new Date(r.expiresAt).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}까지</p> : null}
                {!isKing || r.type === "tribute" ? null : breaking === r.id ? (
                  <div className="flex items-center gap-2">
                    <p className="flex-1 text-sm">금의 20%를 잃습니다. 정말 깰까요?</p>
                    <GameButton tone="red" size="sm" disabled={busy} onClick={() => void send("/break", { diplomacyId: r.id }, `${nation.name}과(와)의 ${TYPE_LABEL[r.type]}을(를) 깼습니다.`)}>깨기</GameButton>
                    <GameButton tone="paper" size="sm" disabled={busy} onClick={() => setBreaking(null)}>취소</GameButton>
                  </div>
                ) : <GameButton tone="paper" size="sm" disabled={busy} onClick={() => setBreaking(r.id)}>{TYPE_LABEL[r.type]} 깨기</GameButton>}
              </div>
            ))}
            {pending ? pending.toNationId === snapshot.nationId ? (
              <div className="mt-1">
                <p>{TYPE_LABEL[pending.type]} 제안이 왔습니다.</p>
                {isKing ? <div className="mt-1 flex gap-2">
                  <GameButton className="flex-1" disabled={busy} onClick={() => void send("/respond", { diplomacyId: pending.id, accept: true }, "제안을 받아들였습니다.")}>수락</GameButton>
                  <GameButton className="flex-1" tone="red" disabled={busy} onClick={() => void send("/respond", { diplomacyId: pending.id, accept: false }, "제안을 거절했습니다.")}>거절</GameButton>
                </div> : null}
              </div>
            ) : <p className="mt-1 text-sm text-[#7a5a34]">{TYPE_LABEL[pending.type]} 제안에 답을 기다리는 중</p>
              : isKing && !has("alliance") ? (
                <div className="mt-2 flex gap-2">
                  <GameButton className="flex-1" size="sm" disabled={busy} onClick={() => void send("", { toNationId: nation.id, type: "alliance" }, "동맹을 제안했습니다.")}>동맹 제안</GameButton>
                  {has("nap") ? null : <GameButton className="flex-1" size="sm" tone="blue" disabled={busy} onClick={() => void send("", { toNationId: nation.id, type: "nap" }, "불가침을 제안했습니다.")}>불가침 제안</GameButton>}
                </div>
              ) : null}
          </article>
        );
      })}
      {message ? <p role="status" className="mt-2 text-center text-base">{message}</p> : null}
    </section>
  );
}
