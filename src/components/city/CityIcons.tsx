// 성 안 건물·자원 아이콘 (인라인 SVG, 독자 디자인).

import type { ReactElement } from "react";

import type { BuildingKey, ResourceKind } from "@/lib/city";

const S = { stroke: "#2b2118", strokeWidth: 2, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };

export function BuildingIcon({ kind, size = 44 }: { kind: BuildingKey; size?: number }): ReactElement {
  const body = ((): ReactElement => {
    switch (kind) {
      case "keep":
        return (
          <>
            <rect x="12" y="20" width="24" height="22" fill="#c9b48c" {...S} />
            <path d="M12 20 v-5 h4 v3 h4 v-3 h4 v3 h4 v-3 h4 v5" fill="#c9b48c" {...S} />
            <rect x="21" y="30" width="6" height="12" fill="#5a3d24" {...S} />
            <path d="M24 15 V5" {...S} fill="none" />
            <path d="M24 5 l9 3 -9 3z" fill="#c0392b" {...S} />
          </>
        );
      case "storehouse":
        return (
          <>
            <path d="M8 22 L24 10 L40 22 V42 H8z" fill="#b5651d" {...S} />
            <rect x="17" y="27" width="14" height="15" fill="#7a4a1f" {...S} />
            <path d="M17 27 L31 42 M31 27 L17 42" {...S} fill="none" />
          </>
        );
      case "camp":
        return (
          <>
            <path d="M6 40 L24 10 L42 40z" fill="#d9c7a0" {...S} />
            <path d="M24 10 L19 40 H29z" fill="#8e7954" {...S} />
            <path d="M24 10 V5" {...S} fill="none" />
          </>
        );
      case "sawmill":
        return (
          <>
            <rect x="6" y="28" width="36" height="8" rx="4" fill="#a0703c" {...S} />
            <rect x="10" y="18" width="30" height="8" rx="4" fill="#b98448" {...S} />
            <circle cx="10" cy="22" r="3" fill="#e8c99a" {...S} />
            <circle cx="6" cy="32" r="3" fill="#e8c99a" {...S} />
            <path d="M33 8 l6 6 -10 10 -6 -6z" fill="#cfd6dc" {...S} />
          </>
        );
      case "quarry":
        return (
          <>
            <path d="M6 40 L14 24 L24 30 L32 18 L42 40z" fill="#9aa3ab" {...S} />
            <path d="M18 36 l4 -6 6 3" {...S} fill="none" />
            <path d="M34 8 l-10 10" {...S} />
            <path d="M30 6 l8 8" {...S} />
          </>
        );
      case "forge":
        return (
          <>
            <path d="M10 22 H38 L34 28 H28 V36 H34 V40 H14 V36 H20 V28 H14z" fill="#5b6770" {...S} />
            <path d="M30 6 l4 10 M26 10 l8 2" stroke="#f39c12" strokeWidth={2} strokeLinecap="round" />
          </>
        );
      case "mint":
        return (
          <>
            <ellipse cx="24" cy="36" rx="13" ry="4" fill="#d4a017" {...S} />
            <path d="M11 36 V30 M37 36 V30" {...S} />
            <ellipse cx="24" cy="30" rx="13" ry="4" fill="#f1c40f" {...S} />
            <ellipse cx="24" cy="22" rx="10" ry="3.5" fill="#f5d76e" {...S} />
            <path d="M14 22 V26 M34 22 V26" {...S} />
            <ellipse cx="24" cy="26" rx="10" ry="3.5" fill="none" {...S} />
          </>
        );
      case "academy":
        return (
          <>
            <path d="M6 18 L24 8 L42 18z" fill="#4f6d8f" {...S} />
            <rect x="9" y="18" width="30" height="22" fill="#e7dcc3" {...S} />
            <path d="M14 22 V36 M21 22 V36 M27 22 V36 M34 22 V36" {...S} />
          </>
        );
      case "barracks":
        return (
          <>
            <path d="M14 10 H34 V26 C34 34 24 40 24 40 C24 40 14 34 14 26z" fill="#8e2f2f" {...S} />
            <path d="M24 14 V34 M17 22 H31" stroke="#f3e8ce" strokeWidth={2.5} strokeLinecap="round" />
          </>
        );
      case "range":
        return (
          <>
            <circle cx="26" cy="26" r="14" fill="#f3e8ce" {...S} />
            <circle cx="26" cy="26" r="9" fill="#c0392b" {...S} />
            <circle cx="26" cy="26" r="4" fill="#f3e8ce" {...S} />
            <path d="M6 10 L26 26" {...S} />
            <path d="M6 10 l1 6 M6 10 l6 1" {...S} />
          </>
        );
      case "stable":
        return (
          <>
            <path d="M12 40 V22 A12 12 0 0 1 36 22 V40 H30 V24 A6 6 0 0 0 18 24 V40z" fill="#8e7954" {...S} />
            <circle cx="15" cy="38" r="1.5" fill="#2b2118" />
            <circle cx="33" cy="38" r="1.5" fill="#2b2118" />
          </>
        );
      case "wall":
        return (
          <>
            <path d="M6 42 V22 h5 v-5 h5 v5 h4 v-5 h8 v5 h4 v-5 h5 v5 h5 V42z" fill="#bfb49d" {...S} />
            <path d="M19 42 v-9 a5 5 0 0 1 10 0 v9z" fill="#3a2a1c" {...S} />
            <path d="M6 30 H19 M29 30 H42 M12 36 H19 M29 36 H36" {...S} fill="none" />
          </>
        );
      case "tower":
        return (
          <>
            <path d="M8 31h31v6H8z M16 31l8-17 5 17" fill="#b78045" {...S} />
            <path d="M13 27L35 11l4 4-23 16z" fill="#d8a45f" {...S} />
            <circle cx="36" cy="9" r="4.5" fill="#80878b" {...S} />
            <circle cx="14" cy="38" r="5" fill="#986638" {...S} />
            <circle cx="34" cy="38" r="5" fill="#986638" {...S} />
            <path d="M14 37v2m20-2v2" {...S} />
          </>
        );
    }
  })();
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      {body}
    </svg>
  );
}

