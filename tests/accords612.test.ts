// Accords du 6/12 (réunion de 17:45) : un test par point, écrit avant chaque correctif.
import { test } from "node:test";
import assert from "node:assert/strict";
import { exitRecord } from "../supabase/functions/pulse/engine/strategy.ts";
import { exitPxAfterHalf } from "../supabase/functions/pulse/engine/perpsHl.ts";

test("P4 : prix de la moitié séparé du prix de sortie final", () => {
  // moitié 5 à 1,02 puis reste 5 à 0,99 : Hyperliquid donne une moyenne de 1,005 sur 10
  const px = exitPxAfterHalf(1.005, 10, 1.02, 5);
  assert.ok(Math.abs(px - 0.99) < 1e-9);
  const r = exitRecord({ side: "long", entry: 1, initialRisk: 0.01, openedAt: 1, halfPx: 1.02 }, px) as { sorties: { moitie_px?: number; sortie: number } };
  assert.equal(r.sorties.moitie_px, 1.02);
  assert.ok(Math.abs(r.sorties.sortie - 0.99) < 1e-9);
  // sans moitié, ou tailles incohérentes : la moyenne reste telle quelle
  assert.equal(exitPxAfterHalf(1.005, 10, undefined, undefined), 1.005);
  assert.equal(exitPxAfterHalf(1.005, 5, 1.02, 5), 1.005);
  assert.equal(exitPxAfterHalf(1.005, undefined, 1.02, 5), 1.005);
  assert.equal(exitPxAfterHalf(null, 10, 1.02, 5), null);
  assert.equal((exitRecord({ side: "long", entry: 1, initialRisk: 0.01 }, 0.99) as { sorties: Record<string, unknown> }).sorties.moitie_px, undefined);
});
