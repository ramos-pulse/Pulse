// L'AGENT CHERCHEUR : invente, teste et améliore des stratégies sans arrêt (logique pure, testable).
//
// Pour ne pas se mentir, chaque stratégie est jugée HORS ÉCHANTILLON :
//  - elle est évaluée sur les 2/3 les plus anciens de l'historique (« entraînement »),
//  - puis sur le dernier tiers, qu'aucun réglage n'a « vu » (« validation »).
// Une stratégie qui ne gagne que sur l'entraînement a appris le passé par cœur : elle est rejetée.
// Les meilleures servent de parents : le chercheur les fait muter légèrement pour trouver mieux.
import { backtest, backtestRsi, type BacktestResult, type Candle, type Interval, type Params, type RsiParams, type SimOpts, SPOT_COOLDOWN_MS, REBOND_COOLDOWN_MS, HALF } from "./strategy.ts";
import { backtestGrid, describeGrid, GRID_REPLAY_V, type GridParams } from "./grid.ts";
import { GATE, testGate } from "./selection.ts";
import { backtestSetup, describeSetup, EDGE, EDGE_FAMILIES, exitText, isSetup, type Extra, type SetupFamily, type SetupParams } from "./setups.ts";

export type Family = "tendance" | "rsi" | SetupFamily | "grille"; // grille (29/11) : bot 2, testée et suivie à blanc seulement
export type BotKind = "spot" | "perps";

export interface Market { name: string; product: string; symbol: string; kind: BotKind; interval: Interval; feePct: number; hourlyCost: number; cap: number }

export interface Candidate {
  market: string;            // nom affiché, ex. « Spot SOL »
  product: string;           // historique Coinbase, ex. « SOL-USD »
  symbol: string;            // token (spot) ou marché perps (SOL, ETH, BTC)
  kind: BotKind;
  interval: Interval;        // 1 h, ou 15 min pour le scalping
  family: Family;
  params: Params | RsiParams | SetupParams | GridParams;
}

export interface SegmentStats { trades: number; winRate: number; profitFactor: number; returnPct: number; maxDrawdownPct: number; worstDayPct?: number; meanPct?: number; sdPct?: number; luck?: number;
  movePct?: number; // 30/11 : mouvement moyen du PRIX par trade, dans le sens du trade, en % (même unité que les frais)
  periodsWon?: number; gate?: number; gridV?: number; paper?: { trades: number; meanPct: number; since: string; ok: boolean }; multi?: { markets: string[]; raw: number } } // 13/12 : version de la porte et papier (selection.ts) // 28/11 : nombre de tiers de l'historique gagnés (sur 3, le dernier = période jamais vue)
export interface Evaluation { train: SegmentStats; valid: SegmentStats; test: SegmentStats; score: number; verdict: "prometteuse" | "à surveiller" | "rejetée"; why: string }

