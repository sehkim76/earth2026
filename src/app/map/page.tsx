import { redirect } from "next/navigation";

import CurrentLocationMap from "@/components/CurrentLocationMap";
import { getSafeServerSession } from "@/lib/auth-session";
import { townOf } from "@/lib/towns";
import { savedLord } from "@/lib/lord-position";
import { extractMapUserSettingsFromData } from "@/lib/map-settings";
import { settleAttacksOn, settleExpiredEncounter } from "@/lib/mass-battle/server";
import prisma from "@/lib/prismadb";
import { isTerritoryEnabled } from "@/lib/territory-gate";

type MapPoint = {
  id: number;
  lat: number;
  lon: number;
  label?: string;
  eventType?: string;
  eventKey?: string;
}

const parseLocation = (raw: string | null | undefined): { lat: number; lon: number } | null => {
  if (!raw) {
    return null;
  }

  const matches = raw.match(/-?\d+(?:\.\d+)?/g);
  if (!matches || matches.length < 2) {
    return null;
  }

  let first = Number(matches[0]);
  let second = Number(matches[1]);
  if (Number.isNaN(first) || Number.isNaN(second)) {
    return null;
  }

  if (Math.abs(first) > 90 && Math.abs(second) <= 90) {
    [first, second] = [second, first];
  }

  return { lat: first, lon: second };
}

/** 끝난 행사의 계정이거나 게임 정보를 잠시 읽지 못했을 때. */
function GameClosed() {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-4 bg-[#2a1a0d] px-6 text-center text-[#fff1d0] [word-break:keep-all]">
      <h1 className="text-2xl">지금은 게임에 들어갈 수 없어요</h1>
      <p className="text-base">잠시 뒤 다시 시도해 주세요. 계속 이 화면이 나오면 끝난 행사의 계정일 수 있어요.</p>
      <a href="/map" className="gx-btn">다시 시도</a>
      {/* 로그인 쿠키를 지우고 첫 화면으로 보낸다. 쿠키가 남으면 첫 화면이 다시 이곳으로 보낸다. Link는 미리 불러오다 로그인을 풀 수 있어 쓰지 않는다. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/api/auth/clear?next=/" className="underline">다른 계정으로 로그인</a>
    </main>
  );
}

export default async function MapPage() {
  const session = await getSafeServerSession({ returnTo: "/map" });

  if (!session?.user?.id) {
    redirect("/");
  }

  const userRecord = await prisma.missionUser.findUnique({
    where: {
      userId: session.user.id,
    },
    select: {
      ARMissionKey: true,
      data: true,
      lat: true,
      lon: true,
    },
  });

  const login = await prisma.socialAccount.findUnique({ where: { userId: session.user.id }, select: { id: true } });
  const [provider, ...account] = login?.id.split(":") ?? [];
  const accountLabel = provider === "email" ? account.join(":") : provider === "google" ? "구글 계정으로 로그인" : provider === "kakao" ? "카카오 계정으로 로그인" : "예전 계정";

  const missionKey = userRecord?.ARMissionKey?.trim();
  if (!missionKey || !(await isTerritoryEnabled(missionKey))) return <GameClosed />;

  // 열어 두고 떠난 전투는 기한이 지나면 자동으로 싸운다. 결과는 영지 소식으로 알린다.
  await settleExpiredEncounter(session.user.id, missionKey).catch((error: unknown) => console.error("[map] settle encounter failed", error));
  await settleAttacksOn(session.user.id, missionKey).catch((error: unknown) => console.error("[map] settle attacks failed", error));

  const rows: {
    id: number;
    location: string | null;
    locationname: string | null;
    EventKey: string | null;
    eventType: string | null;
  }[] = await prisma.$queryRaw`
    SELECT gps.id,
           gps.location,
           gps.locationname,
           gps."EventKey",
           evt."EventType" AS "eventType"
    FROM "ARMissionGPS" AS gps
    LEFT JOIN "ARMissionEvent" AS evt
      ON evt."ARMissionKey" = ${missionKey} AND evt."EventKey" = gps."EventKey"
    WHERE gps."ARMissionKey" = ${missionKey}
  `;

  const saved = userRecord && await savedLord(session.user.id, missionKey, userRecord);

  const mapPoints = rows.reduce<MapPoint[]>((acc, row) => {
    // 퀴즈 마커(성이 아닌 GPS 지점 — 지도에 병사 모양으로 표시되던 것)는 표시하지 않는다.
    // 이벤트 종류(퀴즈형·URL형)와 상관없이 성(castle- 키)만 남긴다.
    // 항구와 역참은 지도가 고정 위치에 따로 그린다.
    const key = (row.EventKey ?? "").trim();
    if (!key.startsWith("castle-") || townOf(key)) {
      return acc;
    }
    const coords = parseLocation(row.location);
    if (!coords) {
      console.warn("[/map] skip gps row due to invalid coords", {
        id: row.id,
        location: row.location,
      });
      return acc;
    }

    acc.push({
      id: row.id,
      lat: coords.lat,
      lon: coords.lon,
      label: row.locationname ?? undefined,
      eventType: row.eventType ?? undefined,
      eventKey: row.EventKey?.trim(),
    });

    return acc;
  }, []);

  return (
    <div className="min-h-dvh w-full">
      <CurrentLocationMap
        key={session.user.id}
        locationCacheKey={session.user.id}
        accountLabel={accountLabel}
        className="h-full min-h-dvh w-full"
        points={mapPoints}
        playerNickname={session.user.nickname || session.user.name || "PLAYER"}
        initialSettings={extractMapUserSettingsFromData(userRecord?.data)}
        missionKey={missionKey}
        savedLord={saved}
      />
    </div>
  );
}
