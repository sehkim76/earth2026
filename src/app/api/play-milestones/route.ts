import { NextResponse } from "next/server";
import { PLAY_STEPS } from "@/lib/play-milestones";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const { id, device, step, elapsed, active, at } = await request.json();
    if (typeof id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
        !PLAY_STEPS.includes(step) || (device !== "mobile" && device !== "desktop") ||
        !Number.isSafeInteger(at) || at <= 0 || !Number.isSafeInteger(elapsed) || !Number.isSafeInteger(active) || active < 0 || elapsed < active) {
      return NextResponse.json({ ok: false }, { status: 400 });
    }
    console.info(JSON.stringify({ event: "territory-first-play", id, device, step, elapsed, active, at }));
    return NextResponse.json({ ok: true });
  } catch { return NextResponse.json({ ok: false }, { status: 400 }); }
}