const pick = <T>(rnd: () => number, list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;

export const SPACE = {
  tendance: { breakout: [12, 24, 36, 48, 72, 96], trailAtr: [2, 2.5, 3, 3.5, 4], minTrend: [0.5, 0.8, 1, 1.2, 1.5, 2] , half: [0, 1], tight: [0, 1], hr: [1.5, 2, 3], hf: [0.33, 0.5], tr: [1.5, 2, 3], tm: [0.5, 0.67] }, // 29/11 : réglages de sortie appris (vente partielle, stop resserré)
  rsi: { rsiPeriod: [7, 10, 14, 21], entry: [20, 25, 30, 35], exit: [45, 50, 55, 60, 65], smaPeriod: [50, 100, 150, 200], swingBars: [5, 10, 15, 20] },
  range: { bbPeriod: [14, 20, 30], bbK: [1.5, 2, 2.5], stopAtr: [1, 1.5, 2, 3], maxTrend: [0.5, 1, 1.5] },
  orb: { session: ["utc"], /* 28/11 : non-stop, les séances Europe / Wall Street ne jouent pas le week-end */ zoneMin: [15, 30, 60], target: [1, 1.5, 2, 3], window: [2, 4, 6] },
  vwap: { dev: [1.5, 2, 2.5, 3], stopAtr: [1, 1.5, 2], maxTrend: [0.5, 1, 1.5, 3] },
  squeeze: { bbPeriod: [20], bbK: [2], lookback: [50, 100, 200], pct: [0.05, 0.1, 0.2], trailAtr: [1.5, 2, 2.5, 3] , half: [0, 1], tight: [0, 1], hr: [1.5, 2, 3], hf: [0.33, 0.5], tr: [1.5, 2, 3], tm: [0.5, 0.67] },
  volume: { volMult: [2, 2.5, 3, 4], body: [0.6, 0.8, 1.2], trailAtr: [1.5, 2, 2.5, 3] , half: [0, 1], tight: [0, 1], hr: [1.5, 2, 3], hf: [0.33, 0.5], tr: [1.5, 2, 3], tm: [0.5, 0.67] },
  grille: { n: [2, 3], stepAtr: [0.4, 0.7, 1, 1.5], look: [24, 48, 96], maxDrift: [0.15, 0.3], stopAtr: [1, 2], holdH: [24, 72] }, // 29/11 : grille (perps)
  funding: { level: [0.00002, 0.00004, 0.00008], stopAtr: [1.5, 2, 3], hold: [8, 16, 32, 48], run: [0, 1] }, // 29/11 : run = laisser courir les gagnants
  // 29/11 : variantes rebond (0 / "bougie" / "atr" = sans la variante)
  rebond: { drop: [2, 2.5, 3, 4, 5], target: [0.3, 0.5, 0.7, 1], stopAtr: [1, 1.5, 2, 3], hold: [2, 4, 8, 12],
    dropShort: [0, 3, 4, 5, 6], wick: [0, 1], volMult: [0, 2, 3], tmode: ["bougie", "vwap"], smode: ["atr", "meche"], knife: [0, 2, 3],
    fund: [0, 0, 0.00001, 0.00002, 0.00004] }, // 29/11 : rebond + funding (perps seulement ; 0 = sans, 2 fois sur 5)
  // 30/11 : retournement en V (entrée sur reprise confirmée, jamais au creux)
  retournement: { look: [6, 8, 12, 16, 24], drop: [3, 4, 5, 6, 8], reclaim: [0.382, 0.5, 0.618], tgt: [0.8, 1], hold: [6, 12, 24, 48], volMult: [0, 0, 1.5, 2, 3],
    fund: [0, 0, 0, 0.00001, 0.00002], pause: [0, 1] }, // pause = « V étendu » (pause au fond acceptée)
  // 30/11 : figures de Bulkowski les plus fiables
  arrondi: { look: [48, 72, 96, 144], r2: [0.6, 0.7, 0.8], depth: [2, 3, 4, 6], stopAtr: [1.5, 2, 3], tgt: [0.5, 1], hold: [24, 48, 96] },
  tasse: { look: [30, 48, 72, 96], hb: [3, 5, 8, 12], r2: [0.5, 0.6, 0.7], depth: [2, 3, 4, 6], tgt: [0.5, 1], hold: [24, 48, 96] },
  bump: { look: [48, 72, 96], steep: [2, 3], depth: [2, 3, 4, 6], stopAtr: [1.5, 2, 3], tgt: [1, 1.5, 2], hold: [12, 24, 48] },
  // 15/12 (pivot P1 du directeur) : 4 essais seulement, perps 1h, données hl_oi (voir DesendParams)
  desendettement: { oiDrop: [0.03, 0.05], move: [1.5, 2] },
  // 15/12 (pivot P2 du directeur) : 2 essais seulement (≈ 9 et 18 %/an d'écart), perps 1h, données hl_funding (voir fundrel.ts)
  fundrel: { spread: [0.00001, 0.00002] },
} as const;
/** Familles proposées selon le bot : le spot n'achète que (pas de range ni de funding). */
export const FAMILIES: Record<BotKind, Family[]> = {
  spot: ["tendance", "rsi", "orb", "vwap", "squeeze", "volume", "rebond", "retournement", "arrondi", "tasse", "bump"],
  perps: ["tendance", "range", "orb", "vwap", "squeeze", "volume", "funding", "rebond", "retournement", "arrondi", "tasse", "bump", "grille", "desendettement", "fundrel"],
};
/** Part des stratégies testées avec le filtre « heures actives » (pas d'entrée la nuit ni le week-end). */
export const HOURS_SHARE = 0; // 28/11 : Ramos veut des bots qui tradent 24 h/24, 7 j/7 — plus de variante « heures actives seulement »
/** Part des stratégies de tendance tirées en « achat sur repli » plutôt qu'en cassure. */
export const PULLBACK_SHARE = 0.4;

/** Réglages supplémentaires explorés quand la nervosité est « Nerveux » ou plus : cassures très courtes, stops serrés, RSI rapide. */
export const SPACE_FAST = {
  tendance: { breakout: [6, 8], trailAtr: [1.5], minTrend: [0.3] },
  rsi: { rsiPeriod: [5], entry: [40], exit: [] as number[], smaPeriod: [20], swingBars: [3] },
  range: { bbPeriod: [10], bbK: [1.2], stopAtr: [] as number[], maxTrend: [] as number[] },
  vwap: { dev: [1], stopAtr: [] as number[], maxTrend: [] as number[] },
  volume: { volMult: [1.6], body: [0.4], trailAtr: [1.2] },
  squeeze: { pct: [0.3], trailAtr: [1.2] },
} as const;
type Grid = Record<string, readonly (number | string)[]>;
type Space = Record<Family, Grid>;
/** Espace de recherche : normal, ou élargi aux réglages nerveux. Les listes restent triées (les mutations bougent d'un cran). */
export function space(fast = false): Space {
  if (!fast) return SPACE as unknown as Space;
  const merge = (a: Grid, b: Record<string, readonly number[]> = {}): Grid =>
    Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v[0] === "string" ? v : [...new Set([...(b[k] ?? []), ...(v as readonly number[])])].sort((x, y) => x - y)]));
  const F = SPACE_FAST as unknown as Record<string, Record<string, readonly number[]>>;
  return Object.fromEntries(Object.entries(SPACE).map(([f, g]) => [f, merge(g as Grid, F[f])])) as Space;
}

