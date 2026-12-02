"use client";

import { milestone } from "@/lib/first-play";
import { useEffect, useMemo, useRef, useState } from "react";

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
  const recommended = regions.dong.find(d => d.name === "좌2동" && address(d).sigungu === "해운대구");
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
    if (q.length > 0) {
      return regions.dong
        .filter(d => { const parent = regions.sigungu[Number(d.parentCode)]; return `${regions.sido[Number(parent.parentCode)].name} ${parent.name} ${d.name}`.includes(q); })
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

  const listClass =
    "min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-2";

  return (
    <div className="pointer-events-auto fixed inset-0 z-[3000] flex items-center justify-center bg-black/60 p-4">
      <div className="joseon-sheet flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl bg-slate-50 p-4 shadow-2xl">
        <h2 className="text-lg font-black text-slate-900">영토전 시작 위치</h2>
        <p className="mt-1 text-xs text-slate-500">
          영토전에서는 GPS를 사용하지 않습니다. 시작 동네를 선택해 주세요.
          {initial ? ` (현재: ${initial.sido} ${initial.sigungu} ${initial.dong})` : null}
        </p>
        {!loadedRegions && !loadError ? (
          <p className="py-8 text-center text-sm text-slate-500">행정구역 불러오는 중…</p>
        ) : loadError ? (
          <div className="py-8 text-center">
            <p className="text-sm text-slate-600">행정구역을 불러오지 못했습니다.</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white"
            >
              다시 시도
            </button>
          </div>
        ) : (
          <>
            <input
              type="search"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setSelection(null); }}
              placeholder="동 이름 검색 (예: 사직동)"
              className="mt-3 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            />
            {recommended && <button type="button" className="my-2 rounded-xl bg-[#365748] p-3 font-bold text-white" onClick={() => onPick(address(recommended))}>추천 동네에서 바로 시작 · {address(recommended).sigungu} {recommended.name}</button>}
            {desktop && <div className="mt-2 flex min-h-0 flex-1 gap-2">
              <div className={listClass}>
                <p className="px-1 text-[11px] font-bold text-slate-400">시·도</p>
                {regions.sido.map((s) => (
                  <button
                    key={s.code}
                    type="button"
                    ref={sidoCode === s.code ? sidoButton : null}
                    aria-pressed={sidoCode === s.code}
                    onClick={() => setSelection({ level: "sido", region: s })}
                    className={`block w-full rounded-lg px-2 py-1.5 text-left text-sm ${
                      sidoCode === s.code
                        ? "bg-slate-900 font-bold text-white"
                        : "text-slate-700"
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
              <div className={listClass}>
                <p className="px-1 text-[11px] font-bold text-slate-400">시·군·구</p>
                {sigunguList.map((s) => (
                  <button
                    key={s.code}
                    type="button"
                    ref={sigunguCode === s.code ? sigunguButton : null}
                    aria-pressed={sigunguCode === s.code}
                    onClick={() => setSelection({ level: "sigungu", region: s })}
                    className={`block w-full rounded-lg px-2 py-1.5 text-left text-sm ${
                      sigunguCode === s.code
                        ? "bg-slate-900 font-bold text-white"
                        : "text-slate-700"
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
              <div className={listClass}>
                <p className="px-1 text-[11px] font-bold text-slate-400">동·읍·면</p>
                {dongList.map((d) => (
                  <button
                    key={d.code}
                    type="button"
                    aria-pressed={selectedDong?.code === d.code}
                    onClick={() => setSelection({ level: "dong", region: d })}
                    className={`block w-full rounded-lg px-2 py-1.5 text-left text-sm ${
                      selectedDong?.code === d.code
                        ? "bg-slate-900 font-bold text-white"
                        : "text-slate-700"
                    }`}
                  >
                    {query.trim() ? [address(d).sido, address(d).sigungu, d.name].join(" ") : d.name}
                  </button>
                ))}
              </div>
            </div>}
            {!desktop && query.trim() && <div className="min-h-0 overflow-y-auto sm:hidden">
              {dongList.length === 0 && <p>검색 결과가 없습니다.</p>}
              {dongList.map(d => <button type="button" key={d.code} aria-pressed={selectedDong?.code === d.code}
                onClick={() => setSelection({ level: "dong", region: d })}
                className="block w-full rounded-lg p-2 text-left aria-pressed:bg-[#e4d4b2]">
                {[address(d).sido, address(d).sigungu, d.name].join(" ")}
              </button>)}
            </div>}
            <button
              type="button"
              disabled={!selectedDong || !selectedSigungu || !selectedSido}
              onClick={() => {
                if (!selectedDong || !selectedSigungu || !selectedSido) {
                  return;
                }
                onPick({
                  lat: selectedDong.lat,
                  lon: selectedDong.lon,
                  sido: selectedSido.name,
                  sigungu: selectedSigungu.name,
                  dong: selectedDong.name,
                });
              }}
              className="mt-3 w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-black text-white disabled:opacity-40"
            >
              {selectedDong
                ? `${selectedSido?.name ?? ""} ${selectedSigungu?.name ?? ""} ${selectedDong.name}에서 시작`
                : "동을 선택해 주세요"}
            </button>
            {!required && onClose ? (
              <button
                type="button"
                onClick={onClose}
                className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700"
              >
                닫기
              </button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
