import { LORD_MAX_LEVEL } from "@/lib/battle/commanders";
import { WORKER_BASE_SPEED_MPS } from "@/lib/map-movement";
import { createRouteSampler } from "@/lib/route-sampler";

// 영주성 내정 (순수 모듈: 서버·화면 공용). React/Next/Prisma import 금지.
//
// - 자원: 금(MissionUser.score, 옛 영향력) + 석재·나무·철광석(TerritoryCity.data.res)
// - 건물: 본관이 다른 건물 레벨 상한. 생산 건물은 시간당 자원 생산(lazy 정산).
// - 연구: 학당 레벨까지 기술 레벨.
// - 병력: 보병·궁병·기병·공성, 항구의 대포병. 군사 건물에서 훈련 → 예비 병력 → 지휘관(영주·부대)에 배치.
// - 자원지: 약 1km 격자 칸마다 0~2곳, 6시간마다 새로 생성(결정적). 일꾼 부대를 보내 채집.

export type ResourceKind = "gold" | "stone" | "wood" | "iron" | "food";
export const RESOURCE_KINDS: readonly ResourceKind[] = ["gold", "stone", "wood", "iron", "food"];
/** 창고에 쌓는 자원. 금은 MissionUser.score에 따로 있다. */
export const STORED_KINDS = ["stone", "wood", "iron", "food"] as const;
export type Stock = Record<(typeof STORED_KINDS)[number], number>;
const emptyStock = (): Stock => ({ stone: 0, wood: 0, iron: 0, food: 0 });
/** 무법자(멧돼지·곰·호랑이)를 잡으면 얻는 식량. 사람과 성을 공격할 때는 병사 한 명마다 식량 1이 든다. */
/** 사냥에 이기면 얻는 금 (멧돼지·곰·호랑이) */
export const HUNT_GOLD: Readonly<Record<1 | 2 | 3, number>> = { 1: 20, 2: 50, 3: 120 };
export const HUNT_FOOD: Readonly<Record<1 | 2 | 3, number>> = { 1: 60, 2: 200, 3: 500 };
export const RESOURCE_LABEL: Readonly<Record<ResourceKind, string>> = {
  gold: "금",
  stone: "석재",
  wood: "나무",
  iron: "철광석",
  food: "식량",
};

export type Cost = Partial<Record<ResourceKind, number>>;

// Existing cities, training queues and battle records store siege troops as "mage" and their workshop as "tower".
export type TroopKind = "infantry" | "archer" | "cavalry" | "mage" | "cannon";
export const TROOP_KINDS: readonly TroopKind[] = ["infantry", "archer", "cavalry", "mage", "cannon"];
export const TROOP_LABEL: Readonly<Record<TroopKind, string>> = {
  infantry: "보병",
  archer: "궁병",
  cavalry: "기병",
  mage: "공성병",
  cannon: "대포병",
};
export type TroopCounts = Record<TroopKind, number>;
/** Soldiers newly attached to the lord by a confirmed city assignment. */
export interface LordReinforcement {
  origin: { lat: number; lon: number };
  troops: TroopCounts;
}

export const emptyTroops = (): TroopCounts => ({ infantry: 0, archer: 0, cavalry: 0, mage: 0, cannon: 0 });
export const troopTotal = (t: Partial<TroopCounts> | null | undefined): number =>
  t ? TROOP_KINDS.reduce((s, k) => s + Math.max(0, Math.floor(t[k] ?? 0)), 0) : 0;

// ── 건물 ────────────────────────────────────────────────────────────────

export type BuildingKey =
  | "keep"
  | "sawmill"
  | "quarry"
  | "forge"
  | "mint"
  | "storehouse"
  | "academy"
  | "barracks"
  | "range"
  | "stable"
  | "tower"
  | "camp"
  | "wall";

export type BuildingCategory = "core" | "production" | "research" | "military";

export interface BuildingDef {
  key: BuildingKey;
  name: string;
  category: BuildingCategory;
  desc: string;
  /** 1레벨 업그레이드 비용 (레벨마다 ×1.55) */
  baseCost: Cost;
  /** 1레벨 업그레이드 시간(초) (레벨마다 ×1.6) */
  baseSec: number;
  /** 생산 건물: 생산 자원 */
  produces?: ResourceKind;
  /** 군사 건물: 훈련 병종 */
  trains?: TroopKind;
}

export const MAX_BUILDING_LEVEL = 10;
export const MAX_WORKER_PARTIES = 3;

