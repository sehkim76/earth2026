"use client";

import { useCallback, useState, type ReactElement } from "react";

import { BUILDING_BY_KEY } from "@/lib/city";
import {
  MAX_ROAD_LENGTH,
  MIN_ROAD_LENGTH,
  cityItems,
  parseCityLayout,
  roadLength,
  rotateItem,
  updatePlacement,
  type CityItem,
  type CityLayout,
} from "@/lib/city-layout";

/** 장면에 넘기는 편집 상태 */
export interface CitySceneEditor {
  editing: boolean;
  layout: CityLayout;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChange: (layout: CityLayout) => void;
  onBlocked: () => void;
}

export interface CityLayoutDraft {
  scene: CitySceneEditor;
  dirty: boolean;
  canUndo: boolean;
  start: () => void;
  stop: () => void;
  undo: () => void;
  reset: () => void;
}

const same = (a: CityLayout, b: CityLayout): boolean => JSON.stringify(parseCityLayout(a)) === JSON.stringify(parseCityLayout(b));

/** 저장된 배치 위에서 고치는 초안. 편집 중이 아니면 저장된 배치를 그대로 보여 준다. */
export function useCityLayoutDraft(saved: CityLayout, onBlocked: () => void): CityLayoutDraft {
  // 마지막이 지금 초안, 앞은 되돌리기용. null이면 편집 중이 아니다.
  const [history, setHistory] = useState<CityLayout[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const draft = history?.[history.length - 1] ?? saved;

  const onChange = useCallback((layout: CityLayout): void => {
    setHistory((prev) => (prev ? [...prev.slice(-50), layout] : prev));
  }, []);

  return {
    scene: { editing: history !== null, layout: draft, selectedId, onSelect: setSelectedId, onChange, onBlocked },
    dirty: history !== null && !same(draft, saved),
    canUndo: (history?.length ?? 0) > 1,
    start: () => {
      setSelectedId(null);
      setHistory([saved]);
    },
    stop: () => {
      setSelectedId(null);
      setHistory(null);
    },
    undo: () => setHistory((prev) => (prev && prev.length > 1 ? prev.slice(0, -1) : prev)),
    reset: () => onChange({}),
  };
}

const itemName = (item: CityItem): string =>
  item.type === "road" ? "길" : item.type === "decor" ? item.label : item.key === "gyeongdang" ? "경당" : BUILDING_BY_KEY[item.key].name;

const BUTTON = "min-h-11 shrink-0 px-3 text-xs font-bold";

interface CityLayoutBarProps {
  draft: CityLayoutDraft;
  busy: boolean;
  onSave: () => void;
}

/** 배치 편집 도구막대: 고른 항목 조작, 되돌리기·기본 배치·취소·저장 */
export function CityLayoutBar({ draft, busy, onSave }: CityLayoutBarProps): ReactElement {
  const { layout, selectedId, onChange } = draft.scene;
  const item = cityItems(layout).find((it) => it.id === selectedId) ?? null;
  const stretch = (by: number): void => {
    if (item?.type === "road") onChange(updatePlacement(layout, item.id, { len: roadLength(item) + by }));
  };
  return (
    <section
      aria-label="배치 편집"
      data-city-surface="sheet"
      className="pointer-events-auto absolute inset-x-2 bottom-2 px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-[#32291d] md:inset-x-auto md:left-1/2 md:w-[min(38rem,calc(100%_-_1.5rem))] md:-translate-x-1/2"
    >
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <p aria-live="polite" className="min-w-0 flex-1 text-sm font-bold">
          {item ? `${itemName(item)} 선택됨 · 끌어서 옮기세요${item.type === "lot" ? " (다른 건물 위에 놓으면 자리 교환)" : ""}` : "건물·길·장식을 눌러 고른 뒤 끌어서 옮기세요"}
        </p>
        <div className="flex gap-1.5">
          {item?.type === "road" ? (
            <>
              <button type="button" data-city-surface="row" className={BUTTON} disabled={roadLength(item) <= MIN_ROAD_LENGTH} onClick={() => stretch(-2)}>짧게</button>
              <button type="button" data-city-surface="row" className={BUTTON} disabled={roadLength(item) >= MAX_ROAD_LENGTH} onClick={() => stretch(2)}>길게</button>
            </>
          ) : null}
          {item?.type === "road" || (item?.type === "decor" && item.rotates) ? (
            <button type="button" data-city-surface="row" className={BUTTON} onClick={() => onChange(rotateItem(layout, item))}>회전</button>
          ) : null}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[#aa8b5e] pt-2">
        <button type="button" data-city-surface="row" className={BUTTON} disabled={busy || !draft.canUndo} onClick={draft.undo}>되돌리기</button>
        <button type="button" data-city-surface="row" className={BUTTON} disabled={busy || Object.keys(layout).length === 0} onClick={draft.reset}>기본 배치</button>
        <span className="flex-1" />
        <button type="button" data-city-surface="button" className={`${BUTTON} text-[#fff3d7]`} disabled={busy} onClick={draft.stop}>취소</button>
        <button type="button" data-city-surface="action" className={`${BUTTON} min-w-16 text-[#fff3d7]`} disabled={busy || !draft.dirty} onClick={onSave}>저장</button>
      </div>
    </section>
  );
}
