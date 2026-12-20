// P-A (20/12, brainstorming tour 2, unanimité) : CHERCHEUR SUR GITHUB ACTIONS. Même code de jugement que Supabase (evaluate,
// porte v2, chance avec les essais cumulés T-H), mais sur ~365 jours de bougies 15m (Reservoir, C-F) au lieu de 52 jours.
// Logique pure ici (testée) ; les entrées-sorties (Reservoir, candleSnapshot, base) sont dans scripts/ et chercheur.yml.
//
// Sécurité par construction : une ligne « gha » n'a de papier (test.paper) qu'après sa revalidation sur Actions (20/12, étape 2,
// plus bas) ; gatePassed l'exige. Supabase ne la revalide pas sur son historique court (index.ts, revalidate).
import { candidateKey, evaluate, mutate, randomCandidate, simulate, type Candidate, type Evaluation, type Market } from "./research.ts";
import { GATE, luckOf, paperOf } from "./selection.ts";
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
  maxResGapBars: 24,          // 20/12 (tour 4) : Reservoir brut sans échange pendant plus de 6 h = jour non téléchargé → marché exclu (avant fill15m)
  history: "reservoir-15m",   // test.history ; le sha du jeu Reservoir y est ajouté (ghaHistory) pour rejouer un essai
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

/** 20/12 (tour 4, chasseur) : plus long creux du Reservoir BRUT (tranches avec échanges), à lire AVANT fill15m, qui remplirait
 *  à plat un jour non téléchargé sans alerte. ok = au moins une bougie et aucun creux de plus de GHA.maxResGapBars tranches. */
export function reservoirHole(xs: Candle[]): { ok: boolean; maxGapBars: number; at: number | null } {
  const s = [...xs].sort((a, b) => a.t - b.t);
  let maxGapBars = 0, at: number | null = null;
  for (let i = 1; i < s.length; i++) { const g = Math.round((s[i]!.t - s[i - 1]!.t) / GHA.bar); if (g > maxGapBars) { maxGapBars = g; at = s[i - 1]!.t; } }
  return { ok: s.length > 0 && maxGapBars <= GHA.maxResGapBars, maxGapBars, at };
}

/** 20/12 (tour 4, chasseur) : historique noté dans test.history, avec le sha (10 caractères) du jeu Reservoir quand il est connu. */
export const ghaHistory = (sha?: string | null) => (sha && sha.trim() ? `${GHA.history}@${sha.trim().slice(0, 10)}` : GHA.history);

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

/** 20/12 (tour 3) : purge entre les tiers = durée maximale d'un trade : 72 h, ou la durée de la grille si elle est plus longue. */
export const GHA_PURGE_H = 72;
export const ghaPurgeMs = (c: { family: string; params: unknown }) =>
  Math.max(GHA_PURGE_H, c.family === "grille" ? Number((c.params as { holdH?: number } | null)?.holdH ?? 0) || 0 : 0) * 3_600_000;

export const ghaKey = (c: Candidate) => GHA.keyPrefix + candidateKey(c);

export interface GhaRow {
  key: string; market: string; product: string; symbol: string; interval: string; kind: string; family: string; params: unknown;
  train: Evaluation["train"]; test: Record<string, unknown>; score: number; verdict: string; why: string; origin: string; rationale: string | null;
}
const rowOf = (c: Candidate, e: Evaluation, rationale: string | null, frozenAt?: string, history: string = GHA.history): GhaRow => ({
  key: ghaKey(c), market: c.market, product: c.product, symbol: c.symbol, interval: c.interval, kind: c.kind, family: c.family, params: c.params,
  train: e.train, test: { ...e.test, valid_trades: e.valid.trades, valid_pf: e.valid.profitFactor, history, purge_h: ghaPurgeMs(c) / 3_600_000, ...(frozenAt ? { frozen_at: frozenAt } : {}) }, score: e.score, verdict: e.verdict, why: e.why, origin: GHA.origin, rationale,
});

/**
 * Un marché, un run : réglages nouveaux (moitié mutations des meilleurs parents, moitié idées nouvelles, comme Supabase), et
 * d'abord les plans imposés (C-G : réglages figés relus une seule fois). Chaque réglage jugé compte comme un essai ; la chance
 * est recalculée à la fin avec le total (essais d'avant + ceux du run), donc jamais plus souple qu'à Supabase.
 */
