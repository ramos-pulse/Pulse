// 29/11 pièges du trading : anti-flambée (nouveaux tokens), vent du marché BTC (bot 2), données périmées (bot 1), journal des réglages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PUMP, pumpWait } from "../supabase/functions/pulse/engine/agents.ts";
import { applyTransfer, btcWind, windBlocks, WIND, trackPeak, trackTrough, type Candle } from "../supabase/functions/pulse/engine/strategy.ts";
import { isStale, STALE } from "../supabase/functions/pulse/engine/candles.ts";
import { settingChanges } from "../supabase/functions/pulse/engine/settingslog.ts";

const H = 3_600_000, M15 = 15 * 60_000, T0 = 1_800_000_000_000;

test("anti-flambée : pas d'achat dans les 5 premières minutes après le repérage", () => {
  const w = pumpWait({ p0: 1, t0: T0 }, null, T0 + 2 * 60_000);
  assert.ok(w); assert.equal(w!.until, T0 + PUMP.pauseMs); assert.match(w!.why, /j'attends 5 min/);
  assert.equal(pumpWait({ p0: 1, t0: T0 }, null, T0 + PUMP.pauseMs), null); // après la pause, sans prix : rien à redire
});
test("anti-flambée : encore +8 % ou plus depuis le repérage → repoussé de 2 min ; pause ou repli → achat permis", () => {
  const now = T0 + 10 * 60_000;
  const w = pumpWait({ p0: 1, t0: T0 }, 1.12, now);
  assert.ok(w); assert.equal(w!.until, now + PUMP.retryMs); assert.match(w!.why, /\+12\.0 %/);
  assert.equal(pumpWait({ p0: 1, t0: T0 }, 1.08, now), null);  // pile au seuil : permis
  assert.equal(pumpWait({ p0: 1, t0: T0 }, 1.03, now), null);  // pause
  assert.equal(pumpWait({ p0: 1, t0: T0 }, 0.95, now), null);  // petit repli
});
test("anti-flambée : repérage trop ancien ou inconnu → pas de référence", () => {
  assert.equal(pumpWait({ p0: 1, t0: T0 }, 3, T0 + PUMP.refMaxMs + 1), null);
  assert.equal(pumpWait({}, 3, T0), null);
  assert.equal(pumpWait({ t0: T0 }, 3, T0 + H), null); // pas de prix de repérage
});

const hourly = (closes: number[]): Candle[] => closes.map((c, i) => ({ t: i * H, o: c, h: c, l: c, c }));
test("vent du marché : variation du BTC sur les 4 dernières heures clôturées", () => {
  assert.equal(btcWind(hourly([100, 100, 100, 100, 97])), -3);
  assert.equal(btcWind(hourly([99, 100, 101, 102, 103, 102])), 2); // référence = 4 bougies avant la dernière
  assert.equal(btcWind(hourly([100, 99, 98, 97])), null);          // pas assez d'historique : pas de filtre
});
test("vent du marché : BTC −2 % → pas de long sur un altcoin ; +2 % → pas de short", () => {
  assert.match(windBlocks("LIT", "long", "squeeze", -2)!, /BTC a baissé de 2\.0 % en 4 h/);
  assert.equal(windBlocks("LIT", "short", "squeeze", -2), null);
  assert.match(windBlocks("NEAR", "short", "volume", 2.5)!, /BTC a monté de 2\.5 %/);
  assert.equal(windBlocks("NEAR", "long", "volume", 2.5), null);
  assert.equal(windBlocks("LIT", "long", "squeeze", -1.9), null); // en dessous du seuil
  assert.equal(windBlocks("LIT", "long", "squeeze", null), null); // BTC illisible : pas de filtre
});
test("vent du marché : le BTC lui-même et la famille « funding » ne sont pas filtrés", () => {
  assert.equal(windBlocks("BTC", "long", "tendance", -5), null);
  assert.equal(windBlocks("XMR", "long", "funding", -5), null);
  assert.deepEqual(WIND.exemptFamilies, ["funding"]);
});

test("données périmées : la dernière bougie clôturée doit être l'une des 2 attendues", () => {
  const now = 100 * M15 + 60_000; // bougie en cours : la 100e ; dernière clôturée attendue : la 99e
  const upTo = (n: number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: i * M15, o: 1, h: 1, l: 1, c: 1 }));
  assert.equal(isStale(upTo(100), "15m", now), false); // dernière = 99e
  assert.equal(isStale(upTo(99), "15m", now), false);  // une bougie de retard tolérée (source un peu lente)
  assert.equal(isStale(upTo(98), "15m", now), true);   // deux de retard : périmé
  assert.equal(isStale([], "15m", now), true);
  assert.equal(STALE.maxBars, 2);
});