/**
 * Rythme d'une stratégie : 0 calme, 1 normal, 2 nerveux, 3 très nerveux.
 * Bougies de 15 min, cassures courtes et RSI rapide la rendent plus nerveuse (plus de trades).
 */
export function tempo(c: { interval?: string | null; family: Family; params: unknown }): number {
  const p = c.params as Record<string, unknown>;
  let t = 1 + (c.interval === "15m" ? 1 : 0);
  const b = Number(p.breakout), r = Number(p.rsiPeriod);
  if (c.family === "range") t += Number(p.bbPeriod) <= 14 ? 1 : 0;
  else if (c.family === "orb" || c.family === "volume") t += 1;            // plusieurs occasions par jour
  else if (c.family === "vwap") t += Number(p.dev) <= 1.5 ? 1 : 0;
  else if (c.family === "squeeze") t += Number(p.pct) >= 0.2 ? 1 : 0;
  else if (c.family === "funding") t -= 1;
  else if (c.family === "rebond") t += Number(p.drop) <= 2.5 ? 1 : 0;                                  // rare
  else if (c.family === "retournement") t += Number(p.look) <= 8 ? 1 : Number(p.look) >= 24 ? -1 : 0;
  else if (c.family === "arrondi" || c.family === "tasse" || c.family === "bump") t -= 1; // figures longues : peu de trades
  else if (c.family === "tendance") t += (b <= 12 ? 1 : b >= 48 ? -1 : 0) + (p.entry === "repli" ? 1 : 0);
  else t += r <= 7 ? 1 : r >= 21 ? -1 : 0;
  return Math.max(0, Math.min(3, t));
}

// ---------------------------------------------------------------------------------------------------
// RÉPARTITION INTELLIGENTE DU TEMPS (28/11) : le chercheur apprend de ses propres résultats.
// ---------------------------------------------------------------------------------------------------
/** Compteurs avec oubli progressif : n = stratégies testées, ok = non rejetées, last = dernier passage (marchés). */
export interface Tally { n: number; ok: number; last?: number }
export interface ResearchStats {
  family: Record<string, Tally>; market: Record<string, Tally>; math: Record<string, Tally>; idea?: Record<string, Tally>;
  /** 20/12 (T-H) : réglages essayés par marché depuis le début, SANS oubli (calcul de la chance ; market.n, lui, oublie). */
  trials?: Record<string, number>;
}
export const ALLOC = { decay: 0.995, floor: 0.05, prior: { n: 20, ok: 2 }, minMath: 0.15, maxMath: 0.5 };
export const emptyStats = (): ResearchStats => ({ family: {}, market: {}, math: {}, idea: {}, trials: {} });
/** Mathématicien (28/11) : réussite par type d'idée (tendance, range, compression…), par bot et unité de temps. */
export const ideaKey = (kind: BotKind, interval: Interval, idea: string) => `${kind}|${interval}|${idea}`;
export function recordIdeas(st: ResearchStats, kind: BotKind, interval: Interval, list: { idea: string; verdict: string }[]) {
  const by = new Map<string, { n: number; ok: number }>();
  for (const r of list) { const t = by.get(r.idea) ?? { n: 0, ok: 0 }; t.n++; if (r.verdict !== "rejetée") t.ok++; by.set(r.idea, t); }
  for (const [idea, t] of by) bump((st.idea ??= {}), ideaKey(kind, interval, idea), t.n, t.ok);
}
/** Chance qu'une idée du mathématicien soit essayée : selon sa réussite (8 % de réussite = toujours), jamais moins de 10 %. */
export const ideaChance = (st: ResearchStats, kind: BotKind, interval: Interval, idea: string) => Math.min(1, Math.max(0.1, yieldOf(st.idea?.[ideaKey(kind, interval, idea)]) / 0.08));
/** Variantes voisines d'une idée du mathématicien (sa théorie situe la zone, la grille trouve le bon réglage). */
export const MATH_GRID = 4;
export const familyKey = (kind: BotKind, interval: Interval, f: Family) => `${kind}|${interval}|${f}`;
export const marketKey = (m: Pick<Market, "product" | "kind" | "interval">) => `${m.product}|${m.kind}|${m.interval}`;
/** Taux de réussite lissé (un a priori de 2 réussites sur 20 évite de juger sur 3 essais). */
export const yieldOf = (t?: Tally) => ((t?.ok ?? 0) + ALLOC.prior.ok) / ((t?.n ?? 0) + ALLOC.prior.n);
function bump(rec: Record<string, Tally>, key: string, n: number, ok: number, now?: number) {
  const t = rec[key] ?? { n: 0, ok: 0 };
  rec[key] = { n: t.n * ALLOC.decay + n, ok: t.ok * ALLOC.decay + ok, ...(now != null ? { last: now } : t.last != null ? { last: t.last } : {}) };
}
/** Ajoute les résultats d'un cycle aux statistiques. */
export function recordCycle(st: ResearchStats, m: Market, rows: { family: Family; verdict: string; origin: string }[], now: number): ResearchStats {
  const okOf = (r: { verdict: string }) => r.verdict !== "rejetée" ? 1 : 0;
  const tk = marketKey(m), tr = (st.trials ??= {});
  tr[tk] = (tr[tk] ?? Math.round(st.market[tk]?.n ?? 0)) + rows.length; // 20/12 : statistiques déjà en base → départ du compteur actuel
  bump(st.market, marketKey(m), rows.length, rows.reduce((s, r) => s + okOf(r), 0), now);
  const byFam = new Map<Family, { n: number; ok: number }>();
  for (const r of rows.filter((x) => x.origin !== "mathématicien")) { const t = byFam.get(r.family) ?? { n: 0, ok: 0 }; t.n++; t.ok += okOf(r); byFam.set(r.family, t); }
  for (const [f, t] of byFam) bump(st.family, familyKey(m.kind, m.interval, f), t.n, t.ok);
  const math = rows.filter((x) => x.origin === "mathématicien");
  if (math.length) bump(st.math, `${m.kind}|${m.interval}`, math.length, math.reduce((s, r) => s + okOf(r), 0));
  return st;
}
/**
 * 20/12 (T-H) : nombre d'essais d'un marché pour le calcul de la chance = le plus grand de : compteur cumulé, lignes encore en
 * base, compteur d'allocation. Les rejetées de plus de 3 jours sont effacées et market.n oublie : seuls, ils sous-comptaient.
 */
