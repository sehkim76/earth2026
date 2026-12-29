"use client";

import { useEffect, useState, type ReactElement } from "react";

const STORAGE_KEY = "tribes:hide-road-legend";

/** 길 색의 뜻. 한 번 닫으면 다시 보이지 않는다. */
export function RoadLegend({ color }: { color: string }): ReactElement | null {
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => {
      try { setHidden(localStorage.getItem(STORAGE_KEY) === "1"); } catch { setHidden(false); }
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  if (hidden) return null;
  return (
    <p className="pointer-events-auto flex items-center gap-2 rounded-full border-2 border-[#35200f] bg-[#3c2411d9] py-0.5 pr-1 pl-3 text-sm text-[#fff1d0]">
      <span aria-hidden="true" className="h-3 w-5 rounded-sm" style={{ backgroundColor: color }} />보라색은 걸어갈 수 있는 길
      <button type="button" aria-label="길 색 설명 닫기" className="grid size-8 place-items-center text-lg"
        onClick={() => { setHidden(true); try { localStorage.setItem(STORAGE_KEY, "1"); } catch {} }}>×</button>
    </p>
  );
}
