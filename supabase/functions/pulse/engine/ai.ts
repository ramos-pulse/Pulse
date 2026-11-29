// IA PRÉDICTIVE (29/11) — un filtre « méta » sur papier, pur et testable.
// Question posée au modèle : « au moment de ce signal, le prix atteindra-t-il +1,5 ATR (dans le sens du trade) AVANT
// −1,5 ATR, dans les 24 bougies ? » (étiquetage « triple barrière » : objectif, stop ou temps écoulé — les cas sans
// réponse sont écartés). Modèle : régression logistique régularisée sur 16 indicateurs simples, entraînée sur les 2/3
// les plus anciens de l'historique et jugée sur le dernier tiers (jamais vu). Elle ne décide rien : elle donne un avis
// à chaque entrée réelle, et on compare ensuite avec le résultat.
import { atr, ema, type Candle, type Side } from "./strategy.ts";
import { fundingAt } from "./setups.ts";

export const AI = { barrierAtr: 1.5, horizon: 24, every: 3, epochs: 80, lr: 0.08, l2: 0.002, minAuc: 0.53, minSamples: 800, threshold: 0.5 };
export const FEATURES = ["élan 1 bougie", "élan 4 bougies", "élan 12 bougies", "élan 24 bougies", "RSI", "agitation relative", "agitation", "place dans la zone 48", "volume relatif",
  "écart moyenne 20", "écart moyenne 50", "pente moyenne 20", "heure (sin)", "heure (cos)", "funding", "corps de bougie"] as const;
export interface AiModel { v: 1; w: number[]; b: number; mean: number[]; std: number[]; auc: number; base: number; n: number; nTest: number; at: string; ok: boolean; lift: number }

function rsiSeries(c: Candle[], n = 14): number[] {
  const out = new Array(c.length).fill(50); let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i]!.c - c[i - 1]!.c, up = Math.max(0, d), dn = Math.max(0, -d);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
