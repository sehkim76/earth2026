import type { ReactElement } from "react";
import { Footprints, Shield, ShieldAlert, Swords, Target, type LucideIcon } from "lucide-react";

import type { FormationKey } from "@/lib/mass-battle/sim";

type Dot = readonly [x: number, y: number, kind: 0 | 1 | 2];

const row = (xs: readonly number[], y: number, kind: 0 | 1 | 2): Dot[] => xs.map((x) => [x, y, kind] as const);

/** 위쪽이 적을 보는 방향. 0 보병(파랑) 1 궁병(초록) 2 기병(노랑) */
const DOTS: Readonly<Record<FormationKey, readonly Dot[]>> = {
  bang: [...row([22, 32, 42, 52], 12, 0), ...row([22, 32, 42, 52], 22, 0), ...row([27, 37, 47], 33, 1), ...row([8, 66], 17, 2)],
  hakik: [...row([8, 66], 8, 2), ...row([16, 58], 15, 0), ...row([25, 49], 22, 0), ...row([37], 25, 0), ...row([22, 32, 42, 52], 35, 1)],
  eorin: [...row([37], 7, 2), ...row([29, 45], 15, 2), ...row([21, 37, 53], 24, 0), ...row([13, 29, 45, 61], 34, 1)],
  jangsa: [...row([7, 17, 27, 37, 47, 57, 67], 15, 0), ...row([12, 22, 32, 42, 52, 62], 27, 1)],
};
const COLOR = ["#4aa8f0", "#7fce45", "#ffc73d"] as const;

/** 진형 효과를 그림과 숫자로만 보여 준다 */
export const FORMATION_PERKS: Readonly<Record<FormationKey, readonly { icon: LucideIcon; label: string; value: string; good: boolean }[]>> = {
  bang: [{ icon: Shield, label: "받는 피해", value: "-15%", good: true }],
  hakik: [{ icon: Target, label: "원거리 피해", value: "+15%", good: true }],
  eorin: [{ icon: Swords, label: "돌격 피해", value: "+35%", good: true }, { icon: Footprints, label: "이동", value: "+15%", good: true }],
  jangsa: [{ icon: Target, label: "원거리 피해", value: "+25%", good: true }, { icon: ShieldAlert, label: "받는 피해", value: "+10%", good: false }],
};

export function FormationPicture({ kind }: { kind: FormationKey }): ReactElement {
  return (
    <svg aria-hidden="true" viewBox="0 0 74 42" className="h-12 w-20 shrink-0">
      {DOTS[kind].map(([x, y, unit]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="4" fill={COLOR[unit]} stroke="#2a1708" strokeWidth="1.4" />)}
    </svg>
  );
}
