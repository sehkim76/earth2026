// Parse application logs or CloudWatch NDJSON exports: node scripts/report-first-play.mjs < events.ndjson
import { createInterface } from "node:readline";

const journeys = new Map();
for await (const line of createInterface({ input: process.stdin })) {
  let msg = line;
  try { msg = JSON.parse(line).message ?? line; } catch { /* Plain server logs can have a prefix. */ }
  const start = msg.indexOf('{"event":"territory-first-play"');
  if (start === -1) continue;
  try {
    const e = JSON.parse(msg.slice(start));
    if (!journeys.has(e.id)) journeys.set(e.id, new Map());
    const events = journeys.get(e.id);
    if (!events.has(e.step) || events.get(e.step).elapsed > e.elapsed) events.set(e.step, e);
  } catch { /* Skip unrelated or incomplete log lines. */ }
}
const kstDay = t => Math.floor((t + 9 * 3600_000) / 86400_000);
const ratio = (n, d) => d ? `${n}/${d} (${(100*n/d).toFixed(1)}%)` : "표본 없음";
const percentile = (rows, p) => rows.length ? Math.round(rows[Math.ceil(rows.length*p)-1])/1000 : null;
for (const device of ["mobile", "desktop"]) {
  const all = [...journeys.values()].filter(v => v.get("visit")?.device === device);
  const reach = (...steps) => all.filter(v => steps.some(step => v.has(step))).length;
  const times = (step, field) => all.filter(v => v.has(step)).map(v => v.get(step)[field]).sort((a,b) => a-b);
  const pickerWait = all.filter(v => v.has("picker") && v.has("picker_open")).map(v => v.get("picker").elapsed - v.get("picker_open").elapsed).sort((a,b) => a-b);
  const firstLoss = all.filter(v => v.has("loss") && ["win","draw"].every(s => !v.has(s) || v.get(s).elapsed >= v.get("loss").elapsed));
  const mature = all.filter(v => kstDay(Date.now()) >= kstDay(v.get("visit").at) + 2);
  console.log(JSON.stringify({ device, visits: all.length,
    reached: Object.fromEntries(["picker","town","sortie","battle","command","castle","gather"].map(s=>[s,ratio(reach(s),all.length)])),
    result: ratio(reach("win","loss","draw"),all.length),
    commandWithin60s: ratio(times("command","elapsed").filter(t => t <= 60000).length, all.length),
    firstCommandSeconds: Object.fromEntries(["elapsed","active"].map(f => [f,{p50:percentile(times("command",f),.5),p90:percentile(times("command",f),.9)}])),
    pickerLoadSecondsP50: percentile(pickerWait,.5),
    drill: {entered: reach("drill"), commanded: reach("drill_command"), won: reach("drill_win")},
    finishedAfterEntering: ratio(all.filter(v => v.has("battle") && ["win","loss","draw"].some(s => v.has(s))).length,reach("battle")),
    actedAgainAfterFirstLoss: ratio(firstLoss.filter(v => v.has("after_loss")).length,firstLoss.length),
    nextDayActive: ratio(mature.filter(v=>v.has("next_day")).length,mature.length),
  },null,2));
}
