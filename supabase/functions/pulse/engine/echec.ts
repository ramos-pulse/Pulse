// 21/12 (D-K du directeur, technicien, proposition) : SORTIE « ÉCHEC 3 » EN RÉEL.
// Même règle que echec3 du labo des sorties (exitlab.ts, RETRO_RULES) : si le meilleur prix des `bars` bougies qui suivent la
// bougie d'entrée n'a pas atteint +minR R (plus haut en long, plus bas en short), la position est fermée. Décidé à la clôture de
// la dernière de ces bougies, fermé au passage suivant du bot (le labo sort à l'ouverture de la bougie suivante).
// Rejeu exit_retro apparié (97 vrais trades) : +0,044 R par trade, positif dans les 4 familles, en long et en short, frais ×2.
// Une seule décision par position : « garder » ne se rejuge plus ; « sortir » est retenté tant que la fermeture échoue.
// Donnée manquante (risque, date d'entrée, bougie absente ou illisible) → aucune décision : jamais de fermeture sur un trou.
// Interrupteur : config perps `echec` (false = coupée, sans réinstaller).
import type { Candle, Interval, Side } from "./strategy.ts"; // types seulement : strategy.ts importe echecOf (pas de cycle à l'exécution)

const INTERVAL_MS: Record<Interval, number> = { "1h": 3_600_000, "15m": 900_000 }; // = strategy.ts

export const ECHEC = { bars: 3, minR: 0.3 } as const;

/** Allumée sauf si la config dit explicitement false. */
export const echecOf = (raw: unknown): boolean => raw !== false;

const entryBar = (openedAt: number, iv: Interval) => Math.floor(openedAt / INTERVAL_MS[iv]) * INTERVAL_MS[iv];

/** Vrai dès que la `bars`-ième bougie après celle de l'entrée est close. */
export function echecDue(openedAt: number | undefined, now: number, iv: Interval, bars: number = ECHEC.bars): boolean {
  if (!Number.isFinite(openedAt)) return false;
  return now >= entryBar(openedAt!, iv) + (bars + 1) * INTERVAL_MS[iv];
}

/** Vrai quand la décision arrive plus de 2 bougies après son heure (position d'avant l'installation, passages manqués) ou que la date
 *  d'entrée manque : on garde la position, comme le labo qui ne juge qu'à la 3e bougie, et on ne relit pas les bougies à chaque passage. */
export function echecLate(openedAt: number | undefined, now: number, iv: Interval, bars: number = ECHEC.bars): boolean {
  if (!Number.isFinite(openedAt)) return true;
  return now >= entryBar(openedAt!, iv) + (bars + 3) * INTERVAL_MS[iv];
}

/** true = sortir, false = garder, null = pas de décision possible (donnée manquante). */
export function echecSignal(side: Side, entry: number, risk: number | undefined, candles: Candle[], openedAt: number | undefined, iv: Interval,
  bars: number = ECHEC.bars, minR: number = ECHEC.minR): boolean | null {
  if (!(risk! > 0) || !(entry > 0) || !Number.isFinite(openedAt)) return null;
  const step = INTERVAL_MS[iv], e0 = entryBar(openedAt!, iv);
  let best = -Infinity;
  for (let i = 1; i <= bars; i++) {
    const k = candles.find((x) => x.t === e0 + i * step);
    const px = k ? (side === "long" ? k.h : k.l) : NaN;
    if (!Number.isFinite(px) || !(px > 0)) return null;
    best = Math.max(best, ((px - entry) * (side === "long" ? 1 : -1)) / risk!);
  }
  return best < minR;
}