export const trialsFor = (st: ResearchStats, m: Pick<Market, "product" | "kind" | "interval">, seen: number, gha: Record<string, number> | null = null) =>
  Math.max(seen, st.market[marketKey(m)]?.n ?? 0, st.trials?.[marketKey(m)] ?? 0) + (gha?.[marketKey(m)] ?? 0); // P-A : + essais du chercheur Actions
/** Poids des familles pour un marché : proportionnels au taux de réussite, jamais sous 5 % chacune. */
export function familyWeights(st: ResearchStats, kind: BotKind, interval: Interval, families: Family[]): Partial<Record<Family, number>> {
  const raw = families.map((f) => yieldOf(st.family[familyKey(kind, interval, f)]));
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  const free = Math.max(0, 1 - families.length * ALLOC.floor); // chaque famille a son plancher, le reste est partagé selon la réussite
  return Object.fromEntries(families.map((f, i) => [f, ALLOC.floor + free * (raw[i]! / sum)]));
}
/** Part du temps de calcul laissée au mathématicien : selon sa réussite comparée à celle du chercheur (15 à 50 %). */
export function mathShare(st: ResearchStats, kind: BotKind, interval: Interval): number {
  const fam = Object.entries(st.family).filter(([k]) => k.startsWith(`${kind}|${interval}|`)).reduce((a, [, t]) => ({ n: a.n + t.n, ok: a.ok + t.ok }), { n: 0, ok: 0 });
  const ratio = yieldOf(st.math[`${kind}|${interval}`]) / Math.max(1e-6, yieldOf(fam));
  return Math.min(ALLOC.maxMath, Math.max(ALLOC.minMath, ALLOC.maxMath * ratio));
}
/**
 * Marché du cycle : priorité = heures depuis le dernier passage × (0,5 + 5 × taux de réussite).
 * Le marché le plus « en retard » passe d'abord ; ceux qui trouvent reviennent plus souvent ; aucun n'est oublié.
 */
export function pickMarket<M extends Pick<Market, "product" | "kind" | "interval">>(pool: M[], st: ResearchStats, now: number, rnd: () => number, boost: (m: M) => number = () => 1): M {
  let best = pool[0]!, bestP = -1;
  for (const m of pool) {
    const t = st.market[marketKey(m)];
    const hours = t?.last != null ? (now - t.last) / 3_600_000 : 48; // jamais étudié : prioritaire
    const p = (hours + 0.01) * (0.5 + 5 * yieldOf(t)) * boost(m) * (1 + rnd() * 0.05); // petit aléa : départage les égalités
    if (p > bestP) { bestP = p; best = m; }
  }
  return best;
}
function weightedPick<T extends string>(rnd: () => number, items: T[], w: Partial<Record<T, number>>): T {
  const tot = items.reduce((s, x) => s + (w[x] ?? ALLOC.floor), 0);
  let r = rnd() * tot;
  for (const x of items) { r -= w[x] ?? ALLOC.floor; if (r <= 0) return x; }
  return items[items.length - 1]!;
}

