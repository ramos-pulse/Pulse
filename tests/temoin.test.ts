// T-I (20/12) : C-H (funding relatif sur Actions, réglages figés = un essai) + D-1 (témoin dans la porte) + T-J (t de chaque essai).
import { test } from "node:test";
import assert from "node:assert/strict";
import { WITNESS, witnessOf, type WSeries, type WTrade } from "../supabase/functions/pulse/engine/selection.ts";
import { FUNDREL_FROZEN, GHA, applyWitness, fundrelCandidate, runMarket, tBin, to1h } from "../supabase/functions/pulse/engine/chercheurGha.ts";
import type { Market } from "../supabase/functions/pulse/engine/research.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, T0 = Date.UTC(2026, 0, 5); // un lundi
// marché inventé : prix qui monte de 1 % par jour (tendance commune à tout le panier)
const trend = (name: string, days = 60, drift = 0.01): WSeries => {
  const t: number[] = [], c: number[] = [];
  for (let h = 0; h <= days * 24; h++) { t.push(T0 + h * H); c.push(1.02 * Math.pow(1 + drift, h / 24)); }
  return { name, t, c };
};
const pool = ["A", "B", "C", "D"].map((n) => trend(n));
const trade = (side: "long" | "short", day: number, move: number): WTrade => {
  const t0 = T0 + day * 24 * H, t = t0 + 24 * H, entry = 1.02 * Math.pow(1.01, day), exit = entry * (1 + (side === "long" ? move : -move));
  return { side, t0, t, entry, exit };
};

test("témoin (D-1) : un plan qui ne fait que suivre la tendance commune du panier ne bat pas son témoin", () => {
  const xs = Array.from({ length: 40 }, (_, i) => trade("long", i, 0.01)); // +1 %/jour = exactement la tendance du panier
  const w = witnessOf(xs, pool, 0.0005);
  assert.equal(w.ok, false);
  assert.ok(Math.abs(w.parts.tout.ecart) < 0.05, `écart ${w.parts.tout.ecart}`);
});

test("témoin (D-1) : vrai avantage sur les deux sens, en semaine et le week-end → battu d'au moins 0,1 %/trade (frais ×2)", () => {
  const xs = Array.from({ length: 56 }, (_, i) => i % 2 ? trade("short", i, 0.01) : trade("long", i, 0.03)); // short gagnant contre la hausse, long au-dessus
  const w = witnessOf(xs, pool, 0.0005);
  assert.equal(w.ok, true, w.why);
  for (const k of ["long", "short", "semaine", "weekend"] as const) assert.ok(w.parts[k].n >= WITNESS.minPart && w.parts[k].ecart >= WITNESS.minEdgePct, `${k} : ${JSON.stringify(w.parts[k])}`);
});

test("témoin (D-1) : un seul sens qui gagne → refusé (« ne gagne que d'un côté »)", () => {
  const xs = Array.from({ length: 56 }, (_, i) => i % 2 ? trade("short", i, -0.01) : trade("long", i, 0.03)); // shorts perdants
  const w = witnessOf(xs, pool, 0.0005);
  assert.equal(w.ok, false);
  assert.match(w.why, /short/);
});

test("témoin (D-1) : sens absent ou week-end sans trades → refusé (rien à prouver), et graine fixe = verdict reproductible", () => {
  const longs = Array.from({ length: 40 }, (_, i) => trade("long", i, 0.05));
  assert.equal(witnessOf(longs, pool, 0.0005).ok, false);
  const a = witnessOf(longs, pool, 0.0005), b = witnessOf(longs, pool, 0.0005);
  assert.deepEqual(a, b);
  assert.equal(witnessOf(longs, [], 0.0005).ok, false); // aucun autre marché : refusé, jamais « passé »
});

