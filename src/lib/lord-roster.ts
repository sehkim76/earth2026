// Costume motifs: Goguryeo Muyongchong hunting mural, Baekje queen's diadem from
// King Muryeong's tomb, and Silla's Cheonmachong crown and wing-shaped ornaments.
export const LORDS = [
  {
    id: "goguryeo-falcon",
    kingdom: "고구려",
    name: "매깃 궁주",
    crest: "feathers",
    gear: "bow",
    coat: 0x216d70,
    trim: 0xd95638,
    hair: "braid",
    armor: false,
  },
  {
    id: "goguryeo-iron",
    kingdom: "고구려",
    name: "철갑 성주",
    crest: "helmet",
    gear: "shield",
    coat: 0x33455e,
    trim: 0xa6383c,
    hair: "beard",
    armor: true,
  },
  {
    id: "goguryeo-sun",
    kingdom: "고구려",
    name: "해오름 기수",
    crest: "sun",
    gear: "standard",
    coat: 0xb53c31,
    trim: 0xf1ac49,
    hair: "crop",
    armor: true,
  },
  {
    id: "goguryeo-pass",
    kingdom: "고구려",
    name: "고갯길 척후",
    crest: "plume",
    gear: "spear",
    coat: 0x566837,
    trim: 0xe4ca91,
    hair: "tail",
    armor: false,
  },
  {
    id: "baekje-lotus",
    kingdom: "백제",
    name: "연화 궁주",
    crest: "lotus",
    gear: "lotus",
    coat: 0xab4664,
    trim: 0xf5ceb4,
    hair: "bun",
    armor: false,
  },
  {
    id: "baekje-flame",
    kingdom: "백제",
    name: "금화 검주",
    crest: "flames",
    gear: "sword",
    coat: 0x4e407e,
    trim: 0xe5a449,
    hair: "crop",
    armor: true,
  },
  {
    id: "baekje-river",
    kingdom: "백제",
    name: "백강 사절",
    crest: "vine",
    gear: "scroll",
    coat: 0x348d86,
    trim: 0xf0dfbd,
    hair: "bun",
    armor: false,
  },
  {
    id: "silla-branch",
    kingdom: "신라",
    name: "금관 영주",
    crest: "branches",
    gear: "scepter",
    coat: 0x563660,
    trim: 0xe0aa41,
    hair: "braid",
    armor: false,
  },
  {
    id: "silla-wing",
    kingdom: "신라",
    name: "금익 화랑",
    crest: "wings",
    gear: "sword",
    coat: 0x314e83,
    trim: 0xe9eee2,
    hair: "tail",
    armor: true,
  },
  {
    id: "silla-jade",
    kingdom: "신라",
    name: "곡옥 낭주",
    crest: "antlers",
    gear: "bell",
    coat: 0x247661,
    trim: 0xffab73,
    hair: "locks",
    armor: false,
  },
] as const;

export type LordDesign = (typeof LORDS)[number];
export type LordId = LordDesign["id"];

export function lordDesign(value: unknown): LordDesign {
  // Map old saved appearances on read, including players still using an older client.
  if (value === "walking") return LORDS[1];
  return LORDS.find((lord) => lord.id === value) ?? LORDS[0];
}

export function lordImage(id: LordId, walking = false): string {
  return `/map-assets/lords/${id}${walking ? "-walk" : ""}.webp`;
}
