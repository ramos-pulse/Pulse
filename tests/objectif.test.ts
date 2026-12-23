import { test } from "node:test";
import assert from "node:assert/strict";
import { OBJECTIF, objectifDefi } from "../supabase/functions/pulse/engine/objectif.ts";

// 23/12 : objectif validé par Ramos — 30 trades réels, PF ≥ 1,2 frais compris, baisse entre deux sommets ≤ 15 %, sans panne.
// Prix et montants inventés (dépôt public).
const T0 = OBJECTIF.depuis;
const at = (h: number) => new Date(T0 + h * 3_600_000).toISOString();
const close = (h: number, pnl: number, source: string | null = "chercheur #11 · Perps AAA", reason = "stop_hl") =>
  ({ bot: "perps", action: "close", source, asset: "AAA", reason, pnl_usd: pnl, created_at: at(h) });

test("objectif : ne compte que les trades réels du bot 2 depuis la date de départ (ni essai, ni manuel, ni avant, ni bot 1)", () => {
  const rows = [
    close(1, 2), close(2, -1, "v1 #12 · Perps BBB"),
    close(3, 5, "essai #26492 · Perps AAVE"),   // essai : ne valide rien
    close(4, 5, null),                          // fermeture manuelle / position non suivie
    close(-5, 9),                               // avant le départ
    { ...close(5, 9), bot: "spot" },            // bot 1
    { ...close(6, 9), action: "open", pnl_usd: null },
  ];
  const o = objectifDefi(rows, 100);
  assert.equal(o.trades, 2);
  assert.equal(o.pf, 2);
  assert.equal(o.pret, false);
  assert.match(o.manque.join(" "), /28 trades/);
});

test("objectif : la prise partielle est fusionnée avec sa fermeture (un trade, pas deux)", () => {
  const rows = [
    { bot: "perps", action: "partial", source: "chercheur #11 · Perps AAA", asset: "AAA", reason: "prise de bénéfices partielle", pnl_usd: 3, created_at: at(1) },
    close(2, -1),
  ];
  const o = objectifDefi(rows, 100);
  assert.equal(o.trades, 1);
  assert.equal(o.pf, 99); // +2 net, aucune perte
});

test("objectif : baisse maximale entre deux sommets, sur le capital de départ + les résultats", () => {
  // 100 → 110 (sommet) → 92 (−16,4 %) → 120
  const o = objectifDefi([close(1, 10), close(2, -18), close(3, 28)], 100);
  assert.equal(o.ddPct, 16.4);
  assert.match(o.manque.join(" "), /baisse/);
  assert.equal(objectifDefi([close(1, 10)], null).ddPct, null);
  assert.match(objectifDefi([close(1, 10)], null).manque.join(" "), /capital/);
});

test("objectif : prêt seulement avec 30 trades, PF ≥ 1,2, baisse ≤ 15 % et aucune panne", () => {
  const rows = Array.from({ length: 30 }, (_, i) => close(i + 1, i % 2 ? -1 : 1.3)); // PF 1,3
  const ok = objectifDefi(rows, 100, { pannes: 0 });
  assert.deepEqual([ok.trades, ok.pf, ok.pret], [30, 1.3, true]);
  assert.equal(objectifDefi(rows, 100, { pannes: 1 }).pret, false);
  const faible = Array.from({ length: 30 }, (_, i) => close(i + 1, i % 2 ? -1 : 1.1)); // PF 1,1
  assert.equal(objectifDefi(faible, 100, { pannes: 0 }).pret, false);
  assert.equal(objectifDefi(rows, 100).pret, false); // pannes non mesurées : jamais prêt
  assert.equal(objectifDefi(rows.slice(0, 29), 100, { pannes: 0 }).pret, false);
});
