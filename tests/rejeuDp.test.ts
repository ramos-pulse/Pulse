// 22/12 (séance ponctuelle, test D-P voulu par Ramos) : variantes de rejeu « poursuite2 » et « dp », et leur bilan.
// Prix et volumes inventés, aucune donnée réelle.
import test from "node:test";
import assert from "node:assert/strict";
import { DP, dpReport, dpSignal, maxDrawdownR, replayPlan, variantOf, type ReplayPlan, type ReplayTrade } from "../supabase/functions/pulse/engine/rejeu.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, T0 = Date.UTC(2026, 0, 5);
const flat = (n: number, px = 100): Candle[] => Array.from({ length: n }, (_, k) => ({ t: T0 + k * H, o: px, h: px + 0.2, l: px - 0.2, c: px, v: 1000 }));
const VOL: ReplayPlan = { asset: "TEST", family: "volume", params: { volMult: 2.5, body: 0.8, trailAtr: 2 }, interval: "1h" };
/** Bougie d'explosion haussière en `k` : +3 (≈ 7 ATR), volume ×6, clôture au plus haut. */
const spike = (c: Candle[], k: number, vol = 6000) => { c[k] = { ...c[k]!, o: 100, h: 103.1, l: 99.9, c: 103, v: vol }; for (let i = k + 1; i < c.length; i++) c[i] = { ...c[i]!, o: 103, h: 103.2, l: 102.8, c: 103 }; };

test("D-P : contre-pied d'une bougie d'épuisement (volume ≥ ×4), sur une bougie opposée qui clôture sous son milieu", () => {
  const c = flat(460); spike(c, 420);
  c[421] = { ...c[421]!, o: 103, h: 103.4, l: 101.2, c: 101.3 }; // baissière, clôture sous le milieu (101,5)
  const s = dpSignal(c.slice(0, 422), VOL, true);
  assert.equal(s.side, "short"); assert.equal(s.price, 101.3);
  assert.equal(s.stop, 103.4); // au-delà de l'extrême du pic (plus haut de 420 à 421)
  // pas de signal : bougie opposée qui reste au-dessus du milieu ; volume seulement ×3 ; autre famille ; plus de DP.within bougies après
  const d = flat(460); spike(d, 420); d[421] = { ...d[421]!, o: 103, h: 103.2, l: 101.8, c: 101.9 };
  assert.equal(dpSignal(d.slice(0, 422), VOL, true).side, null);
  const e = flat(460); spike(e, 420, 3000); e[421] = { ...c[421]! };
  assert.equal(dpSignal(e.slice(0, 422), VOL, true).side, null);
  assert.equal(dpSignal(c.slice(0, 422), { ...VOL, family: "squeeze" }, true).side, null);
  const f = flat(460); spike(f, 420); f[420 + DP.within + 1] = { ...c[421]!, t: f[420 + DP.within + 1]!.t };
  assert.equal(dpSignal(f.slice(0, 420 + DP.within + 2), VOL, true).side, null);
  // un seul contre-pied par pic : la 2e bougie opposée ne redonne pas de signal
  const g = flat(460); spike(g, 420); g[421] = { ...c[421]! }; g[422] = { ...g[422]!, o: 101.3, h: 101.4, l: 100.8, c: 100.9 };
  assert.equal(dpSignal(g.slice(0, 423), VOL, true).side, null);
  // le pic doit être un vrai signal de la famille volume (même signal qu'en réel) : sans short autorisé, pas de contre-pied short
  assert.equal(dpSignal(c.slice(0, 422), VOL, false).side, null);
});

test("poursuite2 : pas d'entrée si le prix a déjà fait plus de 2 ATR dans le sens du trade sur les 3 dernières bougies", () => {
  const v = variantOf("poursuite2")!;
  const c = flat(460); spike(c, 420);
  const win = c.slice(0, 421);
  assert.equal(v.accept!({ win, side: "long", sig: { side: "long", reason: "", price: 103, atr: 0.4, stop: 102, candleTime: 0, score: 1 }, plan: VOL, t: 0 }), false);
  assert.equal(v.accept!({ win: flat(421), side: "long", sig: { side: "long", reason: "", price: 100, atr: 0.4, stop: 99, candleTime: 0, score: 1 }, plan: VOL, t: 0 }), true);
});

test("D-P : trade rejoué en short, et bilan (pire baisse, apparié hors échantillon, régimes)", () => {
  const c = flat(500); spike(c, 420); c[421] = { ...c[421]!, o: 103, h: 103.4, l: 101.2, c: 101.3 };
  for (let i = 422; i < 500; i++) c[i] = { ...c[i]!, o: 101.3, h: 101.4, l: 101.2, c: 101.3 };
  c[426] = { ...c[426]!, l: 98, c: 98.5 }; c[427] = { ...c[427]!, o: 98.5, h: 104, l: 98.4, c: 103.9 }; // baisse puis stop suiveur touché
  const [t] = replayPlan(VOL, c, { feePct: 0, el: false }, variantOf("dp")!);
  assert.equal(t!.side, "short"); assert.equal(t!.t, c[422]!.t); assert.ok(t!.regime === "haussier" || t!.regime === "baissier");
  assert.equal(maxDrawdownR([{ t: 1, r: 1 }, { t: 2, r: -2 }, { t: 3, r: 0.5 }, { t: 4, r: -1 }]), 2.5);
  const mk = (variant: string, r: number, k: number, regime: "haussier" | "baissier", oos = true): ReplayTrade => ({ t: k, asset: "X", family: "volume", side: "short", r, rExit: r, mfeR: 0, reason: "", variant, entry: 1, exit: 1, oos, regime });
  const base = [mk("base", -0.2, 1, "haussier"), mk("base", -0.2, 2, "baissier")];
  const ok = dpReport([...base, mk("dp", 0.3, 1, "haussier"), mk("dp", 0.2, 2, "baissier")]);
  assert.equal(ok.verdict, "passe");
  const bear = dpReport([...base, mk("dp", -0.1, 1, "haussier"), mk("dp", 0.9, 2, "baissier")]);
  assert.equal(bear.verdict, "rejetée"); assert.match(bear.why, /baissier/);
  const small = dpReport([...base, mk("dp", -0.15, 1, "haussier"), mk("dp", -0.15, 2, "baissier")]);
  assert.equal(small.verdict, "rejetée"); assert.match(small.why, /0,1 R/);
  assert.equal(dpReport(base).verdict, "pas de trade");
  const row = ok.rows.find((x) => x.variant === "dp")!;
  assert.equal(row.n, 2); assert.equal(row.pf, null); assert.equal(row.maxDdR, 0);
});