export const BUILDINGS: readonly BuildingDef[] = [
  { key: "keep", name: "본관", category: "core", desc: "영주성의 중심. 다른 건물은 본관 레벨까지만 올릴 수 있고, 일반 지휘관 병력 상한과 모든 병력의 체력이 늘어납니다.", baseCost: { wood: 300, stone: 300, gold: 100 }, baseSec: 90 },
  { key: "wall", name: "성벽", category: "core", desc: "영주성을 두른 성벽. 본거지 영주성을 지킬 때 수비 지휘관의 체력·공격력이 늘어납니다. 목책 → 토성 → 석성으로 바뀌고, 토성부터 치를 세울 수 있습니다.", baseCost: { stone: 260, wood: 160 }, baseSec: 75 },
  { key: "storehouse", name: "창고", category: "core", desc: "금·석재·나무·철광석을 쌓아 둘 수 있는 양이 늘어납니다.", baseCost: { wood: 200, stone: 150 }, baseSec: 60 },
  { key: "camp", name: "일꾼 막사", category: "core", desc: `막사 3레벨에 일꾼 2부대, 6레벨에 최대 ${MAX_WORKER_PARTIES}부대를 운용합니다. 레벨마다 한 번에 나르는 양이 늘어납니다.`, baseCost: { wood: 180, stone: 120 }, baseSec: 60 },
  { key: "sawmill", name: "벌목장", category: "production", desc: "시간마다 나무를 생산합니다.", baseCost: { wood: 100, stone: 120 }, baseSec: 45, produces: "wood" },
  { key: "quarry", name: "채석장", category: "production", desc: "시간마다 석재를 생산합니다.", baseCost: { wood: 140, stone: 80 }, baseSec: 45, produces: "stone" },
  { key: "forge", name: "제철소", category: "production", desc: "시간마다 철광석을 생산하고, 무기를 벼려 모든 병력의 공격력이 늘어납니다.", baseCost: { wood: 160, stone: 160 }, baseSec: 60, produces: "iron" },
  { key: "mint", name: "주조소", category: "production", desc: "시간마다 금을 주조합니다.", baseCost: { wood: 200, stone: 200, iron: 80 }, baseSec: 75, produces: "gold" },
  { key: "academy", name: "학당", category: "research", desc: "기술을 연구합니다. 학당 레벨까지 기술 레벨을 올릴 수 있습니다.", baseCost: { wood: 250, stone: 250, gold: 80 }, baseSec: 90 },
  { key: "barracks", name: "병영", category: "military", desc: "보병을 훈련합니다. 레벨이 오르면 한 번에 더 많이, 더 빨리 훈련하고 보병이 강해집니다.", baseCost: { wood: 200, stone: 150 }, baseSec: 60, trains: "infantry" },
  { key: "range", name: "궁술장", category: "military", desc: "궁병을 훈련합니다. 레벨이 오르면 궁병이 강해집니다.", baseCost: { wood: 240, stone: 120 }, baseSec: 60, trains: "archer" },
  { key: "stable", name: "마구간", category: "military", desc: "기병을 훈련합니다. 레벨이 오르면 기병이 강해집니다.", baseCost: { wood: 220, stone: 160, iron: 60 }, baseSec: 75, trains: "cavalry" },
  { key: "tower", name: "공성 공방", category: "military", desc: "투석기를 운용하는 공성병을 훈련합니다. 레벨이 오르면 공성병과 항구에서 훈련한 대포병이 강해집니다.", baseCost: { stone: 260, iron: 80, gold: 60 }, baseSec: 90, trains: "mage" },
];
/** 항구에서 이름과 하는 일이 달라지는 건물. 자리·비용·생산량은 일반성의 같은 키 건물과 같다. */
const HARBOR_BUILDINGS: Partial<Record<BuildingKey, Pick<BuildingDef, "name" | "desc" | "trains" | "produces">>> = {
  keep: { name: "항만 관아", desc: "항구의 중심. 다른 건물은 관아 레벨까지만 올릴 수 있습니다." },
  wall: { name: "성벽", desc: "항구를 두른 성벽. 공격받을 때 성벽과 성문이 더 오래 버팁니다. 목책 → 토성 → 석성으로 바뀌고, 토성부터 치를 세울 수 있습니다." },
  storehouse: { name: "어물 창고", desc: "배들이 벌어 온 물자를 항구에 쌓아 두는 양이 늘어납니다. 쌓인 물자는 영주성 창고로 옮겨집니다." },
  sawmill: { name: "건어장", desc: "잡은 생선을 말려 버리는 것 없이 갈무리합니다. 레벨이 오르면 어선이 싣고 오는 식량이 늘어납니다.", produces: undefined },
  quarry: { name: "교역소", desc: "상단과 흥정해 좋은 값을 받습니다. 레벨이 오르면 무역선이 바꿔 오는 자원이 늘어납니다.", produces: undefined },
  camp: { name: "조선소", desc: "배를 만듭니다. 어선은 바다에서 식량을 잡아 오고, 무역선은 다른 항구에서 자원을 원하는 자원으로 바꿔 오고, 군선은 한 척에 부대 하나를 태워 바다로 나갑니다." },
  tower: { name: "대포 공방", desc: "대포를 만들고 대포병을 훈련합니다.", trains: "cannon" },
  barracks: { name: "병영", desc: "보병을 훈련합니다. 레벨이 오르면 한 번에 더 많이, 더 빨리 훈련합니다.", trains: "infantry" },
  range: { name: "궁술장", desc: "궁병을 훈련합니다. 레벨이 오르면 한 번에 더 많이, 더 빨리 훈련합니다.", trains: "archer" },
  academy: { name: "등대", desc: "뱃길을 밝힙니다. 레벨이 오르면 어선과 무역선이 더 빨리 다닙니다." },
};
/** 역참에서 이름과 하는 일이 달라지는 건물 */
const STATION_BUILDINGS: typeof HARBOR_BUILDINGS = {
  keep: { name: "역참 관아", desc: "역참의 중심. 다른 건물은 관아 레벨까지만 올릴 수 있습니다." },
  wall: { name: "성벽", desc: "역참을 두른 성벽. 공격받을 때 성벽과 성문이 더 오래 버팁니다. 목책 → 토성 → 석성으로 바뀌고, 토성부터 치를 세울 수 있습니다." },
  storehouse: { name: "역참 창고", desc: "역참에서 번 물자를 쌓아 두는 양이 늘어납니다. 쌓인 물자는 영주성 창고로 옮겨집니다." },
  mint: { name: "객주", desc: "역마차 손님을 재우고 먹여 시간마다 금을 법니다.", produces: "gold" },
  sawmill: { name: "하역장", desc: "역마차가 실어 온 나무를 시간마다 부립니다.", produces: "wood" },
  barracks: { name: "병영", desc: "보병을 훈련합니다. 레벨이 오르면 한 번에 더 많이, 더 빨리 훈련합니다.", trains: "infantry" },
  range: { name: "궁술장", desc: "궁병을 훈련합니다. 레벨이 오르면 한 번에 더 많이, 더 빨리 훈련합니다.", trains: "archer" },
  stable: { name: "마방", desc: "역마를 길러 기병을 훈련합니다. 레벨이 오르면 한 번에 더 많이, 더 빨리 훈련합니다.", trains: "cavalry" },
};
/** 전국 고정 자리에 있어 점령만 할 수 있는 성: 항구와 KTX역 자리의 역참 */
export type Town = "harbor" | "station";
export const TOWN_LABEL: Readonly<Record<Town, string>> = { harbor: "항구", station: "역참" };
const TOWN_BUILDINGS: Readonly<Record<Town, typeof HARBOR_BUILDINGS>> = { harbor: HARBOR_BUILDINGS, station: STATION_BUILDINGS };
/** 이 성에 있는 건물인가. 항구의 예전 어선 부두(mint)와 무역 부두(forge)의 레벨은 저장된 값에만 남아 있다. */
export const isBuiltIn = (key: string, town: Town | undefined): boolean => !town || key in TOWN_BUILDINGS[town];
/** 이 성에 있는 건물 */
export const buildingsOf = (town: Town | undefined): readonly BuildingDef[] =>
  BUILDINGS.filter((b) => isBuiltIn(b.key, town)).map((b) => buildingDef(b.key, town));
/** 등대 레벨마다 빨라지는 어선·무역선의 속력(%) */
export const HARBOR_BOOST_PCT = 5;
/** 건어장·교역소 레벨마다 늘어나는 어선·무역선의 벌이(%) */
export const VOYAGE_BOOST_PCT = 10;
/** 배가 벌어 오는 양: 어선은 건어장, 무역선은 교역소 레벨만큼 늘어난다 */
export const voyageIncome = (ship: "fishing" | "trade", amount: number, buildings: CityState["buildings"]): number =>
  Math.floor((amount * (100 + buildings[ship === "fishing" ? "sawmill" : "quarry"] * VOYAGE_BOOST_PCT)) / 100);

/** 조선소에서 만드는 배: 어선(자원 채집), 무역선(자원 교환), 군선(부대 하나를 태운다) */
export const SHIP_KINDS = ["fishing", "trade", "war"] as const;
export type ShipKind = (typeof SHIP_KINDS)[number];
export const SHIP_LABEL: Readonly<Record<ShipKind, string>> = { fishing: "어선", trade: "무역선", war: "군선" };
export const isShipKind = (v: unknown): v is ShipKind => (SHIP_KINDS as readonly unknown[]).includes(v);
/** 둘 수 있는 배: 어선은 일꾼 부대 수만큼, 무역선과 군선은 조선소 레벨만큼 */
export const shipLimit = (kind: ShipKind, shipyardLevel: number): number =>
  shipyardLevel < 1 ? 0 : kind === "fishing" ? gatherParties(shipyardLevel) : shipyardLevel;
const SHIP_BASE: Readonly<Record<ShipKind, { cost: Cost; minutes: number }>> = {
  trade: { cost: { wood: 500, iron: 150, gold: 80 }, minutes: 10 },
  fishing: { cost: { wood: 300, iron: 60, gold: 30 }, minutes: 5 },
  war: { cost: { wood: 800, iron: 300, gold: 150 }, minutes: 15 },
};
/** 이미 owned척 있을 때 다음 한 척의 비용과 시간 */
export const shipCost = (kind: ShipKind, owned: number): Cost => scaleCost(SHIP_BASE[kind].cost, owned + 1);
export const shipMs = (kind: ShipKind, owned: number): number => SHIP_BASE[kind].minutes * (owned + 1) * 60_000;

export const BUILDING_BY_KEY: Readonly<Record<BuildingKey, BuildingDef>> = Object.fromEntries(
  BUILDINGS.map((b) => [b.key, b]),
) as Record<BuildingKey, BuildingDef>;
/** 이 성에서의 건물 정보 (항구와 역참은 이름과 설명이 다르다) */
export const buildingDef = (key: BuildingKey, town?: Town): BuildingDef =>
  town ? { ...BUILDING_BY_KEY[key], ...TOWN_BUILDINGS[town][key] } : BUILDING_BY_KEY[key];
