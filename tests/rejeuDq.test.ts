// 23/12 (séance ponctuelle, D-Q voulu par Ramos) : variante de rejeu « dq » = entrée à la cassure de la base.
// Réglages fixés avant tout run (DQ). Prix inventés, aucune donnée réelle.
import test from "node:test";
import assert from "node:assert/strict";
import { DQ, dqBase, pairedVerdict, replayPlan, variantOf, type ReplayPlan, type ReplayTrade } from "../supabase/functions/pulse/engine/rejeu.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, T0 = Date.UTC(2026, 0, 5);
const PLAN: ReplayPlan = { asset: "TEST", family: "volume", params: { volMult: 2.5, body: 0.8, trailAtr: 2 }, interval: "1h" };
const FEE = 0.0007;

/** Tendance (pas `step` par bougie, fourchette ±0,5) sur `n` bougies, puis un saut de `jump` et une base de `len` bougies (±0,1). */
function series(n: number, step: number, jump: number, len: number): { c: Candle[]; P: number; end: number } {
  const c: Candle[] = [];
  for (let k = 0; k < n; k++) { const px = 100 + step * k; c.push({ t: T0 + k * H, o: px - step, h: Math.max(px, px - step) + 0.5, l: Math.min(px, px - step) - 0.5, c: px, v: 1000 }); }
  const last = c.at(-1)!.c, P = last + jump;
  c.push({ t: T0 + c.length * H, o: last, h: Math.max(last, P) + 0.1, l: Math.min(last, P) - 0.1, c: P, v: 1000 }); // saut : sépare la base de la tendance
  for (let k = 0; k < len; k++) c.push({ t: T0 + c.length * H, o: P, h: P + 0.1, l: P - 0.1, c: P, v: 1000 });
  return { c, P, end: c.length - 1 };
}
const bar = (c: Candle[], o: number, h: number, l: number, cl: number) => c.push({ t: T0 + c.length * H, o, h, l, c: cl, v: 1000 });

test("D-Q : réglages fixés d'avance (un seul essai)", () => {
  assert.deepEqual({ ...DQ }, { minBars: 6, maxBars: 48, rangeAtr: 1.5, atrN: 14, validBars: 6, ma4h: 50, targetR: 2 });
  assert.ok(variantOf("dq")?.breakout);
});

test("D-Q : base = au moins 6 bougies dont la fourchette totale ≤ 1,5 ATR(14) ; 5 ne suffisent pas", () => {
  const a = series(460, 0.2, 10, 6);
  const b = dqBase(a.c);
  assert.ok(b); assert.equal(b!.len, 6); assert.ok(Math.abs(b!.hi - (a.P + 0.1)) < 1e-9); assert.ok(Math.abs(b!.lo - (a.P - 0.1)) < 1e-9);
  assert.equal(dqBase(series(460, 0.2, 10, 5).c), null);
  assert.equal(dqBase(series(460, 0.2, 10, 9).c)!.len, 9); // « au moins » : la base s'allonge tant que la règle tient
});

test("D-Q : achat au-dessus du haut de la base, stop sous son bas, objectif 2 R en faiseur", () => {
  const { c, P } = series(460, 0.2, 10, 6);
  const hi = P + 0.1, lo = P - 0.1, risk = hi - lo, tgt = hi + 2 * risk;
  bar(c, P, P + 0.15, P - 0.05, P + 0.12);                  // cassure : ordre exécuté au haut de la base
  bar(c, P + 0.12, tgt * 1.001, P + 0.1, tgt);              // objectif traversé : faiseur
  for (let k = 0; k < 5; k++) bar(c, tgt, tgt + 0.1, tgt - 0.1, tgt);
  const t = replayPlan(PLAN, c, { feePct: FEE, echec: true }, variantOf("dq")!);
  assert.equal(t.length, 1);
  assert.equal(t[0]!.side, "long"); assert.ok(Math.abs(t[0]!.entry - hi) < 1e-9); assert.equal(t[0]!.reason, "objectif");
  assert.ok(Math.abs(t[0]!.rExit - 2) < 1e-9);
  const want = (2 * risk - FEE * hi - FEE * 0.00015 / 0.0007 * tgt) / risk; // entrée preneur, sortie faiseur
  assert.ok(Math.abs(t[0]!.r - want) < 1e-9, `${t[0]!.r} ≠ ${want}`);
  assert.equal(t[0]!.variant, "dq");
});

