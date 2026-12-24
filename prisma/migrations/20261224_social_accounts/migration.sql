-- 구글·카카오 로그인과 게임 계정(MissionUser)을 잇는 표. 기존 표는 건드리지 않는다.
CREATE TABLE IF NOT EXISTS "public"."SocialAccount" (
  "id" VARCHAR(255) NOT NULL,
  "userId" VARCHAR(255) NOT NULL,
  "createdAt" TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SocialAccount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SocialAccount_userId_key" ON "public"."SocialAccount" ("userId");
