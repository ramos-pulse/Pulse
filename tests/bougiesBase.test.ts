// 16/12 (choix A de Ramos 12:00) : bougies du panier et reprise de la revalidation gardées EN BASE, pour qu'une instance neuve
// (Supabase en démarre une à presque chaque appel) retrouve le panier de 12 et reprenne une revalidation coupée. Prix inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MULTI, SIM_CACHE, SIM_TOUCH, cacheBars, candleWeight, cyclePlan, cycleWeight, evaluateMulti, mergeTail, packCandles, planBasketLoad, simExport, simImport, snapSets, unpackCandles, type MultiSet } from "../supabase/functions/pulse/engine/multimarche.ts";
import { randomCandidate, seeded, type Market } from "../supabase/functions/pulse/engine/research.ts";
import { historyOf } from "../supabase/functions/pulse/engine/selection.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, Q = 900_000;
const mk = (sym: string, iv: "1h" | "15m" = "1h"): Market => ({ name: `Perps ${sym}`, product: `hl:${sym}`, symbol: sym, kind: "perps", interval: iv, feePct: 0.0012, hourlyCost: 0.00002, cap: 3 });
function series(seed: number, n: number, end: number, step = H): Candle[] { // n bougies closes, la dernière s'ouvre à end − step
  const rnd = seeded(seed), c: Candle[] = []; let p = 100;
  for (let i = 0; i < n; i++) { const x = p * Math.exp(Math.sin(i / 120) * 0.004 + (rnd() - 0.5) * 0.016);
    c.push({ t: end - (n - i) * step, o: p, h: Math.max(p, x) * 1.003, l: Math.min(p, x) * 0.997, c: x, v: 1 + i % 7 }); p = x; }
  return c;
}
const viaDb = <T>(x: T): T => JSON.parse(JSON.stringify(x)); // aller-retour jsonb

test("bougies en base : codage compact sans perte, et ligne invalide refusée", () => {
  const c = series(3, 500, 1000 * H);
  assert.deepEqual(unpackCandles(viaDb(packCandles(c))), c);
  assert.equal(unpackCandles([[1, 2, 3]] as never), null);
  assert.equal(unpackCandles([[1, 2, 3, 1, 2, "x"]] as never), null);
  assert.equal(unpackCandles(null as never), null);
});

test("instance neuve : le panier retrouve ses 11 marchés depuis la base, poids ≤ 600 (1h et 15m, pire relecture)", () => {
  for (const [iv, step] of [["1h", H], ["15m", Q]] as const) {
    const count = Math.min(historyOf("perps", iv), 5000), now = 20_000 * H + 7 * 60_000, closedEnd = Math.floor(now / step) * step;
    // la base : 11 marchés écrits il y a 3 h (dernière bougie close à ce moment-là)
    const stored = Array.from({ length: 11 }, (_, i) => ({ coin: `M${i}`, n: count, candles: viaDb(packCandles(series(10 + i, count, closedEnd - 3 * H, step))) }));
    const hits = stored.map((r) => ({ asset: r.coin, hit: { n: r.n, candles: unpackCandles(r.candles)! } }));
    const plan = planBasketLoad(hits.map((x) => ({ asset: x.asset, bars: cacheBars(x.hit, count, now, step) })), count, cyclePlan(1, historyOf("perps", iv)).basketBudget, MULTI.size - 1);
    assert.equal(plan.length, 11, `${iv} : les 11 marchés depuis la base`);
    assert.ok(plan.every((x) => x.bars != null && x.weight <= 25), `${iv} : seules les dernières bougies relues`);
    assert.ok(candleWeight(historyOf("perps", iv)) + plan.reduce((a, x) => a + x.weight, 0) <= 600);
    // la relecture complète la base sans trou
    const full = series(10, count + 12 * (H / step), closedEnd, step), fresh = full.slice(-plan[0]!.bars!);
    const merged = mergeTail(hits[0]!.hit.candles, fresh.map((x) => ({ ...x })), count, step);
    assert.ok(merged && merged.length === count && merged.at(-1)!.t === closedEnd - step);
    // pire cas : la base a MULTI.tailMs → toujours relue en partie (≤ 25 de poids), au-delà → rechargement complet
    const old = { n: count, candles: series(1, count, closedEnd - MULTI.tailMs, step) };
    const b = cacheBars(old, count, now, step)!; assert.ok(b != null && candleWeight(b) <= 25, `${iv} : ${b} bougies`);
    assert.equal(cacheBars({ n: count, candles: series(1, count, closedEnd - MULTI.tailMs - step, step) }, count, now, step), null);
    assert.equal(cacheBars({ n: count - 1, candles: old.candles }, count, now, step), null, "autre longueur demandée → rechargement");
    assert.equal(cacheBars(undefined, count, now, step), null);
    for (let k = 0; k < 8; k++) assert.ok(cycleWeight(k, historyOf("perps", iv), iv, MULTI.size + 1, MULTI.size - 1) <= 600, `cycle ${k} ${iv}`);
  }
});

test("revalidation coupée puis reprise sur une instance neuve : simulations déjà faites relues de la base, même résultat", () => {
  const end = 30_000 * H, rnd = seeded(5);
  const sets: MultiSet[] = Array.from({ length: 12 }, (_, i) => ({ m: mk(`M${i}`), candles: series(40 + i, 2000, end) }));
  const snap = snapSets(sets);
  const c = randomCandidate(rnd, sets[0]!.m, false);
  SIM_CACHE.clear();
  const ref = evaluateMulti(c, snap, 1, () => true)!;
  // instance 1 : coupée après 5 marchés
  SIM_CACHE.clear(); SIM_TOUCH.keys.clear(); SIM_TOUCH.on = true;
  let budget = 5;
  assert.equal(evaluateMulti(c, snap, 1, () => budget-- > 0), null, "coupée");
  SIM_TOUCH.on = false;
  const saved = viaDb(simExport(SIM_TOUCH.keys)); // gardé en base (app_kv)
  assert.equal(saved.length, 5);
  // instance 2 : mémoire vide, reprise depuis la base, il ne reste que 7 marchés à simuler
  SIM_CACHE.clear();
  assert.equal(simImport(saved), 5);
  let used = 0;
  const again = evaluateMulti(c, snapSets(sets), 1, () => { used++; return true; })!;
  assert.equal(used, 7, "les 5 marchés déjà simulés ne sont pas refaits");
  assert.deepEqual(again, ref);
  assert.equal(simImport([["x", "pas une liste"]] as never), 0, "entrée invalide ignorée");
  assert.ok(simExport([...SIM_CACHE.keys()], 3).length <= 3, "taille bornée");
  SIM_CACHE.clear();
});
