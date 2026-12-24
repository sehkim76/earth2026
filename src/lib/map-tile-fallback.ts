import type { Coords } from "leaflet";

const TILE_SIZE = 256;
// 8단계 위에서는 타일 한 칸이 원본 1픽셀이라 더 올라갈 이유가 없다.
const MAX_STEPS = 8;

const ancestors = new Map<string, Promise<HTMLImageElement | null>>();

const loadAncestor = (url: string): Promise<HTMLImageElement | null> => {
  const known = ancestors.get(url);
  if (known) return known;
  if (ancestors.size >= 200) ancestors.clear();
  const loading = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
  ancestors.set(url, loading);
  return loading;
};

/** 사진이 없는 타일을 더 넓은 축척의 사진에서 잘라 채운다. 넓은 사진도 전혀 없으면 false. */
export const fillFromWiderTile = async (
  tile: HTMLImageElement,
  { x, y, z }: Coords,
  urlFor: (x: number, y: number, z: number) => string
): Promise<boolean> => {
  for (let step = 1; step <= Math.min(MAX_STEPS, z); step++) {
    const scale = 2 ** step;
    const image = await loadAncestor(urlFor(Math.floor(x / scale), Math.floor(y / scale), z - step));
    if (!image) continue;
    const canvas = document.createElement("canvas");
    canvas.width = TILE_SIZE;
    canvas.height = TILE_SIZE;
    const context = canvas.getContext("2d");
    if (!context) return false;
    const size = TILE_SIZE / scale;
    context.drawImage(image, (x - Math.floor(x / scale) * scale) * size, (y % scale) * size, size, size, 0, 0, TILE_SIZE, TILE_SIZE);
    // src가 바뀌면 Leaflet의 load 처리가 다시 돌아 타일이 정상 표시된다.
    tile.src = canvas.toDataURL("image/jpeg", 0.85);
    return true;
  }
  // 전부 실패했으면 연결이 끊긴 것이다. 기억을 비워 다음에 다시 받게 한다.
  ancestors.clear();
  return false;
};
