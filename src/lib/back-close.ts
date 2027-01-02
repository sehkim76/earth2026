import { useEffect, useEffectEvent } from "react";

const layers: { close: () => void }[] = [];
/** 창을 열 때 방문 기록에 쌓아 둔 칸 수. 화면의 단추로 닫으면 칸은 남았다가 다음에 연 창이 다시 쓴다. */
let entries = 0;

function onBack(): void {
  // 전투 화면처럼 이 훅을 쓰지 않는 화면에서는 아무것도 하지 않는다
  if (entries === 0) return;
  entries -= 1;
  const top = layers.at(-1);
  // 닫을 창이 없는데 남은 칸이면 한 번 더 뒤로 가서, 이용자가 누른 만큼만 움직인 것처럼 한다
  if (top) top.close();
  else window.history.back();
}

/** 창이 열려 있는 동안 휴대전화의 뒤로 가기가 화면을 떠나지 않고 맨 위 창을 닫게 한다. depth는 겹쳐 연 창의 수. */
export function useBackClose(depth: number, close: () => void): void {
  const run = useEffectEvent(close);
  useEffect(() => {
    if (!depth) return;
    window.addEventListener("popstate", onBack);
    const mine = Array.from({ length: depth }, () => ({ close: () => run() }));
    layers.push(...mine);
    while (entries < layers.length) {
      window.history.pushState(null, "");
      entries += 1;
    }
    return () => {
      for (const layer of mine) layers.splice(layers.indexOf(layer), 1);
    };
  }, [depth]);
}