export const isBuildingKey = (v: unknown): v is BuildingKey => typeof v === "string" && v in BUILDING_BY_KEY;

const scaleCost = (base: Cost, mult: number): Cost => {
  const out: Cost = {};
  for (const k of RESOURCE_KINDS) {
    const v = base[k];
    if (v) out[k] = Math.round((v * mult) / 10) * 10;
  }
  return out;
};

/** level → level+1 업그레이드 비용 */
export function upgradeCost(key: BuildingKey, level: number): Cost {
  // 본관이 다른 건물의 한도라, 자원을 다른 데 먼저 써도 막히지 않게 첫 승급은 무료다
  if (key === "keep" && level === 1) return {};
  return scaleCost(BUILDING_BY_KEY[key].baseCost, Math.pow(1.55, Math.max(0, level)));
}

/** level → level+1 업그레이드 시간(ms). 상한 2시간. */
export function upgradeMs(key: BuildingKey, level: number): number {
  return Math.min(2 * 3600_000, Math.round(BUILDING_BY_KEY[key].baseSec * Math.pow(1.6, Math.max(0, level)) * 1000));
}

// ── 연구 ────────────────────────────────────────────────────────────────

export type TechKey = "husbandry" | "gathering" | "drill" | "armor" | "marching";
export interface TechDef {
  key: TechKey;
  name: string;
  desc: string;
  /** 레벨당 효과(%) */
  perLevel: number;
  baseCost: Cost;
  baseSec: number;
}
export const MAX_TECH_LEVEL = 5;
export const TECHS: readonly TechDef[] = [
  { key: "husbandry", name: "생산 개량", desc: "건물 자원 생산량", perLevel: 8, baseCost: { wood: 200, stone: 200, gold: 60 }, baseSec: 120 },
  { key: "gathering", name: "채집술", desc: "일꾼 채집 속도", perLevel: 10, baseCost: { wood: 250, iron: 80 }, baseSec: 120 },
  { key: "marching", name: "길잡이", desc: "일꾼 이동 속도", perLevel: 10, baseCost: { wood: 200, stone: 120 }, baseSec: 100 },
  { key: "drill", name: "무예 단련", desc: "병력 공격력", perLevel: 5, baseCost: { iron: 200, gold: 100 }, baseSec: 150 },
  { key: "armor", name: "갑주 제작", desc: "병력 체력", perLevel: 5, baseCost: { iron: 220, stone: 150 }, baseSec: 150 },
];
export const TECH_BY_KEY: Readonly<Record<TechKey, TechDef>> = Object.fromEntries(TECHS.map((t) => [t.key, t])) as Record<
  TechKey,
  TechDef
>;
export const isTechKey = (v: unknown): v is TechKey => typeof v === "string" && v in TECH_BY_KEY;
export function researchCost(key: TechKey, level: number): Cost {
  return scaleCost(TECH_BY_KEY[key].baseCost, Math.pow(1.8, Math.max(0, level)));
}
export function researchMs(key: TechKey, level: number): number {
  return Math.min(3 * 3600_000, Math.round(TECH_BY_KEY[key].baseSec * Math.pow(1.7, Math.max(0, level)) * 1000));
}

// ── 병력 훈련 ───────────────────────────────────────────────────────────

/** 병사 1명 훈련 비용 */
export const TROOP_COST: Readonly<Record<TroopKind, Cost>> = {
  infantry: { wood: 6, iron: 4, gold: 1 },
  archer: { wood: 10, iron: 2, gold: 1 },
  cavalry: { wood: 5, iron: 9, gold: 2 },
  mage: { stone: 6, iron: 4, gold: 4 },
  cannon: { wood: 4, iron: 9, gold: 4 },
};
/** 병사 1명 훈련 시간(ms) — 군사 건물 레벨마다 10% 빨라짐 */
export function troopTrainMs(kind: TroopKind, buildingLevel: number): number {
  const base = kind === "infantry" ? 3000 : kind === "archer" ? 3500 : kind === "cavalry" ? 4500 : kind === "mage" ? 5000 : 5500;
  return Math.round(base * Math.pow(0.9, Math.max(0, buildingLevel - 1)));
}
/** 한 번에 훈련할 수 있는 최대 인원 */
export const trainBatchMax = (buildingLevel: number): number => Math.max(0, buildingLevel) * 30;

/** 영주의 레벨당 지휘 병력 */
export const LORD_TROOPS_PER_LEVEL = 100;

export function commanderTroopCap(keepLevel: number, commanderLevel: number, id: string): number {
  if (id === "lord") return LORD_TROOPS_PER_LEVEL * Math.max(1, Math.min(LORD_MAX_LEVEL, Math.floor(commanderLevel)));
  return 60 + Math.max(0, keepLevel - 1) * 30 + Math.max(0, commanderLevel - 1) * 20;
}

/** 병사 1명이 지휘관 칸에 더하는 체력·공격력 */
const TROOP_HP: Readonly<Record<TroopKind, number>> = { infantry: 0.12, archer: 0.07, cavalry: 0.1, mage: 0.06, cannon: 0.05 };
const TROOP_ATK: Readonly<Record<TroopKind, number>> = { infantry: 0.02, archer: 0.035, cavalry: 0.033, mage: 0.045, cannon: 0.052 };

/** 병종별 훈련 건물 */
export const TROOP_BUILDING: Readonly<Record<TroopKind, "barracks" | "range" | "stable" | "tower">> = { infantry: "barracks", archer: "range", cavalry: "stable", mage: "tower", cannon: "tower" };
/** 훈련 건물 레벨당 그 병종 체력·공격력 +% */
export const TROOP_BUILDING_PCT = 4;
/** 본관 레벨당 (Lv.1 넘는 만큼) 모든 병력 체력 +% */
export const KEEP_HP_PCT = 2;
/** 제철소 레벨당 모든 병력 공격력 +% */
export const FORGE_ATK_PCT = 2;

type BonusBuildings = Partial<Pick<Record<BuildingKey, number>, "keep" | "forge" | "barracks" | "range" | "stable" | "tower">>;

/** 배치 병력의 체력·공격력 (연구·건물 보정 포함) */
export function armyStats(
  id: string,
  troops: Partial<TroopCounts> | null | undefined,
  tech?: { drill?: number; armor?: number },
  buildings?: BonusBuildings,
): { hp: number; atk: number } {
  if (!troops) return { hp: 0, atk: 0 };
  let hp = 0;
  let atk = 0;
  for (const k of TROOP_KINDS) {
    const n = Math.max(0, Math.floor(troops[k] ?? 0));
    const kindMult = 1 + ((buildings?.[TROOP_BUILDING[k]] ?? 0) * TROOP_BUILDING_PCT) / 100;
    hp += n * TROOP_HP[k] * kindMult;
    atk += n * TROOP_ATK[k] * kindMult;
  }
  hp *= 1 + ((tech?.armor ?? 0) * TECH_BY_KEY.armor.perLevel) / 100 + (Math.max(0, (buildings?.keep ?? 1) - 1) * KEEP_HP_PCT) / 100;
  atk *= 1 + ((tech?.drill ?? 0) * TECH_BY_KEY.drill.perLevel) / 100 + ((buildings?.forge ?? 0) * FORGE_ATK_PCT) / 100;
  const scale = id === "lord" ? 2 : 1;
  const floor = id === "lord" && troopTotal(troops) > 0 ? 1 : 0;
  return { hp: Math.max(floor, Math.round(hp * scale)), atk: Math.max(floor, Math.round(atk * scale)) };
}

export type TroopMultipliers = Record<TroopKind, { hp: number; atk: number }>;

