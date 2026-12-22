// 22/12 (technicien, solution S27) : MESURE DU GLISSEMENT, TRADE PAR TRADE (classée « facile, sans risque » par le directeur et le
// technicien au brainstorming du 22/12). Avant de juger les ordres faiseurs en sortie ou de couper un marché cher (ENA), il faut
// savoir ce que coûte chaque exécution en R : écart entre le prix de référence (prix vu à la décision, prix du signal, prix du stop)
// et le prix réellement payé. Observation seulement : aucune décision n'en dépend.

/** Coût d'une exécution en R : positif = payé plus cher que la référence (achat au-dessus, vente au-dessous), négatif = mieux.
 *  null si une donnée manque ou si le risque n'est pas positif. Arrondi au millième. */
export function glisseR(isBuy: boolean, ref: number | null | undefined, fill: number | null | undefined, risk: number | null | undefined): number | null {
  if (!(ref! > 0) || !(fill! > 0) || !(risk! > 0)) return null;
  const x = ((fill! - ref!) * (isBuy ? 1 : -1)) / risk!;
  return Number.isFinite(x) ? Math.round(x * 1000) / 1000 || 0 : null;
}

/** Détail d'entrée : contre le prix vu à la décision (`arrivee`) et contre la clôture de la bougie du signal. */
export function glisseEntree(side: "long" | "short", arrivee: number, signalPx: number, fill: number, stop: number): { entree_R: number | null; signal_R: number | null } | null {
  const risk = Math.abs(fill - stop), b = side === "long";
  const e = glisseR(b, arrivee, fill, risk), s = glisseR(b, signalPx, fill, risk);
  return e == null && s == null ? null : { entree_R: e, signal_R: s };
}
