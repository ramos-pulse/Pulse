// 13/12 (go de Ramos 09:10, consigne 2 du défi) : LIGNE ROUGE du bot 2. Si le capital du compte descend au seuil réglé, le bot
// ferme tout et s'arrête. La règle doit tenir SANS plafond de levier : une vérification à chaque
// passage ne suffit pas (un saut de prix peut passer sous le seuil entre deux passages). Trois verrous :
//  (a) à chaque entrée : capital − 1,5 × risque ouvert jusqu'aux stops − 1,5 × risque de la nouvelle position ≥ seuil,
//      sinon la taille est réduite (plafond de risque) ou l'entrée refusée ;
//  (b) liquidation estimée au-delà du stop (avec 1,5 × la distance du stop), sinon l'entrée est refusée ;
//  (c) à chaque passage, même en pause : capital Hyperliquid ≤ seuil → tout fermer (reduceOnly), bot arrêté, alerte.
// Seuil réglable (config.redLineUsd, LIGNE_ROUGE.defaultUsd par défaut, 0 = coupée). Les dépôts et retraits faits après l'installation décalent
// le seuil d'autant (ni gain ni perte). Fonctions pures, testées dans tests/ligneRouge.test.ts et tests/perpsHl.test.ts.
import { HL_RULES } from "./hyperliquid.ts";

export const LIGNE_ROUGE = { defaultUsd: 30, slip: 1.5, alertMs: 30 * 60_000, ledgerWait: 2 };

/** Seuil réglé (config) → nombre valide : ≥ 0, sinon le défaut. */
export function redLineUsdOf(raw: unknown): number {
  const n = Number(raw);
  return raw != null && raw !== "" && Number.isFinite(n) && n >= 0 && n <= 1e6 ? n : LIGNE_ROUGE.defaultUsd;
}

/** Seuil effectif : seuil réglé + dépôts − retraits depuis l'installation ; 0 = ligne coupée. */
export function redLineFloor(usd: number, adj: number | undefined): number {
  if (!(usd > 0)) return 0;
  return Math.max(0, usd + (adj ?? 0));
}

/**
 * (a) Risque maximum d'une nouvelle position, en fraction du capital tradable (`equity`, coffre exclu, comme hlSizing) :
 * (capital − seuil − 1,5 × risque ouvert) ÷ 1,5. 0 = entrée refusée ; Infinity = ligne coupée.
 */
export function redLineRoom(o: { value: number; equity: number; openRiskUsd: number; floor: number }): number {
  if (!(o.floor > 0)) return Infinity;
  if (!(o.equity > 0) || !(o.value > 0)) return 0;
  const usd = (o.value - o.floor - LIGNE_ROUGE.slip * Math.max(0, o.openRiskUsd)) / LIGNE_ROUGE.slip;
  return usd > 0 ? usd / o.equity : 0;
}

/**
 * (c) Verdict du passage. Capital lu > 0 et ≤ seuil → « close ». Capital lu à 0 ou illisible : on ne ferme pas tout sur une
 * seule lecture suspecte → « watch », puis « close » si la lecture suivante est encore suspecte (`prevWatch` ≥ 1).
 * 14/12 : registre des dépôts / retraits illisible à ce passage (`ledgerOk` faux) → un retrait peut avoir fait baisser le
 * capital sans que le seuil soit encore décalé : « watch », et « close » seulement après `ledgerWait` passages de suite.
 */
export function redLineHit(value: number, floor: number, prevWatch: number, ledgerOk = true): "close" | "watch" | null {
  if (!(floor > 0)) return null;
  if (!(value > 0)) return prevWatch >= 1 ? "close" : "watch";
  if (value > floor) return null;
  return ledgerOk || prevWatch >= LIGNE_ROUGE.ledgerWait ? "close" : "watch";
}

/**
 * (b) Liquidation estimée au-delà du stop, en marge isolée : distance de liquidation ≈ 1/levier − marge de maintien
 * (moitié de la marge initiale au levier max, comme hlSafeLeverage) − frais de sortie. Elle doit dépasser 1,5 × la distance du stop.
 */
export function liqBeyondStop(stopDist: number, leverage: number, maxLeverage: number, takerFee = HL_RULES.takerFee): boolean {
  if (!(stopDist > 0) || !(leverage >= 1)) return false;
  const liq = 1 / leverage - 1 / (2 * Math.max(1, maxLeverage)) - takerFee;
  return liq > LIGNE_ROUGE.slip * stopDist;
}
