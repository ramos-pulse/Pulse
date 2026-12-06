// AGENT TRADER (30/11) — remplace le classement du pilote automatique par le raisonnement d'un trader professionnel.
//
// Il choisit, parmi les stratégies déjà qualifiées (rodage, critères, garde-fous inchangés), celles que les bots tradent.
// En plus du score du chercheur, du résultat réel et du régime du marché (déjà comptés par le pilote), il regarde :
//  1. la ROBUSTESSE : un trader se méfie d'un réglage isolé ; il préfère une stratégie dont des variantes voisines
//     (même marché, même famille) tiennent aussi : c'est un « plateau », pas un pic dû au hasard ;
//  2. la MARGE SUR LES FRAIS : un gain moyen par trade trop proche des frais aller-retour fond à la moindre glissade ;
//  3. la PIRE BAISSE : à rendement égal, la stratégie qui fait le moins souffrir le capital passe devant ;
//  4. le STATISTICIEN DES FIGURES : une figure qui atteint son objectif sur ce marché est favorisée, l'inverse est freiné ;
//  5. la DIVERSIFICATION : les autres familles passent d'abord, avant qu'une même famille dépasse maxFamilyShare des
//     places d'un bot (un seul type de marché défavorable ne doit pas tout faire perdre en même temps). S'il ne reste que
//     cette famille, les places restantes sont quand même remplies : moins de stratégies surveillées = moins de trades.
// Chaque choix est expliqué (journal affiché dans l'app).

export interface TraderRow {
  id: number; market: string; kind: "spot" | "perps"; family: string; verdict: string;
  test: Record<string, number>; live?: { confirmed?: boolean; failed?: boolean; trades?: number; sqn?: number } | null;
}
export const TRADER = {
  /** Variantes voisines comptées au plus (chacune +10 %), donc ×1 à ×1,5. */
  maxNeighbors: 5,
  /** Coût aller-retour supposé (frais + glissement) : bot 1 (Jupiter) et bot 2 (Hyperliquid). */
  roundTrip: { spot: 0.006, perps: 0.0014 },
  /** Part maximale d'une même famille dans les stratégies d'un bot. */
  maxFamilyShare: 0.4,
};
/** Nombre de variantes voisines qui tiennent (même marché et même famille, non rejetées), sans compter la stratégie. */
export function neighbors(r: TraderRow, all: TraderRow[]): number {
  return all.filter((x) => x.id !== r.id && x.market === r.market && x.family === r.family && x.verdict !== "rejetée" && x.verdict !== "périmée" && !x.live?.failed).length;
}
/** Gain moyen par trade sur la période jamais vue, sur le capital, frais déduits (meanPct si connu, sinon rendement / trades). */
export function meanTrade(r: TraderRow): number | null {
  const t = r.test ?? {}, n = Number(t.trades) || 0;
  if (Number.isFinite(t.meanPct)) return t.meanPct! / 100;
  return n > 0 && Number.isFinite(t.returnPct) ? t.returnPct! / 100 / n : null;
}
/**
 * 30/11 (correction) : mouvement moyen du PRIX par trade (fraction), dans le sens du trade — la même unité que les frais
 * aller-retour. Les stratégies testées avant le 30/11 n'ont pas ce chiffre jusqu'à leur revérification : null.
 */
