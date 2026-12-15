// FUNDING RELATIF (15/12, pivot P2 du directeur, go A de Ramos 12:35) — logique pure, testable.
//
// Hypothèse (écrite avant les chiffres) : dans un panier de perps liquides, le marché dont le funding moyen sur 72 h dépasse
// nettement celui des autres (trop d'acheteurs à levier) fait moins bien sur les 24 h suivantes ; celui qui est nettement en
// dessous fait mieux. Différent de la famille « funding » (niveau absolu d'un seul marché sur 8 h) : ici, l'ÉCART au panier.
//
// Données : table hl_funding (coin, t, r), remplie à part (planFundingFetch, ≤ FUNDREL.budget de poids Hyperliquid par passage) ;
// le chercheur et le bot la lisent en base (0 de débit).
// Aucun import : setups.ts importe ce fichier (pas de cycle avec research.ts / multimarche.ts).

/**
 * 15/12 (relecture du directeur) : jusqu'où avancer « dernier point » après une lecture VIDE. Seulement pendant le rattrapage
 * (tranche finie depuis plus de FUNDREL.lateMs) ; sinon rien : si Hyperliquid n'a pas encore publié le funding de h:00 quand
 * l'enregistreur passe à h:01, ce point est relu au passage suivant au lieu d'être sauté pour toujours.
 */
export const emptyAdvance = (to: number, now: number): number | undefined => (to < now - FUNDREL.lateMs ? to : undefined);

/** Poids de fundingHistory, copie de multimarche.fundingWeight (égalité vérifiée par les tests). */
const fundingWeight = (points: number): number => 20 * (Math.ceil(points / 500) + 1) + Math.ceil(points / 20);

export const FUNDREL = {
  window: 72,               // fundings horaires moyennés (72 h)
  minMarkets: 5,            // marchés présents au même instant, sinon pas de signal
  everyMs: 8 * 3_600_000,   // signal à la clôture des bougies de 0 h, 8 h et 16 h UTC seulement
  maxGapMs: 3 * 3_600_000,  // dernier funding connu au plus 3 h avant l'instant jugé, sinon le marché est absent
  stopAtr: 2, hold: 24, ema: 24,
  backfillDays: 200,        // rattrapage unique par marché, par tranches de chunkDays
  chunkDays: 40,            // une tranche de 40 jours (960 points) pèse 108
  budget: 120,              // poids Hyperliquid au plus par passage de l'enregistreur (toutes les 5 min), à côté du cycle du chercheur (≤ 600).
                            // 15/12 relecture du directeur : 250 → 120 (une tranche de 40 jours, ou 2 marchés à jour, par passage ; rattrapage ≈ 8 h)
  lateMs: 2 * 3_600_000,    // lecture vide : « dernier point » n'avance que pour une tranche finie depuis plus de 2 h (rattrapage)
  keepDays: 220,
};

export interface FundPoint { t: number; r: number }
export interface FundBasketPoint { t: number; f72: number; med72: number; n: number }

/** Moyenne des FUNDREL.window derniers fundings réglés STRICTEMENT avant t (sommes cumulées : O(log n) par instant). */
export function f72Of(points: readonly FundPoint[]): (t: number) => number | null {
  const sum = new Float64Array(points.length + 1);
  for (let i = 0; i < points.length; i++) sum[i + 1] = sum[i]! + points[i]!.r;
  return (t) => {
    let lo = 0, hi = points.length; // premier indice dont le temps est ≥ t
    while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid]!.t < t) lo = mid + 1; else hi = mid; }
    const n = FUNDREL.window;
    if (lo < n || t - points[lo - 1]!.t > FUNDREL.maxGapMs) return null;
    return (sum[lo]! - sum[lo - n]!) / n;
  };
}

const median = (v: number[]): number => { const s = [...v].sort((a, b) => a - b), k = s.length >> 1; return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2; };

/**
 * Série {t, f72, med72} d'un marché, aux instants 0 h / 8 h / 16 h UTC entre from et to. med72 = médiane des f72 du panier
 * (le marché lui-même compris) au même instant ; au moins FUNDREL.minMarkets marchés présents, sinon l'instant est absent.
 */
export function fundBasket(target: readonly FundPoint[], others: readonly (readonly FundPoint[])[], from: number, to: number): FundBasketPoint[] {
  const own = f72Of(target), rest = others.map(f72Of), out: FundBasketPoint[] = [];
  for (let t = Math.ceil(from / FUNDREL.everyMs) * FUNDREL.everyMs; t <= to; t += FUNDREL.everyMs) {
    const f = own(t);
    if (f == null) continue;
    const all = [f, ...rest.map((g) => g(t)).filter((x): x is number => x != null)];
    if (all.length < FUNDREL.minMarkets) continue;
    out.push({ t, f72: f, med72: median(all), n: all.length });
  }
  return out;
}

/** Point du panier à l'instant exact t (recherche dichotomique), ou null. */
export function basketAt(b: readonly FundBasketPoint[] | undefined, t: number): FundBasketPoint | null {
  if (!b?.length) return null;
  let lo = 0, hi = b.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1, v = b[mid]!.t; if (v === t) return b[mid]!; if (v < t) lo = mid + 1; else hi = mid - 1; }
  return null;
}

/**
 * Enregistreur : quels marchés relire ce passage, et depuis quand. Un marché à jour (dernier funding ≥ début de l'heure) est
 * sauté ; un marché jamais lu est rattrapé sur FUNDREL.backfillDays ; les autres sont
 * relus depuis leur dernier point. Au plus FUNDREL.chunkDays jours par lecture (le reste au passage suivant). Les plus en retard
 * d'abord, jamais plus de `budget` de poids Hyperliquid.
 */
export function planFundingFetch(coins: readonly string[], last: Readonly<Record<string, number>>, now: number, budget = FUNDREL.budget): { coin: string; from: number; to: number; weight: number }[] {
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  const todo = coins.filter((c, i) => coins.indexOf(c) === i && !((last[c] ?? 0) >= hour))
    .map((coin) => {
      const l = last[coin];
      const from = Math.max(l ? l + 1 : 0, now - FUNDREL.backfillDays * 86_400_000), to = Math.min(now, from + FUNDREL.chunkDays * 86_400_000);
      return { coin, from, to, weight: fundingWeight(Math.ceil((to - from) / 3_600_000)) };
    })
    .sort((a, b) => a.from - b.from);
  const out: { coin: string; from: number; to: number; weight: number }[] = [];
  let used = 0;
  for (const x of todo) if (used + x.weight <= budget) { out.push(x); used += x.weight; }
  return out;
}
