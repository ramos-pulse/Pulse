// P-A (20/12, brainstorming tour 2, unanimité) : CHERCHEUR SUR GITHUB ACTIONS. Même code de jugement que Supabase (evaluate,
// porte v2, chance avec les essais cumulés T-H), mais sur ~365 jours de bougies 15m (Reservoir, C-F) au lieu de 52 jours.
// Logique pure ici (testée) ; les entrées-sorties (Reservoir, candleSnapshot, base) sont dans scripts/ et chercheur.yml.
//
// Sécurité par construction : une ligne « gha » n'a pas de papier (test.paper) ; gatePassed l'exige, donc le pilote ne peut
// pas la trader tant que le papier n'a pas été fait. Supabase ne la revalide pas sur son historique court (index.ts, revalidate).
import { candidateKey, evaluate, mutate, randomCandidate, type Candidate, type Evaluation, type Market } from "./research.ts";
import { GATE, luckOf } from "./selection.ts";
import type { Candle } from "./strategy.ts";

export const GHA = {
  origin: "gha",
  keyPrefix: "gha|",          // clé distincte : même réglage, autre historique (jamais confondu avec une ligne Supabase)
  interval: "15m" as const,
  bar: 900_000,
  markets: 12,                // les 12 marchés perps du bot (hl_markets), XMR exclu
  excluded: ["XMR"],
  minCommon: 100,             // bougies communes Reservoir / candleSnapshot pour juger un marché
  closeTol: 0.0005,           // clôture à ± 0,05 %…
  closeShare: 0.99,           // …sur au moins 99 % des bougies communes
  volTol: 0.01,               // volume médian × 1,00 ± 1 %
  maxGapBars: 4,              // trou de plus d'une heure dans l'historique joint → marché exclu du run
  lockMinutes: 55,
  budgetMs: 45 * 60_000,      // calcul d'un run (le workflow est coupé à 50 min)
};

/** Bougies 15m regroupées (seulement les tranches avec des échanges) → série continue : tranche vide = close d'avant, volume 0. */
export function fill15m(xs: Candle[]): Candle[] {
  const s = [...xs].sort((a, b) => a.t - b.t), out: Candle[] = [];
  for (const x of s) {
    const prev = out[out.length - 1];
    if (prev && x.t <= prev.t) continue; // doublon : la première gardée
    if (prev) for (let t = prev.t + GHA.bar; t < x.t; t += GHA.bar) out.push({ t, o: prev.c, h: prev.c, l: prev.c, c: prev.c, v: 0 });
    out.push(x);
  }
  return out;
}

export interface Check { ok: boolean; common: number; closeShare: number; volRatio: number | null; why: string }
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN; };

/** Contrôle d'un marché Reservoir contre candleSnapshot sur les bougies communes (avec échanges des deux côtés). */
export function checkReservoir(res: Candle[], snap: Candle[]): Check {
  const by = new Map(snap.map((x) => [x.t, x]));
  const pairs = res.filter((x) => (x.v ?? 0) > 0).map((x) => [x, by.get(x.t)] as const).filter((p): p is readonly [Candle, Candle] => !!p[1] && (p[1].v ?? 0) > 0);
  const common = pairs.length;
  if (common < GHA.minCommon) return { ok: false, common, closeShare: 0, volRatio: null, why: `trop peu de bougies communes (${common})` };
  const closeShare = pairs.filter(([a, b]) => Math.abs(a.c / b.c - 1) <= GHA.closeTol).length / common;
  const volRatio = median(pairs.map(([a, b]) => (a.v ?? 0) / (b.v ?? 1)));
  if (closeShare < GHA.closeShare) return { ok: false, common, closeShare, volRatio, why: `clôtures hors seuil (${Math.round(closeShare * 1000) / 10} % dans ± 0,05 %)` };
  if (!(Math.abs(volRatio - 1) <= GHA.volTol)) return { ok: false, common, closeShare, volRatio, why: `volume médian × ${Math.round(volRatio * 1000) / 1000}` };
  return { ok: true, common, closeShare, volRatio, why: "ok" };
}

/** Historique joint : Reservoir, puis candleSnapshot après la dernière bougie Reservoir. null si un trou dépasse GHA.maxGapBars. */
export function joinHistory(res: Candle[], snap: Candle[]): Candle[] | null {
  const last = res.length ? res[res.length - 1]!.t : -Infinity;
  const all = [...res, ...snap.filter((x) => x.t > last)];
  for (let i = 1; i < all.length; i++) if (all[i]!.t - all[i - 1]!.t > GHA.maxGapBars * GHA.bar || all[i]!.t <= all[i - 1]!.t) return null;
  return all;
}

