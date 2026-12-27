import { buildJobLabel, RESOURCE_LABEL, SHIP_LABEL, TECH_BY_KEY, TROOP_KINDS, TROOP_LABEL, type CityState } from "@/lib/city";

export interface CityTestTask {
  id: string;
  label: string;
  endsAt: number;
}

export type CityTestAction =
  | { type: "grantResources" }
  | { type: "finishTask"; id: string }
  | { type: "finishRecruit"; id: string; endsAt: number };

interface TimedTask extends CityTestTask {
  finish: (now: number) => void;
  mineId?: string;
  gatherId?: string;
  /** 짓고 있는 요새 */
  castleKey?: string;
}

// IDs identify an individual order so a stale click cannot complete its replacement.
export function cityTestTasks(state: CityState, now: number): TimedTask[] {
  const tasks: TimedTask[] = [];
  const add = (key: string, label: string, job: { startedAt: number; endsAt: number }): void => {
    tasks.push({ id: `${key}:${job.startedAt}:${job.endsAt}`, label, endsAt: job.endsAt, finish: (at) => { job.endsAt = at; } });
  };
  if (state.build) add("build", `${buildJobLabel(state.build, state.harbor)} 건설`, state.build);
  if (state.shipJob) add("ship", `${SHIP_LABEL[state.shipJob.kind]} 제조`, state.shipJob);
  if (state.research) add("research", `${TECH_BY_KEY[state.research.key].name} Lv.${state.research.toLevel} 연구`, state.research);
  for (const kind of TROOP_KINDS) {
    const job = state.training[kind];
    if (job) add(kind, `${TROOP_LABEL[kind]} ${job.count}명 훈련`, job);
  }
  for (const [index, job] of state.gathers.entries()) {
    const moveOnly = job.order === "move" && !job.recalled;
    if (moveOnly && job.arriveAt <= now) continue;
    const endsAt = moveOnly ? job.arriveAt : job.returnAt;
    const order = moveOnly ? "이동" : job.recalled || job.doneAt <= now ? "귀환" : job.order === "build" ? "요새 짓기·귀환" : `${RESOURCE_LABEL[job.kind]} 채집·귀환`;
    tasks.push({
      id: `worker:${job.id}:${job.startedAt}:${endsAt}`, label: `일꾼 ${(job.slot ?? index) + 1}부대 · ${order}`, endsAt,
      mineId: job.nodeId.startsWith("bank:") ? job.nodeId : undefined, gatherId: job.id, castleKey: job.castleKey,
      finish: (at) => {
        job.arriveAt = Math.min(at, job.arriveAt);
        if (!moveOnly) {
          job.doneAt = Math.min(at, job.doneAt);
          job.returnAt = at;
        }
      },
    });
  }
  for (const job of state.voyages ?? []) {
    if (job.waitUntil) continue;
    tasks.push({
      id: `voyage:${job.id}:${job.startedAt}`, label: `${SHIP_LABEL[job.ship]} ${job.ship === "fishing" ? "채집" : "무역"}·귀환`, endsAt: job.returnAt,
      finish: (at) => {
        job.arriveAt = Math.min(at, job.arriveAt);
        job.doneAt = Math.min(at, job.doneAt);
        job.returnAt = at;
      },
    });
  }
  return tasks.sort((a, b) => a.endsAt - b.endsAt);
}
