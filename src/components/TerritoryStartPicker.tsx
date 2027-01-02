"use client";

import { milestone } from "@/lib/first-play";
import { useEffect, useMemo, useRef, useState } from "react";
import { Flag, MapPin, Search } from "lucide-react";

import { UiImage } from "@/components/city/CityIcons";
import { CloseButton, GameButton, HelpTip } from "@/components/ui/game-ui";

/** 영토전 시작 위치 (시-도/군-구/동-읍 선택). 미션별 로컬 저장. */
export interface TerritoryStart {
  lat: number;
  lon: number;
  sido: string;
  sigungu: string;
  dong: string;
}

interface RegionItem {
  code: string;
  name: string;
  lat: number;
  lon: number;
  parentCode: string | null;
}

interface RegionSelection {
  level: "sido" | "sigungu" | "dong";
  region: RegionItem;
}

interface LoadedRegions {
  sido: RegionItem[];
  sigungu: RegionItem[];
  dong: RegionItem[];
}
const EMPTY_REGIONS: LoadedRegions = { sido: [], sigungu: [], dong: [] };

/** 행정동 이름에는 없지만 흔히 찾는 동네 이름 */
const NICKNAMES: Readonly<Record<string, string>> = {
  홍대: "마포구 서교동", 강남역: "강남구 역삼1동", 코엑스: "강남구 삼성1동", 가로수길: "강남구 신사동", 건대: "광진구 화양동", 여의도: "영등포구 여의동",
  대학로: "종로구 혜화동", 광화문: "종로구 사직동", 인사동: "종로구 종로1", 서울역: "용산구 남영동", 서면: "부산진구 부전", 센텀: "해운대구 우2동",
};

interface StartIndex {
  sido: string[];
  sigungu: [string, number][];
  dong: [string, number, number, number][];
}
async function loadRegions(): Promise<LoadedRegions> {
  const response = await fetch("/boundaries/territory-starts.json");
  if (!response.ok) throw new Error("시작 위치를 불러오지 못했습니다.");
  const index: StartIndex = await response.json();
  return {
    sido: index.sido.map((name, i) => ({ name, code: String(i), parentCode: null, lat: 0, lon: 0 })),
    sigungu: index.sigungu.map(([name, parent], i) => ({ name, code: String(i), parentCode: String(parent), lat: 0, lon: 0 })),
    dong: index.dong.map(([name, parent, lat, lon], i) => ({ name, code: String(i), parentCode: String(parent), lat: lat / 1e6, lon: lon / 1e6 })),
  };
}

interface TerritoryStartPickerProps {
  required: boolean;
  initial: TerritoryStart | null;
  onPick: (start: TerritoryStart) => void;
  onClose?: () => void;
}

