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
  const thin = traderView(row(1, { test: { trades: 20, returnPct: 1, maxDrawdownPct: 4 } }), []); // 0,05 % par trade < 3 × 0,14 %
  assert.equal(thin.edge, 0.5); assert.match(thin.why, /fois les frais/);
  assert.equal(traderView(row(1, { test: { trades: 2, returnPct: 40, maxDrawdownPct: 60 } }), []).dd, 0.5, "baisse très forte : ×0,5 au plus");
  assert.equal(traderView(row(1), [], 3).fig, 2); assert.equal(traderView(row(1), [], 0.1).fig, 0.5);
  const spotThin = traderView(row(1, { kind: "spot", test: { trades: 10, returnPct: 10, maxDrawdownPct: 0 } }), []); // 1 % par trade, frais spot 0,6 %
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