/** Une stratégie au hasard dans l'espace de recherche. Le RSI n'existe qu'en spot (achat uniquement). */
/** 29/11 : familles à stop suiveur (les seules qui ont des réglages de sortie). */
export const TRAIL_FAMILIES: Family[] = ["tendance", "squeeze", "volume"];
/**
 * 29/11 APPRENTISSAGE DES SORTIES : orientation du chercheur par les vrais trades (« part des gains rendue » et
 * « et si j'étais sorti autrement ? »). Pour une famille d'un bot : probabilité de tirer un stop resserré / une vente
 * partielle, et le niveau en R à préférer. Sans orientation : une chance sur deux, niveaux au hasard.
 */
export interface ExitBias { tight?: number; half?: number; tr?: number; hr?: number }
let EXIT_BIAS: Record<string, ExitBias> = {};
export const setExitBias = (b: Record<string, ExitBias> | null | undefined) => { EXIT_BIAS = b ?? {}; };
export function applyExitBias(rnd: () => number, c: Candidate): Candidate {
  const b = EXIT_BIAS[`${c.kind}|${c.family}`];
  if (!b || !TRAIL_FAMILIES.includes(c.family)) return c;
  const q = { ...(c.params as unknown as Record<string, unknown>) };
  if (b.tight != null) { q.tight = rnd() < b.tight ? 1 : 0; if (q.tight && q.tr == null) { q.tr = 2; q.tm = 0.67; } }
  if (b.tr != null && q.tight && rnd() < 0.6) q.tr = b.tr;
  if (b.half != null && c.kind === "perps") { q.half = rnd() < b.half ? 1 : 0; if (q.half && q.hr == null) { q.hr = 2; q.hf = 0.5; } }
  if (b.hr != null && q.half && rnd() < 0.6) q.hr = b.hr;
  return { ...c, params: q as unknown as Candidate["params"] };
}
export function randomCandidate(rnd: () => number, m: Market, fast = false, withFunding = false, weights?: Partial<Record<Family, number>>, withOi = false, withFundBasket = false): Candidate {
  // tendance la moitié du temps (la famille la plus éprouvée), sinon une des autres familles permises pour ce bot
  // 15/12 : désendettement seulement avec l'historique hl_oi chargé, et en 1h
  const others = FAMILIES[m.kind].filter((f) => f !== "tendance" && (f !== "funding" || withFunding) && (f !== "desendettement" || (withOi && m.interval === "1h")) && (f !== "fundrel" || (withFundBasket && m.interval === "1h")));
  // 28/11 : avec des statistiques, chaque famille reçoit sa part selon son taux de réussite récent (plancher 5 %)
  const family: Family = weights ? weightedPick(rnd, ["tendance", ...others], weights) : rnd() < 0.35 ? "tendance" : pick(rnd, others);
  return forKind(applyExitBias(rnd, { market: m.name, product: m.product, symbol: m.symbol, kind: m.kind, interval: m.interval, family, params: randomParams(rnd, family, space(fast), m.interval) }), withFunding);
}

/** 29/11 : réglages sans objet retirés (pas de short ni de funding en spot ; pas de funding si son historique manque). */
function forKind(c: Candidate, withFunding = c.kind === "perps"): Candidate {
  // 29/11 : réglages de sortie : le spot vend déjà la moitié à 1,5 R (pas de « half ») ; un réglage sans son interrupteur est retiré
  if (TRAIL_FAMILIES.includes(c.family)) {
    const q = { ...(c.params as unknown as Record<string, unknown>) };
    if (c.kind === "spot") delete q.half;
    if (!Number(q.half)) { delete q.half; delete q.hr; delete q.hf; }
    if (!Number(q.tight)) { delete q.tight; delete q.tr; delete q.tm; }
    c = { ...c, params: q as unknown as Candidate["params"] };
  }
  if (c.family !== "rebond" && c.family !== "retournement") return c;
  const p = { ...(c.params as unknown as Record<string, unknown>) };
  if (c.kind === "spot") { if (c.family === "rebond") p.dropShort = 0; p.fund = 0; }
  if (!withFunding) p.fund = 0;
  return { ...c, params: p as unknown as Candidate["params"] };
}

