// MULTI-MARCHÉ (13/12, go de Ramos 13:20, choix A de 15:07) — logique pure, testable.
//
// Un même réglage (famille, intervalle, paramètres) est jugé sur un PANIER de 5 à 10 marchés perps liquides à la fois :
// les trades de test de tous les marchés sont regroupés pour atteindre les 50 trades de la porte (selection.ts, inchangée :
// PF test ≥ 1,2, PF validation ≥ 1,15, chance ≤ 0,1 pour N essais).
// Remarque du directeur : les cryptos bougent ensemble. Les trades ouverts dans la même heure, du même côté, sur plusieurs
// marchés ne comptent qu'UNE fois (gain moyen du groupe), pour les 50 trades comme pour le t de la chance, et pour le papier.
// Sinon le seuil baisserait sans qu'on ait plus d'information.

import { candidateKey, judge, segment, simulate, splitsOf, stampGrid, type Candidate, type EvalContext, type Evaluation, type Market } from "./research.ts";
import { GATE, HL_MAX_CANDLES, paperOf, planIdOf, type Paper } from "./selection.ts";
import type { BacktestResult, Candle } from "./strategy.ts";

export const MULTI = {
  size: 6,            // marchés par panier (le marché étudié + les plus échangés du jour)
  min: 5, max: 10,    // bornes demandées par Ramos
  bucketMs: 3_600_000, // fenêtre de regroupement : 1 h après le premier trade du groupe
  // Hyperliquid : 1 200 de poids par minute et par adresse IP, partagés avec le bot. candleSnapshot = 20 + 1 par tranche de
  // 60 bougies (4 800 bougies 1h ≈ 100). Les marchés du panier sont chargés dans la limite de ce poids par cycle (toutes les
  // 5 min), sans l'historique du financement (≈ 450 de poids par marché) : les réglages qui en ont besoin restent jugés seuls.
  weightPerCycle: 550, // (ancien budget du panier, gardé pour mémoire ; voir cycleMax)
  // 13/12 tour 2 (correction 3 du directeur) : un cycle perps COMPLET (bougies du marché étudié + financement + panier) pèse au
  // plus cycleMax. Un cycle qui charge le panier ne charge pas le financement (familles funding sautées ce cycle-là) ; un cycle
  // sur fundingEvery charge le financement sans panier, pour que les familles funding restent étudiées et revalidées.
  cycleMax: 600,
  fundingEvery: 4,
  // 13/12 tour 2 (correction 2) : un plan multi n'ouvre pas de 2e position du même côté moins de gapMs après sa dernière ouverture
  gapMs: 3_600_000,
};

/**
 * Poids Hyperliquid d'une lecture de bougies (doc « Rate limits » : 20 par demande + 1 par tranche de 60 bougies reçues).
 * hlCandles fait une demande par tranche de 5 000 bougies, mais Hyperliquid ne sert que les 5 000 dernières : au-delà, la
 * demande revient vide et coûte quand même 20.
 */
export const candleWeight = (count: number): number =>
  20 * Math.max(1, Math.ceil(count / HL_MAX_CANDLES)) + Math.ceil(Math.min(count, HL_MAX_CANDLES) / 60);
/** Poids de fundingHistory : pages de 500 points (20 chacune, + une dernière page vide ou presque) + 1 par tranche de 20 points. */
export const fundingWeight = (points: number): number => 20 * (Math.ceil(points / 500) + 1) + Math.ceil(points / 20);
/** Points de financement (1 par heure) lus pour un historique de `count` bougies de l'intervalle, plus un jour avant. */
export const fundingPoints = (count: number, iv: "1h" | "15m"): number => Math.ceil(count / (iv === "15m" ? 4 : 1)) + 24;
/** Bougies demandées par marché du panier : jamais plus que ce que Hyperliquid sert (pas de demande vide payée). */
export const basketCount = (count: number): number => Math.min(count, HL_MAX_CANDLES);

/** Plan d'un cycle perps du chercheur : financement OU panier, et budget du panier = cycleMax − poids déjà dépensé. */
export function cyclePlan(cycle: number, count: number): { funding: boolean; basketBudget: number } {
  if (cycle % MULTI.fundingEvery === 0) return { funding: true, basketBudget: 0 };
  return { funding: false, basketBudget: Math.max(0, MULTI.cycleMax - candleWeight(count)) };
}
/** Poids total d'un cycle perps (bougies du marché étudié + financement + panier chargé dans son budget). */
export function cycleWeight(cycle: number, count: number, iv: "1h" | "15m", others: number = MULTI.size + 1): number {
  const p = cyclePlan(cycle, count), bc = basketCount(count);
  const loaded = affordable([...Array(others)], bc, p.basketBudget).length;
  return candleWeight(count) + (p.funding ? fundingWeight(fundingPoints(count, iv)) : 0) + loaded * candleWeight(bc);
}
/** Marchés du panier qu'on peut charger avec ce budget (le marché étudié est déjà chargé). */
export function affordable<T>(others: readonly T[], count: number, budget: number = MULTI.weightPerCycle): T[] {
  const n = Math.floor(budget / candleWeight(count));
  return others.slice(0, Math.max(0, n));
}

