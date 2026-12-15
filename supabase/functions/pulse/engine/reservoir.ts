// HISTORIQUE 1h ALLONGÉ (15/12, spécification 2 du directeur) — logique pure, testable.
//
// Hyperliquid ne sert que les 5 000 dernières bougies (208 jours en 1h) : le test du chercheur (dernier tiers) ne couvre
// qu'environ 67 jours. La table hl_candles_1h est remplie UNE fois (workflow import-bougies, contrôlé avant écriture) avec des bougies
// 1h reconstruites depuis les exécutions publiques Hydromancer Reservoir (CC BY 4.0, 18/11/2025 → 17/11/2026).
// Le chercheur les met AVANT les bougies Hyperliquid, seulement si, marché par marché :
//   - sur les heures communes (au moins minCommon), la clôture est à ± closeTol sur au moins share des heures,
//     le plus haut et le plus bas à ± hlTol sur au moins share des heures, et le volume médian à ± volTol ;
//   - la partie ajoutée n'a aucun trou de plus de maxGapMs, jonction comprise.
// Sinon : l'ancien historique, tel quel. La porte v2 ne change pas.

import type { Candle } from "./strategy.ts";
import { needsFundBasket, needsFunding, needsOi } from "./setups.ts";

export const RESERVOIR = {
  closeTol: 0.0005,   // 0,05 % sur la clôture
  hlTol: 0.002,       // 0,2 % sur le plus haut et le plus bas
  share: 0.99,        // part des heures communes qui doit tenir chaque écart
  volTol: 0.1,        // volume : rapport médian Reservoir ÷ Hyperliquid entre 0,9 et 1,1 (une exécution par côté : compté deux fois sinon)
  minCommon: 100,     // heures communes minimum pour juger
  maxGapMs: 24 * 3_600_000,
  // 15/12 (temps de calcul) : plafond de l'historique allongé (400 jours ; Reservoir commence le 18/11/2025), les plus récentes gardées
  maxCandles: 9600,
  // pire temps d'une évaluation sur un marché avec 4 800 bougies, mesuré le 15/12 (rejeu de 120 réglages tirés au hasard,
  // familles sans données datées : médiane 78 ms, p95 211 ms, max 302 ms). Le temps croît comme le nombre de bougies.
  evalMaxMs: 300,
};

/**
 * Budget de calcul d'un cycle avec `n` bougies au lieu de `base` : le chercheur vérifie son budget AVANT chaque évaluation,
 * donc il peut le dépasser d'une évaluation. Le budget est réduit de l'allongement de cette évaluation de trop, pour que le
 * pire cas (budget + une évaluation) reste celui d'aujourd'hui, sous la limite de 2 s de Supabase. Jamais sous 500 ms.
 */
export function budgetFor(budgetMs: number, n: number, base: number): number {
  if (n <= base) return budgetMs;
  return Math.max(500, Math.round(budgetMs - RESERVOIR.evalMaxMs * (n / base - 1)));
}

const valid = (c: Candle) => [c.o, c.h, c.l, c.c].every((x) => Number.isFinite(x) && x > 0) && c.h >= c.l && Number.isFinite(c.t);
const rel = (a: number, b: number) => Math.abs(a / b - 1);
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2) : NaN; };

export interface ReservoirCheck { ok: boolean; common: number; closeShare: number; hlShare: number; volRatio: number | null; why: string }