function randomParams(rnd: () => number, family: Family, S: Space = SPACE as unknown as Space, interval: Interval = "1h"): Params | RsiParams | SetupParams {
  const hours = family !== "rsi" && family !== "funding" && family !== "desendettement" && family !== "fundrel" && rnd() < HOURS_SHARE ? { hours: "actives" as const } : {};
  if (family === "tendance") {
    const t = S.tendance as Record<string, readonly number[]>;
    return { breakout: pick(rnd, t.breakout!), trailAtr: pick(rnd, t.trailAtr!), minTrend: pick(rnd, t.minTrend!), ...(rnd() < PULLBACK_SHARE ? { entry: "repli" as const } : {}), ...hours, ...(t.half && pick(rnd, t.half) ? { half: 1 as const, hr: pick(rnd, t.hr!), hf: pick(rnd, t.hf!) } : {}), ...(t.tight && pick(rnd, t.tight) ? { tight: 1 as const, tr: pick(rnd, t.tr!), tm: pick(rnd, t.tm!) } : {}) };
  }
  if (family !== "rsi") {
    const g = S[family];
    const out = Object.fromEntries(Object.entries(g).map(([k, v]) => [k, pick(rnd, v)])) as Record<string, number | string>;
    if (family === "orb" && interval === "1h") out.zoneMin = 60; // en bougies d'1 h, la zone fait au moins 1 bougie
    return { ...out, ...hours } as unknown as SetupParams;
  }
  const r = S.rsi as Record<string, readonly number[]>;
  const entry = pick(rnd, r.entry!);
  const exits = r.exit!.filter((x) => x > entry + 10);
  return { rsiPeriod: pick(rnd, r.rsiPeriod!), entry, exit: pick(rnd, exits.length ? exits : [entry + 20]), smaPeriod: pick(rnd, r.smaPeriod!), swingBars: pick(rnd, r.swingBars!), riskPct: 1, naive: false };
}

/** Petite variation d'une bonne stratégie : un seul réglage bouge d'un cran. */
export function mutate(rnd: () => number, c: Candidate, fast = false): Candidate {
  const grid = space(fast)[c.family];
  const keys = Object.keys(grid);
  if ((c.params as unknown as { hours?: string }).hours && rnd() < 0.5) { // une ancienne stratégie « heures actives » : on retire ce filtre (24 h/24)
    const p = { ...(c.params as unknown as Record<string, unknown>) };
    if (p.hours) delete p.hours; // jamais ajoutée : trading 24 h/24
    return { ...c, params: p as unknown as Candidate["params"] };
  }
  const k = pick(rnd, keys);
  const list = grid[k]!;
  const cur = (c.params as unknown as Record<string, number | string>)[k]!;
  let i = list.indexOf(cur);
  if (i < 0) i = Math.floor(list.length / 2);
  const j = Math.max(0, Math.min(list.length - 1, i + (rnd() < 0.5 ? -1 : 1)));
  const params = { ...c.params, [k]: list[j] } as Candidate["params"];
  if (c.family === "orb" && c.interval === "1h") (params as unknown as Record<string, number>).zoneMin = 60;
  if (c.family === "rsi") { const p = params as RsiParams; if (p.exit <= p.entry + 5) p.exit = Math.min(95, p.entry + 15); }
  return forKind({ ...c, params });
}

/** Signature unique pour ne jamais tester deux fois la même stratégie. */
export function candidateKey(c: Candidate): string {
  const p = c.params as unknown as Record<string, unknown>;
  return `${c.product}|${c.kind}|${c.interval}|${c.family}|` + Object.keys(p).sort().filter((k) => k !== "riskPct" && k !== "naive").map((k) => `${k}=${p[k]}`).join(",");
}

export function segment(log: BacktestResult["log"]): SegmentStats {
  let eq = 1, peak = 1, dd = 0;
  for (const t of log) { eq *= 1 + t.pnlPct / 100; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); }
  const wins = log.filter((t) => t.pnlPct > 0);
  const gw = wins.reduce((s, t) => s + t.pnlPct, 0), gl = -log.filter((t) => t.pnlPct <= 0).reduce((s, t) => s + t.pnlPct, 0);
  const mean = log.length ? log.reduce((a, t) => a + t.pnlPct, 0) / log.length : 0;
  const sd = log.length > 1 ? Math.sqrt(log.reduce((a, t) => a + (t.pnlPct - mean) ** 2, 0) / (log.length - 1)) : 0;
  const days = new Map<number, number>(); // 14/12 : pire jour = somme des résultats (%) des trades sortis le même jour UTC
  for (const t of log) { const d = Math.floor(t.t / 86_400_000); days.set(d, (days.get(d) ?? 0) + t.pnlPct); }
  const worstDayPct = Math.round(Math.min(0, ...days.values()) * 10000) / 10000;
  const moves = log.filter((t) => t.entry > 0 && Number.isFinite(t.exit)).map((t) => ((t.side === "short" ? t.entry - t.exit : t.exit - t.entry) / t.entry) * 100);
  return {
    ...(moves.length ? { movePct: Math.round((moves.reduce((a, x) => a + x, 0) / moves.length) * 10000) / 10000 } : {}),
    trades: log.length, winRate: log.length ? (wins.length / log.length) * 100 : 0,
    profitFactor: gl > 0 ? gw / gl : gw > 0 ? 99 : 0, returnPct: (eq - 1) * 100, maxDrawdownPct: dd * 100, worstDayPct,
    meanPct: Math.round(mean * 10000) / 10000, sdPct: Math.round(sd * 10000) / 10000,
  };
}

