// STATISTICIEN DES FIGURES (30/11) — la méthode de Thomas Bulkowski, appliquée aux marchés de Pulse.
//
// Bulkowski a repéré des dizaines de milliers de figures sur des actions (bougies journalières) et mesuré, pour chacune,
// ce qui s'est passé ENSUITE, indépendamment de toute règle de trading : hausse obtenue, échecs, objectif atteint, retour
// en arrière. Ici, même travail sur NOS marchés (crypto, 1 h et 15 min) : chaque figure, repérée avec des réglages
// standard, est suivie sur sa durée maximale, sans stop qui la coupe :
//  - mouvement favorable maximal (en % et en ATR), mouvement défavorable maximal ;
//  - échec = jamais 1 ATR en sa faveur (l'équivalent crypto des « moins de 5 % » de Bulkowski) ;
//  - objectif atteint avant le stop, stop touché avant l'objectif, ni l'un ni l'autre ;
//  - retour en arrière : après 1 ATR de gain, le prix revient au prix d'entrée (le « throwback » de Bulkowski) ;
//  - résultat à la fin de la durée, et durée médiane pour atteindre l'objectif.
// Le chercheur s'en sert pour répartir son temps (les figures qui marchent sur un marché y sont plus explorées), et l'app
// affiche le tableau, comme le classement de Bulkowski.
import { setupSignal, type Extra, type SetupFamily, type SetupParams } from "./setups.ts";
import type { Candle } from "./strategy.ts";

/** Réglages standard de chaque figure (le milieu des grilles du chercheur) : on étudie la figure, pas un réglage. */
export const FIG_STD: Record<string, { family: SetupFamily; params: SetupParams; name: string }> = {
  v: { family: "retournement", params: { look: 12, drop: 4, reclaim: 0.5, tgt: 1, hold: 24 }, name: "V" },
  v_etendu: { family: "retournement", params: { look: 12, drop: 4, reclaim: 0.5, tgt: 1, hold: 24, pause: 1 }, name: "V étendu" },
  arrondi: { family: "arrondi", params: { look: 72, r2: 0.7, depth: 3, stopAtr: 2, tgt: 1, hold: 48 }, name: "fond / sommet arrondi" },
  tasse: { family: "tasse", params: { look: 48, hb: 5, r2: 0.6, depth: 3, tgt: 1, hold: 48 }, name: "tasse avec anse" },
  bump: { family: "bump", params: { look: 72, steep: 2, depth: 3, stopAtr: 2, tgt: 1.5, hold: 24 }, name: "bump-and-run" },
};
/** Bougies passées au signal à chaque pas (assez pour la plus longue figure et les moyennes ; évite de recopier tout l'historique). */
const WINDOW = 300;

export interface FigEvent { t: number; side: "long" | "short"; mfePct: number; mfeAtr: number; maePct: number; outcome: "objectif" | "stop" | "aucun"; bars: number | null; throwback: boolean; endPct: number }
/** Toutes les figures repérées dans l'historique, suivies sur leur durée maximale (les figures trop récentes sont ignorées). */
export function studyEvents(family: SetupFamily, candles: Candle[], P: SetupParams, allowShort: boolean, extra?: Extra): FigEvent[] {
  const hold = (P as { hold?: number }).hold ?? 24, out: FigEvent[] = [];
  for (let i = 205; i + hold < candles.length; i++) {
    const sig = setupSignal(family, candles.slice(Math.max(0, i + 1 - WINDOW), i + 1), allowShort, P, extra);
    if (!sig.side || !(sig.atr > 0)) continue;
    const long = sig.side === "long", e = candles[i]!.c;
    let mfe = 0, mae = 0, outcome: FigEvent["outcome"] = "aucun", bars: number | null = null, up1 = false, throwback = false;
    for (let j = i + 1; j <= i + hold; j++) {
      const x = candles[j]!, fav = long ? x.h - e : e - x.l, adv = long ? e - x.l : x.h - e;
      if (up1 && (long ? x.l <= e : x.h >= e)) throwback = true;
      mfe = Math.max(mfe, fav); mae = Math.max(mae, adv); if (fav >= sig.atr) up1 = true;
      if (outcome === "aucun") {
        const hitStop = long ? x.l <= sig.stop : x.h >= sig.stop, hitTgt = sig.target != null && (long ? x.h >= sig.target : x.l <= sig.target);
        if (hitStop) outcome = "stop"; else if (hitTgt) { outcome = "objectif"; bars = j - i; } // les deux dans la même bougie : compté comme stop (prudent)
      }
    }
    const end = candles[i + hold]!.c;
    out.push({ t: candles[i]!.t, side: sig.side, mfePct: (mfe / e) * 100, mfeAtr: mfe / sig.atr, maePct: (mae / e) * 100, outcome, bars, throwback, endPct: ((long ? end - e : e - end) / e) * 100 });
  }
  return out;
}

