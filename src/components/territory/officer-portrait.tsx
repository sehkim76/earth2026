import { useId, type ReactElement } from "react";

/**
 * 장군 초상화: 부대 id로 얼굴을 조합해 그린다.
 * 같은 id는 언제나 같은 얼굴이고, 쓰개·옷·피부·눈썹·눈·입·수염·나이·흉터가 서로 다르게 섞인다.
 */
interface OfficerPortraitProps {
  seed: string;
  title?: string;
  className?: string;
}

type Headgear = "jeollip" | "gat" | "helmet" | "dugeon";

interface OfficerLook {
  headgear: Headgear;
  hatColor: [string, string];
  bandColor: string;
  plume: string;
  robe: [string, string];
  collar: string;
  sash: string;
  skin: [string, string, string];
  hair: string;
  brow: "flat" | "fierce" | "worried" | "thick";
  eyes: "round" | "narrow" | "big";
  mouth: "smile" | "flat" | "grin" | "frown";
  beard: "none" | "mustache" | "goatee" | "full" | "long";
  old: boolean;
  scar: boolean;
  blush: boolean;
}

/** FNV-1a 해시 → 작은 의사난수 생성기 */
function rngFrom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T,>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length) % list.length] as T;

const HAT_COLORS: ReadonlyArray<[string, string]> = [
  ["#4b5866", "#1b1f2c"],
  ["#3b3340", "#16131c"],
  ["#5a4635", "#241a12"],
  ["#36495a", "#121b26"],
];
const HELMET_COLORS: ReadonlyArray<[string, string]> = [
  ["#c9cfd6", "#5f6a76"],
  ["#d9b25c", "#7d5a1f"],
  ["#8d6e55", "#3e2c20"],
];
const ROBES: ReadonlyArray<[string, string]> = [
  ["#557a92", "#192d45"],
  ["#b0473a", "#5e1d19"],
  ["#4f7d55", "#1f3b25"],
  ["#7b5a9a", "#352446"],
  ["#c08a3e", "#5f3d12"],
  ["#3f6f7a", "#15333a"],
  ["#8a8f99", "#3a3d45"],
];
const ACCENTS = ["#d54e38", "#e4ad54", "#427d91", "#3f9385", "#c2486b", "#e8e2cf"];
const SKINS: ReadonlyArray<[string, string, string]> = [
  ["#ffdeb0", "#f4ba87", "#c88563"],
  ["#f8d2a4", "#e4a676", "#b37150"],
  ["#f0c493", "#d4975f", "#9f6440"],
  ["#ffe6c4", "#f6c79c", "#d29673"],
];
const HAIRS = ["#2a2226", "#3a2a22", "#1d1a20"];

export function officerLook(seed: string): OfficerLook {
  const r = rngFrom(seed);
  const headgear = pick<Headgear>(r, ["jeollip", "gat", "helmet", "dugeon"]);
  const old = r() < 0.28;
  return {
    headgear,
    hatColor: headgear === "helmet" ? pick(r, HELMET_COLORS) : pick(r, HAT_COLORS),
    bandColor: pick(r, ACCENTS),
    plume: pick(r, ["#d54e38", "#3f9385", "#e4ad54", "#2c3d7a"]),
    robe: pick(r, ROBES),
    collar: pick(r, ["#f8dcaf", "#ece6d6", "#f3d27a"]),
    sash: pick(r, ACCENTS),
    skin: pick(r, SKINS),
    hair: old ? "#9a9590" : pick(r, HAIRS),
    brow: pick(r, ["flat", "fierce", "worried", "thick"] as const),
    eyes: pick(r, ["round", "narrow", "big"] as const),
    mouth: pick(r, ["smile", "flat", "grin", "frown"] as const),
    beard: old ? pick(r, ["full", "long", "goatee"] as const) : pick(r, ["none", "none", "mustache", "goatee", "full"] as const),
    old,
    scar: r() < 0.18,
    blush: r() < 0.5,
  };
}