/** 병종별 병사 한 명의 체력·공격력 배수 (훈련 건물·본관·제철소·연구). 대규모 전투가 쓴다. */
export function troopMultipliers(tech?: { drill?: number; armor?: number }, buildings?: BonusBuildings): TroopMultipliers {
  const hpAll = 1 + ((tech?.armor ?? 0) * TECH_BY_KEY.armor.perLevel) / 100 + (Math.max(0, (buildings?.keep ?? 1) - 1) * KEEP_HP_PCT) / 100;
  const atkAll = 1 + ((tech?.drill ?? 0) * TECH_BY_KEY.drill.perLevel) / 100 + ((buildings?.forge ?? 0) * FORGE_ATK_PCT) / 100;
  const out = {} as TroopMultipliers;
  for (const k of TROOP_KINDS) {
    const kindMult = 1 + ((buildings?.[TROOP_BUILDING[k]] ?? 0) * TROOP_BUILDING_PCT) / 100;
    out[k] = { hp: Math.round(kindMult * hpAll * 100) / 100, atk: Math.round(kindMult * atkAll * 100) / 100 };
  }
  return out;
}

/** 성벽: 본거지 수비 지휘관 한 칸에 더하는 체력·공격력 */
export function wallDefense(wallLevel: number): { hp: number; atk: number } {
  const lv = Math.max(0, Math.floor(wallLevel));
  return { hp: lv * 3, atk: Math.floor(lv / 2) };
}

/** 성벽 모양 단계 */
export const wallStage = (lv: number): "palisade" | "earth" | "stone" | "grand" =>
  lv <= 3 ? "palisade" : lv <= 6 ? "earth" : lv <= 9 ? "stone" : "grand";

/** 치(雉): 성벽에서 바깥으로 튀어나온 방어 시설. 세울 수 있는 수는 성벽 단계가 정한다. */
export function chiLimit(wallLevel: number): number {
  return { palisade: 0, earth: 1, stone: 2, grand: 2 }[wallStage(wallLevel)];
}
/** 이미 built개 있을 때 다음 치 하나의 비용·시간 */
export const chiCost = (built: number): Cost => scaleCost({ stone: 800, wood: 300 }, built + 1);
export const chiMs = (built: number): number => (built + 1) * 8 * 60_000;

// ── 축성 (본거지 영주성·요새) ─────────────────────────────────────────────

/** 성끼리 떨어져야 하는 거리. 한 성의 주둔 범위(100m)에 다른 성이 들어오지 않는다. */
export const CASTLE_SPACING_M = 100;

/** 요새(일꾼이 영주성 밖에 짓는 성)는 본관 3레벨마다 하나씩 늘어난다. */
const FORTRESS_KEEP_STEP = 3;
export const fortressLimit = (keepLevel: number): number => Math.floor(keepLevel / FORTRESS_KEEP_STEP);
/** 요새가 이미 owned곳 있을 때 다음 하나의 비용·공사 시간. 점령해서 얻은 요새도 센다. */
export const fortressCost = (owned: number): Cost => scaleCost({ stone: 1500, wood: 1000, iron: 300, gold: 400 }, 2 ** owned);
export const fortressMs = (owned: number): number => 2 ** owned * 15 * 60_000;

/** 요새를 더 지을 수 없는 까닭. 지을 수 있으면 null. */
export function fortressLimitProblem(owned: number, keepLevel: number): string | null {
  if (owned < fortressLimit(keepLevel)) return null;
  const need = (owned + 1) * FORTRESS_KEEP_STEP;
  return need > MAX_BUILDING_LEVEL ? `요새는 ${fortressLimit(MAX_BUILDING_LEVEL)}곳까지` : `본관 Lv.${need} 필요`;
}

/** 이 자리에 성을 세울 수 없는 까닭. 세울 수 있으면 null. home은 요새를 지을 때만 준다. (서버·지도 공용) */
export function castleSiteProblem(
  site: { lat: number; lon: number },
  castles: ReadonlyArray<{ lat: number; lon: number }>,
  home?: { lat: number; lon: number },
): string | null {
  if (home && distanceM(home, site) > GATHER_MAX_DISTANCE_M) return `영주성에서 ${GATHER_MAX_DISTANCE_M / 1000}km 안에만 지을 수 있습니다.`;
  if (castles.some((c) => distanceM(c, site) < CASTLE_SPACING_M)) return `다른 성에서 ${CASTLE_SPACING_M}m 넘게 떨어져야 합니다.`;
  return null;
}

/** 본거지 성의 피해: 가장 높은 공성 게이지(0~100)와 내구도 */
export interface CastleDamage {
  gauge: number;
  hp: number;
  maxHp: number;
}
/** 성벽 피해 0~100%. 공성 게이지와 깎인 내구도 중 큰 쪽이다. */
export const wallDamagePct = ({ gauge, hp, maxHp }: CastleDamage): number =>
  Math.max(0, Math.min(100, Math.ceil(Math.max(gauge, (1 - hp / Math.max(1, maxHp)) * 100))));
/** 성벽 수리 비용: 피해 비율만큼, 성벽 레벨마다 ×1.3 */
export const repairCost = (wallLevel: number, damagePct: number): Cost =>
  scaleCost({ stone: 400, wood: 240 }, (Math.max(10, damagePct) / 100) * Math.pow(1.3, Math.max(0, wallLevel - 1)));

/**
 * 전투 뒤 병력 손실: 쓰러진 칸은 50%, 살아남은 칸은 입은 피해 비율의 30%.
 * 종류별로 같은 비율로 줄인다.
 */
export function troopsAfterBattle(troops: TroopCounts, hpRatioLost: number, died: boolean): TroopCounts {
  const lossRatio = died ? 0.5 : Math.max(0, Math.min(1, hpRatioLost)) * 0.3;
  const out = emptyTroops();
  for (const k of TROOP_KINDS) {
    out[k] = Math.max(0, Math.floor(troops[k] - Math.ceil(troops[k] * lossRatio)));
  }
  return out;
}

/** 전투 뒤 잃은 병력 (종류별) */
export function troopLosses(troops: TroopCounts, hpRatioLost: number, died: boolean): TroopCounts {
  const after = troopsAfterBattle(troops, hpRatioLost, died);
  const out = emptyTroops();
  for (const k of TROOP_KINDS) out[k] = Math.max(0, troops[k] - after[k]);
  return out;
}

// ── 상태 ───────────────────────────────────────────────────────────────

export interface BuildJob {
  key: BuildingKey;
  toLevel: number;
  /** 성벽에 치를 세우는 공사면 완공 뒤 치의 수 (성벽 레벨은 그대로) */
  chi?: number;
  startedAt: number;
  endsAt: number;
}
/** 공사 이름: "성벽 Lv.5" 또는 "치 2번째" */
export const buildJobLabel = (job: BuildJob, town?: Town): string =>
  job.chi ? `치 ${job.chi}번째` : `${buildingDef(job.key, town).name} Lv.${job.toLevel}`;
export interface ResearchJob {
  key: TechKey;
  toLevel: number;
  startedAt: number;
  endsAt: number;
}
export interface ShipJob {
  kind: ShipKind;
  startedAt: number;
  endsAt: number;
}
export interface TrainJob {
  kind: TroopKind;
  count: number;
  startedAt: number;
  endsAt: number;
}
export interface GatherMovement {
  /** move: 목적지에서 다음 명령을 기다린다. build: 그 자리에 요새를 짓고 돌아온다. 채집은 이 값이 없다. */
  order?: "move" | "build";
  kind: ResourceKind;
  lat: number;
  lon: number;
  /** 이번 명령이 출발한 위치 */
  fromLat: number;
  fromLon: number;
  startedAt: number;
  arriveAt: number;
  doneAt: number;
  returnAt: number;
  /** 도로 경로 [lat, lon][] (출발점 → 목적지) */
  path?: Array<[number, number]>;
  /** 영주성에서 현재 이동 명령의 출발점까지 밟은 길. */
  homeTrail?: Array<[number, number]>;
}

