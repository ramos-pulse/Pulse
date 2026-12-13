import { test } from "node:test";
import assert from "node:assert/strict";
import { diversify, meanTrade, neighbors, TRADER, traderView, type TraderRow } from "../supabase/functions/pulse/engine/trader.ts";

const row = (id: number, o: Partial<TraderRow> = {}): TraderRow => ({ id, market: "Perps ZEC", kind: "perps", family: "tendance", verdict: "prometteuse", test: { trades: 10, returnPct: 5, maxDrawdownPct: 4 }, ...o });

test("agent trader : robustesse, marge sur les frais, pire baisse, figure", () => {
  const all = [row(1), row(2), row(3, { verdict: "rejetée" }), row(4, { family: "squeeze" }), row(5, { market: "Perps SOL" }), row(6, { live: { failed: true } })];
  assert.equal(neighbors(all[0]!, all), 1, "seule la variante 2 compte (3 rejetée, 4 autre famille, 5 autre marché, 6 déçue en réel)");
  assert.equal(meanTrade(row(9, { test: { trades: 10, returnPct: 5 } })), 0.005);
  assert.equal(meanTrade(row(9, { test: { meanPct: 0.8, trades: 3, returnPct: 1 } })), 0.008, "meanPct prioritaire");
  assert.equal(meanTrade(row(9, { test: {} })), null);
  const isolated = traderView(row(1), [row(1)]), robust = traderView(row(1), [row(1), ...[2, 3, 4, 5, 6, 7, 8].map((i) => row(i))]);
  assert.equal(isolated.robust, 1); assert.equal(robust.robust, 1 + 0.1 * TRADER.maxNeighbors, "plafonné à 5 variantes");
  assert.match(isolated.why, /réglage isolé/);
  const thin = traderView(row(1, { test: { trades: 20, returnPct: 1, maxDrawdownPct: 4, movePct: 0.05 } }), []); // prix : 0,05 % par trade < 3 × 0,14 %
  assert.equal(thin.edge, 0.5); assert.match(thin.why, /le prix bouge en moyenne de 0\.05 % par trade, 0\.4 fois les frais aller-retour/);
  // 30/11 (correction) : sans mouvement de prix mesuré, pas de jugement sur les frais (avant : gain sur le capital comparé aux frais sur le prix)
  const old = traderView(row(1, { test: { trades: 20, returnPct: 1, maxDrawdownPct: 4 } }), []);
  assert.equal(old.edge, 1); assert.match(old.why, /pas encore mesurée/);
  assert.equal(traderView(row(1, { test: { trades: 2, returnPct: 40, maxDrawdownPct: 60 } }), []).dd, 0.5, "baisse très forte : ×0,5 au plus");
  assert.equal(traderView(row(1), [], 3).fig, 2); assert.equal(traderView(row(1), [], 0.1).fig, 0.5);
  const spotThin = traderView(row(1, { kind: "spot", test: { trades: 10, returnPct: 10, maxDrawdownPct: 0, movePct: 1 } }), []); // prix 1 % par trade, frais spot 0,6 %
  assert.ok(Math.abs(spotThin.edge - 0.01 / (3 * 0.006)) < 1e-9);
});

test("agent trader : diversification — au plus 40 % d'une famille, un par marché, les plans gardés restent", () => {
  const ranked = [...Array(12)].map((_, i) => ({ asset: `T${i}`, family: i < 10 ? "tendance" : "squeeze" }));
  const out = diversify(ranked, 10, (p) => p.asset, (p) => p.family);
  assert.deepEqual(out.slice(0, 6).map((p) => p.asset), ["T0", "T1", "T2", "T3", "T10", "T11"], "les autres familles passent avant la 5e « tendance »");
  assert.equal(out.length, 10, "places restantes complétées ensuite (pas moins de stratégies surveillées)");
  const kept = [{ asset: "K", family: "tendance" }, { asset: "L", family: "tendance" }, { asset: "M", family: "tendance" }, { asset: "N", family: "tendance" }, { asset: "O", family: "tendance" }];
  const out2 = diversify([{ asset: "K", family: "tendance" }, { asset: "P", family: "volume" }, { asset: "Q", family: "tendance" }], 10, (p) => p.asset, (p) => p.family, kept);
  assert.deepEqual(out2.map((p) => p.asset), ["K", "L", "M", "N", "O", "P", "Q"], "plans gardés conservés, doublon ignoré, autre famille d'abord");
});

import { equityFilter, mergeEq, sqnLabel, sqnOf, sqnOfList, sqnRank, sqnRisk, strategySqn, weakIsolated, weakIsolatedVeto } from "../supabase/functions/pulse/engine/trader.ts";
import { GATE } from "../supabase/functions/pulse/engine/selection.ts";