export function runMarket(o: {
  m: Market; candles: Candle[]; seen: Set<string>; trialsBefore: number; rnd: () => number; deadline: () => boolean;
  parents?: Candidate[]; forced?: { c: Candidate; rationale: string; frozenAt?: string }[]; max?: number; history?: string;
}): { rows: GhaRow[]; tested: number } {
  const rows: GhaRow[] = [];
  let tested = 0, tries = 0;
  const max = o.max ?? Infinity;
  const judgeOne = (c: Candidate, rationale: string | null, frozenAt?: string) => {
    const key = ghaKey(c);
    if (o.seen.has(key)) return;
    const e = evaluate(c, o.candles, o.m, { trials: o.trialsBefore + tested + 1, purgeMs: ghaPurgeMs(c) }); // 20/12 : purge entre les tiers
    o.seen.add(key); tested++;
    rows.push(rowOf(c, e, rationale, frozenAt, o.history ?? GHA.history));
  };
  for (const f of o.forced ?? []) { if (o.deadline()) break; judgeOne({ ...f.c, market: o.m.name, product: o.m.product, symbol: o.m.symbol, interval: o.m.interval, kind: o.m.kind }, f.rationale, f.frozenAt); }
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
/** 20/12 (C-G) : marchés du run = ceux de ghaCoins + ceux des plans imposés hors panier (ex. #26492 et #29693 sur AAVE,
 *  jamais jugés le 20/12 car AAVE n'est pas dans les 12). Même filtre (XMR et « # » exclus) ; produit « hl:<actif> » seulement. */
export function ghaRunCoins(list: { asset: string }[], forced: { product: string }[]): string[] {
  const extra = forced.map((p) => /^hl:([A-Za-z0-9]+)$/.exec(p.product)?.[1]).filter((c): c is string => !!c && !GHA.excluded.includes(c));
  return [...new Set([...ghaCoins(list), ...extra])];
}

/** Verrou : pris si absent ou expiré. Valeur stockée dans app_kv « research_lock ». */
export interface Lock { until: string; markets: string[] }
export const lockHeld = (l: Lock | null | undefined, now: number) => !!l && Date.parse(l.until) > now;
/** Supabase : marchés à laisser au chercheur Actions pendant que le verrou est tenu (clés marketKey). */
export const lockedMarkets = (l: Lock | null | undefined, now: number) => new Set(lockHeld(l, now) ? l!.markets : []);

// ---------------------------------------------------------------------------------------------------
// 20/12 (tour 3, P-A étape 2) : REVALIDATION ET PAPIER des lignes gha, sur Actions, avec le même historique long que leur
// jugement. Mêmes règles que la revalidation de Supabase (index.ts, revalidate) : evaluate avec le total d'essais, papier =
// trades entrés après la date de gel, rejoués avec les frais comptés deux fois (GATE.feeMult), ligne qui ne tient plus →
// « périmée ». Le papier part de la date où les réglages ont été figés : test.frozen_at pour un plan imposé (C-G, création
// de sa ligne Supabase), sinon la création de la ligne gha. Jamais de date plus ancienne.
// ---------------------------------------------------------------------------------------------------
export const GHA_REVAL = { promisingMs: 3_600_000, watchMs: 3 * 86_400_000, perMarket: 20 };
export interface GhaRevalRow {
  id: number; key: string; family: string; params: unknown; verdict: string; test: Record<string, unknown>;
  created_at: string; validated_at: string | null; live?: { confirmed?: boolean } | null;
}
export interface GhaPatch { id: number; validated_at: string; train: Evaluation["train"]; test: Record<string, unknown>; score: number; verdict: string; why?: string }

/** Début du papier : date de gel lisible (plan imposé), sinon création de la ligne. */
export function ghaPaperSince(r: Pick<GhaRevalRow, "created_at" | "test">): number {
  const created = Date.parse(r.created_at), frozen = typeof r.test.frozen_at === "string" ? Date.parse(r.test.frozen_at) : NaN;
  return Number.isFinite(frozen) ? frozen : created;
}

/** Lignes gha à revoir : prometteuses toutes les heures (le papier avance), « à surveiller » tous les 3 jours ; prometteuses d'abord. */
export function ghaDue<T extends GhaRevalRow>(rows: T[], now: number): T[] {
  const last = (r: T) => Date.parse(r.validated_at ?? r.created_at);
  return rows.filter((r) => r.key.startsWith(GHA.keyPrefix))
    .filter((r) => (r.verdict === "prometteuse" && now - last(r) >= GHA_REVAL.promisingMs) || (r.verdict === "à surveiller" && now - last(r) >= GHA_REVAL.watchMs))
    .sort((a, b) => Number(b.verdict === "prometteuse") - Number(a.verdict === "prometteuse") || last(a) - last(b))
    .slice(0, GHA_REVAL.perMarket);
}

/** Revalidation d'une ligne gha sur l'historique long (même règle que Supabase). */
export function revalidateGha(r: GhaRevalRow, m: Market, candles: Candle[], trials: number, now: number, history: string = GHA.history): GhaPatch {
  const c: Candidate = { market: m.name, product: m.product, symbol: m.symbol, kind: m.kind, interval: m.interval, family: r.family as never, params: r.params as never };
  const e = evaluate(c, candles, m, { trials, purgeMs: ghaPurgeMs(c) }); // 20/12 : purge entre les tiers
  const since = ghaPaperSince(r);
  const paper = paperOf(simulate(c, candles, { ...m, feePct: m.feePct * GATE.feeMult }).log, since);
  const keep = e.verdict !== "rejetée" || (!!r.live?.confirmed && e.test.profitFactor >= 1);
  const test = { ...e.test, valid_trades: e.valid.trades, valid_pf: e.valid.profitFactor, history, purge_h: ghaPurgeMs(c) / 3_600_000, paper,
    ...(typeof r.test.frozen_at === "string" ? { frozen_at: r.test.frozen_at } : {}), ...(e.test.luck == null && r.test.luck != null ? { luck: r.test.luck } : {}) };
  const p: GhaPatch = { id: r.id, validated_at: new Date(now).toISOString(), train: e.train, test, score: e.score, verdict: e.verdict === "rejetée" ? r.verdict : e.verdict };
  if (!keep) { p.verdict = "périmée"; p.why = `ne tient plus sur l'historique long (${e.why})`; }
  return p;
}
