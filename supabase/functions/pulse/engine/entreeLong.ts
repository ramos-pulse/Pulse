// 10/12 tour 2 (P1 « E-L », go de Ramos) : entrée CONFIRMÉE pour les longs du bot 2, en réel.
// Un signal long n'ouvre plus la position tout de suite : il est mis en attente. Quand la bougie en cours au moment du signal
// est close, le bot entre au marché seulement si elle clôture AU-DESSUS du prix du signal. Sinon, ou si le passage arrive trop
// tard (bougie suivante déjà close), le signal est abandonné. Le stop reste au prix de stop du signal ; la taille est recalculée
// par hlSizing sur la nouvelle distance (perte au stop = le risque voulu). Les shorts ne changent pas.
// Rejeu (exit_retro, e_conf_k, 88 trades) : +7,75 R apparié, +0,209 R/trade sur les 30 % récents. Garde-fou : journal `elLog`,
// comparé après 20 longs signalés à l'entrée immédiate ET à « aucun long » ; si E-L fait moins bien, on la retire.
// Tout est lu sur des bougies déjà closes : aucune donnée future.
import { INTERVAL_MS, type Candle, type Interval } from "./strategy.ts";

export const EL = { on: true, logMax: 100, minDistFrac: 0.5 }; // 16/12 : distance d'entrée ≥ la moitié de celle du signal

/** Signal long en attente de sa bougie de confirmation. `candle` = ouverture de la dernière bougie close au moment du signal. */
export interface ElPending { t: number; candle: number; iv: Interval; px: number; stop: number; sig: Record<string, unknown> }
export type ElDecision = "attente" | "confirme" | "refuse" | "expire";
export interface ElLog { t: number; asset: string; iv: Interval; px: number; stop: number; d: ElDecision | "signal"; close?: number }

/** Ouverture de la bougie de confirmation : celle qui était en cours au moment du signal. */
export const elConfCandle = (p: Pick<ElPending, "candle" | "iv">): number => p.candle + INTERVAL_MS[p.iv];

/**
 * Verdict sur un signal en attente, au passage où `closedNow` est l'ouverture de la dernière bougie close.
 * - bougie de confirmation pas encore close → « attente » ;
 * - une bougie plus récente déjà close (passage en retard) → « expire » : le signal ne vaut qu'une bougie ;
 * - bougie introuvable ou prix invalides → « expire » (jamais d'entrée sur une donnée manquante) ;
 * - clôture > prix du signal → « confirme », sinon « refuse ».
 */
export function elVerdict(p: ElPending, c: Candle[], closedNow: number): { d: ElDecision; close?: number } {
  const conf = elConfCandle(p);
  if (closedNow < conf) return { d: "attente" };
  if (closedNow > conf) return { d: "expire" };
  const k = c.find((x) => x.t === conf);
  if (!k || !(k.c > 0) || !(p.px > 0) || !(p.stop > 0) || !(p.stop < p.px)) return { d: "expire" };
  return { d: k.c > p.px ? "confirme" : "refuse", close: k.c };
}

/**
 * Distance de stop pour l'entrée confirmée : stop au prix du signal. null si le prix actuel est déjà au stop ou dessous.
 * 16/12 : null aussi sous `minFrac` × la distance du signal (px − stop) : un prix retombé près du stop multiplierait la taille
 * (même risque sur une distance minuscule) avec un stop à quelques ticks.
 */
export function elDist(p: Pick<ElPending, "stop"> & Partial<Pick<ElPending, "px">>, price: number, minFrac = EL.minDistFrac, maxMult = Infinity): number | null {
  const d = price - p.stop, d0 = p.px != null ? p.px - p.stop : 0;
  if (d0 > 0 && d > maxMult * d0 + 1e-12) return null; // 22/12 (S24) : « pas de poursuite », plafond optionnel (config perps elMax)
  return price > 0 && d > 0 && d >= minFrac * d0 - 1e-12 ? d : null;
}

export function pushElLog(list: ElLog[] | undefined, rec: ElLog, max = EL.logMax): ElLog[] { return [...(list ?? []), rec].slice(-max); }
