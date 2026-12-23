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

/** Séance du 21/12 07:48 : la règle ne touche jamais une position d'essai (« essai #id », essai A inchangé).
 *  S20 (21/12) : ni une position reprise par la réconciliation (« position trouvée sur Hyperliquid » : trade manuel, position
 *  retournée hors du bot). Sa date d'entrée est l'heure de la reprise et son risque le stop de sécurité : la règle n'a pas de sens. */
export const echecApplies = (source: string | null | undefined): boolean => !/^essai #\d+/.test(source ?? "") && !/^position trouvée/.test(source ?? "");

/**
 * GARDE-FOU exigé par le directeur. Chaque trade du bot 2 OUVERT après l'allumage (hors essai) est compté une fois, avec l'écart
 * apparié du rejeu exit_retro : R avec la règle (echec3) − R sans la règle (base), mêmes bougies, mêmes frais (aucun) des deux
 * côtés. On compare deux rejeux et non le réel au rejeu : le résultat réel paie frais et glissement, la base n'en paie pas, et
 * l'écart serait faussé contre la règle. Dès GARDE_ECHEC.minTrades trades comptés, si la somme des écarts est négative, la règle
 * est retirée (une seule fois ; index.ts coupe alors `echec` dans la config perps). État visible dans le diag (exit_retro.garde_echec).
 */
export const GARDE_ECHEC = { minTrades: 20, keep: 400 } as const;
export interface GardeEchec { depuis: number; ids: Record<string, number>; n: number; ecart: number; retireLe?: string }
export interface GardeRow { id: string; ouvert: number; source?: string | null; famille?: string | null; base: number; echec3: number }
export function gardeEchec(prev: Partial<GardeEchec> | null | undefined, rows: GardeRow[], depuis: number, now: number, drop: Iterable<string> = []): GardeEchec & { retirer: boolean } {
  const ids: Record<string, number> = { ...(prev?.ids && typeof prev.ids === "object" ? prev.ids : {}) };
  for (const id of drop) delete ids[id]; // 22/12 (S22) : écart tiré d'un rejeu trop tôt (base coupée) → retiré, recompté une fois le trade mûr
  for (const r of rows) {
    if (r.id in ids || !(r.ouvert >= depuis) || !echecApplies(r.source) || !echecFamily(r.famille) || !Number.isFinite(r.base) || !Number.isFinite(r.echec3)) continue;
    ids[r.id] = Math.round((r.echec3 - r.base) * 1000) / 1000;
  }
  const kept = Object.fromEntries(Object.entries(ids).slice(-GARDE_ECHEC.keep));
  const vals = Object.values(kept), n = vals.length, ecart = Math.round(vals.reduce((a, x) => a + x, 0) * 1000) / 1000;
  const retirer = !prev?.retireLe && n >= GARDE_ECHEC.minTrades && ecart < 0;
  const retireLe = prev?.retireLe ?? (retirer ? new Date(now).toISOString() : undefined);
  return { depuis, ids: kept, n, ecart, ...(retireLe ? { retireLe } : {}), retirer };
}

/** S21 (21/12) : familles où le rejeu exit_retro a mesuré la règle (D-K du directeur : funding, volume, squeeze, tendance).
 *  Les autres (range, ORB, VWAP, rebond, figures…) n'ont aucun trade dans ce rejeu : la règle n'y est pas appliquée.
 *  Pas de famille = « tendance » (comme sorties.famille dans exitRecord). */
export const ECHEC_FAMILIES: readonly string[] = ["tendance", "squeeze", "volume", "funding"];
export const echecFamily = (family: string | null | undefined): boolean => ECHEC_FAMILIES.includes(family ?? "tendance");
