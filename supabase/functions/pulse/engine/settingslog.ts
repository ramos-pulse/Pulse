// 29/11 JOURNAL DES RÉGLAGES : chaque réglage changé depuis l'appli est noté (heure, bot, avant → après),
// pour que les bilans avant/après sachent ce qui a changé et quand (changer souvent de réglage brouille tout).

/** Noms lisibles des réglages ; un réglage absent de la liste garde son nom technique. */
export const SETTING_NAMES: Record<string, string> = {
  status: "état du bot", extraSoft: "extra souple", lossPause: "pause après perte", dailyStop: "arrêt du jour",
  half: "vente partielle", partialTp: "vente partielle", carousel: "carrousel", newTokens: "agent nouveaux tokens",
  swapAuto: "échange automatique", autopilot: "pilote automatique", researchAggressive: "agents agressifs",
  pilotAggressive: "pilote agressif", nerve: "nervosité", aggr: "agressivité", maxLev: "levier maximum",
  bias: "barre longs/shorts", maxPositions: "positions maximum", riskLevel: "niveau de risque",
  researchPerps: "part de recherche perps", vaultPct: "part du coffre", strategy: "stratégie", rsi: "réglages RSI",
};
/** Choix du pilote et marqueurs internes du coupe-circuit (changent tout seuls) : pas des réglages de Ramos. */
const IGNORED = new Set(["plans", "plan", "trend", "source", "breakerTrippedAt", "breakerBase"]);

const show = (v: unknown): string => {
  if (v === true) return "activé";
  if (v === false) return "coupé";
  if (v == null) return "—";
  if (v === "running") return "en marche";
  if (v === "paused") return "en pause";
  if (typeof v === "object") return JSON.stringify(v).slice(0, 60);
  return String(v);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface BotSettings { status?: string; config?: Record<string, unknown> | null }

/** Changements entre deux instantanés d'un bot, en phrases courtes (« extra souple : coupé → activé »). */
export function settingChanges(before: BotSettings, after: BotSettings): string[] {
  const out: string[] = [];
  if (before.status !== after.status && before.status && after.status) out.push(`${SETTING_NAMES.status} : ${show(before.status)} → ${show(after.status)}`);
  const a = before.config ?? {}, b = after.config ?? {};
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (IGNORED.has(k) || same(a[k], b[k])) continue;
    out.push(`${SETTING_NAMES[k] ?? k} : ${show(a[k])} → ${show(b[k])}`);
  }
  return out;
}
