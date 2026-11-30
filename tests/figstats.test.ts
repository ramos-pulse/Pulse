import { test } from "node:test";
import assert from "node:assert/strict";
import { familyFactor, FIG, figFactor, merge, studyEvents, summarize, type FigSummary } from "../supabase/functions/pulse/engine/figstats.ts";
import type { ArrondiParams } from "../supabase/functions/pulse/engine/setups.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const T0 = 1_790_000_000_000, H = 3_600_000;
function build(closes: number[]): Candle[] {
  const xs = [...Array.from({ length: 250 }, (_, i) => 100 * (1 + 0.002 * Math.sin(i))), ...closes];
  const out: Candle[] = []; let prev = 100;
  for (const x of xs) { const o = prev; out.push({ t: T0 + out.length * H, o, h: Math.max(o, x) * 1.001, l: Math.min(o, x) * 0.999, c: x, v: 1000 }); prev = x; }
  return out;
}
const bowl = Array.from({ length: 96 }, (_, i) => 100 - 6 * (1 - ((i - 47.5) / 47.5) ** 2) + 0.05 * Math.sin(i * 1.7));
const P: ArrondiParams = { look: 96, r2: 0.7, depth: 3, stopAtr: 2, tgt: 1, hold: 12 };

test("statisticien : figure repérée puis suivie sans stop — objectif atteint, mouvement mesuré", () => {
  const up = Array.from({ length: 20 }, (_, i) => 100.6 + 0.6 * i); // après la cassure : hausse franche
  const ev = studyEvents("arrondi", build([...bowl, ...up]), P, false);
  assert.equal(ev.length, 1);
  const e = ev[0]!;
  assert.equal(e.side, "long"); assert.equal(e.outcome, "objectif"); assert.ok(e.bars! > 0 && e.mfeAtr > 1 && e.endPct > 0 && !e.throwback);
  const flop = Array.from({ length: 20 }, (_, i) => 100.6 - 0.5 * i); // la cassure échoue
  const f = studyEvents("arrondi", build([...bowl, ...flop]), P, false)[0]!;
  assert.equal(f.outcome, "stop"); assert.ok(f.mfeAtr < 1 && f.endPct < 0);
  assert.equal(studyEvents("arrondi", build([...bowl, 100.6, 100.9]), P, false).length, 0, "figure trop récente (durée pas écoulée) : ignorée");
});

test("statisticien : bilans, regroupement, coup de pouce au chercheur (×0,5 à ×2)", () => {
  const s = summarize([
    { t: 0, side: "long", mfePct: 4, mfeAtr: 3, maePct: 1, outcome: "objectif", bars: 5, throwback: true, endPct: 2 },
    { t: 1, side: "short", mfePct: 0.5, mfeAtr: 0.5, maePct: 3, outcome: "stop", bars: null, throwback: false, endPct: -1 },
  ]);
  assert.deepEqual([s.n, s.shorts, s.failPct, s.targetPct, s.stopPct, s.throwbackPct, s.medBars, s.avgEndPct], [2, 1, 50, 50, 50, 50, 5, 0.5]);
  const m = merge([s, { ...s, n: 6, targetPct: 100, stopPct: 0 }]);
  assert.equal(m.n, 8); assert.equal(m.targetPct, 87.5);
  const base: FigSummary = { ...s, n: FIG.minN };
  assert.equal(figFactor({ ...base, targetPct: 80, stopPct: 0 }), 2);
  assert.equal(figFactor({ ...base, targetPct: 0, stopPct: 80 }), 0.5);
  assert.equal(figFactor({ ...base, targetPct: 40, stopPct: 40 }), 1);
  assert.equal(figFactor({ ...base, n: 3, targetPct: 80, stopPct: 0 }), 1, "trop peu de figures : neutre");
  assert.equal(familyFactor({ v: { ...base, targetPct: 0, stopPct: 50 }, v_etendu: { ...base, targetPct: 60, stopPct: 20 } }, "retournement"), 1.5);
  assert.equal(familyFactor({ arrondi: { ...base, targetPct: 60, stopPct: 20 } }, "tendance"), 1);
});
