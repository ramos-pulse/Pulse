// 23/12 (technicien, proposition) : compteur de l'OBJECTIF validé par Ramos (22/12, 23:15).
// « Pulse est prêt pour le défi quand il a prouvé sur 30 trades réels un PF ≥ 1,2 frais compris, sans perdre plus de 15 %
// entre deux sommets, et sans panne. » Pur, testable ; index.ts le sert en lecture seule (GET /api/objectif).
import { mergePartials, type TradeRow } from "./trades.ts";
import { planRefOf } from "./selection.ts";

export const OBJECTIF = {
  trades: 30,       // trades réels exigés
  minPF: 1.2,       // PF frais compris (pnl_usd du bot 2 = closedPnl − frais, lu dans les exécutions Hyperliquid)
  maxDDPct: 15,     // baisse maximale entre deux sommets, en % du capital
  depuis: Date.parse("2026-12-22T23:15:00Z"), // objectif validé par Ramos
};

export type ObjRow = TradeRow & { action?: string | null };
export interface Objectif { depuis: string; trades: number; pf: number | null; ddPct: number | null; pannes: number | null; pret: boolean; manque: string[] }

/**
 * Trades comptés : fermetures (et prises partielles, fusionnées avec leur fermeture) du bot 2, depuis `depuis`, d'un plan de
 * Pulse (« chercheur #id » ou « v1 #id »). Jamais les trades d'essai (« essai #id » : ne valident rien), ni les fermetures sans
 * plan (manuelles ou positions non suivies), ni le bot 1.
 * Baisse : courbe capital0 + résultats cumulés, plus grand recul depuis le sommet précédent (sommet de départ = capital0).
 * `pannes` : nombre d'erreurs de passage du bot 2 depuis le départ ; null = non mesuré → jamais « prêt ».
 */
export function objectifDefi(rows: readonly ObjRow[], capital0: number | null, opts: { pannes?: number | null; depuis?: number } = {}): Objectif {
  const depuis = opts.depuis ?? OBJECTIF.depuis, pannes = opts.pannes ?? null;
  const mine = rows.filter((t) => t.bot === "perps" && (t.action === "close" || t.action === "partial") && typeof t.pnl_usd === "number"
    && Number.isFinite(t.pnl_usd) && Date.parse(t.created_at) >= depuis && planRefOf(t.source) != null);
  const xs = mergePartials(mine).filter((t) => t.action === "close").map((t) => t.pnl_usd as number);
  const gw = xs.filter((x) => x > 0).reduce((a, x) => a + x, 0), gl = -xs.filter((x) => x <= 0).reduce((a, x) => a + x, 0);
  const pf = !xs.length ? null : gl > 0 ? Math.round((gw / gl) * 100) / 100 : gw > 0 ? 99 : 0;
  let ddPct: number | null = null;
  if (capital0 != null && Number.isFinite(capital0) && capital0 > 0) {
    let eq = capital0, peak = capital0, dd = 0;
    for (const x of xs) { eq += x; if (eq > peak) peak = eq; dd = Math.max(dd, (peak - eq) / peak); }
    ddPct = Math.round(dd * 1000) / 10;
  }
  const manque: string[] = [];
  if (xs.length < OBJECTIF.trades) manque.push(`${OBJECTIF.trades - xs.length} trades réels`);
  if (pf == null || pf < OBJECTIF.minPF) manque.push(`PF ${pf ?? "—"} < ${OBJECTIF.minPF}`);
  if (ddPct == null) manque.push("capital de départ inconnu (baisse non mesurée)");
  else if (ddPct > OBJECTIF.maxDDPct) manque.push(`baisse ${ddPct} % > ${OBJECTIF.maxDDPct} %`);
  if (pannes == null) manque.push("pannes non mesurées");
  else if (pannes > 0) manque.push(`${pannes} panne(s)`);
  return { depuis: new Date(depuis).toISOString(), trades: xs.length, pf, ddPct, pannes, pret: manque.length === 0, manque };
}