export function priceMove(r: TraderRow): number | null {
  const m = Number(r.test?.movePct);
  return Number.isFinite(m) ? m / 100 : null;
}
export interface TraderView { robust: number; edge: number; dd: number; fig: number; quality: number; sqn: number | null; total: number; why: string }
/** Note de trader d'une stratégie (multiplie le classement du pilote), avec l'explication en clair. */
export function traderView(r: TraderRow, all: TraderRow[], figFactor = 1): TraderView {
  const nb = Math.min(TRADER.maxNeighbors, neighbors(r, all)), robust = 1 + 0.1 * nb;
  // 30/11 (correction) : marge sur les frais = mouvement moyen du prix / frais aller-retour, dans la même unité.
  // Avant : gain sur le capital (frais déjà déduits) comparé aux frais sur le prix — deux unités différentes.
  const mv = priceMove(r), cost = TRADER.roundTrip[r.kind];
  const edge = mv == null ? 1 : Math.min(1.5, Math.max(0.5, mv / (3 * cost))); // mouvement = 3 fois les frais → ×1
  const ddPct = Number(r.test?.maxDrawdownPct) || 0, dd = 1 - Math.min(0.5, ddPct / 40);
  const fig = Math.min(2, Math.max(0.5, figFactor));
  const Q = strategySqn(r), quality = sqnRank(Q.sqn); // 30/11 : qualité du système (SQN de Van Tharp)
  const total = robust * edge * dd * fig * quality;
  const parts = [
    Q.sqn == null ? "qualité inconnue (trop peu de trades)" : `qualité ${sqnLabel(Q.sqn)} (SQN ${Q.sqn.toFixed(1)}, ${Q.from})`,
    nb ? `${nb} variante(s) voisine(s) tiennent aussi` : "réglage isolé (aucune variante voisine)",
    mv == null ? "marge sur les frais pas encore mesurée (à la prochaine revérification)" : `le prix bouge en moyenne de ${(mv * 100).toFixed(2)} % par trade, ${(mv / cost).toFixed(1)} fois les frais aller-retour`,
    `pire baisse ${ddPct.toFixed(1)} %`,
    fig !== 1 ? `figure ${fig > 1 ? "qui marche" : "qui échoue souvent"} sur ce marché (×${fig.toFixed(2)})` : "",
  ].filter(Boolean);
  return { robust, edge, dd, fig, quality, sqn: Q.sqn, total, why: parts.join(" · ") };
}
/**
 * Remplissage diversifié : parcourt la liste déjà classée et garde au plus `max` stratégies, une par clé (token ou marché).
 * 1er passage : une famille ne dépasse pas la part maximale ; 2e passage : les places encore libres sont complétées
 * dans l'ordre du classement (les autres familles ont donc eu la priorité).
 */
