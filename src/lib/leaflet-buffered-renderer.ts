import type { LeafletEvent, Map as LeafletMap, Renderer } from "leaflet";

/** Pan the painted surface with the map. Reclip before its padded edge becomes visible. */
export function bufferLeafletRenderer<T extends Renderer>(renderer: T, map: LeafletMap, padding: number): T {
  const getEvents = renderer.getEvents?.bind(renderer);
  if (!getEvents) return renderer;
  let frame = 0;
  let paintCenter: ReturnType<LeafletMap["getCenter"]> | undefined;
  let paintOrigin: ReturnType<LeafletMap["getPixelOrigin"]> | undefined;
  let paintSize: ReturnType<LeafletMap["getSize"]> | undefined;
  let paintZoom = -1;
  let paintBearing = 0;
  renderer.on("update", () => {
    paintCenter = map.getCenter();
    paintOrigin = map.getPixelOrigin();
    paintSize = map.getSize();
    paintZoom = map.getZoom();
    paintBearing = map.getBearing?.() || 0;
  });
  const cancel = (): void => {
    cancelAnimationFrame(frame);
    frame = 0;
  };
  renderer.on("remove", cancel);
  renderer.getEvents = () => {
    const events = getEvents();
    const update = events.moveend;
    function displacement(): number {
      const size = map.getSize();
      if (!paintCenter || !paintSize || !size.equals(paintSize) || paintZoom !== map.getZoom() ||
        paintBearing !== (map.getBearing?.() || 0) || !paintOrigin?.equals(map.getPixelOrigin())) return Infinity;
      const p = map.latLngToContainerPoint(paintCenter);
      return Math.max(Math.abs(p.x / size.x - 0.5), Math.abs(p.y / size.y - 0.5));
    }
    const threshold = padding * 0.75;
    function finish(event: LeafletEvent): void {
      cancel();
      if (displacement() >= threshold) update.call(renderer, event);
    }
    return {
      ...events,
      move: (event) => {
        events.move?.call(renderer, event);
        const distance = displacement();
        // viewreset/zoom and rotation have their own Leaflet update events.
        if (!Number.isFinite(distance) || distance < threshold) return;
        if (distance >= padding) {
          cancel();
          update.call(renderer, event);
        } else if (!frame) {
          frame = requestAnimationFrame(() => finish(event));
        }
      },
      moveend: finish,
    };
  };
  return renderer;
}
