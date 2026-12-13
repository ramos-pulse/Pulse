// MULTI-MARCHÉ (13/12, go de Ramos 13:20, choix A de 15:07) — logique pure, testable.
//
// Un même réglage (famille, intervalle, paramètres) est jugé sur un PANIER de 5 à 10 marchés perps liquides à la fois :
// les trades de test de tous les marchés sont regroupés pour atteindre les 50 trades de la porte (selection.ts, inchangée :
// PF test ≥ 1,2, PF validation ≥ 1,15, chance ≤ 0,1 pour N essais).
// Remarque du directeur : les cryptos bougent ensemble. Les trades ouverts dans la même heure, du même côté, sur plusieurs
// marchés ne comptent qu'UNE fois (gain moyen du groupe), pour les 50 trades comme pour le t de la chance, et pour le papier.
// Sinon le seuil baisserait sans qu'on ait plus d'information.

import { candidateKey, judge, segment, simulate, splitsOf, type Candidate, type EvalContext, type Evaluation, type Market } from "./research.ts";
import { GATE, paperOf, type Paper } from "./selection.ts";
import type { BacktestResult, Candle } from "./strategy.ts";

export const MULTI = {
  size: 6,            // marchés par panier (le marché étudié + les plus échangés du jour)
  min: 5, max: 10,    // bornes demandées par Ramos
  bucketMs: 3_600_000, // fenêtre de regroupement : 1 h après le premier trade du groupe
  // Hyperliquid : 1 200 de poids par minute et par adresse IP, partagés avec le bot. candleSnapshot = 20 + 1 par tranche de
  // 60 bougies (4 800 bougies 1h ≈ 100). Les marchés du panier sont chargés dans la limite de ce poids par cycle (toutes les
  // 5 min), sans l'historique du financement (≈ 450 de poids par marché) : les réglages qui en ont besoin restent jugés seuls.
  weightPerCycle: 550,
};

/** Poids Hyperliquid estimé d'une demande de bougies (doc « Rate limits »). */
export const candleWeight = (count: number): number => 20 + Math.ceil(count / 60);
/** Marchés du panier qu'on peut charger ce cycle sans dépasser MULTI.weightPerCycle (le marché étudié est déjà chargé). */
export function affordable<T>(others: readonly T[], count: number, budget: number = MULTI.weightPerCycle): T[] {
  const n = Math.floor(budget / candleWeight(count));
  return others.slice(0, Math.max(0, n));
}

type Log = BacktestResult["log"];
export interface MultiSet { m: Market; candles: Candle[]; ctx?: EvalContext }

/** Panier : le marché étudié d'abord, puis les suivants de la liste (triée par volume du jour). null s'il manque des marchés. */
export function basketOf<T extends { asset: string }>(list: readonly T[], main: string, n: number = MULTI.size): T[] | null {
  const first = list.find((x) => x.asset === main);
  if (!first) return null;
  const out = [first, ...list.filter((x, i) => x.asset !== main && list.findIndex((y) => y.asset === x.asset) === i)].slice(0, Math.min(Math.max(n, MULTI.min), MULTI.max));
  return out.length >= MULTI.min ? out : null;
}

/**
 * Regroupe les trades de plusieurs marchés : ceux du même côté, ouverts sur des marchés différents moins de `windowMs`
 * après le PREMIER trade du groupe, deviennent UN trade (gain moyen). Fenêtre glissante, pas l'heure d'horloge : en 15m,
 * 10:45 et 11:00 sont le même mouvement (S1 du directeur, 13/12 nuit). Pas de chaîne : la fenêtre ne s'allonge jamais.
 * Deux trades d'un même marché ne sont jamais fusionnés entre eux.
 */
