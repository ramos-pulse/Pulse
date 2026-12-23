// 23/12 : RUN UNIQUE du rejeu D-S (hors ligne, lecture seule, aucun ordre, aucune clé). Protocole figé : engine/rejeuDs.ts (DS, DS_GATE).
// Usage : node --experimental-strip-types --no-warnings scripts/rejeu-ds.ts --jours jours.csv --funding funding.csv [--jusqua 2026-12-15] [--fee 0.0007]
//   jours.csv   : coin,t,o,h,l,c,vusd (bougies JOURNALIÈRES UTC, vusd = volume échangé en $ ; scripts/sondes/ds_prep.py depuis Reservoir)
//   funding.csv : coin,t,rate (funding HORAIRE réel, taux > 0 = le long paie ; ex. fundingHistory). Sans lui : verdict jamais PASSE.
//   --jusqua    : aucune semaine qui finit après cette date (défaut 15/12 : tranche réservée de Reservoir, jamais lue ici)
// Sortie : résumé, moitiés, mois, sorties, puis une ligne VERDICT (aucun montant, seulement des R).
import { readFileSync, existsSync } from "node:fs";
import { HL_RESEARCH_FEE } from "../supabase/functions/pulse/engine/perpsHl.ts";
import { DAY, DS, DS_GATE, dsVerdict, replayDs, type DsMarket } from "../supabase/functions/pulse/engine/rejeuDs.ts";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
export const tOf = (s: string): number => { const x = s.trim(); return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(x) ? `${x}T00:00:00Z` : x.replace(" ", "T").replace(/\+00(:00)?$/, "Z").replace(/(\d)$/, "$1Z")); };
function csv(path: string): Record<string, string>[] {
  const [head, ...rows] = readFileSync(path, "utf8").trim().split(/\r?\n/);
  const cols = head!.split(",").map((x) => x.trim());
  return rows.map((r) => { const v = r.split(","); return Object.fromEntries(cols.map((c, i) => [c, v[i] ?? ""])); });
}

if (process.argv[1]?.endsWith("rejeu-ds.ts")) {
  const jP = arg("--jours"), fP = arg("--funding");
  if (!jP) { console.error("usage : --jours jours.csv [--funding funding.csv]"); process.exit(2); }
  const until = tOf(arg("--jusqua") ?? "2026-12-15"), fee = Number(arg("--fee") ?? HL_RESEARCH_FEE), nW = Number(arg("--temoins") ?? DS.witnesses);
  const mk: Record<string, DsMarket> = {};
  for (const r of csv(jP)) { const t = tOf(r.t!); if (!(t < until) || !(t % DAY === 0)) continue; (mk[r.coin!] ??= { days: [] }).days.push({ t, o: +r.o!, h: +r.h!, l: +r.l!, c: +r.c!, vusd: +r.vusd! || 0 }); }
  if (fP && existsSync(fP)) for (const r of csv(fP)) { const m = mk[r.coin!], t = tOf(r.t!); if (m && t < until && Number.isFinite(+r.rate!)) (m.funding ??= []).push({ t, rate: +r.rate! }); }
  for (const m of Object.values(mk)) { m.days.sort((a, b) => a.t - b.t); m.days = m.days.filter((d, i, a) => i === 0 || d.t !== a[i - 1]!.t); m.funding?.sort((a, b) => a.t - b.t); }
  console.log(`protocole figé : ${JSON.stringify(DS)} ; seuils ${JSON.stringify(DS_GATE)} ; frais ${fee} ×2 ; semaines finies avant le ${new Date(until).toISOString().slice(0, 10)} ; marchés ${Object.keys(mk).length} ; funding ${fP ? "fourni" : "ABSENT"}`);
  const rp = replayDs(mk, fee, { until, witnesses: nW }), v = dsVerdict(rp);
  const f = (x: number | null | undefined, d = 2) => (x == null || !Number.isFinite(x) ? String(x) : x.toFixed(d));
  console.log(`semaines ${v.weeks} · jambes ${v.legs} · R moyen par jambe ${f(v.meanR, 3)} · témoin médian ${f(v.witnessMedian, 3)} (part du témoin ≥ D-S : ${f(v.beatShare, 3)}) · PF jambe ${f(v.pfLeg)} · PF panier ${f(v.pfBasket)} · funding couvert ${f((rp.fundingCover ?? 0) * 100, 1)} %`);
  console.log(`moitié 1 : ΣR ${f(v.half1)} · moitié 2 : ΣR ${f(v.half2)}`);
  const legs = rp.weeks.flatMap((w) => w.legs.map((l) => ({ ...l, t: w.t })));
  const byM = new Map<string, number[]>(); for (const l of legs) { const k = new Date(l.t).toISOString().slice(0, 7); byM.set(k, [...(byM.get(k) ?? []), l.r]); }
  for (const [k, rs] of [...byM].sort()) console.log(`  ${k} : ${rs.length} jambes, R moyen ${f(rs.reduce((a, x) => a + x, 0) / rs.length, 3)}`);
  for (const s of ["long", "short"] as const) { const xs = legs.filter((l) => l.side === s); console.log(`${s} : ${xs.length} jambes, R moyen ${f(xs.reduce((a, l) => a + l.r, 0) / (xs.length || 1), 3)}`); }
  console.log(`sorties : ${["semaine", "stop", "donnees"].map((w) => `${w} ${legs.filter((l) => l.why === w).length}`).join(", ")} ; univers moyen ${f(rp.weeks.reduce((a, w) => a + w.universe, 0) / (rp.weeks.length || 1), 1)}`);
  console.log(`VERDICT D-S : ${v.pass ? "PASSE" : "ÉCHOUE"} — ${Object.entries(v.ok).map(([k, b]) => `${k} ${b ? "oui" : "non"}`).join(", ")} (seuils : témoin + ${DS_GATE.minEdgeR} R, PF ≥ ${DS_GATE.minPf} par jambe ET par panier, deux moitiés positives, funding ≥ ${DS_GATE.minFundingCover * 100} % des heures)`);
}
