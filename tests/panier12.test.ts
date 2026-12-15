// 16/12 (choix B de Ramos 15/12 23:58) : panier multi-marché de 12. Poids Hyperliquid ≤ 600 par cycle et temps de calcul tenu.
// Prix et marchés inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MULTI, SIM_CACHE, basketOf, candleWeight, cycleWeight, evaluateMulti, fitCount, mergeTail, paperMulti, planBasketLoad, simKey, tailBars, type MultiSet } from "../supabase/functions/pulse/engine/multimarche.ts";
import { randomCandidate, seeded, type Market } from "../supabase/functions/pulse/engine/research.ts";
import { historyOf } from "../supabase/functions/pulse/engine/selection.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000;
const mk = (sym: string): Market => ({ name: `Perps ${sym}`, product: `hl:${sym}`, symbol: sym, kind: "perps", interval: "1h", feePct: 0.0012, hourlyCost: 0.00002, cap: 3 });
function series(seed: number, n: number, t0 = 0): Candle[] {
  const rnd = seeded(seed), c: Candle[] = []; let p = 100;
  for (let i = 0; i < n; i++) { const x = p * Math.exp(Math.sin(i / 120) * 0.004 + (rnd() - 0.5) * 0.016);
    c.push({ t: t0 + i * H, o: p, h: Math.max(p, x) * 1.003, l: Math.min(p, x) * 0.997, c: x, v: 1 }); p = x; }
  return c;
}
const LIST = Array.from({ length: 16 }, (_, i) => ({ asset: `M${String(i).padStart(2, "0")}`, candles: `hl:M${i}` }));

test("panier 12 : formé quand la liste a au moins 12 marchés (marché étudié en tête, 5 au minimum)", () => {
  assert.equal(MULTI.size, 12); assert.equal(MULTI.max, 12); assert.equal(MULTI.min, 5);
  const b = basketOf(LIST, "M07")!;
  assert.equal(b.length, 12); assert.equal(b[0]!.asset, "M07");
  assert.equal(basketOf(LIST.slice(0, 7), "M03")!.length, 7, "liste courte : tout ce qui existe");
  assert.equal(basketOf(LIST, "M07", MULTI.size + 2, 99)!.length, 14, "candidats de réserve (2 de plus si un historique manque)");
});

test("débit : 11 marchés du panier chargés en ≤ 600 dès que leurs bougies sont en mémoire (relecture des dernières heures)", () => {
  const count = historyOf("perps", "1h");
  // à froid : budget 600 − 100 → 5 marchés complets, jamais plus
  const cold = planBasketLoad(LIST.slice(1, 12).map((x) => ({ asset: x.asset, bars: null })), count, 600 - candleWeight(count), 11);
  assert.equal(cold.length, 5); assert.ok(candleWeight(count) + cold.reduce((a, x) => a + x.weight, 0) <= 600);
  // en mémoire (6 h au plus → ≤ 8 bougies à relire) : les 11
  const warm = planBasketLoad(LIST.slice(1, 12).map((x) => ({ asset: x.asset, bars: 8 })), count, 600 - candleWeight(count), 11);
  assert.equal(warm.length, 11); assert.equal(warm[0]!.weight, 21);
  assert.ok(candleWeight(count) + warm.reduce((a, x) => a + x.weight, 0) <= 600);
  // mélange : un marché froid trop cher est sauté, les suivants en mémoire passent
  const mix = planBasketLoad([{ asset: "A", bars: null }, ...LIST.slice(1, 11).map((x) => ({ asset: x.asset, bars: 8 }))], count, 250, 11);
  assert.ok(mix.reduce((a, x) => a + x.weight, 0) <= 250);
  // pire cas de tous les cycles (financement 1 sur 4 compris), à froid comme en mémoire, 1h comme 15m
  for (let k = 0; k < 8; k++) for (const iv of ["1h", "15m"] as const) for (const warmN of [0, 5, 11]) {
    const w = cycleWeight(k, historyOf("perps", iv), iv, MULTI.size + 1, warmN);
    assert.ok(w <= 600, `cycle ${k} ${iv} mémoire ${warmN} : ${w}`);
  }
});

