// 13/12 (go de Ramos 09:10) : rejeu v2 — calage sur les trades réels, variante « nuit », sorties ech1 / tp30 / tp22 sur les bougies.
// Prix inventés, aucune donnée réelle.
import test from "node:test";
import assert from "node:assert/strict";
import { calage, colLev, replayPlan, variantOf, VARIANTS, type RealTrade, type ReplayPlan, type ReplayTrade, type Variant } from "../supabase/functions/pulse/engine/rejeu.ts";
import { reelsFrom } from "../scripts/rejeu-entrees.ts";
import type { Candle, Signal } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, T0 = Date.UTC(2026, 0, 5);
const flat = (n: number, px = 100): Candle[] => Array.from({ length: n }, (_, k) => ({ t: T0 + k * H, o: px, h: px + 0.2, l: px - 0.2, c: px }));
const FUND: ReplayPlan = { asset: "TEST", family: "funding", params: { level: 0.00004, stopAtr: 2, hold: 48 }, interval: "1h" };
const sigAt = (at: number, side: "long" | "short" = "long"): Variant["signal"] => (win) => {
  const last = win.at(-1)!, s = side === "long" ? 1 : -1;
  return (last.t === T0 + at * H ? { side, reason: "test", price: last.c, atr: 1, stop: last.c - 2 * s, target: last.c + 40 * s, candleTime: last.t, score: 1 } : { side: null, reason: "", price: last.c, atr: 0, stop: 0, candleTime: last.t, score: 0 }) as Signal;
};
const withSig = (id: string, at: number): Variant => ({ ...variantOf(id)!, signal: sigAt(at) });

test("rejeu v2 : variantes prêtes (nuit, ech1, tp30, tp22) à côté des anciennes", () => {
  for (const id of ["base", "confirm2", "tendance4h", "nuit", "ech1", "tp30", "tp22"]) assert.ok(VARIANTS.some((v) => v.id === id), id);
  assert.deepEqual(variantOf("ech1")!.exit, { tpCol: 0.3, lockAtCol: 0.1, lockCol: 0.03 });
  assert.deepEqual(variantOf("tp22")!.exit, { tpCol: 0.22 });
});

test("rejeu v2 : nuit — aucune entrée décidée entre 00 h et 08 h UTC", () => {
  // bougie 410 = 02:00 UTC, close à 03:00 → refusée ; bougie 420 = 12:00 UTC, close à 13:00 → acceptée
  assert.equal(new Date(T0 + 411 * H).getUTCHours(), 3); assert.equal(new Date(T0 + 421 * H).getUTCHours(), 13);
  // 520 bougies : la position (durée 48 h) se ferme avant la fin des données
  assert.equal(replayPlan(FUND, flat(520), { feePct: 0, el: false }, withSig("nuit", 410)).length, 0);
  assert.equal(replayPlan(FUND, flat(520), { feePct: 0, el: false }, { ...variantOf("base")!, signal: sigAt(410) }).length, 1, "la base, elle, entre");
  assert.equal(replayPlan(FUND, flat(520), { feePct: 0, el: false }, withSig("nuit", 420)).length, 1);
});

test("rejeu v2 : levier tiré du stop comme en réel, % du collatéral pour 1 R", () => {
  const k = colLev(100, 2, 20); // stop à 2 %
  assert.equal(k.lev, 11); assert.ok(Math.abs(k.colPerR - 0.22) < 1e-9);
  assert.equal(colLev(100, 2, 5).lev, 5); // plafonné par le marché
});

test("rejeu v2 : tp22 — objectif à +22 % du collatéral touché pendant la bougie", () => {
  const c = flat(460); c[425] = { ...c[425]!, h: 104 };
  const [t] = replayPlan(FUND, c, { feePct: 0, el: false, maxLev: 20, echec: false }, withSig("tp22", 420));
  const { lev } = colLev(100, 2, 20), tp = 100 * (1 + 0.22 / lev);
  assert.equal(t!.reason, "tp_col"); assert.ok(Math.abs(t!.exit - tp) < 1e-9); assert.ok(Math.abs(t!.r - (tp - 100) / 2) < 1e-9);
  assert.equal(t!.variant, "tp22");
});

test("rejeu v2 : stop et objectif dans la même bougie → le stop passe en premier", () => {
  const c = flat(460); c[425] = { ...c[425]!, h: 104, l: 97.5 };
  const [t] = replayPlan(FUND, c, { feePct: 0, el: false, maxLev: 20, echec: false }, withSig("tp22", 420));
  assert.equal(t!.reason, "stop_loss"); assert.equal(t!.exit, 98);
});

