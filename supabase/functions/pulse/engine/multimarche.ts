// MULTI-MARCHÉ (13/12, go de Ramos 13:20, choix A de 15:07) — logique pure, testable.
//
// Un même réglage (famille, intervalle, paramètres) est jugé sur un PANIER de 5 à 10 marchés perps liquides à la fois :
// les trades de test de tous les marchés sont regroupés pour atteindre les 50 trades de la porte (selection.ts, inchangée :
// PF test ≥ 1,2, PF validation ≥ 1,15, chance ≤ 0,1 pour N essais).
// Remarque du directeur : les cryptos bougent ensemble. Les trades ouverts dans la même heure, du même côté, sur plusieurs
// marchés ne comptent qu'UNE fois (gain moyen du groupe), pour les 50 trades comme pour le t de la chance, et pour le papier.
// Sinon le seuil baisserait sans qu'on ait plus d'information.

import { candidateKey, judge, segment, simulate, splitsOf, stampGrid, type Candidate, type EvalContext, type Evaluation, type Market } from "./research.ts";
import { GATE, HL_MAX_CANDLES, paperOf, planRefOf, type Paper } from "./selection.ts";
import type { BacktestResult, Candle } from "./strategy.ts";

export const MULTI = {
  size: 12,           // marchés par panier (le marché étudié + les plus échangés du jour) ; 16/12 : 6 → 12 (choix B de Ramos)
  min: 5, max: 12,    // bornes demandées par Ramos (16/12 : max 10 → 12)
  // 16/12 : bougies des marchés du panier gardées en mémoire cacheMs ; ensuite seules les dernières heures sont relues
  // (≈ 21 de poids au lieu de 100), pour charger 11 marchés dans le budget du cycle (600 − 100 du marché étudié)
  cacheMs: 6 * 3_600_000,
  // 16/12 (bougies en base) : bougies du panier gardées dans la table hl_candles_cache ; une ligne de moins de tailMs n'est
  // complétée que par ses dernières bougies (15m : ≤ 290 bougies = 25 de poids). Au-delà : rechargement complet (dans le budget).
  tailMs: 3 * 86_400_000,
  resumeMax: 150,     // simulations d'une revalidation coupée gardées en base (app_kv « multi_resume »), au plus
  // 17/12 : une revalidation coupée est reprise sur LE MÊME marché aux cycles perps suivants (même tranche de 6 h), au plus pinMax
  // fois de suite ; avant, le cycle suivant étudiait un autre marché et écrasait la reprise (diag 17/12 : 6 cycles coupés, 0 jugé)
  pinMax: 12,
  // 23/12 : reprise épinglée commencée sans jamais finir (la fonction a planté, 546) : abandonnée après crashMax essais
  crashMax: 2,
  // 17/12 (débit du chercheur) : part du budget de calcul donnée aux réglages en attente et à la revalidation reprise ; le reste
  // va aux réglages nouveaux (avant : tout le budget ou la recherche arrêtée au premier panier qui ne tenait pas)
  pinShare: 0.7,
  pendingMax: 3,       // réglages nouveaux en attente d'être jugés sur le panier (par marché étudié)
  loadParallel: 4,     // marchés du panier chargés en même temps (même poids Hyperliquid : seule l'attente change)
  saveEveryMs: 6 * 3_600_000, // ligne de hl_candles_cache réécrite seulement si elle a ce retard (avant : à chaque cycle, ~2,9 Mo)
  keepDays: 7,        // ligne de hl_candles_cache non relue depuis keepDays → effacée (marché sorti du panier)
  // 16/12 : le panel du funding relatif (P2) garde ses 8 marchés : le relever changerait le signal des lignes déjà jugées
  fundPanel: 8,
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
export function cycleWeight(cycle: number, count: number, iv: "1h" | "15m", others: number = MULTI.size + 1, warm = 0): number {
  const p = cyclePlan(cycle, count), bc = basketCount(count);
  if (!warm) { const loaded = affordable([...Array(others)], bc, p.basketBudget).length; return candleWeight(count) + (p.funding ? fundingWeight(fundingPoints(count, iv)) : 0) + loaded * candleWeight(bc); }
  // 16/12 : `warm` marchés du panier ont leurs bougies en mémoire (≤ cacheMs : au plus 6 h + 2 bougies à relire)
  const step = iv === "1h" ? 3_600_000 : 900_000, tail = Math.ceil(MULTI.tailMs / step) + 2; // 16/12 : pire relecture depuis la base
  const plan = planBasketLoad([...Array(others)].map((_, i) => ({ asset: String(i), bars: i < warm ? tail : null })), bc, p.basketBudget, MULTI.size - 1);
  return candleWeight(count) + (p.funding ? fundingWeight(fundingPoints(count, iv)) : 0) + plan.reduce((a, x) => a + x.weight, 0);
}
/**
 * 16/12 (panier 12) : quels marchés du panier charger ce cycle. `bars` = bougies à relire si le marché est en mémoire (null :
 * à charger en entier). Dans l'ordre de la liste ; un marché trop cher pour ce qui reste du budget est sauté (les suivants en
 * mémoire peuvent encore passer). Au plus `want` marchés.
 */
export function planBasketLoad<A extends string>(others: readonly { asset: A; bars: number | null }[], count: number, budget: number, want: number): { asset: A; bars: number | null; weight: number }[] {
  const out: { asset: A; bars: number | null; weight: number }[] = []; let spent = 0;
  for (const o of others) {
    if (out.length >= want) break;
    const w = o.bars != null ? candleWeight(o.bars) : candleWeight(count);
    if (spent + w > budget) continue;
    spent += w; out.push({ ...o, weight: w });
  }
  return out;
}
/** Bougies à relire pour compléter une mémoire dont la dernière bougie commence à `lastT` (+2 de marge). */
export const tailBars = (lastT: number, now: number, step: number): number => Math.max(0, Math.ceil((Math.floor(now / step) * step - lastT - step) / step)) + 2;
/** Complète `cached` par `fresh` (dernières bougies relues) : sans doublon, les `count` plus récentes ; un trou → null. */
export function mergeTail(cached: readonly Candle[], fresh: readonly Candle[], count: number, step: number): Candle[] | null {
  if (!cached.length) return null;
  const last = cached.at(-1)!.t, add = fresh.filter((x) => x.t > last).sort((a, b) => a.t - b.t);
  if (add.length && add[0]!.t !== last + step) return null;
  for (let i = 1; i < add.length; i++) if (add[i]!.t - add[i - 1]!.t !== step) return null;
  return [...cached, ...add].slice(-count);
}
/** 16/12 (bougies en base) : codage compact [t, o, h, l, c, v] pour la colonne jsonb de hl_candles_cache. */
export const packCandles = (c: readonly Candle[]): number[][] => c.map((x) => [x.t, x.o, x.h, x.l, x.c, x.v ?? 0]);
/** Décodage ; null si une ligne est invalide (jamais de bougie inventée). */
export function unpackCandles(rows: unknown): Candle[] | null {
  if (!Array.isArray(rows)) return null;
  const out: Candle[] = [];
  for (const r of rows) {
    if (!Array.isArray(r) || r.length !== 6 || !r.every((x) => typeof x === "number" && Number.isFinite(x))) return null;
    out.push({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] });
  }
  return out;
}
/**
 * 16/12 : bougies à relire chez Hyperliquid pour compléter une mémoire (instance ou base) ; null = à charger en entier
 * (rien, autre longueur demandée, ou dernière bougie plus vieille que MULTI.tailMs).
 */
