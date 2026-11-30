// ANALYSTE DES COÛTS (« TCA », 30/11) — ce que chaque entrée du bot 2 a VRAIMENT coûté.
// Comme dans une salle : on compare le prix obtenu au prix du marché au moment de la décision (« prix d'arrivée ») ;
// l'écart est le glissement. On y ajoute les frais réels (part « faiseur » à 0,015 %, le reste « preneur » à 0,045 %).
// Le chercheur suppose un coût par côté (HL_RESEARCH_FEE) : dès TCA.minTrades entrées mesurées, il prend le coût MESURÉ,
// pour ne valider que des stratégies qui survivent aux vrais coûts (et ne pas en rejeter qui y survivent).

export const TCA = { minTrades: 20, maker: 0.00015, taker: 0.00045, exitSlip: 0.0005, floor: 0.0005, ceil: 0.0015 };
export interface TcaFill { t: number; asset: string; side: "long" | "short"; arrival: number; fill: number; makerPct: number }
/** Coût d'une entrée, en fraction du prix : frais (mélange faiseur / preneur) + glissement contre le prix d'arrivée. */
export function entryCost(f: TcaFill): { fee: number; slip: number; total: number } {
  const m = Math.min(1, Math.max(0, f.makerPct / 100)), fee = m * TCA.maker + (1 - m) * TCA.taker;
  const slip = f.arrival > 0 ? (f.side === "long" ? f.fill - f.arrival : f.arrival - f.fill) / f.arrival : 0; // > 0 = payé plus cher
  return { fee, slip, total: fee + slip };
}
export interface TcaSummary { n: number; makerPct: number; feePct: number; slipPct: number; entryPct: number; exitPct: number; perSidePct: number; worst: { asset: string; slipPct: number; n: number }[] }
const r4 = (x: number) => Math.round(x * 10000) / 10000;
/** Bilan en % du prix (ex. 0,03 = 0,03 %). Sortie supposée « preneur » + glissement moyen (stops et sorties au marché). */
export function summarizeTca(list: TcaFill[]): TcaSummary {
  const n = list.length, c = list.map(entryCost), avg = (f: (x: { fee: number; slip: number; total: number }) => number) => (n ? c.reduce((a, x) => a + f(x), 0) / n : 0);
  const entry = avg((x) => x.total), exit = TCA.taker + TCA.exitSlip;
  const by = new Map<string, number[]>();
  list.forEach((f, i) => by.set(f.asset, [...(by.get(f.asset) ?? []), c[i]!.slip]));
  const worst = [...by].map(([asset, s]) => ({ asset, n: s.length, slipPct: r4((s.reduce((a, x) => a + x, 0) / s.length) * 100) })).filter((x) => x.n >= 3).sort((a, b) => b.slipPct - a.slipPct).slice(0, 3);
  return { n, makerPct: r4(n ? list.reduce((a, f) => a + f.makerPct, 0) / n : 0), feePct: r4(avg((x) => x.fee) * 100), slipPct: r4(avg((x) => x.slip) * 100),
    entryPct: r4(entry * 100), exitPct: r4(exit * 100), perSidePct: r4(((entry + exit) / 2) * 100), worst };
}
/** Coût par côté que le chercheur doit compter pour un marché : le mesuré dès TCA.minTrades entrées (jamais sous le coût propre au marché). */
export function researchFee(base: number, marketFee: number | undefined, s: Pick<TcaSummary, "n" | "perSidePct"> | null | undefined): number {
  if (!s || s.n < TCA.minTrades) return marketFee ?? base;
  const measured = Math.min(TCA.ceil, Math.max(TCA.floor, s.perSidePct / 100));
  return Math.max(measured, marketFee ?? 0);
}