export interface GatherJob extends GatherMovement {
  slot?: number;
  /** 이번 채집 전에 이미 싣고 있던 자원. */
  packed?: Cost;
  id: string;
  nodeId: string;
  /** 실어 오는 양 (회수하면 채집한 만큼으로 줄어든다) */
  amount: number;
  recalled?: boolean;
  /** order가 build일 때 짓고 있는 요새 */
  castleKey?: string;
}

/**
 * 바다에 나간 어선·무역선. 움직임은 일꾼 채집과 같고, kind·amount는 싣고 돌아오는 자원이다.
 * 무역선은 to 항구에 sold를 주고 kind를 싣고 온다.
 */
export interface Voyage extends GatherMovement {
  id: string;
  ship: "fishing" | "trade";
  amount: number;
  to?: string;
  sold?: { kind: keyof Stock; amount: number };
  /** 등대가 없을 때 가는 시간과 오는 시간. 다시 나갈 때도 그대로 쓴다. */
  outMs: number;
  backMs: number;
  /** 돌아오면 쉰다. 없으면 같은 일을 되풀이한다. */
  once?: true;
  /** 짐을 내렸지만 실을 자원이나 창고 자리가 없어 항구에서 기다린다. 이때 다시 살핀다. */
  waitUntil?: number;
}
export const VOYAGE_PHASE_LABEL: Readonly<Record<Voyage["ship"], Record<GatherPhaseKind, string>>> = {
  fishing: { going: "어장으로 가는 중", gathering: "조업 중", building: "", waiting: "", returning: "돌아오는 중" },
  trade: { going: "거래하러 가는 중", gathering: "거래 중", building: "", waiting: "", returning: "돌아오는 중" },
};
/** 무역선 한 척이 한 번에 싣는 양 */
export const tradeLoad = (shipyardLevel: number): number => gatherLoad(shipyardLevel) * 2;
/** 자원 하나의 값 (금) */
const TRADE_PRICE: Readonly<Record<ResourceKind, number>> = { gold: 1, wood: 0.3, stone: 0.35, iron: 0.6, food: 0.3 };
/** 자원 amount를 뱃길 distance(m) 떨어진 항구에 주고 받는 want의 양. 150km까지 멀수록 비싸게 판다. */
export const tradeFor = (kind: ResourceKind, amount: number, want: ResourceKind, distance: number): number =>
  Math.floor(amount * (TRADE_PRICE[kind] / TRADE_PRICE[want]) * (0.7 + 0.8 * Math.min(1, distance / 150_000)));
/** 무역선이 항구에서 물건을 내리고 싣는 시간 */
export const TRADE_STAY_MS = 60_000;
/** 항구에서 기다리는 무역선을 다시 살피는 간격 */
const TRADE_RETRY_MS = 60_000;

/** at에 떠나는 항해. 싣고 올 양과 빠르기는 떠날 때의 건물 레벨로 정한다. */
export function departVoyage(
  s: CityState, order: Omit<Voyage, "amount" | "startedAt" | "arriveAt" | "doneAt" | "returnAt">, at: number,
): Voyage {
  const { sold } = order, load = gatherLoad(s.buildings.camp);
  const amount = sold ? tradeFor(sold.kind, sold.amount, order.kind, pathLengthM(order.path ?? [])) : load;
  const speed = 1 + (s.buildings.academy * HARBOR_BOOST_PCT) / 100;
  const arriveAt = at + Math.round(order.outMs / speed);
  const doneAt = arriveAt + (sold ? TRADE_STAY_MS : Math.round((load / gatherRatePerSec(s)) * 1000));
  return { ...order, amount: voyageIncome(order.ship, amount, s.buildings), startedAt: at, arriveAt, doneAt, returnAt: doneAt + Math.round(order.backMs / speed), waitUntil: undefined };
}

/** 무역선이 실을 자원을 꺼내고 벌이를 옮겨 둘 영주성 창고 */
export interface HomeStore {
  res: Stock;
  gold: number;
  cap: number;
}

/** 창고가 가득 차 버린 짐 안내 (없으면 빈 글) */
const fullNote = (lost: string[]): string => lost.length ? ` 창고가 가득 차 ${lost.join(", ")}만큼 버렸습니다.` : "";

/** 돌아온 배의 짐을 내리고 다시 내보낸다. 오래 비웠으면 그동안의 항해를 모두 센다. 번 금을 돌려준다. */
function settleVoyages(s: CityState, home: HomeStore, now: number, events: string[]): number {
  const cap = storageCap(s.buildings.storehouse);
  const landed = new Map<string, { ship: Voyage["ship"]; kind: ResourceKind; amount: number; lost: number }>();
  const due = (s.voyages ?? []).filter((v) => v.returnAt <= now);
  const kept = (s.voyages ?? []).filter((v) => v.returnAt > now);
  let gold = 0;
  while (due.length) {
    // 배들이 같은 창고를 쓰므로 먼저 돌아온 배부터 본다
    const v = due.splice(due.reduce((first, other, i) => (other.returnAt < due[first]!.returnAt ? i : first), 0), 1)[0]!;
    if (!v.waitUntil) {
      const lost = Math.max(0, Math.floor(Math.min(v.amount, (v.kind === "gold" ? gold : s.res[v.kind]) + v.amount - cap)));
      if (v.kind === "gold") gold += v.amount;
      else s.res[v.kind] = Math.min(Math.max(cap, s.res[v.kind]), s.res[v.kind] + v.amount);
      const key = `${v.ship}:${v.kind}`;
      landed.set(key, { ship: v.ship, kind: v.kind, amount: (landed.get(key)?.amount ?? 0) + v.amount, lost: (landed.get(key)?.lost ?? 0) + lost });
    }
    if (v.once) continue;
    if (v.sold) {
      const got = v.kind === "gold" ? gold : s.res[v.kind], had = v.kind === "gold" ? home.gold : home.res[v.kind];
      if (home.res[v.sold.kind] < v.sold.amount || got >= cap || had + got >= home.cap) {
        kept.push({ ...v, waitUntil: now + TRADE_RETRY_MS });
        continue;
      }
      home.res[v.sold.kind] -= v.sold.amount;
    }
    const next = departVoyage(s, v, v.waitUntil ? now : v.returnAt);
    (next.returnAt <= now ? due : kept).push(next);
  }
  s.voyages = kept;
  for (const { ship, kind, amount, lost } of landed.values()) {
    events.push(`${SHIP_LABEL[ship]}이 ${RESOURCE_LABEL[kind]} ${amount.toLocaleString("ko-KR")}${kind === "stone" || kind === "wood" ? "를" : "을"} 싣고 돌아왔습니다.${fullNote(lost ? [`${RESOURCE_LABEL[kind]} ${lost.toLocaleString("ko-KR")}`] : [])}`);
  }
  return gold;
}

export interface VisibleWorker extends GatherMovement {
  id: string;
  ownerId: string;
  ownerNickname: string;
}

export const CITY_SIEGE_DURATION_MS = 20 * 60_000;

/** 병종별 [출전한 병력, 쓰러진 병력] */
export type SiegeTroops = Partial<Record<TroopKind, [number, number]>>;

/** 성주에게 보여 줄 전투 결과 보고 */
export interface CitySiegeReport {
  seconds: number;
  attacker: SiegeTroops;
  defender: SiegeTroops;
  /** 성주가 완전히 잃은 병력 */
  lost: number;
  wallBroken: boolean;
  /** 전투 뒤 이 공격자 쪽의 공성 게이지 */
  gauge: number;
}