test("C-H : bougies 15m → 1 h (heures complètes seulement), candidat funding relatif figé, un seul essai", () => {
  const c15: Candle[] = [];
  for (let i = 0; i < 4 * 30 + 2; i++) c15.push({ t: T0 + i * GHA.bar, o: 1 + i, h: 2 + i, l: 0.5 + i, c: 1.5 + i, v: 1 });
  const h = to1h(c15);
  assert.equal(h.length, 30); // les 2 dernières tranches (heure incomplète) sont écartées
  assert.deepEqual(h[0], { t: T0, o: 1, h: 5, l: 0.5, c: 4.5, v: 4 });
  const m: Market = { name: "Perps XYZ · 1 h", product: "hl:XYZ", symbol: "XYZ", kind: "perps", interval: "1h", feePct: 0.0007, hourlyCost: 0.00002, cap: 3 };
  const c = fundrelCandidate(m);
  assert.equal(c.family, "fundrel"); assert.equal(c.interval, "1h"); assert.deepEqual(c.params, FUNDREL_FROZEN);
  const candles: Candle[] = Array.from({ length: 800 }, (_, i) => ({ t: T0 + i * H, o: 1.02, h: 1.03, l: 1.01, c: 1.02, v: 1 }));
  const out = runMarket({ m, candles, seen: new Set(), trialsBefore: 0, rnd: () => 0.5, deadline: () => false, forced: [{ c, rationale: "C-H" }], max: 0, extra: { fundBasket: [] }, pool: [] });
  assert.equal(out.tested, 1); assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0]!.interval, "1h"); assert.equal(out.rows[0]!.family, "fundrel");
  const again = runMarket({ m, candles, seen: new Set([out.rows[0]!.key]), trialsBefore: 1, rnd: () => 0.5, deadline: () => false, forced: [{ c, rationale: "C-H" }], max: 0, extra: { fundBasket: [] }, pool: [] });
  assert.equal(again.tested, 0); // déjà jugé : jamais rejugé comme un nouvel essai
});

test("D-1 dans la porte Actions : une « prometteuse » qui ne bat pas son témoin redescend « à surveiller », colonne temoin écrite", () => {
  const row = { verdict: "prometteuse", why: "tient", test: { trades: 60 } as Record<string, unknown> };
  const longs = Array.from({ length: 40 }, (_, i) => trade("long", i, 0.01));
  applyWitness(row, longs, pool, 0.0005);
  assert.equal(row.verdict, "à surveiller");
  assert.match(row.why, /témoin/);
  const t = row.test.temoin as { ok: boolean; parts: Record<string, unknown>; tirages: number };
  assert.equal(t.ok, false); assert.equal(t.tirages, WITNESS.draws); assert.ok(t.parts.tout);
  const other = { verdict: "à surveiller", why: "x", test: {} as Record<string, unknown> };
  applyWitness(other, longs, pool, 0.0005);
  assert.equal(other.test.temoin, undefined); // seulement les candidats qui passent déjà la porte
});

test("T-J : t de chaque essai rangé en classes de 0,5 (bornées à ± 5), compté une fois par essai", () => {
  assert.equal(tBin({ trades: 25, meanPct: 0.2, sdPct: 1 }), "1"); // t = 1
  assert.equal(tBin({ trades: 100, meanPct: 2, sdPct: 1 }), "5"); // t = 20 → borné
  assert.equal(tBin({ trades: 1, meanPct: 1, sdPct: 1 }), null);
  const m: Market = { name: "Perps XYZ · 1 h", product: "hl:XYZ", symbol: "XYZ", kind: "perps", interval: "1h", feePct: 0.0007, hourlyCost: 0.00002, cap: 3 };
  const candles: Candle[] = Array.from({ length: 800 }, (_, i) => ({ t: T0 + i * H, o: 1, h: 1.01 + (i % 7) / 100, l: 0.99 - (i % 5) / 100, c: 1 + Math.sin(i / 9) / 20, v: 1 + (i % 3) }));
  const out = runMarket({ m, candles, seen: new Set(), trialsBefore: 0, rnd: (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })(), deadline: () => false, max: 6, pool: [] });
  const n = Object.values(out.tHist).reduce((a, x) => a + x, 0);
  assert.ok(n <= out.tested && out.tested === 6, `${n} / ${out.tested}`);
});