const RES_COLOR: Readonly<Record<ResourceKind, string>> = {
  gold: "#f1c40f",
  stone: "#aab4bc",
  wood: "#a0703c",
  iron: "#6f8aa6",
};

export function ResourceIcon({ kind, size = 16 }: { kind: ResourceKind; size?: number }): ReactElement {
  const c = RES_COLOR[kind];
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {kind === "gold" ? (
        // 엽전: 둥근 동전 + 네모 구멍
        <>
          <circle cx="8" cy="8" r="6.6" fill={c} stroke="#7a5a1e" strokeWidth={1.2} />
          <circle cx="8" cy="8" r="4.6" fill="none" stroke="#b8860b" strokeWidth={0.8} />
          <rect x="6.3" y="6.3" width="3.4" height="3.4" fill="#5a3d0c" />
          <path d="M4 5.2 A4.8 4.8 0 0 1 6.4 3.6" fill="none" stroke="#fff6c8" strokeWidth={1} strokeLinecap="round" />
        </>
      ) : kind === "stone" ? (
        // 돌덩이 두 개 + 하이라이트
        <>
          <path d="M1.5 13.5 L3 8.5 L6.5 6.5 L9.5 8 L10.5 13.5z" fill="#8e989f" stroke="#3e464c" strokeWidth={1} strokeLinejoin="round" />
          <path d="M6 13.5 L7.5 5.5 L11 2.8 L14.5 6 L14.6 13.5z" fill={c} stroke="#3e464c" strokeWidth={1} strokeLinejoin="round" />
          <path d="M8.6 6 L11 4.2 L12.6 5.6" fill="none" stroke="#eef2f4" strokeWidth={1} strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : kind === "wood" ? (
        // 통나무 더미: 나이테가 보이는 단면 3개
        <>
          {([[4.6, 11], [11.4, 11], [8, 5.6]] as const).map(([x, y]) => (
            <g key={`${x}-${y}`}>
              <circle cx={x} cy={y} r={3.3} fill={c} stroke="#4a2f14" strokeWidth={1} />
              <circle cx={x} cy={y} r={2} fill="#e8c99a" />
              <circle cx={x} cy={y} r={0.8} fill="none" stroke="#a0703c" strokeWidth={0.6} />
            </g>
          ))}
        </>
      ) : (
        // 철광석: 곡괭이를 얹은 적갈색 광석 덩어리 + 박힌 은빛 철 알갱이
        <>
          <path d="M3.2 2.6 Q8.8 1.2 13.6 4.6" fill="none" stroke="#3a4652" strokeWidth={2.6} strokeLinecap="round" />
          <path d="M3.2 2.6 Q8.8 1.2 13.6 4.6" fill="none" stroke="#c9d4de" strokeWidth={1.2} strokeLinecap="round" />
          <path d="M8.6 2.4 L7.6 8.2" stroke="#5a3a1c" strokeWidth={1.8} strokeLinecap="round" />
          <path d="M1.6 14.2 L2.6 9.6 L5.8 7.4 L10.2 7.8 L13.8 10 L14.4 14.2z" fill="#6b4a3c" stroke="#2a1d18" strokeWidth={1} strokeLinejoin="round" />
          <path d="M4 11.2 L5.4 10 L6.6 11.2 L5.2 12.4z" fill="#b9c8d6" stroke="#2a1d18" strokeWidth={0.6} />
          <path d="M8.6 10.4 L10.2 9.4 L11.2 10.8 L9.6 11.8z" fill="#b9c8d6" stroke="#2a1d18" strokeWidth={0.6} />
          <path d="M10.6 12.6 L11.8 12 L12.4 13.2 L11.2 13.6z" fill="#b9c8d6" stroke="#2a1d18" strokeWidth={0.6} />
          <path d="M4.4 9.4 L6.4 8.4" stroke="#a5765c" strokeWidth={0.8} strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}
