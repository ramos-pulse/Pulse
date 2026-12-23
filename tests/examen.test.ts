import { test } from "node:test";
import assert from "node:assert/strict";
import { EXAMEN, examenModeOf, examenOk, examenVerdict, inReserve, examenMarkets } from "../supabase/functions/pulse/engine/examen.ts";

// 23/12 (décision B de Ramos, 12:21) : examen sur 11 mois Reservoir, DURCISSEMENT ajouté à la porte (v1 comme v2).
// Résultats inventés (dépôt public).
const DAY = 86_400_000, W = 7 * DAY;
type L = { side: "long" | "short"; entry: number; exit: number; pnlPct: number; reason: string; t: number; t0?: number };
/** Trades réguliers dans la fenêtre d'examen, hors semaines de réserve, avec un résultat donné par trade. */
function trades(n: number, pnl: (i: number) => number, from = EXAMEN.debut, to = EXAMEN.fin): L[] {
  const out: L[] = []; let i = 0;
  for (let t = from + 3_600_000; t < to && out.length < n; t += Math.floor((to - from) / (n * 1.6))) {
    if (inReserve(t)) continue;
    out.push({ side: "long", entry: 1.02, exit: 1.03, pnlPct: pnl(i++), reason: "x", t: t + 3_600_000, t0: t });
  }
  return out;
}
const young = { first: EXAMEN.debut }; // marché présent dès le début

test("réserve : une semaine sur quatre n'est jamais lue (trades entrés ces semaines-là écartés)", () => {
  const wk = (k: number) => EXAMEN.debut + k * W + DAY;
  assert.deepEqual([0, 1, 2, 3, 4, 7].map((k) => inReserve(wk(k))), [false, false, false, true, false, true]);
  const log = [{ side: "long" as const, entry: 1, exit: 1, pnlPct: 50, reason: "x", t: wk(3) + 1000, t0: wk(3) }];
  const v = examenVerdict([{ log, first: young.first }], 1);
  assert.equal(v.trades, 0); // le gros gain de la semaine de réserve n'est pas compté
});

test("examen : passe avec assez de trades, PF ≥ seuil sur chaque partie, peu d'essais", () => {
  const log = trades(200, (i) => (i % 2 ? -1 : 1.6)); // PF 1,6, régulier
  const v = examenVerdict([{ log, first: young.first }], 1);
  assert.equal(v.ok, true, v.why);
  assert.equal(v.trades, 200);
  assert.equal(v.quartersWon, 4);
});

test("examen : refusé si trop peu de trades, PF trop faible, ou un seul bon trimestre", () => {
  assert.match(examenVerdict([{ log: trades(60, (i) => (i % 2 ? -1 : 1.6)), first: young.first }], 1).why, /trades/);
  assert.match(examenVerdict([{ log: trades(200, (i) => (i % 2 ? -1 : 1.05)), first: young.first }], 1).why, /PF/);
  // tout le gain dans le premier trimestre, le reste perd un peu : PF global correct mais pas de tenue
  const span = EXAMEN.fin - EXAMEN.debut;
  const lucky = trades(200, (i) => (i < 50 ? 6 : i % 2 ? -1 : 0.8));
  const v = examenVerdict([{ log: lucky, first: young.first }], 1);
  assert.equal(v.ok, false); assert.ok(span > 0);
  assert.match(v.why, /trimestre/);
});

test("examen : la correction des essais multiples refuse un plan moyen jugé parmi beaucoup de candidats", () => {
  const log = trades(120, (i) => (i % 2 ? -1 : 1.3)); // PF 1,3 sur 120 trades : passe seul…
  assert.equal(examenVerdict([{ log, first: young.first }], 1).ok, true);
  const v = examenVerdict([{ log, first: young.first }], 20_000); // …pas après 20 000 candidats examinés
  assert.equal(v.ok, false); assert.match(v.why, /chance/);
});

test("examen : un marché trop jeune fait refuser tout le plan ; aucune donnée = refusé", () => {
  const log = trades(200, (i) => (i % 2 ? -1 : 1.6));
  const v = examenVerdict([{ log, first: young.first }, { log, first: EXAMEN.fin - 100 * DAY }], 1);
  assert.equal(v.ok, false); assert.match(v.why, /trop jeune/);
  assert.equal(examenVerdict([], 1).ok, false);
});

