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
  test: Record<string, number>; live?: { confirmed?: boolean; failed?: boolean } | null;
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
/** Gain moyen par trade sur la période jamais vue, en fraction du prix (meanPct si connu, sinon rendement / trades). */
export function meanTrade(r: TraderRow): number | null {
  const t = r.test ?? {}, n = Number(t.trades) || 0;
  if (Number.isFinite(t.meanPct)) return t.meanPct! / 100;
  return n > 0 && Number.isFinite(t.returnPct) ? t.returnPct! / 100 / n : null;
}
export interface TraderView { robust: number; edge: number; dd: number; fig: number; total: number; why: string }
/** Note de trader d'une stratégie (multiplie le classement du pilote), avec l'explication en clair. */
export function traderView(r: TraderRow, all: TraderRow[], figFactor = 1): TraderView {
  const nb = Math.min(TRADER.maxNeighbors, neighbors(r, all)), robust = 1 + 0.1 * nb;
  const m = meanTrade(r), cost = TRADER.roundTrip[r.kind];
  const edge = m == null ? 1 : Math.min(1.5, Math.max(0.5, m / (3 * cost))); // gain moyen = 3 fois les frais → ×1
  const ddPct = Number(r.test?.maxDrawdownPct) || 0, dd = 1 - Math.min(0.5, ddPct / 40);
  const fig = Math.min(2, Math.max(0.5, figFactor));
  const total = robust * edge * dd * fig;
  const parts = [
    nb ? `${nb} variante(s) voisine(s) tiennent aussi` : "réglage isolé (aucune variante voisine)",
    m == null ? "gain par trade inconnu" : `gain moyen ${(m * 100).toFixed(2)} % par trade, ${(m / cost).toFixed(1)} fois les frais`,
    `pire baisse ${ddPct.toFixed(1)} %`,
    fig !== 1 ? `figure ${fig > 1 ? "qui marche" : "qui échoue souvent"} sur ce marché (×${fig.toFixed(2)})` : "",
  ].filter(Boolean);
  return { robust, edge, dd, fig, total, why: parts.join(" · ") };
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
