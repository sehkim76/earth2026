CREATE TABLE "TerritoryEncounter" (
    "userId" VARCHAR(255) PRIMARY KEY,
    "missionKey" VARCHAR(255) NOT NULL,
    "battleId" TEXT NOT NULL UNIQUE,
    "state" JSONB NOT NULL
);
