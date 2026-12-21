import { test } from "node:test";
import assert from "node:assert/strict";
import { GATE, GATE_V1, gateOk, liveFailed, porteModeOf, v1Promising } from "../supabase/functions/pulse/engine/selection.ts";

// 21/12 (décision A de Ramos, 06:58) : mode « porte v1 » réglable par app_kv « porte_mode », retour possible en v2.
const row = (o: { verdict?: string; tt?: number; tpf?: number; trpf?: number; won?: number; gate?: number; luck?: number; paper?: { trades: number; meanPct: number }; live?: { failed?: boolean; demoted?: boolean } } = {}) => ({
  verdict: o.verdict ?? "à surveiller",
  train: { profitFactor: o.trpf ?? 1.3 },
  test: { trades: o.tt ?? 12, profitFactor: o.tpf ?? 1.5, periodsWon: o.won ?? 2, gate: o.gate ?? GATE.v, luck: o.luck ?? 0.4, ...(o.paper ? { paper: o.paper } : {}) },
  live: o.live ?? null,
});

test("porte_mode : v2 par défaut, v1 seulement si demandé explicitement", () => {
  assert.equal(porteModeOf(undefined), "v2");
  assert.equal(porteModeOf(null), "v2");
  assert.equal(porteModeOf({}), "v2");
  assert.equal(porteModeOf({ mode: "V1 " }), "v2"); // pas de tolérance : une faute de frappe garde la porte stricte
  assert.equal(porteModeOf({ mode: "n'importe" }), "v2");
  assert.equal(porteModeOf({ mode: "v2" }), "v2");
  assert.equal(porteModeOf({ mode: "v1" }), "v1");
  assert.equal(porteModeOf("v1"), "v1");
});

test("porte v1 : critères d'avant le 13/12 (8 trades de test, PF test ≥ 1,3, PF entraînement ≥ 1,15, 2 tiers gagnés)", () => {
  assert.deepEqual(GATE_V1, { minTestTrades: 8, minTestPF: 1.3, minTrainPF: 1.15, minPeriodsWon: 2 });
  assert.equal(v1Promising(row()), true);
  assert.equal(v1Promising(row({ tt: 7 })), false);
  assert.equal(v1Promising(row({ tpf: 1.29 })), false);
  assert.equal(v1Promising(row({ trpf: 1.14 })), false);
  assert.equal(v1Promising(row({ won: 1 })), false);
  assert.equal(v1Promising(row({ verdict: "rejetée" })), false);
  assert.equal(v1Promising(row({ verdict: "périmée" })), false);
  assert.equal(v1Promising(row({ verdict: "déçue en réel" })), false);
  assert.equal(v1Promising(row({ verdict: "prometteuse" })), true);
});

test("gateOk : v2 = gatePassed inchangé ; v1 = v1Promising, sans papier v2 ni 50 trades", () => {
  const v1Only = row();                                   // 12 trades de test, pas de papier : refusé en v2, accepté en v1
  assert.equal(gateOk(v1Only, "v2"), false);
  assert.equal(gateOk(v1Only, "v1"), true);
  const v2Full = row({ verdict: "prometteuse", tt: 60, luck: 0.05, paper: { trades: 20, meanPct: 0.1 } });
  assert.equal(gateOk(v2Full, "v2"), true);
  assert.equal(gateOk(v2Full, "v1"), true);
});

test("gateOk v1 : toutes les protections du réel restent (échouée ou déclassée = refusée)", () => {
  assert.equal(gateOk(row({ live: { failed: true } }), "v1"), false);
  assert.equal(gateOk(row({ live: { demoted: true } }), "v1"), false);
});

test("liveFailed : en v1, l'ancien abandon rapide (PF < 0,8 dès 6 trades) s'ajoute au déclassement ; v2 inchangé", () => {
  assert.equal(liveFailed(true, false, GATE.v), false);           // v2 : seul le déclassement
  assert.equal(liveFailed(true, false, GATE.v, "v2"), false);
  assert.equal(liveFailed(true, false, GATE.v, "v1"), true);      // v1 : jamais plus souple que la v1 d'avant
  assert.equal(liveFailed(false, true, GATE.v, "v1"), true);
  assert.equal(liveFailed(false, false, GATE.v, "v1"), false);
});

test("weakIsolatedVeto : en porte v1, faible ET isolée est de nouveau écartée (comme avant le 13/12) ; v2 inchangé", async () => {
  const { weakIsolatedVeto } = await import("../supabase/functions/pulse/engine/trader.ts");
  const r = { id: 1, market: "Perps AAA", kind: "perps" as const, family: "tendance", verdict: "prometteuse",
    test: { trades: 60, meanPct: 1, sdPct: 2, gate: GATE.v }, live: { trades: 10, sqn: 0.4 } };
  assert.equal(weakIsolatedVeto(r, [r]), false);
  assert.equal(weakIsolatedVeto(r, [r], "v2"), false);
  assert.equal(weakIsolatedVeto(r, [r], "v1"), true);
});