test("journal des réglages : avant → après, en mots, sans les choix du pilote", () => {
  const ch = settingChanges({ status: "running", config: { extraSoft: false, lossPause: true, aggr: 2, plans: [1] } },
    { status: "paused", config: { extraSoft: true, lossPause: true, aggr: 3, plans: [2, 3] } });
  assert.deepEqual(ch, ["état du bot : en marche → en pause", "agressivité : 2 → 3", "extra souple : coupé → activé"]);
  assert.deepEqual(settingChanges({ status: "running", config: { a: 1 } }, { status: "running", config: { a: 1 } }), []);
  assert.deepEqual(settingChanges({ config: { nouveauReglage: 1 } }, { config: {} }), ["nouveauReglage : 1 → —"]);
  assert.deepEqual(settingChanges({ config: { breakerTrippedAt: null } }, { config: { breakerTrippedAt: 1, breakerBase: 20 } }), []); // coupe-circuit : interne
});

test("meilleur et pire prix d'une position : long et short", () => {
  let peak: number | undefined, trough: number | undefined;
  for (const px of [100, 97, 104, 99]) { peak = trackPeak("long", peak, 100, px); trough = trackTrough("long", trough, 100, px); }
  assert.equal(peak, 104); assert.equal(trough, 97);
  peak = trough = undefined;
  for (const px of [70.7, 71.5, 69.8, 70.4]) { peak = trackPeak("short", peak, 70.7, px); trough = trackTrough("short", trough, 70.7, px); }
  assert.equal(peak, 69.8); assert.equal(trough, 71.5); // short : le meilleur est le plus bas, le pire le plus haut
});

test("dépôt repéré en retard : seules les valeurs relevées avant lui sont décalées", () => {
  const at = Date.parse("2026-11-29T23:47:16Z");
  // p1 figé avant le dépôt (p2 créé avant lui) ; p2 créé avant mais remis à jour APRÈS le dépôt (p3 créé après) ; p3 = dernier
  const mem = { day: "2026-11-30", dayStartValue: 77.7, curve: [{ t: at - 7_200_000, v: 38.5 }, { t: at - 3_600_000, v: 77.7 }, { t: at + 600_000, v: 77.7 }],
    brain: { riskMult: 0.5, streak: 1, equityHigh: 40.77, trades: [{ asset: "LIT", pnlPct: 2, t: at - 2_000_000 }], benched: {}, preset: {}, disabled: {}, optimized: {} } } as never as Parameters<typeof applyTransfer>[0];
  applyTransfer(mem, 39.1, at);
  assert.equal(mem.dayStartValue, 77.7);            // journée commencée APRÈS le dépôt : déjà comprise
  assert.deepEqual(mem.curve!.map((p) => p.v), [77.6, 77.7, 77.7]); // seul le point figé avant le dépôt est décalé (pas de faux pic)
  assert.equal(Math.round(mem.brain!.equityHigh * 100) / 100, 79.87); // plus haut d'avant le dépôt, décalé
  const live = { day: "2026-11-30", dayStartValue: 40, curve: [], brain: { riskMult: 1, streak: 0, equityHigh: 41, trades: [], benched: {}, preset: {}, disabled: {}, optimized: {} } } as never as Parameters<typeof applyTransfer>[0];
  applyTransfer(live, 10, Date.parse("2026-11-30T10:00:00Z")); // repéré tout de suite : comme avant
  assert.equal(live.dayStartValue, 50); assert.equal(live.brain!.equityHigh, 51);
});
