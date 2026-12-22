// 10/12 tour 2 (P1, E-L) : entrée confirmée des longs du bot 2. Prix inventés (dépôt public).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EL, elConfCandle, elDist, elVerdict, pushElLog, type ElPending } from "../supabase/functions/pulse/engine/entreeLong.ts";

const H = 3_600_000, T0 = 1_000 * H;
const k = (t: number, c: number) => ({ t, o: 1, h: Math.max(1, c), l: Math.min(1, c), c });
const P: ElPending = { t: T0 + 2 * H - 60_000, candle: T0, iv: "1h", px: 1.0, stop: 0.99, sig: { side: "long", price: 1, stop: 0.99, reason: "test" } };

test("E-L : la bougie de confirmation est celle en cours au moment du signal", () => {
  assert.equal(elConfCandle(P), T0 + H);
  assert.equal(elConfCandle({ candle: T0, iv: "15m" }), T0 + 900_000);
});
test("E-L : attente tant que la bougie de confirmation n'est pas close", () => {
  assert.equal(elVerdict(P, [k(T0, 1)], T0).d, "attente");
});
test("E-L : clôture au-dessus du prix du signal → confirmé ; dessous ou égale → refusé", () => {
  assert.deepEqual(elVerdict(P, [k(T0, 1), k(T0 + H, 1.02)], T0 + H), { d: "confirme", close: 1.02 });
  assert.equal(elVerdict(P, [k(T0, 1), k(T0 + H, 0.995)], T0 + H).d, "refuse");
  assert.equal(elVerdict(P, [k(T0, 1), k(T0 + H, 1.0)], T0 + H).d, "refuse");
});
test("E-L : le signal ne vaut qu'une bougie — passage en retard → expiré, même si la clôture était bonne", () => {
  assert.equal(elVerdict(P, [k(T0 + H, 1.02), k(T0 + 2 * H, 1.05)], T0 + 2 * H).d, "expire");
});
test("E-L : bougie manquante ou stop incohérent → expiré (jamais d'entrée sur une donnée manquante)", () => {
  assert.equal(elVerdict(P, [k(T0, 1)], T0 + H).d, "expire");
  assert.equal(elVerdict({ ...P, stop: 1.01 }, [k(T0 + H, 1.02)], T0 + H).d, "expire");
  assert.equal(elVerdict({ ...P, px: 0 }, [k(T0 + H, 1.02)], T0 + H).d, "expire");
});
test("E-L anti-avenir : une bougie plus récente (encore ouverte) ne change pas le verdict", () => {
  assert.equal(elVerdict(P, [k(T0 + H, 0.995), k(T0 + 2 * H, 1.5)], T0 + H).d, "refuse");
});
test("E-L : stop au prix du signal — distance recalculée, refus si le prix est déjà au stop", () => {
  assert.ok(Math.abs(elDist(P, 1.02)! - 0.03) < 1e-12);
  assert.equal(elDist(P, 0.99), null);
  assert.equal(elDist(P, 0.98), null);
  assert.equal(elDist(P, 0), null);
});
// 16/12 (technicien) : le prix est retombé près du stop entre la clôture de confirmation et le passage. Avant : distance minuscule,
// donc taille multipliée (jusqu'au plafond d'exposition) pour le même risque, et un stop à quelques ticks : la perte réelle dépend
// alors surtout des frais et du glissement. Désormais : pas d'entrée sous la moitié de la distance du signal (px − stop).
test("E-L : prix retombé sous la moitié de la distance du signal → pas d'entrée (taille jamais multipliée par un stop collé)", () => {
  assert.equal(elDist(P, 0.994), null, "distance 0,004 < 0,005");
  assert.ok(Math.abs(elDist(P, 0.996)! - 0.006) < 1e-12, "0,006 ≥ 0,005 : entrée");
  assert.ok(Math.abs(elDist(P, 0.995)! - 0.005) < 1e-12, "pile la moitié : entrée");
  assert.ok(Math.abs(elDist(P, 1.0)! - 0.01) < 1e-12);
});
test("E-L : journal plafonné", () => {
  let l: ReturnType<typeof pushElLog> | undefined;
  for (let i = 0; i < EL.logMax + 5; i++) l = pushElLog(l, { t: i, asset: "X", iv: "1h", px: 1, stop: 0.99, d: "signal" });
  assert.equal(l!.length, EL.logMax); assert.equal(l![0]!.t, 5);
});
test("E-L branché dans perpsHl : mise en attente des longs AVANT tout ordre, shorts inchangés", () => {
  const src = readFileSync(new URL("../supabase/functions/pulse/engine/perpsHl.ts", import.meta.url), "utf8");
  const wait = src.indexOf('EL.on && sig.side === "long" && !el'), order = src.indexOf("hlMakerEntry(creds.key");
  assert.ok(wait > 0 && order > wait, "la mise en attente précède l'ordre d'entrée");
  assert.ok(src.includes("elD ?? Math.abs(sig.price - sig.stop)"), "stop au prix du signal pour l'entrée confirmée");
  assert.ok(EL.on, "E-L en réel (go de Ramos du 10/12)");
});
// 22/12 (S24, technicien) : « pas de poursuite ». Une clôture de confirmation très au-dessus du prix du signal élargit la distance
// au stop (stop gardé au prix du signal) : le bot entrait au sommet d'une bougie verticale. Plafond optionnel `maxMult` × la distance
// du signal ; absent (Infinity) → comportement inchangé.
test("E-L : plafond « pas de poursuite » — pas d'entrée au-delà de maxMult × la distance du signal", () => {
  assert.ok(Math.abs(elDist(P, 1.02)! - 0.03) < 1e-12, "sans plafond : inchangé");
  assert.equal(elDist(P, 1.02, EL.minDistFrac, 2), null, "0,03 > 2 × 0,01 : refusé");
  assert.ok(Math.abs(elDist(P, 1.01, EL.minDistFrac, 2)! - 0.02) < 1e-12, "pile 2 × : entrée");
  assert.ok(Math.abs(elDist(P, 1.005, EL.minDistFrac, 2)! - 0.015) < 1e-12);
  assert.equal(elDist(P, 0.994, EL.minDistFrac, 2), null, "le plancher de la moitié reste");
});
test("E-L : config perps elMax — absent ou invalide → null (aucun plafond), nombre ≥ 1 → gardé", async () => {
  const { loadPerpsConfig } = await import("../supabase/functions/pulse/engine/strategy.ts");
  assert.equal(loadPerpsConfig({}).elMax, null);
  assert.equal(loadPerpsConfig({ elMax: "x" }).elMax, null);
  assert.equal(loadPerpsConfig({ elMax: 0.5 }).elMax, null, "sous 1 : toute entrée confirmée serait refusée, ignoré");
  assert.equal(loadPerpsConfig({ elMax: 2 }).elMax, 2);
});