/**
 * 13/12 tour 2 (correction 2) : un plan multi trade le même mouvement sur plusieurs marchés corrélés. Il n'ouvre pas de nouvelle
 * position du même côté moins de MULTI.gapMs après sa dernière ouverture, quel que soit le marché, y compris dans le même passage.
 * Un plan simple (sans `multi`) n'est jamais bloqué. Clé : id du plan du chercheur (sinon sa source) + côté.
 */
export type MultiOpen = Record<string, number>;
const openKey = (plan: { source?: string }, side: string) => { const id = planIdOf(plan.source); return `${id != null ? `#${id}` : plan.source ?? ""}|${side}`; };
export function multiBlocked(log: MultiOpen | undefined, plan: { multi?: 1; source?: string }, side: string, now: number): boolean {
  if (plan.multi !== 1) return false;
  const t = log?.[openKey(plan, side)];
  return t != null && now - t < MULTI.gapMs && now >= t;
}
/** Note l'ouverture (plans multi seulement) et retire les traces de plus de gapMs. */
export function multiMark(log: MultiOpen | undefined, plan: { multi?: 1; source?: string }, side: string, now: number): MultiOpen | undefined {
  if (plan.multi !== 1) return log;
  const out: MultiOpen = {};
  for (const [k, t] of Object.entries(log ?? {})) if (now - t < MULTI.gapMs) out[k] = t;
  out[openKey(plan, side)] = now;
  return out;
}

type Log = BacktestResult["log"];
export interface MultiSet { m: Market; candles: Candle[]; long?: Candle[]; ctx?: EvalContext } // long : historique allongé (reservoir.ts), 1h seulement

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
  return stampGrid(c, e);
}

/** Papier d'un plan multi-marché : trades entrés après la découverte, sur tous les marchés, frais ×2, même dédoublonnage. */
export function paperMulti(c: Candidate, sets: MultiSet[], sinceT: number): Paper {
  const logs = sets.map((s) => simulate(onMarket(c, s.m), s.candles, { ...s.m, feePct: s.m.feePct * GATE.feeMult }, s.ctx ?? {}).log);
  return paperOf(dedupLog(logs), sinceT);
}

/**
 * 15/12 (spécification 3 du directeur, boucle données tour 1) : marchés sur lesquels le PAPIER d'un plan est compté.
 * - Plan multi (own = marchés de son panier) : ceux de son panier encore chargés, au moins MULTI.min, sinon null (inchangé).
 * - Plan seul : tout le panier chargé ce cycle, s'il est bien celui de son marché (marché étudié en tête) et complet. Jamais
 *   pour un plan qui a déjà tradé en réel (son marché ne change pas en cours de route) ni pour une famille qui lit le
 *   financement (non chargé avec le panier). Le panier n'est ADOPTÉ que s'il passe la porte v2 (adoptBasket) : le plan devient
 *   alors multi (test.multi) et trade en réel exactement les marchés de son papier. Sinon, papier sur son marché, comme avant.
 */
export function paperSetsOf(own: readonly string[] | undefined, sets: MultiSet[] | null, symbol: string, o: { liveTrades?: number; funding?: boolean } = {}): MultiSet[] | null {
  if (!sets) return null;
  if (own) { const rs = sets.filter((x) => own.includes(x.m.symbol)); return rs.length >= MULTI.min ? rs : null; }
  if ((o.liveTrades ?? 0) > 0 || o.funding) return null;
  return sets[0]?.m.symbol === symbol && sets.length >= MULTI.min ? sets : null;
}
/** Le panier remplace le marché seul seulement si son évaluation passe la porte v2 (verdict « prometteuse »). */
export const adoptBasket = (e: Pick<Evaluation, "verdict"> | null | undefined): boolean => e?.verdict === "prometteuse";

/**
 * « Appliquer » à la main (15/12) : un plan multi est posé sur TOUS les marchés de son panier (avant : un seul, sans la règle
 * « une position par côté et par heure »). Les nouveaux d'abord, les anciens plans des mêmes marchés remplacés, plafond `max`.
 */
export function applyPlans<P extends { asset: string }>(news: P[], cur: readonly P[], max: number): P[] {
  if (!news.length) throw new Error("aucun marché de ce plan n'est listé aujourd'hui");
  return [...news, ...cur.filter((p) => !news.some((n) => n.asset === p.asset))].slice(0, max);
}

/** Marchés sur lesquels un plan trade en réel : ceux de son panier encore listés aujourd'hui (une ligne simple : son marché). */
export function multiAssets(r: { symbol?: string | null; test: { multi?: { markets: string[] } } | Record<string, unknown> }, listed: readonly { asset: string }[]): string[] {
  const ms = (r.test as { multi?: { markets?: string[] } }).multi?.markets;
  if (!ms?.length) return r.symbol ? [r.symbol] : [];
  return ms.filter((a) => listed.some((x) => x.asset === a));
}

/** Clé d'une ligne multi-marché : distincte de celle d'un marché seul (anciennes lignes intactes). */
export const multiKey = (c: Candidate): string => `multi|${candidateKey(c)}`;
