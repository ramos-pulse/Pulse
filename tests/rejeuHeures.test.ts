// 13/12 soir (demande du directeur) : rejeu des entrées PAR TRANCHE HORAIRE — variante « soir » (aucune entrée décidée
// entre 16 h et 24 h UTC) et résumé par tranche d'heure d'entrée (00-08, 08-16, 16-24), avant / après la validation.
// Prix inventés, aucune donnée réelle.
import test from "node:test";
import assert from "node:assert/strict";
import { parTranche, replayPlan, trancheOf, variantOf, VARIANTS, type ReplayPlan, type ReplayTrade, type Variant } from "../supabase/functions/pulse/engine/rejeu.ts";
import type { Candle, Signal } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, T0 = Date.UTC(2026, 0, 5);
const flat = (n: number, px = 100): Candle[] => Array.from({ length: n }, (_, k) => ({ t: T0 + k * H, o: px, h: px + 0.2, l: px - 0.2, c: px }));
const FUND: ReplayPlan = { asset: "TEST", family: "funding", params: { level: 0.00004, stopAtr: 2, hold: 48 }, interval: "1h" };
const sigAt = (at: number): Variant["signal"] => (win) => {
  const last = win.at(-1)!;
  return (last.t === T0 + at * H ? { side: "long", reason: "test", price: last.c, atr: 1, stop: last.c - 2, target: last.c + 40, candleTime: last.t, score: 1 } : { side: null, reason: "", price: last.c, atr: 0, stop: 0, candleTime: last.t, score: 0 }) as Signal;
};
const withSig = (id: string, at: number): Variant => ({ ...variantOf(id)!, signal: sigAt(at) });

test("rejeu heures : variante soir prête à côté de nuit", () => {
  assert.ok(VARIANTS.some((v) => v.id === "soir"));
  assert.ok(VARIANTS.some((v) => v.id === "nuit"));
});

test("rejeu heures : soir — aucune entrée décidée entre 16 h et 24 h UTC", () => {
  // bougie 423 = 15:00 UTC, close à 16:00 → refusée (entrée à 16:00) ; bougie 422 = 14:00, close à 15:00 → acceptée
  assert.equal(new Date(T0 + 424 * H).getUTCHours(), 16); assert.equal(new Date(T0 + 423 * H).getUTCHours(), 15);
  assert.equal(replayPlan(FUND, flat(520), { feePct: 0, el: false }, withSig("soir", 423)).length, 0);
  assert.equal(replayPlan(FUND, flat(520), { feePct: 0, el: false }, { ...variantOf("base")!, signal: sigAt(423) }).length, 1, "la base, elle, entre");
  assert.equal(replayPlan(FUND, flat(520), { feePct: 0, el: false }, withSig("soir", 422)).length, 1);
  // 23:00 → close à 00:00 : acceptée (tranche 00-08, celle de « nuit »)
  assert.equal(replayPlan(FUND, flat(520), { feePct: 0, el: false }, withSig("soir", 431)).length, 1);
});

test("rejeu heures : tranche de l'heure d'entrée (UTC), bornes comprises à gauche", () => {
  assert.equal(trancheOf(Date.UTC(2026, 0, 5, 0, 0)), "00-08");
  assert.equal(trancheOf(Date.UTC(2026, 0, 5, 7, 59)), "00-08");
  assert.equal(trancheOf(Date.UTC(2026, 0, 5, 8, 0)), "08-16");
  assert.equal(trancheOf(Date.UTC(2026, 0, 5, 16, 0)), "16-24");
  assert.equal(trancheOf(Date.UTC(2026, 0, 5, 23, 59)), "16-24");
});

test("rejeu heures : résumé par tranche, toutes familles, puis avant / après la validation", () => {
  const tr = (h: number, r: number, oos?: boolean): ReplayTrade => ({ t: Date.UTC(2026, 0, 5, h), asset: "TEST", family: h % 2 ? "funding" : "tendance", side: "long", r, rExit: r, mfeR: 0, reason: "stop", variant: "base", entry: 1.02, exit: 0.99, ...(oos == null ? {} : { oos }) });
  const S = parTranche([tr(2, 1), tr(3, 0.5), tr(17, -1), tr(18, -0.5, true), tr(9, 0.2, false)]);
  const row = (k: string) => S.find((s) => s.family === k);
  assert.deepEqual([row("00-08")!.n, row("00-08")!.sumR], [2, 1.5]);
  assert.deepEqual([row("16-24")!.n, row("16-24")!.sumR, row("16-24")!.pf], [2, -1.5, 0]);
  assert.equal(row("08-16")!.n, 1);
  assert.equal(row("16-24 après")!.n, 1);
  assert.equal(row("08-16 avant")!.n, 1);
  assert.equal(row("00-08 après"), undefined, "sans date de validation : pas de ligne avant / après");
});
