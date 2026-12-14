// 13/12 (go de Ramos 09:10, consigne 2 du défi) : ligne rouge du bot 2 — fonctions pures. Prix et montants inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LIGNE_ROUGE, liqBeyondStop, redLineFloor, redLineHit, redLineRoom } from "../supabase/functions/pulse/engine/ligneRouge.ts";
import { hlSafeLeverage } from "../supabase/functions/pulse/engine/perpsHl.ts";
import { loadPerpsConfig } from "../supabase/functions/pulse/engine/strategy.ts";

test("ligne rouge : seuil par défaut, réglable, 0 = coupée, valeur absurde → défaut", () => {
  assert.equal(LIGNE_ROUGE.defaultUsd, 30);
  assert.equal(loadPerpsConfig({}).redLineUsd, 30);
  assert.equal(loadPerpsConfig({ redLineUsd: 45 }).redLineUsd, 45);
  assert.equal(loadPerpsConfig({ redLineUsd: 0 }).redLineUsd, 0);
  assert.equal(loadPerpsConfig({ redLineUsd: -3 }).redLineUsd, 30);
  assert.equal(loadPerpsConfig({ redLineUsd: "abc" }).redLineUsd, 30);
});

test("ligne rouge : seuil décalé par les dépôts et retraits faits après l'installation (ni gain ni perte)", () => {
  assert.equal(redLineFloor(30, undefined), 30);
  assert.equal(redLineFloor(30, 20), 50); // dépôt : le seuil monte d'autant
  assert.equal(redLineFloor(30, -50), 0); // retrait plus grand que le seuil : jamais négatif
  assert.equal(redLineFloor(0, 20), 0); // ligne coupée : reste coupée
});

test("ligne rouge (a) : place de risque pour une nouvelle entrée = (capital − seuil − 1,5 × risque ouvert) ÷ 1,5", () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
  near(redLineRoom({ value: 100, equity: 100, openRiskUsd: 0, floor: 30 }), 70 / 1.5 / 100);
  near(redLineRoom({ value: 100, equity: 100, openRiskUsd: 20, floor: 30 }), (100 - 30 - 30) / 1.5 / 100);
  near(redLineRoom({ value: 100, equity: 80, openRiskUsd: 0, floor: 30 }), 70 / 1.5 / 80); // coffre exclu : fraction du capital tradable
  assert.equal(redLineRoom({ value: 31, equity: 31, openRiskUsd: 2, floor: 30 }), 0); // risque ouvert déjà au-delà
  assert.equal(redLineRoom({ value: 25, equity: 25, openRiskUsd: 0, floor: 30 }), 0);
  assert.equal(redLineRoom({ value: 100, equity: 100, openRiskUsd: 0, floor: 0 }), Infinity); // ligne coupée
  assert.equal(redLineRoom({ value: 100, equity: 0, openRiskUsd: 0, floor: 30 }), 0);
});

test("ligne rouge (c) : capital ≤ seuil → tout fermer ; capital lu à 0 → confirmé au passage suivant", () => {
  assert.equal(redLineHit(25, 30, 0), "close");
  assert.equal(redLineHit(30, 30, 0), "close"); // ≤ : le seuil pile déclenche
  assert.equal(redLineHit(30.01, 30, 0), null);
  assert.equal(redLineHit(0, 30, 0), "watch"); // lecture suspecte : on attend une 2e lecture
  assert.equal(redLineHit(0, 30, 1), "close");
  assert.equal(redLineHit(NaN, 30, 0), "watch");
  assert.equal(redLineHit(10, 0, 0), null); // ligne coupée
});

test("ligne rouge (c), 14/12 : registre illisible → attendre 2 passages avant de tout fermer", () => {
  assert.equal(redLineHit(25, 30, 0, false), "watch");
  assert.equal(redLineHit(25, 30, 1, false), "watch");
  assert.equal(redLineHit(25, 30, 2, false), "close");
  assert.equal(redLineHit(31, 30, 5, false), null);
  assert.equal(redLineHit(0, 30, 1, false), "close"); // capital lu à 0 : règle inchangée
  assert.equal(redLineHit(25, 30, 0, true), "close"); // registre lu : fermeture immédiate, inchangée
});

test("ligne rouge (b) : liquidation au-delà du stop (avec 1,5 × la distance), sinon refus", () => {
  for (const dist of [0.005, 0.01, 0.03, 0.08, 0.2]) for (const maxLev of [3, 10, 20, 40, 50]) {
    const lev = Math.max(1, Math.min(maxLev, Math.floor(hlSafeLeverage(dist, maxLev))));
    assert.ok(liqBeyondStop(dist, lev, maxLev), `levier tiré du stop toujours accepté (dist ${dist}, x${lev}/${maxLev})`);
  }
  assert.equal(liqBeyondStop(0.03, 40, 50), false); // x40 : liquidation vers −1,5 %, avant un stop à −3 %
  assert.equal(liqBeyondStop(0.7, 1, 50), false); // stop plus loin que la liquidation possible
  assert.equal(liqBeyondStop(0, 5, 50), false); // distance invalide
});