export function cacheBars(hit: { n: number; candles: readonly Candle[] } | undefined, count: number, now: number, step: number, maxMs: number = MULTI.tailMs): number | null {
  if (!hit || hit.n !== count || !hit.candles.length) return null;
  const last = hit.candles.at(-1)!.t, closedEnd = Math.floor(now / step) * step;
  if (closedEnd - step - last > maxMs) return null;
  return tailBars(last, now, step);
}
/** 16/12 : nombre de marchés du panier qu'on peut simuler dans `leftMs` (au moins MULTI.min, sinon 0 = repris plus tard). */
export function fitCount(perMarketMs: number, leftMs: number, n: number): number {
  const k = perMarketMs > 0 ? Math.floor(leftMs / perMarketMs) : n;
  const out = Math.min(n, k);
  return out >= MULTI.min ? out : 0;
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
const openKey = (plan: { source?: string }, side: string) => { const id = planRefOf(plan.source); /* 21/12 : « v1 #id » = même plan que « chercheur #id » */ return `${id != null ? `#${id}` : plan.source ?? ""}|${side}`; };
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
export function basketOf<T extends { asset: string }>(list: readonly T[], main: string, n: number = MULTI.size, cap: number = MULTI.max): T[] | null {
  const first = list.find((x) => x.asset === main);
  if (!first) return null;
  const out = [first, ...list.filter((x, i) => x.asset !== main && list.findIndex((y) => y.asset === x.asset) === i)].slice(0, Math.min(Math.max(n, MULTI.min), cap)); // 16/12 : cap > max = candidats de réserve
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

/**
 * 16/12 (panier 12) : simulations mémorisées par (réglage, marché, frais, bougies, données). Une évaluation coupée par le budget
 * reprend au cycle suivant sans refaire les marchés déjà simulés ; le papier du panier aussi. Résultat identique (même entrée).
 */
export const SIM_CACHE = new Map<string, Log>();
const SIM_MAX = 400;
const ctxSig = (ctx: EvalContext | undefined) => { const x = (ctx ?? {}) as { extra?: Record<string, unknown>; blockedAt?: unknown };
  return `${x.blockedAt ? "b" : ""}${Object.entries(x.extra ?? {}).map(([k, v]) => `${k}:${Array.isArray(v) ? v.length : v ? 1 : 0}`).sort().join(",")}`; };
export const simKey = (c: Candidate, m: Market, candles: readonly Candle[], ctx?: EvalContext): string =>
  `${candidateKey(c)}|${m.symbol}|${m.feePct}|${candles.length}|${candles[0]?.t ?? 0}|${candles.at(-1)?.t ?? 0}|${candles.at(-1)?.c ?? 0}|${ctxSig(ctx)}`;
/** 16/12 (bougies en base) : clés des simulations utilisées pendant une revalidation (gardées en base si elle est coupée). */
export const SIM_TOUCH = { on: false, keys: new Set<string>() };
/** Simulations à garder en base : les plus récentes d'abord retenues, au plus `max`. */
export function simExport(keys: Iterable<string>, max: number = MULTI.resumeMax): [string, Log][] {
  const out: [string, Log][] = [];
  for (const k of keys) { const v = SIM_CACHE.get(k); if (v) out.push([k, v]); }
  return out.slice(-max);
}
/** Relit des simulations gardées en base (instance neuve) ; entrées invalides ignorées. Rend le nombre d'entrées reprises. */
export function simImport(entries: unknown): number {
  if (!Array.isArray(entries)) return 0;
  let n = 0;
  for (const e of entries) {
    if (!Array.isArray(e) || typeof e[0] !== "string" || !Array.isArray(e[1])) continue;
    if (SIM_CACHE.size >= SIM_MAX) SIM_CACHE.delete(SIM_CACHE.keys().next().value!);
    SIM_CACHE.set(e[0], e[1] as Log); n++;
  }
  return n;
}
/** 17/12 : état de la reprise gardé dans app_kv « multi_resume » (marché = marketKey du marché étudié, pins = cycles déjà repris). */
export interface ResumeState { slice?: number; entries?: unknown; market?: string; cut?: boolean; pins?: number; pending?: Pending[]; starts?: number }
/** 17/12 : réglage nouveau qui mérite le panier mais n'a pas tenu dans le cycle ; jugé aux cycles suivants (o = origine). */
export interface Pending { c: Candidate; o: string }
/** Met un réglage en attente (sans doublon, au plus MULTI.pendingMax). Rend true s'il a été ajouté. */
export function queuePending(q: Pending[], c: Candidate, o: string, max: number = MULTI.pendingMax): boolean {
  const k = candidateKey(c);
  if (q.length >= max || q.some((x) => candidateKey(x.c) === k)) return false;
  q.push({ c, o });
  return true;
}
/** Marché à reprendre ce cycle : revalidation coupée, même tranche (même photo snapSets), moins de `max` reprises ; sinon null. */
export function resumePin(v: ResumeState | null | undefined, slice: number, max: number = MULTI.pinMax): string | null {
  const open = (v?.cut && v.slice === slice) || !!v?.pending?.length; // 17/12 : des réglages en attente suffisent, toute tranche
  return open && typeof v!.market === "string" && (v!.pins ?? 0) < max && (v!.starts ?? 0) < MULTI.crashMax ? v!.market : null;
}
/** 23/12 : essai de reprise commencé, à écrire en base AVANT le travail lourd. resumeNext (fin normale) le remet à zéro ;
 *  un cycle qui plante le laisse compté → après MULTI.crashMax essais sans fin, resumePin rend la main à la rotation. */
export function pinStart(v: ResumeState): ResumeState {
  return { ...v, starts: (v.starts ?? 0) + 1 };
}
/** État à écrire après une revalidation : simulations gardées seulement si coupée ; reprises comptées pour le même marché. */
export function resumeNext(prev: ResumeState | null | undefined, slice: number, market: string, cut: boolean, entries: [string, Log][], pending: Pending[] = []): ResumeState {
  const open = cut || pending.length > 0, same = !!(prev?.cut || prev?.pending?.length) && prev!.market === market && (prev!.slice === slice || !!prev!.pending?.length);
  return { slice, market, cut, pins: open && same ? (prev!.pins ?? 0) + 1 : 0, entries: open ? entries : [], pending: pending.slice(0, MULTI.pendingMax) };
}
/** 17/12 : la ligne hl_candles_cache doit-elle être réécrite ? Chargée en entier (jamais en base), ou en base avec saveEveryMs de retard. */
export function cacheStale(h: { candles: readonly Candle[]; dirty?: boolean; dbLast?: number }, every: number = MULTI.saveEveryMs): boolean {
  if (!h.dirty || !h.candles.length) return false;
  return h.dbLast == null || h.candles.at(-1)!.t - h.dbLast >= every;
}
/** 17/12 : applique `fn` à chaque élément, au plus `n` à la fois ; résultats dans l'ordre des éléments. */
export async function mapLimit<T, R>(items: readonly T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length); let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]!, i); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return out;
}
function simOnce(c: Candidate, s: MultiSet, m: Market, onMs?: (ms: number) => void): Log {
  const k = simKey(c, m, s.candles, s.ctx), hit = SIM_CACHE.get(k);
  if (SIM_TOUCH.on) SIM_TOUCH.keys.add(k);
  if (hit) return hit;
  const a = performance.now();
  const log = simulate(onMarket(c, m), s.candles, m, s.ctx ?? {}).log;
  onMs?.(performance.now() - a);
  if (SIM_CACHE.size >= SIM_MAX) SIM_CACHE.delete(SIM_CACHE.keys().next().value!);
  SIM_CACHE.set(k, log);
  return log;
}

