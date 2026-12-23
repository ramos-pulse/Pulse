// 23/12 (examen sur 11 mois) : rejeu d'un plan du chercheur sur les bougies Reservoir, pour scripts/examen.ts (GitHub Actions).
// Même simulateur que la recherche (simulate), frais ×2 (EXAMEN.feeMult), bougies arrêtées à EXAMEN.fin. Pur, testé.
import { simulate, type Candidate, type Market } from "./research.ts";
import { fill15m, reservoirHole, to1h } from "./chercheurGha.ts";
import { usesExtraData } from "./reservoir.ts";
import { HL_RESEARCH_FEE } from "./perpsHl.ts";
import { researchFee } from "./tca.ts";
import { PERPS_RULES, type Candle, type PerpsMarket } from "./strategy.ts";
import { EXAMEN, examenMarkets, examenVerdict, type ExamVerdict } from "./examen.ts";

export interface ExamPlan { id: number; key: string; product: string; symbol?: string | null; interval?: string | null; family: string; params: unknown; test: Record<string, unknown> }

/** Verdict d'un plan. `raw(coin)` = bougies 15m Reservoir regroupées (sans remplissage), null si absentes. */
export function examinePlan(p: ExamPlan, raw: (coin: string) => Candle[] | null, markets: readonly PerpsMarket[],
  tca: { n: number; perSidePct: number } | null, trials: number): ExamVerdict {
  const no = (why: string): ExamVerdict => ({ ok: false, why, trades: 0, pf: null, quartersWon: 0, luck: null });
  const iv = p.interval === "15m" ? "15m" : "1h";
  if (usesExtraData({ family: p.family, params: p.params })) return no("non examinable : famille à données datées (financement, intérêt ouvert)");
  if (p.family === "grille") return no("non examinable : grille (jamais en réel)");
  const coins = examenMarkets({ symbol: p.symbol ?? p.product.replace(/^hl:/, ""), test: p.test });
  if (!coins.length) return no("aucun marché");
  const runs: { log: ReturnType<typeof simulate>["log"]; first: number }[] = [];
  for (const coin of coins) {
    const xs = raw(coin);
    if (!xs?.length) return no(`aucune donnée Reservoir pour ${coin}`);
    const before = xs.filter((x) => x.t < EXAMEN.fin);
    if (!before.length) return no(`aucune donnée Reservoir pour ${coin} avant la fin de l'examen`);
    if (!reservoirHole(before).ok) return no(`trou dans les données Reservoir de ${coin}`);
    const c15 = fill15m(before), candles: Candle[] = iv === "1h" ? to1h(c15) : c15;
    const a = markets.find((m) => m.asset === coin);
    const m: Market = { name: `Perps ${coin}`, product: `hl:${coin}`, symbol: coin, kind: "perps", interval: iv,
      feePct: researchFee(HL_RESEARCH_FEE, a?.feePct, tca) * EXAMEN.feeMult, hourlyCost: 0.00002, cap: PERPS_RULES.maxLeverage };
    const c: Candidate = { market: m.name, product: m.product, symbol: coin, kind: "perps", interval: iv, family: p.family as never, params: p.params as never };
    runs.push({ log: simulate(c, candles, m).log, first: before[0]!.t });
  }
  return examenVerdict(runs, trials);
}
