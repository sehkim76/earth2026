// 성 화면의 창·도크가 3D 장면 위 이름표를 가리는지 계산한다. 창은 CSS(city-interface.css)가 그린다.

interface CityInterface {
  overlapsLabel: (x: number, y: number, width: number, height: number) => boolean;
  update: () => void;
  dispose: () => void;
}

export function createCityInterface(host: HTMLElement, root: HTMLElement): CityInterface {
  let dirty = true;
  let blockers: DOMRect[] = [];
  const invalidate = (): void => { dirty = true; };
  const resize = new ResizeObserver(invalidate);
  const mutations = new MutationObserver((entries) => {
    if (entries.some(({ target }) => {
      const element = target instanceof Element ? target : target.parentElement;
      return !element?.closest("[data-city-labels]");
    })) invalidate();
  });
  resize.observe(root);
  // 창이 올라오는 동안 잰 자리는 어긋나므로 다 올라온 뒤 다시 잰다
  root.addEventListener("animationend", invalidate);
  mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });

  return {
    overlapsLabel(x, y, width, height) {
      return blockers.some((box) =>
        x + width / 2 > box.left && x - width / 2 < box.right && y > box.top && y - height < box.bottom,
      );
    },
    update() {
      if (!dirty) return;
      dirty = false;
      const bounds = host.getBoundingClientRect();
      blockers = Array.from(root.querySelectorAll<HTMLElement>("[data-city-blocker]"), (element) => {
        const rect = element.getBoundingClientRect();
        return new DOMRect(rect.left - bounds.left, rect.top - bounds.top, rect.width, rect.height);
      });
    },
    dispose() {
      root.removeEventListener("animationend", invalidate);
      resize.disconnect();
      mutations.disconnect();
    },
  };
}