test("qualité (SQN de Van Tharp) : calcul, source réel/test, échelle, classement et taille", () => {
  assert.equal(sqnOf(1, 2, 4), null, "moins de 5 trades : inconnue");
  assert.equal(sqnOf(1, 2, 16), 2); assert.equal(sqnOf(1, 2, 400), 5, "n plafonné à 100");
  assert.equal(sqnOfList([1, 1, 1, 1]), null);
  assert.ok(Math.abs(sqnOfList([2, -1, 2, -1, 2, -1])! - Math.sqrt(6) * 0.5 / Math.sqrt(2.7)) < 0.01);
  assert.deepEqual(strategySqn({ test: { meanPct: 0.5, sdPct: 1, trades: 16 }, live: { trades: 12, sqn: 3.1 } }), { sqn: 3.1, from: "réel" });
  assert.deepEqual(strategySqn({ test: { meanPct: 0.5, sdPct: 1, trades: 16 }, live: { trades: 4, sqn: 3.1 } }), { sqn: 2, from: "test" }, "moins de 10 trades réels : le test");
  assert.equal(sqnRank(null), 1); assert.equal(sqnRank(-1), 0.6); assert.equal(sqnRank(1.6), 1); assert.equal(sqnRank(3), 1.2); assert.equal(sqnRank(6), 1.3); assert.equal(sqnRank(9), 0.9, "trop beau : suspect");
  assert.equal(sqnRisk(null), 1); assert.equal(sqnRisk(0), 0.5); assert.equal(sqnRisk(1.4), 0.5, "SQN < 1,5 : demi-mise"); assert.ok(sqnRisk(1.5) > 0.9); assert.equal(sqnRisk(1.6), 1); assert.equal(sqnRisk(4), 1.25); assert.equal(sqnRisk(6.5), 1.25); assert.equal(sqnRisk(8), 0.9);
  assert.equal(sqnLabel(2.5), "bonne"); assert.equal(sqnLabel(8), "trop belle (suspecte)");
  const v = traderView(row(1, { test: { trades: 16, returnPct: 8, meanPct: 0.5, sdPct: 1, maxDrawdownPct: 0 } }), []);
  assert.equal(v.sqn, 2); assert.match(v.why, /qualité bonne \(SQN 2\.0, test\)/);
});

test("filtre de courbe de capital (papier) : saute les trades quand la courbe est sous sa moyenne", () => {
  assert.equal(equityFilter([1, -1, 1]).skipped, 0, "pas assez d'historique : rien n'est sauté");
  // 11 gains puis une série de pertes : la courbe passe sous sa moyenne → les trades suivants sont sautés
  const pnls = [...Array(11).fill(1), -3, -3, -3, 2, -1];
  const f = equityFilter(pnls);
  assert.equal(f.trades, 16); assert.equal(f.pnlAll, 3);
  // trace : les 2 premières pertes passent (courbe encore au-dessus de sa moyenne), les 3 trades suivants sont sautés
  assert.deepEqual([f.skipped, f.skippedWins, f.skippedLosses, f.pnlFiltered], [3, 1, 2, 5]);
  assert.equal(f.skippedWins + f.skippedLosses, f.skipped);
  const m = mergeEq([f, f]); assert.equal(m.trades, 32); assert.equal(m.pnlAll, 6);
});

import { brainMult, extraSoftMult, EXTRA_SOFT, PLAN_RISK, loadPerpsConfig, loadConfig } from "../supabase/functions/pulse/engine/strategy.ts";

test("risque mis là où la stratégie est bonne : extra souple ciblé, plancher du cerveau, réglages gardés", () => {
  assert.equal(extraSoftMult(true, {}), EXTRA_SOFT.riskMult, "ne passe que grâce à l'extra souple : ÷2");
  assert.equal(extraSoftMult(true, { strict: 1 }), 1, "passe les critères normaux : risque plein");
  assert.equal(extraSoftMult(false, {}), 1);
  assert.equal(brainMult(0.36, {}), 0.36, "sans plancher : réduction du cerveau");
  assert.equal(brainMult(0.36, { floor: PLAN_RISK.floor }), 0.6, "bonne stratégie : pas sous 60 %");
  assert.equal(brainMult(1.2, { floor: 0.6 }), 1.2, "le plancher ne réduit jamais");
  assert.equal(brainMult(0.4, { floor: 5 }), 1, "plancher borné à 100 %");
  const P = { asset: "SOL", params: { breakout: 24, trailAtr: 3, minTrend: 1 }, interval: "15m", source: "x", score: 1, confidence: "nouvelle", strict: 1, floor: 0.6 };
  const p = loadPerpsConfig({ plans: [P] }).plans[0]!;
  assert.equal(p.strict, 1); assert.equal(p.floor, 0.6);
  const q = loadPerpsConfig({ plans: [{ ...P, strict: 0, floor: -1 }] }).plans[0]!;
  assert.equal(q.strict, undefined); assert.equal(q.floor, undefined);
  assert.ok(loadConfig({}) != null);
});

test("30/11 soir : stratégie faible ET isolée écartée, faible avec voisines gardée", () => {
  const mk = (id: number, market: string, sd: number) => ({ id, market, kind: "perps" as const, family: "tendance", verdict: "prometteuse", test: { trades: 20, meanPct: 1, sdPct: sd } });
  const weak = mk(1, "Perps AAA", 4); // SQN = √20 × 1 / 4 ≈ 1,1
  const good = mk(2, "Perps BBB", 1.5); // SQN ≈ 3
  assert.equal(weakIsolated(weak, [weak, good]), true);
  assert.equal(weakIsolated(good, [weak, good]), false);
  const twin = mk(3, "Perps AAA", 4);
  assert.equal(weakIsolated(weak, [weak, twin]), false, "une variante voisine tient : gardée (à demi-mise)");
});

// 13/12 (relecture du directeur, tour 2, correction 3) : la nouvelle porte n'est pas court-circuitée par weakIsolated.
test("13/12 — plan de la nouvelle porte, isolé, 10 trades réels, SQN réel 0,4 : gardé (seul demoted le retire)", () => {
  const row = (id: number, gate?: number) => ({ id, market: "Perps AAA", kind: "perps" as const, family: "tendance", verdict: "prometteuse",
    test: { trades: 60, meanPct: 1, sdPct: 2, ...(gate != null ? { gate } : {}) }, live: { trades: 10, sqn: 0.4 } });
  const neu = row(1, GATE.v), old = row(2);
  assert.equal(weakIsolated(neu, [neu]), true, "la règle seule l'aurait écarté");
  assert.equal(weakIsolatedVeto(neu, [neu]), false, "nouvelle porte : gardé");
  assert.equal(weakIsolatedVeto(old, [old]), true, "ancienne ligne : la règle s'applique toujours");
});