export function diversify<T>(ranked: T[], max: number, keyOf: (x: T) => string, familyOf: (x: T) => string, already: T[] = []): T[] {
  const out = [...already], cap = Math.max(1, Math.floor(max * TRADER.maxFamilyShare));
  const count = (f: string) => out.filter((x) => familyOf(x) === f).length;
  for (const capped of [true, false]) for (const x of ranked) {
    if (out.length >= max) break;
    if (out.some((y) => keyOf(y) === keyOf(x))) continue;
    if (capped && count(familyOf(x)) >= cap) continue;
    out.push(x);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// 30/11 — QUALITÉ D'UN SYSTÈME (Van Tharp) : SQN = √n × gain moyen / écart-type des gains (n plafonné à 100).
// Sans unité : avec un risque constant par trade, c'est la même chose en % ou en R. Échelle de Tharp :
// < 1,6 faible · 1,6-2 moyen · 2-3 bon · 3-5 excellent · 5-7 superbe · > 7 trop beau (sur-optimisé ?).
// ---------------------------------------------------------------------------------------------------
export const SQN = { minTrades: 5, liveMin: 10, cap: 100, suspect: 7 };
export function sqnOf(mean: number, sd: number, n: number): number | null {
  if (!(n >= SQN.minTrades) || !(sd > 0) || !Number.isFinite(mean)) return null;
  return Math.round((Math.sqrt(Math.min(n, SQN.cap)) * mean / sd) * 100) / 100;
}
/** SQN d'une liste de résultats (gains et pertes en $ ou en %). */
export function sqnOfList(xs: number[]): number | null {
  const n = xs.length; if (n < SQN.minTrades) return null;
  const m = xs.reduce((a, x) => a + x, 0) / n, sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1));
  return sqnOf(m, sd, n);
}
/** SQN retenu : le réel dès 10 trades, sinon la période jamais vue du test. */
export function strategySqn(r: { test?: Record<string, number>; live?: { trades?: number; sqn?: number } | null }): { sqn: number | null; from: "réel" | "test" } {
  if (r.live && (r.live.trades ?? 0) >= SQN.liveMin && Number.isFinite(r.live.sqn)) return { sqn: r.live.sqn!, from: "réel" };
  const t = r.test ?? {};
  return { sqn: sqnOf(Number(t.meanPct), Number(t.sdPct), Number(t.trades) || 0), from: "test" };
}
const lerp = (x: number, x0: number, x1: number, y0: number, y1: number) => y0 + (Math.min(x1, Math.max(x0, x)) - x0) / (x1 - x0) * (y1 - y0);
/** Coup de pouce au classement selon la qualité (×0,6 faible → ×1,3 superbe ; au-delà de 7 : suspect, ×0,9). */
export function sqnRank(s: number | null): number {
  if (s == null) return 1;
  if (s > SQN.suspect) return 0.9;
  if (s <= 0) return 0.6;
  return s < 1.6 ? lerp(s, 0, 1.6, 0.6, 1) : s < 3 ? lerp(s, 1.6, 3, 1, 1.2) : lerp(s, 3, 5, 1.2, 1.3);
}
/**
 * 30/11 (soir) — STRATÉGIES FAIBLES : SQN sous WEAK.halfSqn → demi-mise ; SQN faible (< WEAK.isolatedSqn) ET réglage isolé
 * (aucune variante voisine qui tienne) → écartée par l'agent trader : c'est le profil d'un pic dû au hasard.
 * Le SQN réel (dès 10 trades) remplace celui du test : une stratégie qui se révèle bonne en réel retrouve sa mise.
 */
export const WEAK = { halfSqn: 1.5, halfRisk: 0.5, isolatedSqn: 1.6 };
export function weakIsolated(r: TraderRow, all: TraderRow[]): boolean {
  const q = strategySqn(r).sqn;
  return q != null && q < WEAK.isolatedSqn && neighbors(r, all) === 0;
}
/**
 * 30/11 (soir) — FILTRE « MARCHÉ HASARD », SUR PAPIER : qu'aurait donné le fait de ne pas prendre les entrées des familles
 * tendance / volume / compression quand le marché était classé « hasard » à l'ouverture ? Rien ne change en réel.
 */
export const RANDOM_FILTER = { families: ["tendance", "volume", "squeeze"] };
export interface RandomFilter { trades: number; noRegime: number; concerned: number; concernedWins: number; concernedLosses: number; pnlAll: number; pnlConcerned: number; pnlFiltered: number }
export function randomFilter(list: { regime?: string | null; family?: string | null; pnl: number }[]): RandomFilter {
  const out: RandomFilter = { trades: list.length, noRegime: 0, concerned: 0, concernedWins: 0, concernedLosses: 0, pnlAll: 0, pnlConcerned: 0, pnlFiltered: 0 };
  for (const t of list) {
    out.pnlAll += t.pnl;
    if (!t.regime) out.noRegime++;
    const hit = t.regime === "hasard" && RANDOM_FILTER.families.includes(t.family ?? "tendance");
    if (hit) { out.concerned++; out.pnlConcerned += t.pnl; if (t.pnl > 0) out.concernedWins++; else out.concernedLosses++; } else out.pnlFiltered += t.pnl;
  }
  const r2 = (x: number) => Math.round(x * 100) / 100;
  out.pnlAll = r2(out.pnlAll); out.pnlConcerned = r2(out.pnlConcerned); out.pnlFiltered = r2(out.pnlFiltered);
  return out;
}
/** Taille du risque selon la qualité (Tharp : meilleur système = plus de place pour la taille) : ×0,75 à ×1,25. */
export function sqnRisk(s: number | null): number {
  if (s == null) return 1;
  if (s > SQN.suspect) return 0.9;
  if (s < WEAK.halfSqn) return WEAK.halfRisk; // 30/11 (Ramos : « tu gères ») : qualité trop faible → demi-mise
  return s < 1.6 ? lerp(s, 0, 1.6, 0.75, 1) : lerp(s, 1.6, 4, 1, 1.25);
}
export const sqnLabel = (s: number | null) => s == null ? "qualité inconnue" : s > SQN.suspect ? "trop belle (suspecte)" : s >= 5 ? "superbe" : s >= 3 ? "excellente" : s >= 2 ? "bonne" : s >= 1.6 ? "moyenne" : "faible";