export function OfficerPortrait({ seed, title, className }: OfficerPortraitProps): ReactElement {
  const uid = useId().replace(/:/g, "");
  const look = officerLook(seed);
  const id = (name: string): string => `${name}-${uid}`;
  const line = "#32282c";
  const beardColor = look.old ? "#d8d4cc" : look.hair;

  const brows: Record<OfficerLook["brow"], ReactElement> = {
    flat: <path d="M20 31h7m8 0h8" strokeWidth={2.2} />,
    fierce: <path d="M19 29l8 3m8 0 8-3" strokeWidth={2.4} />,
    worried: <path d="M20 31l7-2m8 0 8 2" strokeWidth={2.2} />,
    thick: <path d="M19 30.5q4-2 8 0m8 0q4-2 8 0" strokeWidth={3.4} />,
  };
  const eyeRy = look.eyes === "narrow" ? 0.9 : look.eyes === "big" ? 2.6 : 2;
  const eyeRx = look.eyes === "big" ? 2.2 : 1.8;
  const mouths: Record<OfficerLook["mouth"], string> = {
    smile: "M28 44q3.5 2.6 7 0",
    flat: "M28.5 44.5h6",
    grin: "M27.5 43.5q4 4 8 0z",
    frown: "M28.5 45.5q3-2.2 6 0",
  };

  return (
    <svg viewBox="0 0 64 64" role="img" aria-label={title} className={className} data-officer-look={look.headgear}>
      {title ? <title>{title}</title> : null}
      <defs>
        <linearGradient id={id("robe")} x2=".9" y2="1">
          <stop stopColor={look.robe[0]} />
          <stop offset="1" stopColor={look.robe[1]} />
        </linearGradient>
        <linearGradient id={id("hat")} x2=".7" y2="1">
          <stop stopColor={look.hatColor[0]} />
          <stop offset="1" stopColor={look.hatColor[1]} />
        </linearGradient>
        <radialGradient id={id("skin")} cx=".38" cy=".34" r=".8">
          <stop stopColor={look.skin[0]} />
          <stop offset=".63" stopColor={look.skin[1]} />
          <stop offset="1" stopColor={look.skin[2]} />
        </radialGradient>
      </defs>
      <g stroke={line} strokeWidth={1.4} strokeLinejoin="round" strokeLinecap="round">
        {/* 어깨와 도포 */}
        <path d="M6 64q2-14 14-17l12 3 12-3q12 3 14 17z" fill={`url(#${id("robe")})`} />
        <path d="M24 48l8 9 8-9-3-2-5 5-5-5z" fill={look.collar} />
        <path d="M10 60q22 4 44 0" fill="none" stroke={look.sash} strokeWidth={3} />
        {/* 뒷머리·상투 */}
        <path d="M15 33q0-16 17-16t17 16v6H15z" fill={look.hair} />
        {/* 얼굴 */}
        <path d="M16 33q1-13 16-13t16 13q0 12-8 15-8 3-16 0-8-3-8-15z" fill={`url(#${id("skin")})`} />
        <ellipse cx="15.5" cy="36" rx="2.4" ry="3.4" fill={look.skin[1]} />
        <ellipse cx="48.5" cy="36" rx="2.4" ry="3.4" fill={look.skin[1]} />
        <g fill="none" stroke={look.old ? "#8f8a84" : look.hair}>{brows[look.brow]}</g>
        <g fill={line} stroke="none">
          <ellipse cx="24" cy="36" rx={eyeRx} ry={eyeRy} />
          <ellipse cx="39" cy="36" rx={eyeRx} ry={eyeRy} />
          {look.eyes !== "narrow" ? (
            <>
              <circle cx="23.3" cy="35.2" r=".6" fill="#fff2de" />
              <circle cx="38.3" cy="35.2" r=".6" fill="#fff2de" />
            </>
          ) : null}
        </g>
        <path d="M31.5 38.5l-1 3 2 .4" fill="none" stroke="#9e614c" strokeWidth={1.2} />
        {look.blush ? (
          <g fill="#e98a73" opacity={0.35} stroke="none">
            <ellipse cx="21" cy="41" rx="2.6" ry="1.4" />
            <ellipse cx="42" cy="41" rx="2.6" ry="1.4" />
          </g>
        ) : null}
        {look.old ? <path d="M19 40.5q2 1.5 4 .5m17 .5q2 1 4-.5M26 26.5h5" fill="none" stroke="#a8745c" strokeWidth={0.9} /> : null}
        {look.scar ? <path d="M40 31l4 8m-3.2-6.2 1.6-.9m-.4 3 1.6-.9" fill="none" stroke="#a5473e" strokeWidth={1.1} /> : null}
        {/* 입·수염 */}
        {look.beard === "full" || look.beard === "long" ? (
          <path
            d={look.beard === "long" ? "M19 41q2 9 7 13 6 8 12 0 5-4 7-13-5 4-13 4t-13-4z" : "M19 41q2 7 7 9 6 3 12 0 5-2 7-9-5 4-13 4t-13-4z"}
            fill={beardColor}
          />
        ) : null}
        {look.beard === "goatee" ? <path d="M28 47q4 6 8 0-4 1-8 0z" fill={beardColor} /> : null}
        <path d={mouths[look.mouth]} fill={look.mouth === "grin" ? "#fff2de" : "none"} stroke="#8a4a3c" strokeWidth={1.3} />
        {look.beard !== "none" ? <path d="M25 42.5q3.5-2.4 7-.6 3.5-1.8 7 .6-3.5 1-7-.2-3.5 1.2-7 .2z" fill={beardColor} /> : null}
        {/* 쓰개 */}
        {look.headgear === "jeollip" ? (
          <>
            <path d="M4 27q0-4 15-8 2-12 13-12t13 12q15 4 15 8-3 4-28 4T4 27z" fill={`url(#${id("hat")})`} />
            <path d="M19 19q13 2 26 0l.5 4q-13 2.6-27 0z" fill={look.bandColor} />
            <path d="M32 7q7-7 17-4l-6 3q-6 2-11 1z" fill={look.plume} />
            <circle cx="32" cy="6.8" r="2.1" fill="#f4cb78" />
          </>
        ) : null}
        {look.headgear === "gat" ? (
          <>
            <ellipse cx="32" cy="24" rx="27" ry="5.5" fill={look.hatColor[1]} opacity={0.88} />
            <path d="M23 23q0-13 9-13t9 13z" fill={`url(#${id("hat")})`} />
            <path d="M23 21h18" stroke={look.bandColor} strokeWidth={1.6} />
            <path d="M13 26q-1 10 5 20m33-20q1 10-5 20" fill="none" stroke="#6f5446" strokeWidth={0.9} strokeDasharray="1 1.6" />
          </>
        ) : null}
        {look.headgear === "helmet" ? (
          <>
            <path d="M13 29q-1-19 19-20 20 1 19 20z" fill={`url(#${id("hat")})`} />
            <path d="M12 28h40l-1 4H13z" fill={look.hatColor[1]} />
            <path d="M12 31q-3 8 2 14l5-3-1-11zm40 0q3 8-2 14l-5-3 1-11z" fill={look.hatColor[0]} />
            <path d="M29 9l3-7 3 7z" fill={look.hatColor[0]} />
            <path d="M32 3q-8-3-12 4 6 0 12-2z" fill={look.plume} />
            <path d="M32 13v14" fill="none" stroke={look.hatColor[1]} strokeWidth={1.2} />
          </>
        ) : null}
        {look.headgear === "dugeon" ? (
          <>
            <circle cx="32" cy="13" r="4.6" fill={look.hair} />
            <path d="M15 27q0-10 17-10t17 10q-8-3-17-3t-17 3z" fill={look.bandColor} />
            <path d="M47 24q7 4 8 12l-4-1q-1-6-6-8z" fill={look.bandColor} />
          </>
        ) : null}
      </g>
    </svg>
  );
}
