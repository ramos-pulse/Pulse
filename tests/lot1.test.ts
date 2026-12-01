// 1/12 : lot 1 décidé en réunion directeur / technicien (stop jamais éloigné à la prolongation, taille minimale d'ordre,
// demandes de fermeture lues au bon endroit). Aucune requête réelle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { keepStop } from "../supabase/functions/pulse/engine/setups.ts";
import { minOrderSize } from "../supabase/functions/pulse/engine/hyperliquid.ts";
import { exitRecord, loadMemory, migratePositions } from "../supabase/functions/pulse/engine/strategy.ts";

test("prolongation (bug 2) : le stop ne peut que se rapprocher du prix", () => {
  // exemple du technicien : long à 100, stop à 98 ; à la prolongation le nouveau signal propose 95,5 → le stop reste à 98
  assert.equal(keepStop("long", 98, 95.5), 98);
  assert.equal(keepStop("long", 98, 99), 99);    // plus serré : accepté
  assert.equal(keepStop("short", 102, 104.5), 102);
  assert.equal(keepStop("short", 102, 101), 101);
  assert.equal(keepStop("long", null, 97), 97);   // pas de stop connu : on prend le nouveau
});

test("taille minimale d'un ordre Hyperliquid : toujours ≥ 10 $ après arrondi", () => {
  for (const [px, d] of [[3.2419, 1], [100, 3], [0.00001234, 0], [389.4, 2], [61234, 5]] as [number, number][]) {
    const sz = minOrderSize(px, d);
    assert.ok(sz * px >= 10, `${px} : ${sz} → ${sz * px}`);
    assert.ok(sz * px < 10.2 + px * 10 ** -d + 1e-9, `${px} : pas plus d'un pas au-dessus de 10,2 $`);
  }
});

test("détail de fermeture : prolongations et stop le plus éloigné en R enregistrés", () => {
  const r = exitRecord({ side: "long", entry: 100, initialRisk: 2, prolongs: 2, worstStopR: 1 }, 103) as Record<string, unknown>;
  assert.equal(r.prolongations, 2); assert.equal(r.stop_pire_R, 1);
  assert.ok(!("prolongations" in (exitRecord({ side: "long", entry: 100, initialRisk: 2 }, 103) as object)));
});

test("bouton « Fermer ce trade » : la position est trouvée dans la mémoire du bot (price_history), pas dans une colonne absente", () => {
  // même lecture que la route /api/close-position corrigée
  const bot = { kind: "perps", price_history: { v: 3, positions: { NEAR: { key: "NEAR", symbol: "NEAR", side: "long", entry: 3.2419 } } } };
  const find = (key: string) => Object.values(migratePositions(loadMemory(bot.price_history), bot as never)).find((p) => p.key === key);
  assert.equal(find("NEAR")?.symbol, "NEAR");
  assert.equal(find("XMR"), undefined);
  assert.equal((bot as { positions?: unknown }).positions, undefined); // l'ancienne lecture renvoyait toujours « position plus ouverte »
});
