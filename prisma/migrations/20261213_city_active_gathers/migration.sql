-- 다른 플레이어 일꾼 조회(/api/units/visible)가 성 JSON 전체를 훑지 않도록
-- 진행 중인 채집만 따로 둔다. data.gathers가 원본이고 이 컬럼들은 저장할 때 함께 갱신하는 사본이다.
ALTER TABLE "public"."TerritoryCity"
  ADD COLUMN IF NOT EXISTS "activeGathers" JSONB,
  ADD COLUMN IF NOT EXISTS "gathersUntil" BIGINT;

UPDATE "public"."TerritoryCity" AS c
SET "activeGathers" = c.data -> 'gathers',
    "gathersUntil" = g.until
FROM (
  SELECT t."userId", max((job ->> 'returnAt')::numeric)::bigint AS until
  FROM "public"."TerritoryCity" AS t
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(t.data -> 'gathers') = 'array' THEN t.data -> 'gathers' ELSE '[]'::jsonb END
  ) AS job
  WHERE jsonb_typeof(job -> 'returnAt') = 'number'
  GROUP BY t."userId"
) AS g
WHERE g."userId" = c."userId";

CREATE INDEX IF NOT EXISTS "city_mission_gathers" ON "public"."TerritoryCity" ("missionKey", "gathersUntil");
