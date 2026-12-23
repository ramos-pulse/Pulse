// 23/12 (séance groupée, demande de Ramos 04:34, technicien, proposition) : source « cj » (C-J du chasseur), RETOUR APRÈS UNE
// CASCADE DE LIQUIDATIONS. Raison : une vente forcée fait déborder le prix ; les fournisseurs de liquidité sont payés pour le ramener.
// Réglages FIGÉS ci-dessous, écrits avant tout run (un seul essai compté). Fonctions pures : aucun ordre, aucun appel réseau.
//
// Définition (bougies 1 h + liquidations horaires du même marché, table hl_liq) :
//  1. Cascade candidate à l'heure t : les liquidations d'un côté pèsent ≥ CJ.spikeMult × leur moyenne horaire des CJ.baseHours
//     heures d'avant (heures sans liquidation comptées 0), ≥ CJ.dominance × l'autre côté, ≥ CJ.minUsd, et la bougie t a bougé
//     dans le sens de la vente forcée (longs liquidés → bougie rouge ; shorts liquidés → bougie verte).
//  2. Signal = cascade du QUART SUPÉRIEUR : son rapport (liquidations ÷ moyenne) ≥ le 3e quartile des cascades candidates du même
//     marché sur les CJ.histDays jours d'avant (au moins CJ.minHist cascades connues). Rien du futur n'est lu.
//  3. Sens : longs liquidés → long (retour à la hausse) ; shorts liquidés → short. Entrée = clôture de la bougie t.
//     Stop au-delà de l'extrême de la cascade : bas − CJ.stopAtr × ATR(14) (haut + … pour un short).
//     Sortie fixe : objectif CJ.targetR R (ordre faiseur), barrière de temps CJ.maxBars bougies, stop d'abord.
import type { Source, SourceCandle, SourceSignal, Side } from "./sources.ts";

export const CJ = {
  spikeMult: 3, baseHours: 720, dominance: 2, minUsd: 50_000,
  quartile: 0.75, histDays: 90, minHist: 8,
  atrN: 14, stopAtr: 0.2, targetR: 1.5, maxBars: 4,
} as const;
export const HOUR = 3_600_000;

export interface LiqHour { t: number; long_usd: number; short_usd: number }
export interface CjSignal { side: Side; entry: number; stop: number; at: number; ratio: number; event: string }

/** ATR simple (moyenne des vrais écarts) des n bougies finissant à i ; null si pas assez de bougies. */
export function atrAt(c: readonly SourceCandle[], i: number, n: number = CJ.atrN): number | null {
  if (i < n) return null;
  let s = 0;
  for (let k = i - n + 1; k <= i; k++) { const p = c[k - 1]!.c, b = c[k]!; s += Math.max(b.h - b.l, Math.abs(b.h - p), Math.abs(b.l - p)); }
  return s / n;
}

const q = (xs: number[], p: number): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };

/**
 * Tous les signaux C-J d'un marché, dans l'ordre (un passage, fenêtres glissantes, sans futur).
 * candles : bougies 1 h triées ; liq : heures de liquidations triées (heures absentes = 0). `cand` (optionnel) reçoit les
 * heures de cascade candidate (pour le témoin : « même heure, sans cascade »).
 */
export function cjScan(candles: readonly SourceCandle[], liq: readonly LiqHour[], cand?: Set<number>): CjSignal[] {
  const byT = new Map<number, LiqHour>(); for (const x of liq) byT.set(x.t, x);
  if (!liq.length) return [];
  const first = liq[0]!.t, out: CjSignal[] = [], hist: { t: number; r: number }[] = [];
  // sommes glissantes des CJ.baseHours heures d'AVANT t (fenêtre sur le temps, pas sur les bougies)
  let sumL = 0, sumS = 0; const win: LiqHour[] = []; let wi = 0;
  const sortedLiq = liq;
  for (let i = 0; i < candles.length; i++) {
    const k = candles[i]!, t = k.t;
    while (wi < sortedLiq.length && sortedLiq[wi]!.t < t) { const x = sortedLiq[wi++]!; win.push(x); sumL += x.long_usd; sumS += x.short_usd; }
    while (win.length && win[0]!.t < t - CJ.baseHours * HOUR) { const x = win.shift()!; sumL -= x.long_usd; sumS -= x.short_usd; }
    if (t - first < CJ.baseHours * HOUR) continue; // base incomplète
    const x = byT.get(t); if (!x) continue;
    const baseL = sumL / CJ.baseHours, baseS = sumS / CJ.baseHours;
    const sides: { side: Side; usd: number; other: number; base: number; moved: boolean }[] = [
      { side: "long", usd: x.long_usd, other: x.short_usd, base: baseL, moved: k.c < k.o },   // longs liquidés : on achète le retour
      { side: "short", usd: x.short_usd, other: x.long_usd, base: baseS, moved: k.c > k.o },
    ];
    for (const s of sides) {
      if (!(s.base > 0) || !(s.usd >= CJ.minUsd) || !(s.usd >= CJ.spikeMult * s.base) || !(s.usd >= CJ.dominance * s.other) || !s.moved) continue;
      const ratio = s.usd / s.base;
      while (hist.length && hist[0]!.t < t - CJ.histDays * 86_400_000) hist.shift();
      const top = hist.length >= CJ.minHist && ratio >= q(hist.map((h) => h.r), CJ.quartile);
      hist.push({ t, r: ratio }); cand?.add(t);
      if (!top) continue;
      const atr = atrAt(candles, i); if (atr == null) continue;
      const stop = s.side === "long" ? k.l - CJ.stopAtr * atr : k.h + CJ.stopAtr * atr;
      if (s.side === "long" ? !(stop < k.c) : !(stop > k.c)) continue;
      out.push({ side: s.side, entry: k.c, stop, at: t, ratio, event: `cascade-${t}` });
    }
  }
  return out;
}

/** Source C-J : signal si la DERNIÈRE bougie close est une cascade du quart supérieur. data = { liq: LiqHour[] } du marché. */
export const cjSource: Source = {
  id: "cj",
  signal(asset, candles, data): SourceSignal | null {
    const liq = (data as { liq?: LiqHour[] } | undefined)?.liq;
    if (!liq?.length || !candles.length) return null;
    const last = candles.at(-1)!.t, s = cjScan(candles, liq).find((x) => x.at === last);
    return s ? { source: "cj", asset, side: s.side, entry: s.entry, stop: s.stop, targetR: CJ.targetR, maxBars: CJ.maxBars, at: s.at, event: s.event } : null;
  },
};