export default function TerritoryStartPicker({
  required,
  initial,
  onPick,
  onClose,
}: TerritoryStartPickerProps) {
  const [loadedRegions, setLoadedRegions] = useState<LoadedRegions | null>(null);
  const regions = loadedRegions ?? EMPTY_REGIONS;
  const [loadError, setLoadError] = useState(false);
  const [hint, setHint] = useState<{ lat: number; lon: number; neighbours: number; host: string | null } | null>(null);
  const [selection, setSelection] = useState<RegionSelection | null>(null);
  const sidoButton = useRef<HTMLButtonElement>(null);
  const sigunguButton = useRef<HTMLButtonElement>(null);
  const [desktop, setDesktop] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const media = window.matchMedia("(min-width: 640px)");
    const resize = (): void => setDesktop(media.matches);
    resize();
    media.addEventListener("change", resize);
    let cancelled = false;
    if (required) milestone("picker_open");
    // 영주가 모인 곳이나 초대한 사람 곁을 권한다. 못 받아도 정해 둔 동네를 권하므로 기다리지 않는다.
    const near = new URLSearchParams(window.location.search).get("near") ?? "";
    void fetch(`/api/castles/start?near=${encodeURIComponent(near)}`)
      .then(async (res) => { if (res.ok) { const next = await res.json(); if (!cancelled) setHint(next); } })
      .catch(() => {});
    void loadRegions()
      .then((loaded) => {
        if (!cancelled) {
          if (required) milestone("picker");
          setLoadedRegions(loaded);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(true);
        }
      });
    return () => {
      cancelled = true;
      media.removeEventListener("change", resize);
    };
  }, [required]);

  const address = (d: RegionItem): TerritoryStart => {
    const parent = regions.sigungu[Number(d.parentCode)];
    return { lat: d.lat, lon: d.lon, sido: regions.sido[Number(parent.parentCode)].name, sigungu: parent.name, dong: d.name };
  };
  const recommended = useMemo(() => {
    if (!hint) return regions.dong.find((d) => d.name === "좌2동" && regions.sigungu[Number(d.parentCode)]?.name === "해운대구");
    const far = (d: RegionItem): number => Math.hypot(d.lat - hint.lat, (d.lon - hint.lon) * Math.cos(hint.lat * Math.PI / 180));
    return regions.dong.reduce<RegionItem | undefined>((best, d) => !best || far(d) < far(best) ? d : best, undefined);
  }, [regions, hint]);
  const selectedDong = selection?.level === "dong" ? selection.region : null;
  const selectedSigungu = selection?.level === "sigungu"
    ? selection.region
    : regions.sigungu.find((region) => region.code === selectedDong?.parentCode);
  const selectedSido = selection?.level === "sido"
    ? selection.region
    : regions.sido.find((region) => region.code === selectedSigungu?.parentCode);
  const sidoCode = selectedSido?.code;
  const sigunguCode = selectedSigungu?.code;

  useEffect(() => {
    if (selection?.level === "dong") sigunguButton.current?.scrollIntoView({ block: "nearest" });
    if (selection && selection.level !== "sido") sidoButton.current?.scrollIntoView({ block: "nearest" });
  }, [selection]);

  const sigunguList = useMemo(() => {
    const list = sidoCode
      ? regions.sigungu.filter((s) => s.parentCode === sidoCode)
      : regions.sigungu;
    return [...list].sort((a, b) => a.name.localeCompare(b.name, "ko"));
  }, [regions, sidoCode]);

  const dongList = useMemo(() => {
    const q = query.trim();
    const known = q.length > 1 ? Object.entries(NICKNAMES).find(([name]) => q.startsWith(name) || name.startsWith(q))?.[1] : undefined;
    if (q.length > 0) {
      return regions.dong
        .filter(d => { const parent = regions.sigungu[Number(d.parentCode)]; const full = `${regions.sido[Number(parent.parentCode)].name} ${parent.name} ${d.name}`;
          // "망원동"으로 망원1동도 찾는다
          return full.includes(q) || (known !== undefined && full.includes(known)) || full.replace(/[\d·.,]+(동|가)$/, "$1").includes(q); })
        .sort((a, b) => a.name.localeCompare(b.name, "ko"))
        .slice(0, 200);
    }
    if (!desktop && !q) return [];
    const list = sigunguCode
      ? regions.dong.filter((d) => d.parentCode === sigunguCode)
      : sidoCode
        ? regions.dong.filter((d) => {
            const parent = regions.sigungu.find((s) => s.code === d.parentCode);
            return parent?.parentCode === sidoCode;
          })
        : regions.dong;
    return [...list].sort((a, b) => a.name.localeCompare(b.name, "ko")).slice(0, 500);
  }, [regions, sidoCode, sigunguCode, query, desktop]);

  const listClass = "gx-card min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2";
  const rowClass = "block w-full rounded-xl px-2.5 py-2 text-left text-base aria-pressed:bg-[#58b02c] aria-pressed:text-white";

  return (
    <div className="pointer-events-auto fixed inset-0 z-[3000] flex items-center justify-center bg-black/60 p-3">
      <div role="dialog" aria-labelledby="start-picker-title" className="gx-panel flex max-h-[88vh] w-full max-w-lg flex-col p-4">
        {required ? <div className="mx-auto -mt-2"><UiImage src="/markers/castle-t4.webp" size={130} className="gx-bob" /></div> : null}
        <header className="gx-title">
          <h2 id="start-picker-title">어디서 시작할까요?</h2>
          <HelpTip>GPS는 쓰지 않습니다. 고른 동네에서 영주가 출발합니다.{initial ? ` 지금은 ${`${initial.sigungu} ${initial.dong}`.trim()}입니다.` : ""}</HelpTip>
          {!required && onClose ? <CloseButton onClick={onClose} /> : null}
        </header>
        {!loadedRegions && !loadError ? (
          <p className="py-8 text-center text-lg">동네를 찾는 중…</p>
        ) : loadError ? (
          <div className="grid justify-items-center gap-2 py-6 text-center text-base">
            동네를 불러오지 못했습니다.
            <GameButton onClick={() => window.location.reload()}>다시 시도</GameButton>
          </div>
        ) : (
          <>
            {recommended && <GameButton size="lg" shine className="w-full" onClick={() => onPick(address(recommended))}>
              <MapPin aria-hidden="true" size={28} />추천 · {address(recommended).sigungu} {recommended.name}
            </GameButton>}
            {hint?.host ? <p className="mt-1 text-center text-base">초대한 “{hint.host}” 곁에서 시작해요</p>
              : hint?.neighbours ? <p className="mt-1 text-center text-base">가까이에 영주 {hint.neighbours}명이 있어요</p> : null}
            <label className="relative mt-3 block">
              <Search aria-hidden="true" size={24} className="absolute top-1/2 left-3 -translate-y-1/2 text-[#a37736]" />
              <input
                type="search"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setSelection(null); }}
                aria-label="동 이름 검색"
                placeholder="우리 동네 찾기 (사직동)"
                className="min-h-13 w-full rounded-2xl border-2 border-[#b98a45] bg-[#fffdf4] pr-3 pl-11 text-base outline-none focus:border-[#e38a10]"
              />
            </label>
            {desktop && <div className="mt-2 flex min-h-0 flex-1 gap-2">
              <div className={listClass} aria-label="시·도">
                {regions.sido.map((s) => (
                  <button key={s.code} type="button" ref={sidoCode === s.code ? sidoButton : null} aria-pressed={sidoCode === s.code}
                    onClick={() => setSelection({ level: "sido", region: s })} className={rowClass}>{s.name}</button>
                ))}
              </div>
              <div className={listClass} aria-label="시·군·구">
                {sigunguList.map((s) => (
                  <button key={s.code} type="button" ref={sigunguCode === s.code ? sigunguButton : null} aria-pressed={sigunguCode === s.code}
                    onClick={() => setSelection({ level: "sigungu", region: s })} className={rowClass}>{s.name}</button>
                ))}
              </div>
              <div className={listClass} aria-label="동·읍·면">
                {dongList.length === 0 && <p className="p-2 text-base">찾는 동네가 없어요. “서교동”처럼 동 이름으로 찾아 주세요.</p>}
                {dongList.map((d) => (
                  <button key={d.code} type="button" aria-pressed={selectedDong?.code === d.code} onClick={() => setSelection({ level: "dong", region: d })} className={rowClass}>
                    {query.trim() ? [address(d).sido, address(d).sigungu, d.name].join(" ") : d.name}
                  </button>
                ))}
              </div>
            </div>}
            {!desktop && query.trim() && <div className="gx-card mt-2 min-h-0 overflow-y-auto p-1.5">
              {dongList.length === 0 && <p className="p-2 text-base">찾는 동네가 없어요. “서교동”처럼 동 이름으로 찾아 주세요.</p>}
              {dongList.map(d => <button type="button" key={d.code} aria-pressed={selectedDong?.code === d.code}
                onClick={() => setSelection({ level: "dong", region: d })} className={rowClass}>
                {[address(d).sido, address(d).sigungu, d.name].join(" ")}
              </button>)}
            </div>}
            {selectedDong && selectedSigungu && selectedSido ? (
              <GameButton size="lg" tone="gold" className="mt-3 w-full" onClick={() => onPick({
                lat: selectedDong.lat, lon: selectedDong.lon,
                sido: selectedSido.name, sigungu: selectedSigungu.name, dong: selectedDong.name,
              })}>
                <Flag aria-hidden="true" size={26} />{selectedDong.name}에서 시작!
              </GameButton>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
