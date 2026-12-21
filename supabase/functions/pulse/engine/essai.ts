/**
 * 20/12 (décision A de Ramos, 17:01 puis 17:09) — ESSAI RÉEL À MISE MINIMALE de plans précis du chercheur (au départ les
 * squeeze 15m AAVE #26492 et #29693, rejetés par la porte sur un an). Exception étroite : seuls les plans listés, seulement
 * quand l'essai est allumé (app_kv « essai_reel »), taille = l'ordre minimum de Hyperliquid, une seule position d'essai à la
 * fois, stop toujours posé, levier au plus celui du bot. Arrêt automatique dès que la somme des résultats réalisés des trades
 * d'essai atteint −plafond (3 $) : plus aucune entrée d'essai, la position ouverte garde son stop. La ligne rouge et toutes les
 * protections du bot 2 restent prioritaires. Les trades portent la source « essai #id » : planIdOf (« chercheur #id ») ne les
 * lit pas, ils ne comptent jamais dans les stats de la porte et ne valident rien.
 */
import { HL_RULES, minOrderSize } from "./hyperliquid.ts";

export const ESSAI = { plafondUsd: 3, maxPlafondUsd: 10, maxPlans: 8 /* 21/12 (D-L) : 4 → 8, une position d'essai à la fois et −plafond communs inchangés */, feePct: 0.0006 /* frais + glissement réels par côté (~0,06 %) */ };

/** Réglage (app_kv « essai_reel ») : { on, plans: [26492, 29693], plafondUsd: 3, debut: "2026-12-20T17:00:00Z" }. */
export interface EssaiCfg { on: boolean; plans: number[]; plafondUsd: number; debut: string }
/** État dans la mémoire du bot (visible dans le diagnostic) : somme réalisée depuis `debut`, arrêt. */
export interface EssaiState { debut: string; pnlUsd: number; trades: number; stoppedAt?: string }

export function essaiOf(raw: unknown): EssaiCfg | null {
  const o = (raw && typeof raw === "object" ? raw : null) as Partial<EssaiCfg> | null;
  if (!o) return null;
  const plans = Array.isArray(o.plans) ? o.plans.map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, ESSAI.maxPlans) : [];
  const p = Number(o.plafondUsd);
  const debut = typeof o.debut === "string" && Number.isFinite(Date.parse(o.debut)) ? new Date(Date.parse(o.debut)).toISOString() : null;
  if (!plans.length || !debut) return null;
  return { on: o.on === true, plans, plafondUsd: Number.isFinite(p) && p > 0 ? Math.min(ESSAI.maxPlafondUsd, p) : ESSAI.plafondUsd, debut };
}

export const essaiSource = (id: number, market: string) => `essai #${id} · ${market}`;
export const isEssai = (source: string | null | undefined) => /^essai #\d+/.test(source ?? "");

/** État remis à zéro quand la date de début change (nouvel essai). */
export function essaiSync(st: EssaiState | undefined, cfg: EssaiCfg | null): EssaiState | undefined {
  if (!cfg) return st;
  return st && st.debut === cfg.debut ? st : { debut: cfg.debut, pnlUsd: 0, trades: 0 };
}

/** L'essai peut-il ouvrir une position ? (allumé, pas arrêté) */
export const essaiActive = (cfg: EssaiCfg | null, st: EssaiState | undefined): boolean => !!cfg?.on && !!st && !st.stoppedAt && st.pnlUsd > -cfg.plafondUsd;

/** Un trade d'essai fermé : ajouté à la somme ; arrêt dès −plafond. Renvoie vrai si l'essai vient de s'arrêter. */
export function essaiRecord(st: EssaiState, pnlUsd: number, cfg: EssaiCfg | null, now: number): boolean {
  st.pnlUsd = Math.round((st.pnlUsd + (Number.isFinite(pnlUsd) ? pnlUsd : 0)) * 1e6) / 1e6;
  st.trades += 1;
  if (!st.stoppedAt && st.pnlUsd <= -(cfg?.plafondUsd ?? ESSAI.plafondUsd)) { st.stoppedAt = new Date(now).toISOString(); return true; }
  return false;
}

/**
 * Taille d'un trade d'essai : l'ordre minimum de Hyperliquid (10 $ + marge d'arrondi, minOrderSize). Levier : le plus haut qui
 * garde la liquidation loin du stop (safeLev), au plus le levier du bot et celui du marché. null si la marge ne tient pas.
 */
export function essaiSizing(price: number, stopDist: number, szDecimals: number, equity: number, available: number, safeLev: number, botMaxLev: number, assetMaxLev: number) {
  if (!(price > 0) || !(stopDist > 0) || !(equity > 0)) return null;
  const coins = minOrderSize(price, szDecimals), notional = coins * price;
  const leverage = Math.max(1, Math.min(Math.floor(safeLev), Math.floor(botMaxLev), Math.floor(assetMaxLev)));
  if (!(coins > 0) || notional / leverage > available * 0.95) return null;
  const loss = stopDist / price + 2 * HL_RULES.takerFee + HL_RULES.expectedSlip;
  return { coins, notional, leverage, margin: notional / leverage, risk: (notional * loss) / equity };
}