export interface CitySiege {
  castleKey: string;
  at: number;
  by: string;
  defended: boolean | null;
  conquered: boolean;
  /** 이 공격 뒤에 성벽을 수리했다 */
  repaired?: boolean;
  /** 보고 기능이 생기기 전의 기록에는 없다 */
  report?: CitySiegeReport;
}

export interface CityState {
  lastCompletion?: { at: number; messages: string[] };
  gatheredBefore?: boolean;
  v: 2;
  res: Stock;
  buildings: Record<BuildingKey, number>;
  /** 성벽에 세운 치의 수 */
  chi: number;
  tech: Record<TechKey, number>;
  build: BuildJob | null;
  research: ResearchJob | null;
  training: Partial<Record<TroopKind, TrainJob>>;
  reserve: TroopCounts;
  /** 지휘관별 배치 병력 ("lord" 또는 부대 id) */
  assigned: Record<string, TroopCounts>;
  gathers: GatherJob[];
  /** 자원지별 내가 채집한 양 (자원지 id → 양). 시대가 바뀌면 지운다. */
  nodeUsed: Record<string, number>;
  /** 마지막 생산 정산 시각 */
  settledAt: number;
  /** 아직 지급하지 않은 금 소수점 */
  goldAcc: number;
  siege?: CitySiege;
  /** 점령한 항구·역참의 내정 */
  town?: Town;
  /** 항구에서 만든 배와 만들고 있는 배 */
  ships?: Record<ShipKind, number>;
  shipJob?: ShipJob | null;
  voyages?: Voyage[];
}

export function newCityState(now: number): CityState {
  const buildings = Object.fromEntries(BUILDINGS.map((b) => [b.key, 0])) as Record<BuildingKey, number>;
  // 시작 건물: 본관·창고·일꾼 막사·생산 3종 1레벨
  buildings.keep = 1;
  buildings.storehouse = 1;
  buildings.camp = 1;
  buildings.sawmill = 1;
  buildings.quarry = 1;
  buildings.forge = 1;
  buildings.wall = 1;
  return {
    v: 2,
    res: { stone: 500, wood: 500, iron: 200, food: 500 },
    buildings,
    chi: 0,
    tech: { husbandry: 0, gathering: 0, drill: 0, armor: 0, marching: 0 },
    build: null,
    research: null,
    training: {},
    reserve: emptyTroops(),
    assigned: { lord: { ...emptyTroops(), infantry: LORD_TROOPS_PER_LEVEL } },
    gathers: [],
    nodeUsed: {},
    settledAt: now,
    goldAcc: 0,
  };
}

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const readTroops = (v: unknown): TroopCounts => {
  const out = emptyTroops();
  if (isObj(v)) for (const k of TROOP_KINDS) out[k] = Math.max(0, Math.floor(num(v[k])));
  return out;
};

/** DB JSON → 상태 (모르는 값은 기본값) */
export function parseCityState(raw: unknown, now: number): CityState {
  const base = newCityState(now);
  if (!isObj(raw)) return base;
  const res = isObj(raw.res) ? raw.res : {};
  const b = isObj(raw.buildings) ? raw.buildings : {};
  const t = isObj(raw.tech) ? raw.tech : {};
  const buildings = { ...base.buildings };
  for (const def of BUILDINGS) {
    if (def.key in b) buildings[def.key] = Math.max(0, Math.min(MAX_BUILDING_LEVEL, Math.floor(num(b[def.key]))));
  }
  const tech = { ...base.tech };
  for (const def of TECHS) tech[def.key] = Math.max(0, Math.min(MAX_TECH_LEVEL, Math.floor(num(t[def.key]))));
  const job = <T,>(v: unknown, check: (o: Record<string, unknown>) => boolean): T | null =>
    isObj(v) && check(v) ? (v as unknown as T) : null;
  const training: CityState["training"] = {};
  if (isObj(raw.training)) {
    for (const k of TROOP_KINDS) {
      const j = job<TrainJob>(raw.training[k], (o) => typeof o.endsAt === "number" && typeof o.count === "number");
      if (j) training[k] = j;
    }
  }
  const assigned: Record<string, TroopCounts> = {};
  if (isObj(raw.assigned)) for (const [id, v] of Object.entries(raw.assigned)) assigned[id] = readTroops(v);
  const nodeUsed: Record<string, number> = {};
  if (isObj(raw.nodeUsed)) for (const [id, v] of Object.entries(raw.nodeUsed)) nodeUsed[id] = Math.max(0, num(v));
  const siege = job<CitySiege>(raw.siege, (o) =>
    typeof o.castleKey === "string" && num(o.at) > 0 && typeof o.by === "string" &&
    (typeof o.defended === "boolean" || o.defended === null) && typeof o.conquered === "boolean",
  );
  const gathers = Array.isArray(raw.gathers) ? raw.gathers.filter((g) => isObj(g) && typeof g.returnAt === "number") as unknown as GatherJob[] : [];
  const occupied = new Set(gathers.map(g => g.slot));
  let nextSlot = 0;
  for (const g of gathers) {
    if (g.slot !== undefined) continue;
    while (occupied.has(nextSlot)) nextSlot++;
    g.slot = nextSlot++;
  }
  return {
    v: 2,
    res: Object.fromEntries(STORED_KINDS.map((k) => [k, Math.max(0, num(res[k], base.res[k]))])) as Stock,
    buildings,
    chi: Math.max(0, Math.min(chiLimit(buildings.wall), Math.floor(num(raw.chi)))),
    tech,
    build: job<BuildJob>(raw.build, (o) => isBuildingKey(o.key) && typeof o.endsAt === "number"),
    research: job<ResearchJob>(raw.research, (o) => isTechKey(o.key) && typeof o.endsAt === "number"),
    training,
    reserve: readTroops(raw.reserve),
    assigned,
    gathers,
    nodeUsed,
    settledAt: num(raw.settledAt, now),
    goldAcc: Math.max(0, num(raw.goldAcc)),
    ...(isObj(raw.lastCompletion) && typeof raw.lastCompletion.at === "number" && Array.isArray(raw.lastCompletion.messages)
      ? { lastCompletion: { at: raw.lastCompletion.at, messages: raw.lastCompletion.messages.filter((m): m is string => typeof m === "string").slice(-6) } } : {}),
    gatheredBefore: raw.gatheredBefore === true || gathers.some(g => !g.order) || Object.keys(nodeUsed).length > 0,
    ...(siege ? { siege } : {}),
  };
}

/**
 * 항구·역참 내정 (성 정보 줄에 저장). 건물·공사·훈련·쌓인 물자만 곳마다 따로 있고,
 * 자원 창고·예비 병력·연구는 주인의 영주성 것을 함께 쓴다.
 */
export function parseTownCity(raw: string | null | undefined, now: number, town: Town): CityState {
  let saved: unknown = null;
  try {
    saved = JSON.parse(raw ?? "");
  } catch {
    // 아직 점령한 적 없는 곳
  }
  const buildings = { ...newCityState(now).buildings, camp: 0 };
  const state = parseCityState({
    assigned: {}, buildings, ...(isObj(saved) ? saved : {}),
    // 빠진 자원을 새 성의 시작 자원으로 채우지 않게 0에서 시작한다
    res: { ...emptyStock(), ...(isObj(saved) && isObj(saved.res) ? saved.res : {}) },
  }, now);
  const settled: CityState = {
    ...state,
    town,
    // 없어진 건물의 공사가 다른 공사를 막지 않게 한다
    build: state.build && !isBuiltIn(state.build.key, town) ? null : state.build,
  };
  if (town === "station") return settled;
  const { ships, shipJob, voyages } = (isObj(saved) ? saved : {}) as Pick<CityState, "ships" | "shipJob" | "voyages">;
  return {
    ...settled,
    ships: { fishing: num(ships?.fishing), trade: num(ships?.trade), war: num(ships?.war) },
    shipJob: shipJob ?? null,
    // 되풀이가 생기기 전에 떠난 배에는 outMs·backMs가 없다
    voyages: Array.isArray(voyages) ? voyages.map((v) => ({ ...v, outMs: v.outMs ?? v.arriveAt - v.startedAt, backMs: v.backMs ?? v.returnAt - v.doneAt })) : [],
  };
}