test("bougies en mémoire : la relecture complète sans doublon ni trou ; un trou → rechargement complet", () => {
  const all = series(3, 4810), old = all.slice(0, 4800), fresh = all.slice(4797);
  assert.equal(tailBars(old.at(-1)!.t, 4810 * H, H), 12, "bougies à relire (+2 de marge)");
  const m = mergeTail(old, fresh, 4800, H)!;
  assert.equal(m.length, 4800); assert.equal(m.at(-1)!.t, all.at(-1)!.t); assert.equal(m[0]!.t, all[10]!.t);
  assert.ok(m.every((x, i) => i === 0 || x.t - m[i - 1]!.t === H));
  assert.equal(mergeTail(old, all.slice(4805), 4800, H), null, "trou → null (rechargement complet)");
});

test("temps : le panier d'un réglage nouveau est réduit à ce qui tient dans le temps restant, jamais sous 5", () => {
  assert.equal(fitCount(100, 1500, 12), 12);
  assert.equal(fitCount(100, 800, 12), 8);
  assert.equal(fitCount(100, 300, 12), 0, "moins de 5 marchés possibles → rien (repris plus tard)");
  assert.equal(fitCount(0, 10, 12), 12);
});

test("temps : simulations mémorisées par marché — une évaluation coupée par le budget reprend au cycle suivant sans tout refaire", () => {
  SIM_CACHE.clear();
  const sets: MultiSet[] = Array.from({ length: 12 }, (_, i) => ({ m: mk(`M${i}`), candles: series(40 + i, 2400) }));
  const c = randomCandidate(seeded(9), sets[0]!.m, false);
  let calls = 0; const count = () => { calls++; return calls <= 5; }; // le budget s'arrête après 5 marchés
  assert.equal(evaluateMulti(c, sets, 100, count), null);
  let fresh = 0;
  const e = evaluateMulti(c, sets, 100, () => true, () => { fresh++; });
  assert.ok(e); assert.equal(e!.test.multi.markets.length, 12);
  assert.equal(fresh, 7, "seuls les 7 marchés non simulés au cycle précédent sont recalculés");
  // même résultat qu'à froid
  SIM_CACHE.clear();
  const e2 = evaluateMulti(c, sets, 100);
  assert.deepEqual(e2!.test.profitFactor, e!.test.profitFactor);
  assert.notEqual(simKey(c, sets[0]!.m, sets[0]!.candles), simKey(c, sets[0]!.m, sets[0]!.candles.slice(1)), "autres bougies → autre clé");
});

test("temps : le papier du panier vérifie aussi le budget (null = repris plus tard), jamais 12 simulations d'un coup", () => {
  SIM_CACHE.clear();
  const sets: MultiSet[] = Array.from({ length: 12 }, (_, i) => ({ m: mk(`M${i}`), candles: series(70 + i, 2400) }));
  const c = randomCandidate(seeded(5), sets[0]!.m, false);
  let n = 0;
  assert.equal(paperMulti(c, sets, 1600 * H, () => ++n <= 3), null);
  const p = paperMulti(c, sets, 1600 * H, () => true);
  assert.ok(p && typeof p.trades === "number");
});

test("revalidation sur plusieurs cycles : photo des bougies figée par tranche de 6 h (mêmes clés de simulation d'une heure à l'autre)", async () => {
  const { snapSets, simKey } = await import("../supabase/functions/pulse/engine/multimarche.ts");
  const G = 6 * H, all = series(8, 4900), c = randomCandidate(seeded(2), mk("M0"), false);
  const at = (end: number): MultiSet[] => [{ m: mk("M0"), candles: all.slice(end - 4800, end) }]; // fenêtre glissante de 4 800 bougies, comme Hyperliquid
  const key = (end: number) => { const s = snapSets(at(end), G)[0]!; return simKey(c, s.m, s.candles, s.ctx); };
  // fin à 4 806 h (début de tranche) puis 4 807…4 811 h : même photo ; 4 812 h : nouvelle tranche
  const k0 = key(4806);
  for (let e = 4807; e < 4812; e++) assert.equal(key(e), k0, `heure ${e}`);
  assert.notEqual(key(4812), k0);
  const s = snapSets(at(4809), G)[0]!.candles;
  assert.ok(s.length >= 4800 - 2 * 6 && s.length <= 4800, `au plus 2 tranches retirées (${s.length})`);
  assert.equal((s.at(-1)!.t + H) % G, 0, "se termine sur une limite de tranche");
});