test("rejeu v2 : ech1 — stop remonté à +3 % du collatéral dès +10 %, puis touché", () => {
  const { lev } = colLev(100, 2, 20), at10 = 100 * (1 + 0.1 / lev), lock = 100 * (1 + 0.03 / lev);
  const c = flat(460); c[424] = { ...c[424]!, h: at10 + 0.01, c: 100.6 };
  c[425] = { ...c[425]!, o: 100.6, h: 100.7, l: 100.5, c: 100.6 }; c[426] = { ...c[426]!, o: 100.6, h: 100.6, l: 99.5, c: 99.6 }; // ouvre au-dessus du verrou puis le casse
  const [t] = replayPlan(FUND, c, { feePct: 0, el: false, maxLev: 20 }, withSig("ech1", 420));
  assert.ok(Math.abs(t!.exit - lock) < 1e-9, `${t!.exit} ≠ ${lock}`); assert.ok(t!.r > 0);
  // base sur les mêmes bougies : pas de verrou, la position continue
  const [b] = replayPlan(FUND, c, { feePct: 0, el: false, maxLev: 20 }, { ...variantOf("base")!, signal: sigAt(420) });
  assert.ok(!b || b.exit !== t!.exit);
});

test("rejeu v2 : R à la sortie (rExit, comme r_atteint du réel) et part hors échantillon (plan.since)", () => {
  const c = flat(460); c[425] = { ...c[425]!, h: 104, c: 103.9 }; c[426] = { ...c[426]!, o: 103.9 };
  const [t] = replayPlan({ ...FUND, since: T0 + 400 * H }, c, { feePct: 0.001, el: false, maxLev: 20 }, withSig("tp30", 420));
  assert.ok(Math.abs(t!.rExit - (t!.exit - t!.entry) / 2) < 1e-9, "R brut au prix de sortie");
  assert.ok(t!.r < t!.rExit, "R net de frais");
  assert.equal(t!.oos, true);
  const [u] = replayPlan({ ...FUND, since: T0 + 440 * H }, c, { feePct: 0.001, el: false, maxLev: 20 }, withSig("tp30", 420));
  assert.equal(u!.oos, false);
});

const rep = (o: Partial<ReplayTrade>): ReplayTrade => ({ t: 0, asset: "A", family: "volume", side: "long", r: 0, rExit: 0, mfeR: 0, reason: "stop_loss", variant: "base", entry: 100, exit: 100, ...o });
test("rejeu v2 : calage — trades réels retrouvés à une bougie près, écart décomposé, cause principale", () => {
  const reels: RealTrade[] = [
    { t: T0 + 10 * H + 60_000, asset: "A", family: "volume", side: "long", r: -1, entry: 101, risk: 2, qui: "bot", reason: "stop_hl" }, // retrouvé (1 min après)
    { t: T0 + 20 * H, asset: "A", family: "volume", side: "short", r: 0.5, entry: 100, risk: 2, qui: "main", reason: "fermeture_manuelle" }, // retrouvé (−1 bougie)
    { t: T0 + 30 * H, asset: "B", family: "tendance", side: "long", r: -1, qui: "bot", reason: "stop_hl" }, // absent du rejeu
  ];
  const reps = [
    rep({ t: T0 + 10 * H, rExit: 1.5, entry: 100 }), // entrée 0,5 R plus bas que le réel
    rep({ t: T0 + 21 * H, side: "short", rExit: 2, entry: 100 }),
    rep({ t: T0 + 21 * H, side: "long", rExit: 3 }), // même heure mais autre sens : pas un match
    rep({ t: T0 + 50 * H, rExit: 4 }), // pris par le rejeu seulement
    rep({ t: T0 + 80 * H, rExit: 9, variant: "tp22" }), // autre variante : ignorée
  ];
  const k = calage(reels, reps);
  assert.equal(k.n, 3); assert.equal(k.found, 2);
  assert.equal(k.rows[0]!.rep!.t, T0 + 10 * H); assert.ok(Math.abs(k.rows[0]!.entryGapR! - 0.5) < 1e-9);
  assert.equal(k.rows[2]!.rep, null);
  assert.ok(Math.abs(k.realFound - -0.5) < 1e-9 && Math.abs(k.repFound - 3.5) < 1e-9);
  const part = (id: string) => k.parts.find((p) => p.id === id)!.r;
  assert.ok(Math.abs(part("rejeu_seul") - 7) < 1e-9); // 3 + 4
  assert.ok(Math.abs(part("reels_absents") - 1) < 1e-9); // −(−1)
  assert.ok(Math.abs(part("entree") - 0.5) < 1e-9);
  assert.ok(Math.abs(part("sorties_bot") - 2) < 1e-9); // (1,5 − −1) − 0,5
  assert.ok(Math.abs(part("main") - 1.5) < 1e-9); // 2 − 0,5 (pas de prix : écart d'entrée 0)
  assert.ok(Math.abs(k.parts.reduce((s, p) => s + p.r, 0) - k.gap) < 1e-9, "la somme des parts = l'écart total");
  assert.ok(Math.abs(k.gap - ((1.5 + 2 + 3 + 4) - (-1 + 0.5 - 1))) < 1e-9);
  assert.equal(k.cause.id, "rejeu_seul");
});