/** Évalue une stratégie : entraînement (2/3 anciens) puis validation (1/3 récent, jamais vu). */
/**
 * Contexte de simulation, pour rejouer EXACTEMENT ce que fait le bot réel : spot = moitié vendue à +1,5 R et filtre BTC ;
 * perps = stop au prix d'entrée à +1,5 R ; pause après perte et taille selon la volatilité pour les deux.
 */
export interface EvalContext { blockedAt?: (t: number) => boolean; extra?: Extra; trials?: number; purgeMs?: number } // purgeMs (20/12) : purge entre les tiers (lignes gha seulement) // trials (13/12) : nombre de variantes déjà essayées sur ce marché
export function simulate(c: Candidate, candles: Candle[], m: Market, ctx: EvalContext = {}): BacktestResult {
  if (c.family === "grille") return backtestGrid(candles, c.params as GridParams, { feePct: m.feePct, hourlyCost: m.hourlyCost, barHours: m.interval === "15m" ? 0.25 : 1 }); // 29/11
  const o: SimOpts = { allowShort: m.kind === "perps", feePct: m.feePct, hourlyCost: m.hourlyCost, leverageCap: m.cap,
    partial: m.kind === "spot" ? "half" : "breakeven", ...(m.kind === "spot" && ctx.blockedAt ? { blockedAt: ctx.blockedAt } : {}),
    ...(m.kind === "perps" && (c.params as { half?: number }).half ? { halfAtR: (c.params as { hr?: number }).hr ?? HALF.atR, halfFrac: (c.params as { hf?: number }).hf ?? HALF.fraction } : {}), // 29/11 : bot 2, vente partielle (niveau et part appris)
    ...(m.kind === "spot" ? { cooldownMs: SPOT_COOLDOWN_MS } : {}), // même pause qu'en réel
    ...(m.kind === "perps" ? { makerTp: true } : {}) }; // 20/12 (D-I) : objectif faiseur chez Hyperliquid, compté seulement s'il est traversé
  if (c.family === "rsi") return backtestRsi(candles, c.params as RsiParams, m.feePct, o);
  // 28/11 : bot 1 — entrée refusée si le mouvement visé fait moins de 4 fois l'aller-retour ; pause 5 min (au lieu de 15) pour le rebond
  if (isSetup(c.family)) return backtestSetup(c.family, candles, c.params as SetupParams, { ...o, extra: ctx.extra,
    ...(m.kind === "spot" ? { minEdge: EDGE.mult * 2 * m.feePct, ...(c.family === "rebond" ? { cooldownMs: REBOND_COOLDOWN_MS } : {}) }
      : EDGE_FAMILIES.includes(c.family) ? { minEdge: EDGE.mult * 2 * m.feePct } : {}) }); // bot 2 : filtre de frais pour le rebond seulement (frais bien plus bas)
  return backtest(candles, { ...o, params: c.params as Params });
}
/** Exigences de validation (28/11) : 2 tiers gagnés sur 3 ; 13/12 : la porte du test est dans selection.ts (GATE). */
export const VALID = { minTestTrades: GATE.minTestTrades, periodMinTrades: 3, periodMinPF: 1.1 };
/**
 * 13/12 (sélection sans hasard, go de Ramos) : trois périodes. Entraînement = 1er tiers, validation = 2e tiers (le score qui
 * classe les variantes et choisit les parents ne lit QUE ces deux tiers), test = dernier tiers, lu une seule fois pour le
 * verdict « prometteuse » (au moins 50 trades, seuil relevé selon le nombre d'essais `ctx.trials`).
 */
export function evaluate(c: Candidate, candles: Candle[], m: Market, ctx: EvalContext = {}): Evaluation {
  const r = simulate(c, candles, m, ctx);
  const { third, split } = splitsOf(candles);
  if (ctx.purgeMs) { const p = purgeLog(r.log, third, split, ctx.purgeMs); return stampGrid(c, judge(segment(p.train), segment(p.valid), segment(p.test), ctx.trials ?? 1)); }
  return stampGrid(c, judge(segment(r.log.filter((t) => t.t < third)), segment(r.log.filter((t) => t.t >= third && t.t < split)), segment(r.log.filter((t) => t.t >= split)), ctx.trials ?? 1));
}
/**
 * 20/12 (tour 3, condition du directeur avant la lecture C-G) : PURGE entre les tiers. Un trade est rangé selon sa sortie (comme
 * sans purge), mais il est retiré s'il est entré dans le tiers d'avant (à cheval sur une frontière) ou moins de `purgeMs` avant la
 * frontière suivante (il aurait pu la toucher). Ainsi aucune information ne passe d'un tiers à l'autre. Le test n'a pas de
 * frontière après lui. Utilisé pour les lignes gha seulement : Supabase n'est pas changé.
 */
