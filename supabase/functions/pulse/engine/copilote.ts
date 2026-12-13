// COPILOTE (13/12, solution S1 du directeur) — logique pure, testable.
// Le bot prévient Ramos UNE fois par trade quand le prix atteint +COPILOTE.atR fois le risque de départ.
// Aucun ordre, aucun réglage changé : une notification seulement (canal des alertes du bot).
// Garde-fou : la trace `copilote` part dans le détail de la fermeture ; après 20 alertes, comparer le R final des trades
// alertés à la sortie automatique rejouée (exit_retro). Écart moyen négatif → mettre atR à 0 (coupé).

export const COPILOTE = { atR: 1 }; // 0 = coupé

type Side = "long" | "short";
export interface CopilotePos { key: string; side: Side; entry?: number; initialRisk?: number; copilote?: { at: number; r: number } }

/** R du prix courant (gain ÷ risque de départ), null si le risque ou l'entrée manque. */
export function copiloteR(p: { side: Side; entry?: number; initialRisk?: number }, price: number): number | null {
  if (!(p.entry && p.entry > 0) || !(p.initialRisk && p.initialRisk > 0) || !(price > 0)) return null;
  const dir = p.side === "long" ? 1 : -1;
  return Math.round((((price - p.entry) * dir) / p.initialRisk) * 1000) / 1000;
}

/** Texte de l'alerte si le trade vient d'atteindre le seuil (et marque la position), sinon null. Jamais de montant. */
export function copiloteAlert(p: CopilotePos, price: number, now: number, atR: number = COPILOTE.atR): string | null {
  if (!(atR > 0) || p.copilote) return null;
  const r = copiloteR(p, price);
  if (r == null || r < atR) return null;
  p.copilote = { at: now, r };
  const rTxt = r.toFixed(1).replace(".", ",");
  return `Copilote : ${p.key} ${p.side} à +${rTxt} R. À toi de voir si tu prends le bénéfice ; sinon le bot garde son stop et sa sortie.`;
}
