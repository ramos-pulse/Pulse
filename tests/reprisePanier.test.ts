// 17/12 (technicien) : une revalidation de panier coupée par le budget doit être REPRISE sur le même marché au cycle suivant.
// Diag du 17/12 (06:40 → 07:15 UTC) : 6 cycles perps de suite « cut: true », « judged: 0 », 0 plan revalidé — chaque cycle
// étudie un autre marché, et la reprise unique (app_kv « multi_resume ») est écrasée par le suivant. Prix inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MULTI, SIM_CACHE, SIM_TOUCH, evaluateMulti, resumeNext, resumePin, simExport, simImport, snapSets, type MultiSet, type ResumeState } from "../supabase/functions/pulse/engine/multimarche.ts";
import { randomCandidate, seeded, type Market } from "../supabase/functions/pulse/engine/research.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000;
const mk = (sym: string): Market => ({ name: `Perps ${sym}`, product: `hl:${sym}`, symbol: sym, kind: "perps", interval: "1h", feePct: 0.0012, hourlyCost: 0.00002, cap: 3 });
function series(seed: number, n: number, end: number): Candle[] {
  const rnd = seeded(seed), c: Candle[] = []; let p = 100;
  for (let i = 0; i < n; i++) { const x = p * Math.exp(Math.sin(i / 120) * 0.004 + (rnd() - 0.5) * 0.016);
    c.push({ t: end - (n - i) * H, o: p, h: Math.max(p, x) * 1.003, l: Math.min(p, x) * 0.997, c: x, v: 1 }); p = x; }
  return c;
}
const viaDb = <T>(x: T): T => JSON.parse(JSON.stringify(x));

test("reprise : marché repris seulement si coupé, même tranche de 6 h, moins de MULTI.pinMax fois", () => {
  const s = 100;
  assert.equal(resumePin(undefined, s), null);
  assert.equal(resumePin({ slice: s, market: "hl:A|perps|1h", cut: false, pins: 0 }, s), null, "terminée : rotation normale");
  assert.equal(resumePin({ slice: s, market: "hl:A|perps|1h", cut: true, pins: 0 }, s), "hl:A|perps|1h");
  assert.equal(resumePin({ slice: s - 1, market: "hl:A|perps|1h", cut: true, pins: 0 }, s), null, "autre tranche : photo changée, rien à reprendre");
  assert.equal(resumePin({ slice: s, market: "hl:A|perps|1h", cut: true, pins: MULTI.pinMax }, s), null, "plafond : jamais bloqué sur un marché");
  assert.equal(resumePin({ slice: s, cut: true, pins: 0 } as ResumeState, s), null, "ancien format sans marché : ignoré");
  // compteur : +1 seulement si le même marché est encore coupé dans la même tranche
  const a = resumeNext(undefined, s, "A", true, []);
  assert.equal(a.pins, 0);
  assert.equal(resumeNext(a, s, "A", true, []).pins, 1);
  assert.equal(resumeNext(a, s, "B", true, []).pins, 0);
  assert.equal(resumeNext(a, s + 1, "A", true, []).pins, 0);
  const done = resumeNext(a, s, "A", false, [["k", []]]);
  assert.equal(done.cut, false); assert.deepEqual(done.entries, [], "terminée : simulations effacées");
});

test("panier de 12 coupé à 3 simulations par cycle : rotation → jamais fini ; reprise sur le même marché → fini en 4 cycles", () => {
  const end = 30_000 * H, slice = 7, names = ["A", "B", "C", "D", "E", "F"];
  const others = Array.from({ length: 11 }, (_, i) => ({ m: mk(`O${i}`), candles: series(60 + i, 900, end) }));
  const basket = (x: string): MultiSet[] => snapSets([{ m: mk(x), candles: series(x.charCodeAt(0), 900, end) }, ...others]);
  const cand = (x: string) => randomCandidate(seeded(x.charCodeAt(0)), mk(x), false);
  const run = (pinOn: boolean) => {
    let state: ResumeState | undefined, rot = 0; const done: string[] = [];
    for (let cycle = 0; cycle < 12; cycle++) {
      SIM_CACHE.clear(); // instance neuve à chaque appel (Supabase)
      if (state?.slice === slice) simImport(viaDb(state.entries));
      const pin = pinOn ? resumePin(state, slice) : null;
      const x = pin ?? names[rot++ % names.length]!;
      SIM_TOUCH.keys.clear(); SIM_TOUCH.on = true;
      let left = 3;
      const e = evaluateMulti(cand(x), basket(x), 1, () => left-- > 0);
      SIM_TOUCH.on = false;
      if (e) done.push(`${x}@${cycle}`);
      state = viaDb(resumeNext(state, slice, x, !e, simExport(SIM_TOUCH.keys)));
    }
    SIM_CACHE.clear();
    return done;
  };
  assert.deepEqual(run(false), [], "avant : chaque cycle reprend un autre marché, aucun panier jugé");
  const pinned = run(true);
  assert.equal(pinned[0], "A@3", "12 marchés à 3 par cycle : 4 cycles");
  assert.ok(pinned.length >= 3, `plusieurs paniers jugés en 12 cycles (${pinned.join(", ")})`);
});