/** Contrôle d'un marché : bougies Reservoir contre bougies Hyperliquid, sur les heures communes. */
export function reservoirCheck(res: readonly Candle[], hl: readonly Candle[]): ReservoirCheck {
  const byT = new Map(hl.filter(valid).map((c) => [c.t, c]));
  let common = 0, closeOk = 0, hlOk = 0;
  const vr: number[] = [];
  for (const r of res) {
    if (!valid(r)) continue;
    const h = byT.get(r.t); if (!h) continue;
    common++;
    if (rel(r.c, h.c) <= RESERVOIR.closeTol) closeOk++;
    if (rel(r.h, h.h) <= RESERVOIR.hlTol && rel(r.l, h.l) <= RESERVOIR.hlTol) hlOk++;
    if ((h.v ?? 0) > 0 && Number.isFinite(r.v) && (r.v ?? 0) > 0) vr.push(r.v! / h.v!);
  }
  const closeShare = common ? closeOk / common : 0, hlShare = common ? hlOk / common : 0, volRatio = vr.length ? median(vr) : null;
  const out = (ok: boolean, why: string): ReservoirCheck => ({ ok, common, closeShare: Math.round(closeShare * 1e4) / 1e4, hlShare: Math.round(hlShare * 1e4) / 1e4, volRatio: volRatio == null ? null : Math.round(volRatio * 1e4) / 1e4, why });
  if (common < RESERVOIR.minCommon) return out(false, `${common} heures communes (< ${RESERVOIR.minCommon})`);
  if (closeShare < RESERVOIR.share) return out(false, `clôture à ± ${RESERVOIR.closeTol * 100} % sur ${(closeShare * 100).toFixed(1)} % des heures`);
  if (hlShare < RESERVOIR.share) return out(false, `plus haut / plus bas à ± ${RESERVOIR.hlTol * 100} % sur ${(hlShare * 100).toFixed(1)} % des heures`);
  if (volRatio == null || rel(volRatio, 1) > RESERVOIR.volTol) return out(false, `volume médian × ${volRatio?.toFixed(2) ?? "?"} par rapport à Hyperliquid`);
  return out(true, "conforme");
}

export interface Extended { ok: boolean; candles: Candle[]; added: number; why: string; check?: ReservoirCheck }

/**
 * Historique allongé : bougies Reservoir valides strictement AVANT la première bougie Hyperliquid, puis les bougies
 * Hyperliquid telles quelles (aucun doublon). Refus (ok = false, `candles` = hl, même tableau) si le contrôle échoue,
 * s'il n'y a rien à ajouter, ou s'il y a un trou de plus de maxGapMs dans la partie ajoutée ou à la jonction.
 */
export function extendHistory(res: readonly Candle[], hl: Candle[]): Extended {
  const keep = (why: string, check?: ReservoirCheck): Extended => ({ ok: false, candles: hl, added: 0, why, ...(check ? { check } : {}) });
  if (!hl.length || !res.length) return keep("aucune bougie Reservoir");
  const check = reservoirCheck(res, hl);
  if (!check.ok) return keep(`contrôle : ${check.why}`, check);
  const start = hl[0]!.t;
  const seen = new Set<number>();
  const before = res.filter((c) => valid(c) && c.t < start && !seen.has(c.t) && seen.add(c.t)).sort((a, b) => a.t - b.t);
  if (!before.length) return keep("rien avant la première bougie Hyperliquid", check);
  for (let i = 1; i <= before.length; i++) {
    const next = i < before.length ? before[i]!.t : start;
    if (next - before[i - 1]!.t > RESERVOIR.maxGapMs) return keep(`trou de ${Math.round((next - before[i - 1]!.t) / 3_600_000)} h`, check);
  }
  const kept = before.slice(Math.max(0, before.length - Math.max(0, RESERVOIR.maxCandles - hl.length))); // plafond (temps de calcul)
  if (!kept.length) return keep("plafond atteint par les bougies Hyperliquid", check);
  return { ok: true, candles: [...kept, ...hl], added: kept.length, why: "allongé", check };
}

/**
 * Familles qui lisent des données datées hors bougies (financement, intérêt ouvert, funding du panier) : ces données ne
 * couvrent que la période Hyperliquid. Elles restent jugées sur les bougies Hyperliquid seules (jamais un signal manquant
 * pris pour une absence de signal sur la partie ajoutée).
 */
export const usesExtraData = (c: { family: string; params: unknown }): boolean =>
  needsFunding(c.family, c.params) || needsOi(c.family) || needsFundBasket(c.family);

/** Bougies à utiliser pour un réglage : historique allongé, sauf pour les familles à données datées. */
export const candlesFor = (c: { family: string; params: unknown }, hl: Candle[], long: Candle[]): Candle[] => (usesExtraData(c) ? hl : long);

/** Panier pour un réglage : chaque marché sur son historique allongé (s'il a passé le contrôle), sauf familles à données datées. */
export function setsFor<S extends { candles: Candle[]; long?: Candle[] }>(c: { family: string; params: unknown }, sets: S[] | null): S[] | null {
  if (!sets || usesExtraData(c)) return sets;
  return sets.map((s) => (s.long && s.long !== s.candles ? { ...s, candles: s.long } : s));
}