test("D-Q : ordre valable 6 bougies seulement, annulé si le bas de la base casse avant", () => {
  const a = series(460, 0.2, 10, 6);
  for (let k = 0; k < DQ.validBars; k++) bar(a.c, a.P, a.P + 0.08, a.P - 0.08, a.P); // rien ne casse pendant 6 bougies
  bar(a.c, a.P, a.P + 0.5, a.P, a.P + 0.4);                                        // cassure à la 7e : seul un NOUVEL ordre la prend
  for (let k = 0; k < 8; k++) bar(a.c, a.P + 0.4, a.P + 0.45, a.P + 0.35, a.P + 0.4);
  const ta = replayPlan(PLAN, a.c, { feePct: FEE }, variantOf("dq")!);
  assert.ok(ta.every((x) => x.t > a.c[a.end + DQ.validBars]!.t), "l'ordre de la 1re décision a expiré");
  const b = series(460, 0.2, 10, 6);
  bar(b.c, b.P, b.P + 0.05, b.P - 0.3, b.P - 0.25);         // le bas casse : ordre annulé
  bar(b.c, b.P - 0.25, b.P + 0.5, b.P - 0.25, b.P + 0.4);   // la cassure du haut arrive trop tard
  for (let k = 0; k < 8; k++) bar(b.c, b.P + 0.4, b.P + 0.45, b.P + 0.35, b.P + 0.4);
  const tb = replayPlan(PLAN, b.c, { feePct: FEE }, variantOf("dq")!);
  assert.ok(tb.every((x) => x.t > b.c[b.end + 2]!.t), "aucune entrée sur la base annulée");
});

test("D-Q : sens donné par la moyenne 50 en 4 h ; short seulement si autorisé", () => {
  const { c, P } = series(460, -0.2, -10, 6);               // tendance baissière : clôture sous la moyenne → vente sous le bas
  bar(c, P, P + 0.05, P - 0.15, P - 0.12);
  for (let k = 0; k < 6; k++) bar(c, P - 0.5 - k, P - 0.5 - k + 0.1, P - 1 - k, P - 1 - k);
  const s = replayPlan(PLAN, c, { feePct: FEE }, variantOf("dq")!);
  assert.equal(s[0]?.side, "short"); assert.ok(Math.abs(s[0]!.entry - (P - 0.1)) < 1e-9);
  assert.equal(replayPlan(PLAN, c, { feePct: FEE, allowShort: false }, variantOf("dq")!).length, 0);
});

test("D-Q : barrière echec3 (moins de 0,3 R sur les 3 bougies après l'entrée → sortie à l'ouverture suivante)", () => {
  const { c, P } = series(460, 0.2, 10, 6);
  const hi = P + 0.1;
  bar(c, P, hi + 0.01, P, hi);
  for (let k = 0; k < 5; k++) bar(c, hi, hi + 0.02, hi - 0.02, hi);
  const t = replayPlan(PLAN, c, { feePct: FEE }, variantOf("dq")!);
  assert.equal(t[0]?.reason, "echec");
  assert.equal(t[0]!.exit, hi);
});

test("D-Q : sans regard vers le futur (changer les bougies d'après ne change pas les trades déjà finis)", () => {
  const { c, P } = series(460, 0.2, 10, 6);
  const hi = P + 0.1, tgt = hi + 0.4;
  bar(c, P, P + 0.15, P - 0.05, P + 0.12); bar(c, P + 0.12, tgt * 1.001, P + 0.1, tgt);
  for (let k = 0; k < 40; k++) bar(c, tgt, tgt + 0.1, tgt - 0.1, tgt);
  const cut = c.length - 20, alt = c.map((x, k) => (k >= cut ? { ...x, o: x.o * 3, h: x.h * 3, l: x.l * 0.2, c: x.c * 0.5 } : x));
  const done = (xs: ReplayTrade[]) => xs.filter((x) => x.t < c[cut - 10]!.t).map((x) => JSON.stringify(x));
  assert.deepEqual(done(replayPlan(PLAN, alt, { feePct: FEE }, variantOf("dq")!)), done(replayPlan(PLAN, c, { feePct: FEE }, variantOf("dq")!)));
});

test("critère commun : rejet si moins de 50 trades hors échantillon ou gain apparié < +0,1 R par trade", () => {
  const T = (variant: string, r: number, k: number): ReplayTrade => ({ t: k, asset: "A", family: "volume", side: "long", r, rExit: r, mfeR: 0, reason: "x", variant, entry: 1, exit: 1, oos: true });
  const mk = (n: number, r: number, v: string) => Array.from({ length: n }, (_, k) => T(v, r, k));
  assert.equal(pairedVerdict([...mk(60, 0, "base"), ...mk(49, 1, "dq")], "dq").verdict, "rejetée");
  assert.equal(pairedVerdict([...mk(60, 0, "base"), ...mk(60, 0.09, "dq")], "dq").verdict, "rejetée");
  const ok = pairedVerdict([...mk(60, 0, "base"), ...mk(60, 0.2, "dq")], "dq");
  assert.equal(ok.verdict, "passe"); assert.equal(ok.n, 60); assert.ok(Math.abs(ok.gain! - 0.2) < 1e-9);
  assert.equal(pairedVerdict(mk(60, 0, "base"), "dq").verdict, "pas de trade");
});
