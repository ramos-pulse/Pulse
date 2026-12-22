// 23/12 (T-N, brique 1, technicien) : socle commun des sources de signaux. Règles communes à toutes les sources
// (signal valide, un seul trade par marché, signaux opposés écartés, même événement = un seul pari, une position par côté
// et par heure) et sortie « fixe » (stop, objectif en R, barrière de temps). Fonctions pures, rien n'est branché en réel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SOURCES, signalWhy, pickSignals, fixedTarget, fixedExit, type SourceSignal } from "../supabase/functions/pulse/engine/sources.ts";

const H = 3_600_000;
const sig = (o: Partial<SourceSignal>): SourceSignal => ({ source: "cj", asset: "AAA", side: "long", entry: 1.02, stop: 0.99, targetR: 2, maxBars: 8, at: 10 * H, ...o });

test("T-N : un signal mal formé est refusé (stop du mauvais côté, R ≤ 0, barrière nulle, prix non fini)", () => {
  assert.equal(signalWhy(sig({})), null);
  assert.equal(signalWhy(sig({ side: "short", entry: 0.99, stop: 1.02 })), null);
  assert.ok(signalWhy(sig({ stop: 1.05 })));             // long avec stop au-dessus
  assert.ok(signalWhy(sig({ side: "short" })));          // short avec stop en dessous
  assert.ok(signalWhy(sig({ stop: 1.02 })));             // risque nul
  assert.ok(signalWhy(sig({ targetR: 0 })));
  assert.ok(signalWhy(sig({ maxBars: 0 })));
  assert.ok(signalWhy(sig({ entry: Number.NaN })));
  assert.ok(signalWhy(sig({ stop: Number.POSITIVE_INFINITY })));
});

test("T-N : marché déjà tenu → refusé, quelle que soit la source qui le tient", () => {
  const r = pickSignals([sig({ asset: "AAA" }), sig({ asset: "BBB", side: "short", entry: 0.99, stop: 1.02, source: "dp" })], { held: [{ asset: "AAA", side: "short" }], lastBySide: {}, now: 10 * H });
  assert.deepEqual(r.take.map((s) => s.asset), ["BBB"]);
  assert.equal(r.refused[0].s.asset, "AAA");
});

test("T-N : deux sources en sens opposés sur le même marché → aucune des deux", () => {
  const r = pickSignals([sig({ source: "cj" }), sig({ source: "dp", side: "short", entry: 0.99, stop: 1.02 })], { held: [], lastBySide: {}, now: 10 * H });
  assert.equal(r.take.length, 0);
  assert.equal(r.refused.length, 2);
});

test("T-N : même événement vu par C-J et D-P → un seul pari, la source prioritaire gagne (ordre fixé d'avance)", () => {
  const r = pickSignals([sig({ source: "dp", event: "pic-1" }), sig({ source: "cj", event: "pic-1" })], { held: [], lastBySide: {}, now: 10 * H });
  assert.deepEqual(r.take.map((s) => s.source), ["cj"]);
  assert.equal(SOURCES.priority[0], "cj");
});

test("T-N : une position par côté et par heure, toutes sources confondues (dans le lot et après la dernière entrée)", () => {
  const lot = [sig({ asset: "AAA", source: "dp" }), sig({ asset: "BBB", source: "cj" })];
  const r = pickSignals(lot, { held: [], lastBySide: {}, now: 10 * H });
  assert.deepEqual(r.take.map((s) => s.asset), ["BBB"]); // cj passe avant dp ; le 2e long du lot attend
  const r2 = pickSignals([sig({})], { held: [], lastBySide: { long: 10 * H - SOURCES.sideGapMs + 1 }, now: 10 * H });
  assert.equal(r2.take.length, 0);
  const r3 = pickSignals([sig({})], { held: [], lastBySide: { long: 10 * H - SOURCES.sideGapMs } , now: 10 * H });
  assert.equal(r3.take.length, 1);
  const r4 = pickSignals([sig({ side: "short", entry: 0.99, stop: 1.02 })], { held: [], lastBySide: { long: 10 * H }, now: 10 * H });
  assert.equal(r4.take.length, 1); // l'autre côté reste libre
});

test("T-N : source inconnue → refusée (une source s'ajoute à la liste d'avance, jamais en cours de route)", () => {
  const r = pickSignals([sig({ source: "nouvelle" })], { held: [], lastBySide: {}, now: 10 * H });
  assert.equal(r.take.length, 0);
});

test("T-N : objectif fixe = entrée ± R × risque", () => {
  assert.ok(Math.abs(fixedTarget("long", 1.02, 0.99, 2)! - 1.08) < 1e-12);
  assert.ok(Math.abs(fixedTarget("short", 0.99, 1.02, 2)! - 0.93) < 1e-12);
  assert.equal(fixedTarget("long", 1.02, 1.05, 2), null);
});

test("T-N : sortie fixe = stop d'abord, puis objectif, puis barrière de temps ; rien sinon", () => {
  const iv = 15 * 60_000;
  const p = { side: "long" as const, stop: 0.99, target: 1.08, openedAt: 0 };
  assert.equal(fixedExit(p, 1.03, 2 * iv, 8, iv), null);
  assert.equal(fixedExit(p, 0.99, 2 * iv, 8, iv), "stop_loss");
  assert.equal(fixedExit(p, 1.09, 2 * iv, 8, iv), "objectif");
  assert.equal(fixedExit(p, 1.03, 8 * iv, 8, iv), "temps");
  assert.equal(fixedExit(p, 0.98, 8 * iv, 8, iv), "stop_loss"); // le stop passe avant le temps
  const s = { side: "short" as const, stop: 1.02, target: 0.93, openedAt: 0 };
  assert.equal(fixedExit(s, 1.02, iv, 8, iv), "stop_loss");
  assert.equal(fixedExit(s, 0.93, iv, 8, iv), "objectif");
  assert.equal(fixedExit({ ...p, openedAt: Number.NaN }, 1.03, 99 * iv, 8, iv), null); // date inconnue : jamais de sortie au temps
});