export function serializeTownCity({ buildings, chi, build, training, settledAt, goldAcc, ships, shipJob, voyages }: CityState, res: CityState["res"]): string {
  const round = (n: number): number => Math.round(n * 1000) / 1000;
  const rounded = Object.fromEntries(STORED_KINDS.map((k) => [k, round(res[k])]));
  return JSON.stringify({ res: rounded, buildings, chi, build, training, settledAt, goldAcc: round(goldAcc), ships, shipJob, voyages });
}

/** 점령당한 항구·역참: 건물과 어선·무역선은 남고, 옛 주인의 공사·훈련·쌓인 물자·항해는 사라진다. 군선은 옛 주인의 부대가 타고 있을 수 있어 넘기지 않는다. */
export function capturedTownCity(raw: string | null | undefined, now: number, town: Town): string {
  const state = parseTownCity(raw, now, town);
  const ships = state.ships && { ...state.ships, war: 0 };
  return serializeTownCity({ ...state, ships, build: null, shipJob: null, voyages: [], training: {}, settledAt: now, goldAcc: 0 }, emptyStock());
}

/** 해상전에서 잃거나 빼앗은 군선을 항구의 군선 수에 반영한다. 다 지었지만 아직 정산하지 않은 배도 센다. */
export function adjustHarborWarships(raw: string | null | undefined, delta: number, now: number): string {
  const state = parseTownCity(raw, now, "harbor");
  const ships = { fishing: 0, trade: 0, war: 0, ...state.ships };
  let shipJob = state.shipJob;
  if (shipJob && shipJob.endsAt <= now) {
    ships[shipJob.kind] += 1;
    shipJob = null;
  }
  ships.war = Math.max(0, ships.war + delta);
  return serializeTownCity({ ...state, ships, shipJob }, state.res);
}

/** 창고 상한 (자원마다 각각). 금 적립 SQL(grantInfluence)도 이 값을 쓴다. */
export const STORAGE_BASE = 2000;
export const STORAGE_PER_LEVEL = 3000;
/** 나라를 세우는 조건: 본관 레벨과 드는 금. 부결되면 금을 돌려준다. */
export const FOUNDING_KEEP_LEVEL = 3;
export const FOUNDING_GOLD = 1000;

export const storageCap = (storehouseLevel: number): number => STORAGE_BASE + Math.max(0, storehouseLevel) * STORAGE_PER_LEVEL;

/** 시간당 생산량 */
export function productionPerHour(state: Pick<CityState, "buildings" | "tech" | "town">): Record<ResourceKind, number> {
  const mult = 1 + (state.tech.husbandry * TECH_BY_KEY.husbandry.perLevel) / 100;
  // 항구의 자원은 배가 벌어 온다. 역참에 없는 건물은 만들지 않는다
  const per = (key: BuildingKey, base: number): number =>
    buildingDef(key, state.town).produces && isBuiltIn(key, state.town) ? Math.round(state.buildings[key] * base * mult) : 0;
  return {
    wood: per("sawmill", 120),
    stone: per("quarry", 100),
    iron: per("forge", 60),
    gold: per("mint", 40),
    // 식량은 사냥·조업·수확으로만 얻는다
    food: 0,
  };
}

/** 일꾼을 보낼 수 있는 최대 거리 (영주성 기준 직선). 채집·이동·요새 짓기가 같이 쓴다. */
export const GATHER_MAX_DISTANCE_M = 4000;
/** 일꾼 부대 수 / 1회 운반량 / 채집 속도(초당) / 이동 속도(m/s) */
export const gatherParties = (campLevel: number): number => Math.min(MAX_WORKER_PARTIES, 1 + Math.floor(Math.max(0, campLevel) / 3));
export const gatherLoad = (campLevel: number): number => 300 + Math.max(0, campLevel) * 250;
export function gatherRatePerSec(state: Pick<CityState, "tech">): number {
  return 1.5 * (1 + (state.tech.gathering * TECH_BY_KEY.gathering.perLevel) / 100);
}
export function workerSpeedMps(state: Pick<CityState, "tech">): number {
  return WORKER_BASE_SPEED_MPS * (1 + (state.tech.marching * TECH_BY_KEY.marching.perLevel) / 100);
}

/**
 * 시간 경과 정산: 생산, 완료된 건설·연구·훈련, 귀환한 채집.
 * 금은 MissionUser.score라 따로 돌려준다 (goldGain).
 * 항구의 배는 home이 있을 때만 정산하고, 무역선이 실은 자원은 home.res에서 바로 뺀다.
 * gold는 지금 가진 금이다. 창고가 가득 차 넣지 못한 금을 알리는 데만 쓴다.
 */
export function settleCity(state: CityState, now: number, home?: HomeStore, gold = home?.gold ?? 0): { state: CityState; goldGain: number; events: string[] } {
  const s: CityState = structuredClone(state);
  const events: string[] = [];
  let goldGain = 0;
  // 생산은 정산 구간을 건설 완료 시점에서 끊지 않는다 (단순화: 완료 전 레벨로 구간 전체 계산)
  const elapsedH = Math.max(0, now - s.settledAt) / 3600_000;
  if (elapsedH > 0) {
    const rate = productionPerHour(s);
    const cap = storageCap(s.buildings.storehouse);
    for (const k of STORED_KINDS) {
      if (s.res[k] < cap) s.res[k] = Math.min(cap, s.res[k] + rate[k] * elapsedH);
    }
    // 금은 정수로만 지급하므로 소수점은 goldAcc에 모아 둔다
    s.goldAcc += rate.gold * elapsedH;
    const whole = Math.floor(s.goldAcc);
    goldGain += whole;
    s.goldAcc -= whole;
  }
  s.settledAt = Math.max(s.settledAt, now);

  if (s.build && s.build.endsAt <= now) {
    if (s.build.chi) s.chi = Math.min(chiLimit(s.buildings.wall), s.build.chi);
    else s.buildings[s.build.key] = s.build.toLevel;
    events.push(`${buildJobLabel(s.build, s.town)} 완공`);
    s.build = null;
  }
  if (s.shipJob && s.ships && s.shipJob.endsAt <= now) {
    s.ships[s.shipJob.kind] += 1;
    events.push(`${SHIP_LABEL[s.shipJob.kind]} 완성`);
    s.shipJob = null;
  }
  if (s.research && s.research.endsAt <= now) {
    s.tech[s.research.key] = s.research.toLevel;
    events.push(`${TECH_BY_KEY[s.research.key].name} Lv.${s.research.toLevel} 연구 완료`);
    s.research = null;
  }
  for (const k of TROOP_KINDS) {
    const job = s.training[k];
    if (job && job.endsAt <= now) {
      s.reserve[k] += job.count;
      events.push(`${TROOP_LABEL[k]} ${job.count}명 훈련 완료`);
      delete s.training[k];
    }
  }
  const cap = storageCap(s.buildings.storehouse);
  const keep: GatherJob[] = [];
  for (const g of s.gathers) {
    // 일꾼이 돌아오기 전에 완공을 알린다. 마지막 정산 뒤에 끝난 공사만 한 번 알린다.
    if (g.order === "build" && g.doneAt > state.settledAt && g.doneAt <= now) events.push("요새 완공");
    if (g.returnAt <= now) {
      const cargo = workerInventory(g, now);
      const labels: string[] = [];
      const lost: string[] = [];
      for (const kind of RESOURCE_KINDS) {
        const amount = cargo[kind] ?? 0;
        if (!amount) continue;
        const over = Math.floor(Math.min(amount, (kind === "gold" ? gold + goldGain : s.res[kind]) + amount - cap));
        if (over > 0) lost.push(`${RESOURCE_LABEL[kind]} ${over.toLocaleString("ko-KR")}`);
        if (kind === "gold") goldGain += amount;
        else s.res[kind] = Math.min(Math.max(cap, s.res[kind]), s.res[kind] + amount);
        labels.push(`${RESOURCE_LABEL[kind]} ${amount.toLocaleString("ko-KR")}`);
      }
      events.push(labels.length ? `일꾼이 ${labels.join(", ")} 운반을 마치고 귀환했습니다.${fullNote(lost)}` : "일꾼이 영주성에 귀환했습니다.");
    } else {
      keep.push(g);
    }
  }
  if (home) goldGain += settleVoyages(s, home, now, events);
  if (events.length) s.lastCompletion = { at: now, messages: events.slice(-6) };
  s.gathers = keep;
  return { state: s, goldGain, events };
}

