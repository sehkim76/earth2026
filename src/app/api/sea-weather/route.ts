import { NextResponse } from "next/server";
import { loadSeaWeather } from "@/lib/sea-weather-server";

export const dynamic = "force-dynamic";

/** 전국 바다의 지금 조류·바람·파도·비·구름 (누구에게나 같은 공개 자료). */
export async function GET(): Promise<NextResponse> {
  const grid = await loadSeaWeather();
  if (!grid) return NextResponse.json({ ok: false }, { status: 503 });
  return NextResponse.json(grid, { headers: { "Cache-Control": "public, max-age=300" } });
}
