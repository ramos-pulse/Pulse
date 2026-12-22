// 22/12 (technicien, solution S26) : ALERTE « +x R » POUR LE SEMI-AUTOMATIQUE (étape 1 du directeur, brainstorming du 22/12).
// Le seul avantage mesuré est la main de Ramos (+0,35 R par trade contre la sortie du bot, mêmes 28 trades). Mais il ne ferme plus
// rien depuis le 12/12 : il ne sait pas quand regarder. Une position du bot 2 qui atteint +x R envoie UNE notification ; Ramos
// décide (bouton « Fermer ce trade » de l'appli, qui passe par le bot) ou laisse faire. Aucune décision automatique, aucun ordre.
// Interrupteur : config perps `alerteR` (nombre de R, de 0,5 à 5). Absent ou autre valeur → coupée : rien ne change à l'installation.

export const ALERTE_R = { min: 0.5, max: 5 } as const;

/** Seuil en R, ou null (coupée). */
export function alerteROf(raw: unknown): number | null {
  const x = typeof raw === "number" ? raw : NaN;
  return Number.isFinite(x) && x >= ALERTE_R.min && x <= ALERTE_R.max ? Math.round(x * 100) / 100 : null;
}

/** Vrai une seule fois par position : seuil allumé, position pas encore alertée, gain courant (en R) au seuil ou au-delà. */
export function alerteRDue(at: number | null, alreadyAt: number | undefined, r: number): boolean {
  return at != null && !(alreadyAt! > 0) && Number.isFinite(r) && r >= at;
}

/** Texte de la notification : ni montant, ni taille. */
export function alerteRText(coin: string, side: "long" | "short", r: number): string {
  const rr = (Math.floor(r * 10) / 10).toFixed(1).replace(".", ",");
  return `Bot perps : ${coin} (${side}) à +${rr} R. Pour encaisser : bouton « Fermer ce trade » dans l'appli. Sinon, le bot garde la position avec son stop.`;
}