// ---------------------------------------------------------------------------------------------------
// 30/11 — FILTRE DE LA COURBE DE CAPITAL, SUR PAPIER : pour chaque stratégie, un trade aurait été « sauté » si, à son
// ouverture, la courbe de ses résultats réels était sous sa moyenne des EQ.window derniers points. On compare ensuite
// « avec filtre » et « sans filtre » sur les vrais trades, sans jamais rien changer en réel.
// ---------------------------------------------------------------------------------------------------
export const EQ = { window: 10 };
export interface EqFilter { trades: number; skipped: number; skippedWins: number; skippedLosses: number; pnlAll: number; pnlFiltered: number }
export function equityFilter(pnls: number[]): EqFilter {
  const out: EqFilter = { trades: pnls.length, skipped: 0, skippedWins: 0, skippedLosses: 0, pnlAll: 0, pnlFiltered: 0 };
  const curve: number[] = [0]; // résultat cumulé AVANT chaque trade
  for (const p of pnls) {
    const pts = curve.slice(-EQ.window), ma = pts.reduce((a, x) => a + x, 0) / pts.length, eq = curve.at(-1)!;
    const skip = curve.length > EQ.window && eq < ma; // il faut assez d'historique pour juger
    out.pnlAll += p;
    if (skip) { out.skipped++; if (p > 0) out.skippedWins++; else out.skippedLosses++; } else out.pnlFiltered += p;
    curve.push(eq + p);
  }
  out.pnlAll = Math.round(out.pnlAll * 100) / 100; out.pnlFiltered = Math.round(out.pnlFiltered * 100) / 100;
  return out;
}
export function mergeEq(list: EqFilter[]): EqFilter {
  const s = (k: keyof EqFilter) => Math.round(list.reduce((a, x) => a + x[k], 0) * 100) / 100;
  return { trades: s("trades"), skipped: s("skipped"), skippedWins: s("skippedWins"), skippedLosses: s("skippedLosses"), pnlAll: s("pnlAll"), pnlFiltered: s("pnlFiltered") };
}

/**
 * 6/12 (P1) : PAS DE RETOUR D'UN MARCHÉ DÉCLASSÉ. Une stratégie est écartée si un jumeau (même marché, même famille, même
 * intervalle) est « déçue en réel » avec un dernier trade réel de moins de TWIN.days jours. Renvoie l'id du jumeau, sinon null.
 * La recherche sur papier n'est pas touchée.
 */
export const TWIN = { days: 14 };
export interface TwinRow { id: number; market: string; kind?: string; family: string; interval?: string | null; verdict?: string; live?: { lastAt?: string | null } | null }
export function demotedTwin(r: TwinRow, twins: TwinRow[], now: number): number | null {
  const iv = (x: TwinRow) => (x.interval === "15m" ? "15m" : "1h");
  for (const t of twins) {
    if (t.id === r.id || t.verdict !== "déçue en réel" || t.market !== r.market || t.family !== r.family || iv(t) !== iv(r)) continue;
    if (t.kind && r.kind && t.kind !== r.kind) continue;
    const last = Date.parse(t.live?.lastAt ?? "");
    if (Number.isFinite(last) && now - last < TWIN.days * 86_400_000) return t.id;
  }
  return null;
}