export const ghaKey = (c: Candidate) => GHA.keyPrefix + candidateKey(c);

export interface GhaRow {
  key: string; market: string; product: string; symbol: string; interval: string; kind: string; family: string; params: unknown;
  train: Evaluation["train"]; test: Record<string, unknown>; score: number; verdict: string; why: string; origin: string; rationale: string | null;
}
const rowOf = (c: Candidate, e: Evaluation, rationale: string | null): GhaRow => ({
  key: ghaKey(c), market: c.market, product: c.product, symbol: c.symbol, interval: c.interval, kind: c.kind, family: c.family, params: c.params,
  train: e.train, test: { ...e.test, valid_trades: e.valid.trades, valid_pf: e.valid.profitFactor, history: "reservoir-15m" }, score: e.score, verdict: e.verdict, why: e.why, origin: GHA.origin, rationale,
});

/**
 * Un marché, un run : réglages nouveaux (moitié mutations des meilleurs parents, moitié idées nouvelles, comme Supabase), et
 * d'abord les plans imposés (C-G : réglages figés relus une seule fois). Chaque réglage jugé compte comme un essai ; la chance
 * est recalculée à la fin avec le total (essais d'avant + ceux du run), donc jamais plus souple qu'à Supabase.
 */
export function runMarket(o: {
  m: Market; candles: Candle[]; seen: Set<string>; trialsBefore: number; rnd: () => number; deadline: () => boolean;
  parents?: Candidate[]; forced?: { c: Candidate; rationale: string }[]; max?: number;
}): { rows: GhaRow[]; tested: number } {
  const rows: GhaRow[] = [];
  let tested = 0, tries = 0;
  const max = o.max ?? Infinity;
  const judgeOne = (c: Candidate, rationale: string | null) => {
    const key = ghaKey(c);
    if (o.seen.has(key)) return;
    const e = evaluate(c, o.candles, o.m, { trials: o.trialsBefore + tested + 1 });
    o.seen.add(key); tested++;
    rows.push(rowOf(c, e, rationale));
  };
  for (const f of o.forced ?? []) { if (o.deadline()) break; judgeOne({ ...f.c, market: o.m.name, product: o.m.product, symbol: o.m.symbol, interval: o.m.interval, kind: o.m.kind }, f.rationale); }
  const parents = o.parents ?? [];
  while (rows.length < max && !o.deadline() && tries < max * 5 + 1000) {
    tries++;
    // familles à données datées (financement, intérêt ouvert, funding du panier) : pas sur Actions (aucune de ces données ici)
    const c = parents.length && o.rnd() < 0.5 ? mutate(o.rnd, parents[Math.floor(o.rnd() * parents.length)]!) : randomCandidate(o.rnd, o.m, false, false, undefined, false, false);
    if (c.family === "funding" || c.family === "desendettement" || c.family === "fundrel") continue;
    judgeOne(c, null);
  }
  const total = o.trialsBefore + tested;
  for (const r of rows) {
    const luck = luckOf(r.test as { trades: number; meanPct?: number; sdPct?: number }, total);
    if (luck != null) r.test = { ...r.test, luck };
    // la porte v2 relue avec le total d'essais : une « prometteuse » dont la chance dépasse le seuil redescend
    if (r.verdict === "prometteuse" && (luck == null || luck > GATE.maxLuck)) { r.verdict = "à surveiller"; r.why = `chance ${luck ?? "?"} pour ${total} essais`; }
  }
  return { rows, tested };
}

/** Compteur d'essais Actions (app_kv « research_trials_gha ») : cumulé par marché, sans oubli. */
export function addTrials(prev: Record<string, number> | null | undefined, add: Record<string, number>): Record<string, number> {
  const out = { ...(prev ?? {}) };
  for (const [k, n] of Object.entries(add)) out[k] = (out[k] ?? 0) + n;
  return out;
}

/** Marchés du run : ceux du bot (ordre de hl_markets), XMR et marchés « outcome » (#nnnn) exclus, au plus GHA.markets. */
export function ghaCoins(list: { asset: string }[]): string[] {
  return list.map((x) => x.asset).filter((a) => !GHA.excluded.includes(a) && !a.startsWith("#")).slice(0, GHA.markets);
}

/** Verrou : pris si absent ou expiré. Valeur stockée dans app_kv « research_lock ». */
export interface Lock { until: string; markets: string[] }
export const lockHeld = (l: Lock | null | undefined, now: number) => !!l && Date.parse(l.until) > now;
/** Supabase : marchés à laisser au chercheur Actions pendant que le verrou est tenu (clés marketKey). */
export const lockedMarkets = (l: Lock | null | undefined, now: number) => new Set(lockHeld(l, now) ? l!.markets : []);
