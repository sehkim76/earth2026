-- 주군과 신하의 대화, 공격 알림을 받을 브라우저. 기존 표는 건드리지 않는다.
CREATE TABLE IF NOT EXISTS "public"."TerritoryChat" (
  "id" SERIAL NOT NULL,
  "missionKey" VARCHAR(255) NOT NULL,
  "room" VARCHAR(255) NOT NULL,
  "userId" VARCHAR(255) NOT NULL,
  "text" VARCHAR(300) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TerritoryChat_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "TerritoryChat_missionKey_room_id_idx" ON "public"."TerritoryChat" ("missionKey", "room", "id");
CREATE INDEX IF NOT EXISTS "TerritoryChat_userId_createdAt_idx" ON "public"."TerritoryChat" ("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "TerritoryChat_createdAt_idx" ON "public"."TerritoryChat" ("createdAt");

CREATE TABLE IF NOT EXISTS "public"."TerritoryPush" (
  "endpoint" VARCHAR(1000) NOT NULL,
  "userId" VARCHAR(255) NOT NULL,
  "p256dh" VARCHAR(255) NOT NULL,
  "auth" VARCHAR(255) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TerritoryPush_pkey" PRIMARY KEY ("endpoint")
);
CREATE INDEX IF NOT EXISTS "TerritoryPush_userId_idx" ON "public"."TerritoryPush" ("userId");
