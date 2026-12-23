// Chasseur (23/12) : union des univers D-S (dsUniverse du code S35, inchangé) sur chaque lundi de jours.csv, avant --jusqua.
import { readFileSync, writeFileSync } from "node:fs";
import { DAY, dsUniverse, type DsMarket } from "../supabase/functions/pulse/engine/rejeuDs.ts";
const tOf = (s: string): number => { const x = s.trim(); return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(x) ? `${x}T00:00:00Z` : x); };
const [dir, until, src, dst] = [process.argv[2]!, tOf(process.argv[3]!), process.argv[4] ?? "jours.csv", process.argv[5] ?? "univers.json"];
const [head, ...rows] = readFileSync(`${dir}/${src}`, "utf8").trim().split(/\r?\n/); const cols = head!.split(",");
const mk: Record<string, DsMarket> = {};
for (const line of rows) { const v = line.split(","), r = Object.fromEntries(cols.map((c, i) => [c, v[i]!])); const t = tOf(r.t!); if (!(t < until)) continue; (mk[r.coin!] ??= { days: [] }).days.push({ t, o: +r.o!, h: +r.h!, l: +r.l!, c: +r.c!, vusd: +r.vusd! || 0 }); }
for (const m of Object.values(mk)) m.days.sort((a, b) => a.t - b.t);
const first = Math.min(...Object.values(mk).map((m) => m.days[0]!.t));
let mon = first; while (new Date(mon).getUTCDay() !== 1) mon += DAY;
const U: Record<string, string[]> = {}, all = new Set<string>();
for (; mon < until; mon += 7 * DAY) { const u = dsUniverse(mk, mon); if (u.length) { U[String(mon)] = u; u.forEach((c) => all.add(c)); } }
writeFileSync(`${dir}/${dst}`, JSON.stringify(U));
console.log(`${src} → lundis avec univers : ${Object.keys(U).length} ; marchés dans l'union : ${all.size}`);
console.log(`COINS=${[...all].sort().join(",")}`);