export interface FigSummary { n: number; shorts: number; failPct: number; targetPct: number; stopPct: number; avgMfePct: number; medMfeAtr: number; avgMaePct: number; throwbackPct: number; avgEndPct: number; medBars: number | null }
const pct = (k: number, n: number) => (n ? Math.round((k / n) * 1000) / 10 : 0);
const r2 = (x: number) => Math.round(x * 100) / 100;
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
export function summarize(ev: FigEvent[]): FigSummary {
  const n = ev.length, avg = (f: (e: FigEvent) => number) => (n ? ev.reduce((t, e) => t + f(e), 0) / n : 0);
  const mb = median(ev.filter((e) => e.bars != null).map((e) => e.bars!));
  return { n, shorts: ev.filter((e) => e.side === "short").length, failPct: pct(ev.filter((e) => e.mfeAtr < 1).length, n), targetPct: pct(ev.filter((e) => e.outcome === "objectif").length, n),
    stopPct: pct(ev.filter((e) => e.outcome === "stop").length, n), avgMfePct: r2(avg((e) => e.mfePct)), medMfeAtr: r2(median(ev.map((e) => e.mfeAtr)) ?? 0), avgMaePct: r2(avg((e) => e.maePct)),
    throwbackPct: pct(ev.filter((e) => e.throwback).length, n), avgEndPct: r2(avg((e) => e.endPct)), medBars: mb };
}
/** Regroupe les bilans de plusieurs marchés (moyennes pondérées par le nombre de figures ; médianes approchées de même). */
export function merge(list: FigSummary[]): FigSummary {
  const n = list.reduce((t, s) => t + s.n, 0), w = (f: (s: FigSummary) => number) => (n ? list.reduce((t, s) => t + f(s) * s.n, 0) / n : 0);
  const withBars = list.filter((s) => s.medBars != null && s.n), nb = withBars.reduce((t, s) => t + s.n, 0);
  return { n, shorts: list.reduce((t, s) => t + s.shorts, 0), failPct: r2(w((s) => s.failPct)), targetPct: r2(w((s) => s.targetPct)), stopPct: r2(w((s) => s.stopPct)), avgMfePct: r2(w((s) => s.avgMfePct)),
    medMfeAtr: r2(w((s) => s.medMfeAtr)), avgMaePct: r2(w((s) => s.avgMaePct)), throwbackPct: r2(w((s) => s.throwbackPct)), avgEndPct: r2(w((s) => s.avgEndPct)),
    medBars: nb ? Math.round(withBars.reduce((t, s) => t + s.medBars! * s.n, 0) / nb) : null };
}
/** Étude complète d'un marché : chaque figure standard. */
export function studyMarket(candles: Candle[], allowShort: boolean, extra?: Extra): Record<string, FigSummary> {
  return Object.fromEntries(Object.entries(FIG_STD).map(([k, f]) => [k, summarize(studyEvents(f.family, candles, f.params, allowShort, extra))]));
}
/**
 * Coup de pouce au temps de recherche d'une famille sur un marché (×0,5 à ×2) : selon la part de figures qui atteignent leur
 * objectif avant leur stop. 50/50 = ×1. Moins de FIG.minN figures : pas assez de recul, ×1.
 */
export const FIG = { minN: 8, staleDays: 3 };
export function figFactor(s: FigSummary | undefined): number {
  if (!s || s.n < FIG.minN || s.targetPct + s.stopPct <= 0) return 1;
  const q = s.targetPct / (s.targetPct + s.stopPct);
  return Math.min(2, Math.max(0.5, q / 0.5));
}
/** Familles du chercheur concernées et la clé d'étude qui les représente (le V et le V étendu comptent pour « retournement »). */
export function familyFactor(stats: Record<string, FigSummary> | undefined, family: string): number {
  if (!stats) return 1;
  if (family === "retournement") return Math.max(figFactor(stats.v), figFactor(stats.v_etendu));
  return family === "arrondi" || family === "tasse" || family === "bump" ? figFactor(stats[family]) : 1;
}