export interface Pre { a: number[]; r: number[]; e20: number[]; e50: number[]; a50: number[]; v20: number[] }
export function precompute(c: Candle[]): Pre {
  const a = atr(c, 14), closes = c.map((k) => k.c), a50: number[] = [], v20: number[] = [];
  let sa = 0, sv = 0;
  for (let i = 0; i < c.length; i++) {
    sa += a[i] ?? 0; if (i >= 50) sa -= a[i - 50] ?? 0; a50.push(sa / Math.min(i + 1, 50));
    sv += c[i]!.v ?? 0; if (i >= 20) sv -= c[i - 20]!.v ?? 0; v20.push(sv / Math.min(i + 1, 20));
  }
  return { a, r: rsiSeries(c), e20: ema(closes, 20), e50: ema(closes, 50), a50, v20 };
}
/** Les 16 indicateurs, orientés dans le sens du trade (un short voit les mêmes chiffres en miroir). null si trop tôt. */
export function features(c: Candle[], i: number, side: Side, pre: Pre, funding?: { t: number; r: number }[]): number[] | null {
  if (i < 60) return null;
  const k = c[i]!, d = side === "long" ? 1 : -1, A = pre.a[i] ?? 0;
  if (!(A > 0) || !(k.c > 0)) return null;
  const ap = A / k.c, ret = (n: number) => (d * (k.c / c[i - n]!.c - 1)) / ap;
  let hi = -Infinity, lo = Infinity;
  for (let j = i - 48; j <= i; j++) { hi = Math.max(hi, c[j]!.h); lo = Math.min(lo, c[j]!.l); }
  const h = new Date(k.t).getUTCHours() / 24 * 2 * Math.PI, f = funding ? fundingAt(funding, k.t) : null;
  return [ret(1), ret(4), ret(12), ret(24), (d * (pre.r[i]! - 50)) / 50, A / (pre.a50[i] || A) - 1, ap * 100, d * (hi > lo ? (k.c - lo) / (hi - lo) - 0.5 : 0),
    Math.log(((k.v ?? 0) + 1e-9) / ((pre.v20[i] ?? 0) + 1e-9)) / 3, (d * (k.c - pre.e20[i]!)) / A, (d * (k.c - pre.e50[i]!)) / A, (d * (pre.e20[i]! - pre.e20[i - 5]!)) / A,
    Math.sin(h), Math.cos(h), f == null ? 0 : d * f * 1e4, (d * (k.c - k.o)) / A].map((x) => (Number.isFinite(x) ? Math.max(-10, Math.min(10, x)) : 0));
}
/** Triple barrière : 1 si +k ATR est touché avant −k ATR (dans le sens du trade), 0 si l'inverse, null si ni l'un ni l'autre. */
export function label(c: Candle[], i: number, side: Side, pre: Pre): 0 | 1 | null {
  const A = pre.a[i] ?? 0, e = c[i]!.c, up = side === "long" ? e + AI.barrierAtr * A : e - AI.barrierAtr * A, dn = side === "long" ? e - AI.barrierAtr * A : e + AI.barrierAtr * A;
  if (!(A > 0)) return null;
  for (let j = i + 1; j < c.length && j <= i + AI.horizon; j++) {
    const k = c[j]!, hitUp = side === "long" ? k.h >= up : k.l <= up, hitDn = side === "long" ? k.l <= dn : k.h >= dn;
    if (hitDn) return 0; // prudent : si les deux sont touchés dans la même bougie, on compte le stop
    if (hitUp) return 1;
  }
  return null;
}
export interface Sample { x: number[]; y: 0 | 1; t: number }
export function samples(c: Candle[], funding?: { t: number; r: number }[]): Sample[] {
  const pre = precompute(c), out: Sample[] = [];
  for (let i = 60; i < c.length - 1; i += AI.every) for (const side of ["long", "short"] as const) {
    const x = features(c, i, side, pre, funding), y = x ? label(c, i, side, pre) : null;
    if (x && y != null) out.push({ x, y, t: c[i]!.t });
  }
  return out;
}
const sig = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
export function auc(scores: number[], ys: number[]): number {
  const idx = scores.map((s, i) => [s, ys[i]!] as const).sort((a, b) => a[0] - b[0]);
  let rank = 0, pos = 0, sumPos = 0;
  for (let i = 0; i < idx.length; i++) { rank = i + 1; if (idx[i]![1] === 1) { pos++; sumPos += rank; } }
  const neg = idx.length - pos;
  return pos && neg ? (sumPos - (pos * (pos + 1)) / 2) / (pos * neg) : 0.5;
}
/** Entraîne sur les 2/3 les plus anciens, juge sur le dernier tiers. ok = assez d'exemples et AUC ≥ AI.minAuc sur le tiers jamais vu. */
export function train(all: Sample[], now = Date.now()): AiModel | null {
  if (all.length < AI.minSamples) return null;
  const s = [...all].sort((a, b) => a.t - b.t), cut = Math.floor(s.length * 2 / 3), tr = s.slice(0, cut), te = s.slice(cut), m = tr[0]!.x.length;
  const mean = Array.from({ length: m }, (_, j) => tr.reduce((a, r) => a + r.x[j]!, 0) / tr.length);
  const std = Array.from({ length: m }, (_, j) => Math.sqrt(tr.reduce((a, r) => a + (r.x[j]! - mean[j]!) ** 2, 0) / tr.length) || 1);
  const z = (x: number[]) => x.map((v, j) => (v - mean[j]!) / std[j]!);
  const X = tr.map((r) => z(r.x)), Y = tr.map((r) => r.y);
  const w = new Array(m).fill(0); let b = 0;
  for (let ep = 0; ep < AI.epochs; ep++) {
    const gw = new Array(m).fill(0); let gb = 0;
    for (let i = 0; i < X.length; i++) { const e = sig(X[i]!.reduce((a, v, j) => a + v * w[j]!, b)) - Y[i]!; for (let j = 0; j < m; j++) gw[j] += e * X[i]![j]!; gb += e; }
    for (let j = 0; j < m; j++) w[j] -= AI.lr * (gw[j]! / X.length + AI.l2 * w[j]!);
    b -= AI.lr * gb / X.length;
  }
  const ps = te.map((r) => sig(z(r.x).reduce((a, v, j) => a + v * w[j]!, b))), ys: number[] = te.map((r) => r.y);
  const A = auc(ps, ys), base = ys.reduce((a: number, y) => a + y, 0) / Math.max(1, ys.length);
  const kept = te.filter((_, i) => ps[i]! >= AI.threshold), hit = kept.length ? kept.reduce((a, r) => a + r.y, 0) / kept.length : base;
  return { v: 1, w: w.map((x) => Math.round(x * 1e4) / 1e4), b: Math.round(b * 1e4) / 1e4, mean, std, auc: Math.round(A * 1000) / 1000, base: Math.round(base * 1000) / 1000,
    n: tr.length, nTest: te.length, at: new Date(now).toISOString(), ok: A >= AI.minAuc && te.length >= 200, lift: Math.round((hit - base) * 1000) / 1000 };
}
export function predict(M: AiModel, x: number[]): number {
  if (x.length !== M.w.length) return 0.5;
  return sig(x.reduce((a, v, j) => a + ((v - M.mean[j]!) / M.std[j]!) * M.w[j]!, M.b));
}
/** Avis du modèle pour un signal réel, sur la dernière bougie clôturée. null si le modèle ou l'historique manquent. */
export function adviseSignal(M: AiModel | null | undefined, c: Candle[], side: Side, funding?: { t: number; r: number }[]): number | null {
  if (!M || c.length < 70) return null;
  const x = features(c, c.length - 1, side, precompute(c), funding);
  return x ? Math.round(predict(M, x) * 1000) / 1000 : null;
}
export function loadModel(raw: unknown): AiModel | null {
  const o = raw as AiModel | null;
  return o && o.v === 1 && Array.isArray(o.w) && o.w.length === FEATURES.length && Array.isArray(o.mean) && Array.isArray(o.std) ? o : null;
}
/** Bilan sur papier : sur les vrais trades fermés, ce qui se serait passé si l'IA avait pu refuser les signaux jugés < 50 %. */
export function paperScore(trades: { pnl: number; p: number }[]) {
  const pass = trades.filter((t) => t.p < AI.threshold);
  return { n: trades.length, passed: pass.length, lossesAvoided: pass.filter((t) => t.pnl < 0).length, winsMissed: pass.filter((t) => t.pnl > 0).length,
    net: Math.round(-pass.reduce((a, t) => a + t.pnl, 0) * 100) / 100 };
}
