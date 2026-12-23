// 23/12 : RUN UNIQUE du rejeu C-J (hors ligne, lecture seule, aucun ordre, aucune clé). Réglages figés : engine/sourceCj.ts (CJ).
// Usage : node --experimental-strip-types --no-warnings scripts/rejeu-cj.ts --liq liq.csv --bougies c1h.csv [--jusqua 2026-12-21] [--fee 0.0007]
//   liq.csv     : coin,t,long_usd,short_usd (export de hl_liq)
//   c1h.csv     : coin,t,o,h,l,c (export de hl_candles_1h)
//   --jusqua    : heures exclues à partir de cette date (défaut 21/12 : collecteur en direct et tranche Reservoir de fin décembre
//                 gardés pour la lecture finale unique, jamais vus ici)
// Sortie : résumé, découpage par mois et par régime, puis une ligne VERDICT (aucun montant, seulement des R).
import { readFileSync } from "node:fs";
import { HL_RESEARCH_FEE } from "../supabase/functions/pulse/engine/perpsHl.ts";
import { CJ } from "../supabase/functions/pulse/engine/sourceCj.ts";
import { CJ_GATE, cjVerdict, replayCj, type CjMarket } from "../supabase/functions/pulse/engine/rejeuCj.ts";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
/** « 2025-07-28 00:00:00+00 », « 2025-07-28T00:00:00Z »… → ms UTC (NaN si illisible). */
export const tOf = (s: string): number => { const x = s.trim(); return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(x) ? `${x}T00:00:00Z` : x.replace(" ", "T").replace(/\+00(:00)?$/, "Z").replace(/(\d)$/, "$1Z")); };
function csv(path: string): Record<string, string>[] {
  const [head, ...rows] = readFileSync(path, "utf8").trim().split(/\r?\n/);
  const cols = head!.split(",").map((x) => x.trim());
  return rows.map((r) => { const v = r.split(","); return Object.fromEntries(cols.map((c, i) => [c, v[i] ?? ""])); });
}

if (process.argv[1]?.endsWith("rejeu-cj.ts")) {
  const liqP = arg("--liq"), cP = arg("--bougies");
  if (!liqP || !cP) { console.error("usage : --liq liq.csv --bougies c1h.csv"); process.exit(2); }
  const until = tOf(arg("--jusqua") ?? "2026-12-21 00:00:00+00"), fee = Number(arg("--fee") ?? HL_RESEARCH_FEE);
  const mk: Record<string, CjMarket> = {};
  for (const r of csv(cP)) { const t = tOf(r.t!); if (!(t < until + CJ.maxBars * 3_600_000)) continue; (mk[r.coin!] ??= { candles: [], liq: [] }).candles.push({ t, o: +r.o!, h: +r.h!, l: +r.l!, c: +r.c! }); }
  for (const r of csv(liqP)) { const m = mk[r.coin!]; const t = tOf(r.t!); if (m && t < until) m.liq.push({ t, long_usd: +r.long_usd! || 0, short_usd: +r.short_usd! || 0 }); }
  for (const [k, m] of Object.entries(mk)) { m.candles.sort((a, b) => a.t - b.t); m.liq.sort((a, b) => a.t - b.t); if (!m.liq.length) delete mk[k]; }
  console.log(`réglages figés : ${JSON.stringify(CJ)} ; frais ${fee} ×2 ; jusqu'au ${new Date(until).toISOString().slice(0, 10)} ; marchés ${Object.keys(mk).length}${mk.BTC ? "" : " (BTC absent : régime inconnu)"}`);
  const ts = replayCj(mk, fee, until), v = cjVerdict(ts);
  const f = (x: number | null, d = 2) => (x == null || !Number.isFinite(x) ? String(x) : x.toFixed(d));
  console.log(`trades ${v.n} (appariés ${v.paired}) · PF ${f(v.pf)} · R moyen ${f(v.meanR, 3)} · gain sur le témoin ${f(v.edge, 3)} R/trade · ${f(v.perWeek, 1)} signaux/semaine`);
  console.log(`haussier : ${v.bull.n} trades, ΣR ${f(v.bull.sumR)} · baissier : ${v.bear.n} trades, ΣR ${f(v.bear.sumR)}`);
  const byM = new Map<string, number[]>(); for (const t of ts) { const k = new Date(t.at).toISOString().slice(0, 7); byM.set(k, [...(byM.get(k) ?? []), t.r]); }
  for (const [k, rs] of [...byM].sort()) console.log(`  ${k} : ${rs.length} trades, R moyen ${f(rs.reduce((a, x) => a + x, 0) / rs.length, 3)}`);
  const bySide = (s: string) => ts.filter((t) => t.side === s); console.log(`long ${bySide("long").length} · short ${bySide("short").length} · sorties : ${["objectif", "stop_loss", "temps"].map((w) => `${w} ${ts.filter((t) => t.why === w).length}`).join(", ")}`);
  console.log(`VERDICT C-J : ${v.pass ? "PASSE" : "ÉCHOUE"} — ${Object.entries(v.ok).map(([k, b]) => `${k} ${b ? "oui" : "non"}`).join(", ")} (seuils : ≥ ${CJ_GATE.minTrades} trades, PF ≥ ${CJ_GATE.minPf}, témoin ≥ +${CJ_GATE.minEdgeR} R, ≥ ${CJ_GATE.minPerWeek}/semaine)`);
}