export function dedupLog(logs: Log[], windowMs: number = MULTI.bucketMs): Log {
  const all = logs.flatMap((log, m) => log.map((tr, i) => ({ tr, m, i, t0: tr.t0 ?? tr.t })))
    .sort((a, b) => a.t0 - b.t0 || a.m - b.m || a.i - b.i);
  const groups: { start: number; side: string; markets: Set<number>; trades: Log }[] = [];
  let from = 0; // groupes plus vieux que la fenêtre : fermés
  for (const x of all) {
    while (from < groups.length && x.t0 - groups[from]!.start >= windowMs) from++;
    let g = null;
    for (let j = from; j < groups.length; j++) {
      const c = groups[j]!;
      if (c.side === x.tr.side && x.t0 - c.start < windowMs && !c.markets.has(x.m)) { g = c; break; }
    }
    if (g) { g.markets.add(x.m); g.trades.push(x.tr); }
    else groups.push({ start: x.t0, side: x.tr.side, markets: new Set([x.m]), trades: [x.tr] });
  }
  const out: Log = groups.map((g) => ({ ...g.trades[0]!, pnlPct: g.trades.reduce((a, x) => a + x.pnlPct, 0) / g.trades.length }));
  return out.sort((a, b) => a.t - b.t || (a.t0 ?? a.t) - (b.t0 ?? b.t));
}

/**
 * Pré-filtre (parade du budget) : un réglage qui perd DÉJÀ sur l'entraînement ou la validation du marché étudié n'est pas
 * rejugé sur le panier. Il ne lit jamais le test. Trop peu de trades sur un seul marché n'est pas un motif d'abandon.
 */
export const worthMulti = (e: Pick<Evaluation, "train" | "valid">): boolean =>
  !(e.train.trades >= 3 && e.train.profitFactor < 1.05) && !(e.valid.trades >= 2 && e.valid.profitFactor < 1);

/** Le même réglage, posé sur un autre marché du panier. */
const onMarket = (c: Candidate, m: Market): Candidate => ({ ...c, market: m.name, product: m.product, symbol: m.symbol, interval: m.interval });

/**
 * Juge un réglage sur tout le panier. Les trois périodes sont prises sur le marché étudié (sets[0]) et appliquées à tous.
 * `more()` est vérifié avant chaque marché : si le temps manque, null (rien n'est écrit, le réglage sera repris plus tard).
 */
export function evaluateMulti(c: Candidate, sets: MultiSet[], trials: number, more: () => boolean = () => true, onMarketMs?: (ms: number) => void): Evaluation | null {
  if (!sets.length) return null;
  const logs: Log[] = [];
  for (const s of sets) {
    if (!more()) return null;
    const a = performance.now();
    logs.push(simulate(onMarket(c, s.m), s.candles, s.m, s.ctx ?? {}).log);
    onMarketMs?.(performance.now() - a);
  }
  const { third, split } = splitsOf(sets[0]!.candles);
  const all = dedupLog(logs);
  const e = judge(segment(all.filter((t) => t.t < third)), segment(all.filter((t) => t.t >= third && t.t < split)), segment(all.filter((t) => t.t >= split)), trials);
  e.test.multi = { markets: sets.map((s) => s.m.symbol), raw: logs.reduce((a, l) => a + l.filter((t) => t.t >= split).length, 0) };
  return e;
}

/** Papier d'un plan multi-marché : trades entrés après la découverte, sur tous les marchés, frais ×2, même dédoublonnage. */
export function paperMulti(c: Candidate, sets: MultiSet[], sinceT: number): Paper {
  const logs = sets.map((s) => simulate(onMarket(c, s.m), s.candles, { ...s.m, feePct: s.m.feePct * GATE.feeMult }, s.ctx ?? {}).log);
  return paperOf(dedupLog(logs), sinceT);
}

/** Marchés sur lesquels un plan trade en réel : ceux de son panier encore listés aujourd'hui (une ligne simple : son marché). */
export function multiAssets(r: { symbol?: string | null; test: { multi?: { markets: string[] } } | Record<string, unknown> }, listed: readonly { asset: string }[]): string[] {
  const ms = (r.test as { multi?: { markets?: string[] } }).multi?.markets;
  if (!ms?.length) return r.symbol ? [r.symbol] : [];
  return ms.filter((a) => listed.some((x) => x.asset === a));
}

/** Clé d'une ligne multi-marché : distincte de celle d'un marché seul (anciennes lignes intactes). */
export const multiKey = (c: Candidate): string => `multi|${candidateKey(c)}`;