/**
 * 16/12 (panier 12) : photo des bougies pour la revalidation, figée par tranche de `g` (6 h). Fin : la dernière limite de
 * tranche ; début : la limite qui suit la 1re bougie. Une fenêtre glissante (Hyperliquid : toujours les N dernières bougies,
 * N × intervalle multiple de 6 h) donne la même photo pendant toute la tranche : les simulations mémorisées restent valables
 * d'un cycle à l'autre, et un panier de 12 trop long pour un cycle se termine en quelques cycles. Au plus 2 tranches retirées.
 */
export function snapSets(sets: MultiSet[], g: number = MULTI.cacheMs): MultiSet[] {
  return sets.map((s) => {
    const c = s.candles; if (c.length < 2) return s;
    const step = c[1]!.t - c[0]!.t, cut = Math.floor((c.at(-1)!.t + step) / g) * g, lo = Math.floor(c[0]!.t / g) * g + g;
    return { ...s, candles: c.filter((x) => x.t >= lo && x.t < cut) };
  });
}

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
    if (SIM_CACHE.has(simKey(c, s.m, s.candles, s.ctx))) { logs.push(simOnce(c, s, s.m)); continue; } // 16/12 : déjà simulé (cycle précédent)
    if (!more()) return null;
    logs.push(simOnce(c, s, s.m, onMarketMs));
  }
  const { third, split } = splitsOf(sets[0]!.candles);
  const all = dedupLog(logs);
  const e = judge(segment(all.filter((t) => t.t < third)), segment(all.filter((t) => t.t >= third && t.t < split)), segment(all.filter((t) => t.t >= split)), trials);
  e.test.multi = { markets: sets.map((s) => s.m.symbol), raw: logs.reduce((a, l) => a + l.filter((t) => t.t >= split).length, 0) };
  return stampGrid(c, e);
}

/** Papier d'un plan multi-marché : trades entrés après la découverte, sur tous les marchés, frais ×2, même dédoublonnage. */
export function paperMulti(c: Candidate, sets: MultiSet[], sinceT: number, more: () => boolean = () => true): Paper | null {
  const logs: Log[] = [];
  for (const s of sets) { // 16/12 : budget vérifié avant chaque marché (avant : 12 simulations d'un coup, sans contrôle)
    const m = { ...s.m, feePct: s.m.feePct * GATE.feeMult };
    if (!SIM_CACHE.has(simKey(c, m, s.candles, s.ctx)) && !more()) return null;
    logs.push(simOnce(c, s, m));
  }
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