export function purgeLog<T extends { t: number; t0?: number }>(log: T[], third: number, split: number, purgeMs: number): { train: T[]; valid: T[]; test: T[] } {
  const tier = (x: number) => (x < third ? 0 : x < split ? 1 : 2), end = [third, split, Infinity] as const;
  const out: [T[], T[], T[]] = [[], [], []];
  for (const x of log) {
    const k = tier(x.t), e = x.t0 ?? x.t;
    if (tier(e) !== k || e >= end[k] - purgeMs) continue;
    out[k].push(x);
  }
  return { train: out[0], valid: out[1], test: out[2] };
}
/** 14/12 : une grille jugée porte la version du rejeu (test.gridV, voir gridStale). */
export function stampGrid(c: Pick<Candidate, "family">, e: Evaluation): Evaluation { if (c.family === "grille") e.test.gridV = GRID_REPLAY_V; return e; }
/** Bornes des trois périodes (entraînement, validation, test), prises sur les bougies du marché. */
export const splitsOf = (candles: Candle[]) => ({ third: candles[Math.floor(candles.length / 3)]?.t ?? -Infinity, split: candles[Math.floor(candles.length * 2 / 3)]?.t ?? Infinity });
/** 13/12 (multi-marché) : verdict commun à un marché seul et à un panier de marchés (mêmes règles, même porte). */
export function judge(train: SegmentStats, valid: SegmentStats, test: SegmentStats, trials: number): Evaluation {
  const won = (g: SegmentStats) => g.trades >= VALID.periodMinTrades && g.profitFactor >= VALID.periodMinPF;
  const periodsWon = [train, valid, test].filter(won).length;
  test.periodsWon = periodsWon; test.gate = GATE.v;
  let verdict: Evaluation["verdict"] = "rejetée", why: string, score: number;
  // choix : entraînement + validation seulement
  if (train.trades < 3 || valid.trades < 2) { why = "trop peu de trades pour juger"; score = -100; }
  else if (train.profitFactor < 1.05) { why = "perd déjà sur l'entraînement"; score = -50 + train.profitFactor; }
  else if (valid.profitFactor < 1) { why = "gagne sur l'entraînement mais perd sur la validation (sur-optimisation)"; score = -20 + valid.profitFactor; }
  else {
    const confidence = Math.min(1, valid.trades / 8);
    score = (valid.returnPct / Math.max(valid.maxDrawdownPct, 2)) * confidence + Math.min(train.profitFactor, 3) * 0.2;
    // verdict : le test, lu une fois
    const g = testGate(test, valid, trials);
    if (g.luck != null) test.luck = g.luck;
    if (test.trades >= GATE.minTestTrades && test.profitFactor < 1) { verdict = "rejetée"; why = `perd sur le test (${test.trades} trades, PF ${Math.round(test.profitFactor * 100) / 100})`; }
    else if (g.ok) { verdict = "prometteuse"; why = g.why; }
    else { verdict = "à surveiller"; why = g.why; }
  }
  return { train, valid, test, score: Math.round(score * 1000) / 1000, verdict, why };
}

/** Résumé lisible des réglages d'une stratégie. */
export function describe(c: Pick<Candidate, "family" | "params" | "kind"> & { interval?: Interval }): string {
  const iv = c.interval === "15m" ? "scalping 15 min" : "bougies 1 h";
  if (c.family === "rsi") {
    const p = c.params as RsiParams;
    return `${iv} · RSI(${p.rsiPeriod}) sous ${p.entry} au-dessus de la MM${p.smaPeriod}, sortie RSI > ${p.exit}, stop creux ${p.swingBars} bougies`;
  }
  if (c.family === "grille") return `${iv} · ${describeGrid(c.params as GridParams)}`;
  if (isSetup(c.family)) return `${iv} · ${describeSetup(c.family, c.params as SetupParams, c.kind)}`;
  const p = c.params as Params;
  const h = p.hours === "actives" ? ", heures actives seulement" : "";
  const span = c.interval === "15m" ? `${p.breakout} bougies (${Math.round(p.breakout / 4)} h)` : `${p.breakout} h`;
  if (p.entry === "repli") return `${iv} · tendance : achat sur repli vers la moyenne 20 (tendance de ${span}), force ≥ ${p.minTrend} ATR, stop suiveur ${p.trailAtr} ATR${exitText(p)}${c.kind === "perps" ? ", long et short" : ""}${h}`;
  return `${iv} · tendance : cassure ${span}, force ≥ ${p.minTrend} ATR, stop suiveur ${p.trailAtr} ATR${exitText(p)}${c.kind === "perps" ? ", long et short" : ""}${h}`;
}

/** Générateur pseudo-aléatoire reproductible (graine = numéro de cycle de recherche). */
export function seeded(seed: number): () => number {
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