test("examenOk : verdict de la même version et de la même clé seulement ; magasin absent ou illisible = refusé", () => {
  const r = { id: 7, key: "hl:AAA|perps|1h|tendance|a=1", kind: "perps" as const };
  const store = { v: EXAMEN.v, plans: { "7": { key: r.key, ok: true } } };
  assert.equal(examenOk(r, store), true);
  assert.equal(examenOk({ ...r, key: "autre" }, store), false);
  assert.equal(examenOk(r, { ...store, v: EXAMEN.v - 1 }), false);
  assert.equal(examenOk(r, { v: EXAMEN.v, plans: { "7": { key: r.key, ok: false } } }), false);
  assert.equal(examenOk(r, null), false);
  assert.equal(examenOk(r, { v: EXAMEN.v } as never), false);
  assert.equal(examenOk({ ...r, kind: "spot" }, null), true); // bot 1 hors périmètre (pas de Reservoir spot)
});

test("interrupteur : éteint par défaut, allumé seulement par \"on\" exact", () => {
  for (const x of [undefined, null, {}, "ON", " on", "off", true, 1, { on: true }]) assert.equal(examenModeOf(x), false);
  assert.equal(examenModeOf("on"), true);
});

test("marchés examinés : ceux du panier multi, sinon le marché du plan", () => {
  assert.deepEqual(examenMarkets({ symbol: "AAA", test: {} }), ["AAA"]);
  assert.deepEqual(examenMarkets({ symbol: "AAA", test: { multi: { markets: ["AAA", "BBB"] } } }), ["AAA", "BBB"]);
});

test("filtre du pilote : éteint = liste inchangée ; allumé = seuls les plans perps examinés et reçus ; magasin en panne = aucun plan perps", async () => {
  const { examenFilter } = await import("../supabase/functions/pulse/engine/examen.ts");
  const rows = [{ id: 1, key: "a", kind: "perps" }, { id: 2, key: "b", kind: "perps" }, { id: 3, key: "c", kind: "spot" }];
  const store = { v: EXAMEN.v, plans: { "1": { key: "a", ok: true }, "2": { key: "b", ok: false } } };
  assert.deepEqual(examenFilter(rows, false, null).map((r) => r.id), [1, 2, 3]);
  assert.deepEqual(examenFilter(rows, true, store).map((r) => r.id), [1, 3]);
  assert.deepEqual(examenFilter(rows, true, null).map((r) => r.id), [3]);
});

test("rejeu : frais ×2 appliqués, données après la fin jamais lues, familles à données datées refusées", async () => {
  const { examinePlan } = await import("../supabase/functions/pulse/engine/examenRun.ts");
  // prix inventés : montée lente et régulière avec respirations, 15 min, du début de Reservoir à 40 jours après la fin
  const raw: { t: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  for (let t = EXAMEN.debut, i = 0; t < EXAMEN.fin + 40 * DAY; t += 900_000, i++) {
    const px = 1.02 * (1 + i * 0.00001) * (1 + 0.01 * Math.sin(i / 30));
    raw.push({ t, o: px, h: px * 1.002, l: px * 0.998, c: px, v: 10 });
  }
  const plan = { id: 9, key: "k", product: "hl:AAA", symbol: "AAA", interval: "1h", family: "tendance", params: { fast: 20, slow: 50, stopAtr: 2, trailAtr: 3 }, test: {} };
  const seen: number[] = [];
  const v = examinePlan(plan, (c) => { seen.push(c === "AAA" ? 1 : 0); return c === "AAA" ? raw : null; }, [{ asset: "AAA", candles: "hl:AAA" }], null, 1);
  assert.equal(typeof v.ok, "boolean"); assert.deepEqual(seen, [1]);
  assert.match(examinePlan({ ...plan, symbol: "BBB", product: "hl:BBB" }, () => null, [], null, 1).why, /aucune donnée/);
  assert.match(examinePlan({ ...plan, family: "funding", params: { level: 0.0001 } }, () => raw, [], null, 1).why, /non examinable/);
  // frais ×2 : un même plan ne fait jamais mieux avec frais ×2 qu'avec frais ×1
  const { simulate } = await import("../supabase/functions/pulse/engine/research.ts");
  const { fill15m, to1h } = await import("../supabase/functions/pulse/engine/chercheurGha.ts");
  const c1 = to1h(fill15m(raw.filter((x) => x.t < EXAMEN.fin)));
  const mk = (fee: number) => ({ name: "Perps AAA", product: "hl:AAA", symbol: "AAA", kind: "perps" as const, interval: "1h" as const, feePct: fee, hourlyCost: 0.00002, cap: 10 });
  const cand = { market: "Perps AAA", product: "hl:AAA", symbol: "AAA", kind: "perps" as const, interval: "1h" as const, family: "tendance" as never, params: plan.params as never };
  const a = simulate(cand, c1, mk(0.0007)).log.reduce((s, x) => s + x.pnlPct, 0), b = simulate(cand, c1, mk(0.0014)).log.reduce((s, x) => s + x.pnlPct, 0);
  assert.ok(b <= a);
  assert.ok(c1.every((x) => x.t < EXAMEN.fin));
});
