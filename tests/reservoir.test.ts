// 15/12 (spécification 2 du directeur) : historique 1h allongé par les bougies reconstruites depuis Hydromancer Reservoir.
// Prix inventés (dépôt public).
import { test } from "node:test";
import assert from "node:assert/strict";
import { RESERVOIR, extendHistory, reservoirCheck } from "../supabase/functions/pulse/engine/reservoir.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, T0 = Date.UTC(2026, 0, 1);
const bar = (i: number, k = 1): Candle => { const c = 1.02 + 0.01 * Math.sin(i / 7); return { t: T0 + i * H, o: c * 0.999, h: c * 1.003 * k, l: c * 0.997, c, v: 100 + (i % 10) }; };
const range = (a: number, b: number, f: (i: number) => Candle = (i) => bar(i)) => [...Array(b - a)].map((_, j) => f(a + j));

test("jonction : bougies Reservoir AVANT la première bougie Hyperliquid, sans doublon, triées", () => {
  const res = range(0, 3000), hl = range(2000, 5000);
  const r = extendHistory(res, hl);
  assert.equal(r.ok, true, r.why);
  assert.equal(r.candles.length, 5000);
  assert.equal(new Set(r.candles.map((c) => c.t)).size, r.candles.length, "aucun doublon");
  assert.ok(r.candles.every((c, i) => i === 0 || c.t > r.candles[i - 1]!.t));
  assert.equal(r.candles[2000], hl[0], "à partir de la jonction, ce sont les bougies Hyperliquid");
  assert.equal(r.added, 2000);
});

test("contrôle : un écart de clôture > 0,05 % sur plus de 1 % des heures communes → marché non retenu, ancien historique", () => {
  const res = range(0, 3000, (i) => (i >= 2000 && i % 20 === 0 ? { ...bar(i), c: bar(i).c * 1.001 } : bar(i))), hl = range(2000, 5000);
  const chk = reservoirCheck(res, hl);
  assert.equal(chk.ok, false);
  const r = extendHistory(res, hl);
  assert.equal(r.ok, false); assert.equal(r.candles, hl, "ancien historique, tel quel");
  // un seul écart isolé (< 1 % des heures) reste toléré
  const res2 = range(0, 3000, (i) => (i === 2500 ? { ...bar(i), c: bar(i).c * 1.001 } : bar(i)));
  assert.equal(reservoirCheck(res2, hl).ok, true);
});

test("contrôle : plus haut ou plus bas à plus de 0,2 % sur plus de 1 % des heures → refusé ; volume d'échelle différente → refusé", () => {
  const hl = range(2000, 5000);
  assert.equal(reservoirCheck(range(0, 3000, (i) => (i % 10 === 0 ? bar(i, 1.003) : bar(i))), hl).ok, false);
  assert.equal(reservoirCheck(range(0, 3000, (i) => ({ ...bar(i), v: bar(i).v! * 2 })), hl).ok, false, "volume compté deux fois (deux exécutions par trade)");
});

test("contrôle : trop peu d'heures communes → refusé", () => {
  assert.equal(reservoirCheck(range(0, 2050), range(2000, 5000)).ok, false);
  assert.ok(RESERVOIR.minCommon >= 100);
});

test("trou de plus de 24 h dans la partie ajoutée ou à la jonction → ancien historique", () => {
  const hl = range(2000, 5000);
  const holed = range(0, 3000).filter((c) => c.t < T0 + 500 * H || c.t >= T0 + 530 * H); // 30 h manquantes
  const r = extendHistory(holed, hl);
  assert.equal(r.ok, false); assert.equal(r.candles, hl);
  // trou de 24 h tout juste : accepté
  const ok = range(0, 3000).filter((c) => c.t < T0 + 500 * H || c.t >= T0 + 523 * H);
  assert.equal(extendHistory(ok, hl).ok, true);
  // aucune bougie Reservoir avant Hyperliquid : rien à ajouter
  const none = extendHistory(range(2000, 3000), hl);
  assert.equal(none.ok, false); assert.equal(none.candles, hl);
});

test("bougies Reservoir invalides (prix ≤ 0, h < l) ignorées ; entrée vide → ancien historique", () => {
  const hl = range(2000, 5000);
  assert.equal(extendHistory([], hl).candles, hl);
  const res = range(0, 3000).map((c, i) => (i === 10 ? { ...c, c: 0 } : c));
  const r = extendHistory(res, hl);
  assert.equal(r.ok, true, r.why); assert.equal(r.added, 1999);
});

import { candlesFor, setsFor, usesExtraData } from "../supabase/functions/pulse/engine/reservoir.ts";
test("familles à données datées (funding, intérêt ouvert, funding du panier) : toujours sur les bougies Hyperliquid seules", () => {
  const hl = range(2000, 5000), long = range(0, 5000);
  for (const f of ["funding", "desendettement", "fundrel"]) { assert.equal(usesExtraData({ family: f, params: {} }), true); assert.equal(candlesFor({ family: f, params: {} }, hl, long), hl); }
  assert.equal(candlesFor({ family: "rebond", params: { fund: 0.0001 } }, hl, long), hl, "rebond avec filtre de financement");
  assert.equal(candlesFor({ family: "volume", params: {} }, hl, long), long);
  const sets = [{ candles: hl, long }, { candles: hl }];
  assert.deepEqual(setsFor({ family: "volume", params: {} }, sets)!.map((s) => s.candles.length), [5000, 3000], "marché du panier non allongé : ses bougies Hyperliquid");
  assert.equal(setsFor({ family: "fundrel", params: {} }, sets), sets);
  assert.equal(setsFor({ family: "volume", params: {} }, null), null);
});

import { budgetFor } from "../supabase/functions/pulse/engine/reservoir.ts";
test("temps de calcul : historique plafonné à RESERVOIR.maxCandles (les plus récentes gardées) et budget réduit pour garder le pire cas d'aujourd'hui", () => {
  const hl = range(6000, 10800), res = range(0, 7000);
  const r = extendHistory(res, hl);
  assert.equal(r.ok, true, r.why);
  assert.equal(r.candles.length, RESERVOIR.maxCandles, "plafond");
  assert.equal(r.candles[r.candles.length - 1], hl[hl.length - 1], "les plus récentes gardées");
  assert.equal(r.added, RESERVOIR.maxCandles - hl.length);
  // budget : inchangé sans allongement ; pire cas (budget + une évaluation de plus) jamais au-dessus d'aujourd'hui
  assert.equal(budgetFor(1100, 4800, 4800), 1100);
  for (const n of [6000, 8000, RESERVOIR.maxCandles]) {
    const b = budgetFor(1100, n, 4800);
    assert.ok(b < 1100 && b >= 500, `budget ${b}`);
    assert.ok(b + RESERVOIR.evalMaxMs * n / 4800 <= 1100 + RESERVOIR.evalMaxMs + 1e-9, "pire cas inchangé");
  }
});