/** 비용을 낼 수 있는지 (금 제외 자원만 검사, 금은 별도) */
export function canPayNonGold(state: CityState, cost: Cost): boolean {
  return STORED_KINDS.every((k) => (cost[k] ?? 0) <= state.res[k] + 1e-6);
}
export function payNonGold(state: CityState, cost: Cost): void {
  for (const k of STORED_KINDS) state.res[k] -= cost[k] ?? 0;
}
export function multiplyCost(cost: Cost, n: number): Cost {
  const out: Cost = {};
  for (const k of RESOURCE_KINDS) if (cost[k]) out[k] = Math.ceil((cost[k] as number) * n);
  return out;
}

// ── 자원지 (결정적 생성) ─────────────────────────────────────────────────

/** 격자 칸 크기 (약 1.1km) */
export const NODE_CELL_LAT = 0.01;
export const NODE_CELL_LON = 0.0125;
/** 자원지 재생성 주기 */
export const NODE_EPOCH_MS = 6 * 3600_000;

export interface BankMineView {
  name: string;
  remaining: number;
  available: number;
  respawnAt: number | null;
}

export interface ResourceNode {
  mine?: BankMineView;
  id: string;
  kind: ResourceKind;
  level: 1 | 2 | 3;
  lat: number;
  lon: number;
  /** 총 매장량 */
  amount: number;
  /** 사라지는 시각 (다음 시대 시작) */
  expiresAt: number;
}

export const nodeEpoch = (now: number): number => Math.floor(now / NODE_EPOCH_MS);

export const distanceM = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number =>
  Math.hypot((b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180), (b.lat - a.lat) * 110540);

/** 경로 총 길이(m) */
export function pathLengthM(path: ReadonlyArray<readonly [number, number]>): number {
  let sum = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1] as readonly [number, number];
    const b = path[i] as readonly [number, number];
    sum += distanceM({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
  }
  return sum;
}

/** 경로 앞에서 d(m) 지점까지 자른 경로 (끝점 = 그 지점) */
export function truncatePath(path: ReadonlyArray<readonly [number, number]>, d: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (path.length === 0) return out;
  const first = path[0] as readonly [number, number];
  out.push([first[0], first[1]]);
  let left = Math.max(0, d);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1] as readonly [number, number];
    const b = path[i] as readonly [number, number];
    const seg = distanceM({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
    if (seg >= left) {
      const t = seg > 0 ? left / seg : 0;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      return out;
    }
    left -= seg;
    out.push([b[0], b[1]]);
  }
  return out;
}

const workerSamplers = new WeakMap<object, ReturnType<typeof createRouteSampler>>();

export type GatherPhaseKind = "going" | "gathering" | "building" | "waiting" | "returning";
export const WORKER_PHASE_LABEL: Record<GatherPhaseKind, string> = {
  going: "이동 중", gathering: "채집 중", building: "요새 짓는 중", waiting: "현장 대기", returning: "귀환 중",
};
/** 요새를 지으러 갔거나 짓는 중인 일꾼. 완공할 때까지 다른 명령을 받지 않는다. */
export const isBuildingFortress = (g: Pick<GatherMovement, "order" | "doneAt">, now: number): boolean => g.order === "build" && now < g.doneAt;

export function workerCargo(g: Pick<GatherJob, "order" | "doneAt" | "recalled" | "amount" | "arriveAt">, now: number): number {
  if (g.order === "move" || now >= g.doneAt || g.recalled) return g.amount;
  const share = Math.max(0, now - g.arriveAt) / Math.max(1, g.doneAt - g.arriveAt);
  return Math.min(g.amount, Math.floor(g.amount * share));
}

export function workerInventory(g: GatherJob, now: number): Cost {
  const cargo = { ...g.packed };
  cargo[g.kind] = (cargo[g.kind] ?? 0) + workerCargo(g, now);
  return cargo;
}

export interface GatherWorker {
  slot: number;
  gatherId: string | null;
}

export function availableGatherWorkers(state: CityState, now: number): GatherWorker[] {
  const workers: GatherWorker[] = [];
  const limit = gatherParties(state.buildings.camp);
  const active = state.gathers.filter(g => g.returnAt > now);
  for (let slot = 0; slot < limit; slot++) {
    const job = active.find(g => g.slot === slot);
    if (!job) {
      if (active.length < limit) workers.push({ slot, gatherId: null });
      continue;
    }
    if (job.order === "move" && !job.recalled && now >= job.arriveAt && now < job.doneAt &&
        Object.values(workerInventory(job, now)).reduce((sum, amount) => sum + amount, 0) < gatherLoad(state.buildings.camp)) {
      workers.push({ slot, gatherId: job.id });
    }
  }
  return workers;
}

export function workerPath(g: GatherMovement, fromHome: boolean): Array<[number, number]> {
  const leg: Array<[number, number]> = g.path?.length ? g.path : [[g.fromLat, g.fromLon], [g.lat, g.lon]];
  return fromHome && g.homeTrail?.length ? [...g.homeTrail, ...leg] : leg;
}

/** 일꾼 부대의 현재 위치·단계 (화면 표시용). 도로 경로가 있으면 경로를 따라 움직인다. */
export function gatherPhase(g: GatherMovement, now: number): { phase: GatherPhaseKind; lat: number; lon: number; dir: 1 | -1 } {
  const returningFromField = now >= g.doneAt && !!g.homeTrail?.length;
  const key = returningFromField ? g.homeTrail! : (g.path ?? g);
  let sample = workerSamplers.get(key);
  if (!sample) {
    const points = workerPath(g, returningFromField).map(([lat, lon]) => ({ lat, lon }));
    sample = createRouteSampler(points, distanceM);
    workerSamplers.set(key, sample);
  }
  if (now < g.arriveAt) {
    const t = (now - g.startedAt) / Math.max(1, g.arriveAt - g.startedAt);
    return { phase: "going", ...sample(t) };
  }
  if (now < g.doneAt) {
    const face = sample(1);
    return { phase: g.order === "move" ? "waiting" : g.order === "build" ? "building" : "gathering", lat: g.lat, lon: g.lon, dir: face.dir };
  }
  const t = (now - g.doneAt) / Math.max(1, g.returnAt - g.doneAt);
  const pos = sample(1 - t);
  return { ...pos, phase: "returning", dir: pos.dir === 1 ? -1 : 1 };
}
