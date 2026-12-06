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

import { snapPush, SNAPS } from "../supabase/functions/pulse/engine/strategy.ts";
import { manualView } from "../supabase/functions/pulse/engine/exitlab.ts";

test("accord 9 + P2 étape 1 : une fermeture à la main donne R, part rendue, heure et élan ; instantanés limités à 48", () => {
  const M = 60_000, t0 = Date.UTC(2026, 11, 6, 10);
  let snaps: [number, number][] | undefined;
  snaps = snapPush(snaps, t0, 1.0);
  snaps = snapPush(snaps, t0 + 5 * M, 1.01); // moins de 15 min : ignoré
  assert.equal(snaps.length, 1);
  for (let i = 1; i <= 100; i++) snaps = snapPush(snaps, t0 + i * 15 * M, 1 + i / 1000);
  assert.equal(snaps.length, SNAPS.max);
  assert.equal(SNAPS.max, 48);
  const before = snaps; snaps = snapPush(snaps, t0 + 200 * 15 * M, 2);
  assert.equal(snaps, before, "arrêt à 48, rien d'autre ne change");
  // long entré à 1, risque 0,01, pic à 1,05 (5 R), fermé à la main à 1,03 (3 R) à 14 h 30 UTC
  const now = Date.UTC(2026, 11, 6, 14, 30);
  const s = [[now - 2 * 3_600_000, 1.04], [now - 75 * M, 1.045], [now - 30 * M, 1.035]] as [number, number][];
  const r = exitRecord({ side: "long", entry: 1, initialRisk: 0.01, openedAt: t0, peak: 1.05, snaps: s }, 1.03, now) as { sorties: Record<string, unknown> };
  assert.ok(Math.abs((r.sorties.r_atteint as number) - 3) < 1e-9);
  assert.ok(Math.abs((r.sorties.rendu as number) - 0.4) < 1e-9);
  assert.equal(r.sorties.heure, 14);
  assert.ok(Math.abs((r.sorties.elan as number) - (3 - 4.5)) < 1e-9, "élan = R de sortie − R il y a au moins 1 h");
  assert.equal((r.sorties.instantanes as unknown[]).length, 3);
  // sans pic ni instantanés : pas d'erreur, valeurs vides
  const r2 = exitRecord({ side: "short", entry: 1, initialRisk: 0.01 }, 1.01, now) as { sorties: Record<string, unknown> };
  assert.equal(r2.sorties.r_atteint, -1);
  assert.equal(r2.sorties.rendu, null);
  assert.equal(r2.sorties.elan, null);
  // exit_lab.manuel : lecture seule, seulement les fermetures à la main
  const v = manualView([
    { id: 1, reason: "fermeture_manuelle", created_at: "2026-12-06T14:30:00Z", detail: { sorties: r.sorties } },
    { id: 2, reason: "stop_loss", created_at: "2026-12-06T15:00:00Z", detail: { sorties: r.sorties } },
    { id: 3, reason: "fermeture_manuelle", created_at: "2026-12-06T16:00:00Z", detail: null },
  ]);
  assert.equal(v.n, 2);
  assert.equal(v.mesurees, 1);
  assert.ok(Math.abs((v.r_moy as number) - 3) < 1e-9);
  assert.deepEqual(v.derniers.map((x) => x.id), ["3", "1"], "plus récente d'abord");
});

import { loadPerpsConfig, perpsConfigNote } from "../supabase/functions/pulse/engine/strategy.ts";

test("accord 12 : la notification du réglage perps dit que le levier max est ignoré sur Hyperliquid", () => {
  const txt = perpsConfigNote(loadPerpsConfig({ maxLev: 5 }));
  assert.match(txt, /levier max x5 \(ignoré sur Hyperliquid : levier automatique tiré du stop\)/);
  assert.match(txt, /^Bot perps : agressivité /);
});

import { closeFailAlert, CLOSE_FAIL } from "../supabase/functions/pulse/engine/perpsHl.ts";

test("T1 : alerte « fermeture refusée » au 1er refus, puis une toutes les 30 min, avec le nombre d'essais", () => {
  const M = 60_000, t0 = Date.UTC(2026, 11, 6, 12);
  const p: { closeFailAt?: number; closeFails?: number } = {};
  const sent = [0, 1, 2].map((i) => closeFailAlert(p, t0 + i * M)).filter((x) => x != null);
  assert.deepEqual(sent, [1], "3 refus en 3 min → 1 alerte (1er essai)");
  assert.equal(p.closeFails, 3);
  assert.equal(closeFailAlert(p, t0 + 31 * M), 4, "31 min plus tard → 2e alerte, 4 essais");
  assert.equal(closeFailAlert(p, t0 + 32 * M), null);
  assert.equal(CLOSE_FAIL.everyMs, 30 * M);
});

import { demotedTwin, TWIN } from "../supabase/functions/pulse/engine/trader.ts";

test("P1 : pas de retour d'un marché déclassé (jumeau « déçue en réel » de moins de 14 jours)", () => {
  const D = 86_400_000, now = Date.UTC(2026, 12 - 1, 6, 18);
  const r = { id: 25315, market: "Perps ENA", kind: "perps" as const, family: "tendance", interval: "15m" };
  const twin = (daysAgo: number, o: Record<string, unknown> = {}) => ({ id: 16329, market: "Perps ENA", kind: "perps" as const, family: "tendance", interval: "15m", verdict: "déçue en réel", live: { lastAt: new Date(now - daysAgo * D).toISOString() }, ...o });
  assert.equal(TWIN.days, 14);
  assert.equal(demotedTwin(r, [twin(2)], now), 16329, "écartée : jumeau déçu depuis 2 jours");
  assert.equal(demotedTwin(r, [twin(15)], now), null, "acceptée après 15 jours");
  assert.equal(demotedTwin(r, [twin(2, { interval: "1h" })], now), null, "autre intervalle");
  assert.equal(demotedTwin(r, [twin(2, { family: "squeeze" })], now), null, "autre famille");
  assert.equal(demotedTwin(r, [twin(2, { market: "Perps SOL" })], now), null, "autre marché");
  assert.equal(demotedTwin(r, [twin(2, { verdict: "prometteuse" })], now), null, "jumeau non déçu");
  assert.equal(demotedTwin(r, [twin(2, { id: 25315 })], now), null, "elle-même ne compte pas");
  assert.equal(demotedTwin(r, [twin(2, { live: null })], now), null, "sans date de dernier trade réel : pas d'exclusion");
  assert.equal(demotedTwin({ ...r, interval: null }, [twin(2, { interval: "1h" })], now), 16329, "intervalle absent = 1 h");
});
