-- 항구·역참 내정(serializeTownCity)은 항해하는 배의 경로까지 담아 1255자를 넘는다. 내용은 그대로이고 길이 제한만 없앤다.
ALTER TABLE "ARMissionEvent" ALTER COLUMN "string_param3" TYPE TEXT;
