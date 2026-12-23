import { test } from "node:test";
import assert from "node:assert/strict";
import { V1_COUPE, rNetOf, riskUsdOf, v1CoupeEtat, v1Depuis } from "../supabase/functions/pulse/engine/selection.ts";

// 23/12 (technicien, D-M du directeur, accord des quatre) : coupe-circuit global de la porte v1. Quand la somme des R réels,
// frais compris, des trades « v1 #id » depuis l'allumage atteint −5 R, le pilote remet la porte en v2, une seule fois.
// Montants inventés.
const t = (src: string, pnl: number | null, d: Record<string, unknown> = {}, at = "2026-12-22T10:00:00Z", reason = "stop_hl") =>
  ({ bot: "perps", source: src, symbol: "AAA", pnl_usd: pnl, reason, created_at: at, detail: d });

test("D-M : R réel frais compris = résultat ÷ risque en $ ; sans risque en $, repli sur r_atteint", () => {
  assert.equal(rNetOf(t("v1 #3 · Perps AAA", -1.1, { risque_usd: 1, sorties: { r_atteint: -1 } })), -1.1, "frais compris");
  assert.equal(rNetOf(t("v1 #3 · Perps AAA", -1.1, { sorties: { r_atteint: -1 } })), -1, "repli r_atteint");
  assert.equal(rNetOf(t("v1 #3 · Perps AAA", 2, { risque_usd: 0 })), null, "risque nul : inconnu");
  assert.equal(rNetOf(t("v1 #3 · Perps AAA", null, { risque_usd: 1 })), null, "trade non clôturé");
});

test("D-M : risque en $ = écart du stop initial × taille entière (moitié vendue comprise)", () => {
  assert.equal(riskUsdOf({ initialRisk: 0.5, coinSize: 2 }), 1);
  assert.equal(riskUsdOf({ initialRisk: 0.5, coinSize: 1, halfSz: 1 }), 1, "moitié vendue rajoutée");
  assert.equal(riskUsdOf({ initialRisk: 0.5 }), null);
  assert.equal(riskUsdOf(undefined), null);
  assert.equal(riskUsdOf({ initialRisk: 0.5, coinSize: 2, halfSz: 1, riskUsd: 1 }), 1, "risque figé à l'ouverture prioritaire");
});

test("D-M : seuls les trades « v1 #id » clôturés depuis l'allumage comptent ; partielles fusionnées ; coupe à −5 R", () => {
  const depuis = "2026-12-21T06:58:00Z";
  const rows = [
    t("v1 #3 · Perps AAA", -2, { risque_usd: 1 }),
    t("v1 #4 · Perps BBB", -1.5, { risque_usd: 1 }, "2026-12-22T11:00:00Z"),
    t("chercheur #9 · Perps AAA", -10, { risque_usd: 1 }), // porte v2 : hors compte
    t("essai #26492 · Perps AAVE", -10, { risque_usd: 1 }), // essai : hors compte
    t("v1 #3 · Perps AAA", -10, { risque_usd: 1 }, "2026-12-20T10:00:00Z"), // avant l'allumage
    t("v1 #3 · Perps AAA", null, {}, "2026-12-22T12:00:00Z"), // ouverture
  ];
  let e = v1CoupeEtat(rows, depuis);
  assert.deepEqual([e.n, e.sumR, e.coupe], [2, -3.5, false]);
  // partielle (+0,5 $) puis fermeture (−2 $) du même trade : un seul trade à −1,5 R
  rows.push(t("v1 #5 · Perps CCC", 0.5, {}, "2026-12-22T13:00:00Z", "partielle"), t("v1 #5 · Perps CCC", -2, { risque_usd: 1 }, "2026-12-22T14:00:00Z"));
  e = v1CoupeEtat(rows, depuis);
  assert.deepEqual([e.n, e.sumR, e.coupe], [3, -5, true], "−5 R tout juste : coupe");
  assert.equal(V1_COUPE.r, -5);
});

test("D-M : une seule coupe par allumage — après une coupe, le compte repart de la coupe ; « depuis » d'un réglage objet prime", () => {
  assert.equal(v1Depuis("v1", null), V1_COUPE.debut, "réglage simple : allumage du 21/12");
  assert.equal(v1Depuis({ mode: "v1", depuis: "2026-12-24T00:00:00Z" }, null), "2026-12-24T00:00:00Z");
  assert.equal(v1Depuis("v1", { at: "2026-12-25T00:00:00Z" }), "2026-12-25T00:00:00Z", "rallumée après une coupe : comptée depuis la coupe");
  assert.equal(v1Depuis({ mode: "v1", depuis: "2026-12-26T00:00:00Z" }, { at: "2026-12-25T00:00:00Z" }), "2026-12-26T00:00:00Z");
  assert.equal(v1Depuis({ mode: "v1", depuis: "n'importe quoi" }, null), V1_COUPE.debut, "date illisible : allumage du 21/12");
});