test("rejeu v2 : lecture des trades réels du diagnostic (heure ISO ou ms, marché hl:, R manquant)", () => {
  const r = reelsFrom([
    { t: "2026-12-01T10:00:00Z", asset: "hl:ETH", family: "squeeze", side: "short", r: "-1.02", entree: "3000", risque: "30", qui: "bot", reason: "stop_hl" },
    { t: 1764583200000, asset: "SOL", family: null, side: "long", r: null },
    { t: "pas une date", asset: "X", side: "long", r: 1 },
  ]);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { t: Date.UTC(2026, 11, 1, 10), asset: "ETH", family: "squeeze", side: "short", r: -1.02, entry: 3000, risk: 30, qui: "bot", reason: "stop_hl", iv: "1h" });
  assert.equal(r[1]!.family, "tendance"); assert.equal(r[1]!.r, null);
});

test("22/12 (S30) : calage — trades réels de plans retirés et trades du rejeu d'avant la validation, comptés à part", () => {
  const reels: RealTrade[] = [
    { t: T0 + 10 * H, asset: "A", family: "volume", side: "long", r: -1, qui: "bot", iv: "1h" }, // plan rejoué, retrouvé
    { t: T0 + 30 * H, asset: "A", family: "volume", side: "short", r: 0.5, qui: "bot", iv: "1h" }, // plan rejoué, trade manqué
    { t: T0 + 40 * H, asset: "B", family: "tendance", side: "long", r: -1, qui: "bot", iv: "1h" }, // plan retiré depuis
    { t: T0 + 45 * H, asset: "A", family: "volume", side: "long", r: 2, qui: "bot", iv: "15m" }, // même marché, autre intervalle : retiré
  ];
  const reps = [
    rep({ t: T0 + 10 * H, rExit: 1, oos: true }),
    rep({ t: T0 + 12 * H, rExit: 3, oos: false }), // avant la validation du plan : le bot ne pouvait pas le prendre
    rep({ t: T0 + 50 * H, rExit: 4, oos: true }), // pris par le rejeu seul, plan en place
  ];
  const k = calage(reels, reps, { plans: [{ asset: "A", family: "volume", interval: "1h" }] });
  const part = (id: string) => k.parts.find((p) => p.id === id)!;
  assert.equal(part("plan_retire").n, 2); assert.ok(Math.abs(part("plan_retire").r - -1) < 1e-9); // −(−1 + 2)
  assert.equal(part("reels_absents").n, 1); assert.ok(Math.abs(part("reels_absents").r - -0.5) < 1e-9);
  assert.equal(part("rejeu_avant").n, 1); assert.ok(Math.abs(part("rejeu_avant").r - 3) < 1e-9);
  assert.equal(part("rejeu_seul").n, 1); assert.ok(Math.abs(part("rejeu_seul").r - 4) < 1e-9);
  assert.equal(k.nPlan, 2); assert.equal(k.foundPlan, 1); // taux utile : 1 sur 2 (et non 1 sur 4)
  assert.ok(Math.abs(k.parts.reduce((s, p) => s + p.r, 0) - k.gap) < 1e-9, "la somme des parts = l'écart total");
  const k0 = calage(reels, reps); // sans liste de plans : comme avant (rien de retiré)
  assert.equal(k0.parts.find((p) => p.id === "plan_retire")?.n ?? 0, 0); assert.equal(k0.nPlan, 4);
});
