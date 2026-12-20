// 지도에서 성·부대·영주·일꾼이 누구 편인지 보여 주는 표시 (바닥 빛·깃발·이름표 색)와 공성 불길. 모양은 globals.css의 .castle-side, .castle-fire.

/** mine 내 성, friend 같은 국가·동맹·내가 섬기는 성, foe 길을 막는 그 외의 성, war 전쟁 중인 나라의 성 */
export type CastleSide = "mine" | "friend" | "foe" | "war";

const LABEL: Readonly<Record<CastleSide, string>> = { mine: "내 성", friend: "우리 편 성", foe: "다른 세력 성", war: "전쟁 중인 성" };

// lucide 아이콘 (crown, handshake, swords). 지도 마커는 React 밖에서 만들어 문자열로 둔다.
const CROWN = '<path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"/><path d="M5 21h14"/>';
const HANDSHAKE = '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>';
const SWORDS = '<path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="m13 19 6-6"/><path d="m16 16 4 4"/><path d="m19 21 2-2"/><path d="M14.5 6.5 18 3h3v3l-3.5 3.5"/><path d="m5 14 4 4"/><path d="m7 17-3 3"/><path d="m3 19 2 2"/>';
const ICON: Readonly<Record<CastleSide, string>> = { mine: CROWN, friend: HANDSHAKE, foe: SWORDS, war: SWORDS };

/** 성 마커에 편 표시를 붙인다. body는 성 그림을 담은 요소 (기본은 root). */
export function markCastleSide(root: HTMLElement, side: CastleSide, name: string | null, body: HTMLElement = root): void {
  root.classList.add("castle-side", `castle-side--${side}`);
  root.setAttribute("aria-label", name ? `${LABEL[side]} ${name}` : LABEL[side]);
  const glow = document.createElement("span");
  glow.className = "castle-side__glow";
  const flag = document.createElement("span");
  flag.className = "castle-side__flag";
  flag.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[side]}</svg>`;
  body.append(glow, flag);
}

/** 부대·영주·일꾼 마커의 발밑 고리와 아이콘. 다시 불러도 안전하며, 편이 바뀌면 갈아 끼운다. */
export function markUnitSide(body: HTMLElement, side: CastleSide): void {
  if (body.dataset.side === side) return;
  body.dataset.side = side;
  body.querySelectorAll(":scope > .side-mark").forEach((el) => el.remove());
  const ring = document.createElement("span");
  ring.className = "side-mark side-mark__ring";
  const badge = document.createElement("span");
  badge.className = "side-mark side-mark__badge";
  badge.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[side]}</svg>`;
  body.append(ring, badge);
}

/** 공성으로 불타는 정도: 0 멀쩡함, 1~3은 불길 개수. 게이지가 없어도 내구도가 깎였으면 1이다. */
export type CastleBurn = 0 | 1 | 2 | 3;
export const castleBurn = (siegeGauge: number, damaged: boolean): CastleBurn =>
  siegeGauge >= 70 ? 3 : siegeGauge >= 40 ? 2 : siegeGauge > 0 || damaged ? 1 : 0;

/** 성 그림 위에 불길과 연기를 올린다. */
export function addCastleFire(body: HTMLElement, burn: CastleBurn): void {
  for (let i = 1; i <= burn; i += 1) {
    const fire = document.createElement("span");
    fire.className = `castle-fire castle-fire--${i}`;
    fire.setAttribute("aria-hidden", "true");
    fire.innerHTML = "<b></b><b></b><b></b><i></i><i></i>";
    body.append(fire);
  }
}
