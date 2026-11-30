// Étude ponctuelle (30/11) : résultat des stratégies du bot 2 selon le moment d'entrée (semaine, week-end, ouverture de Wall Street), par famille.
import { simulate } from "./src/supabase/functions/pulse/engine/research.ts";
import { sessionOpen } from "./src/supabase/functions/pulse/engine/setups.ts";
import fs from "node:fs";
type Row = { id: number; market: string; product: string; symbol: string | null; interval: string; kind: string; family: string; params: unknown };
const rows: Row[] = JSON.parse(fs.readFileSync(process.argv[2]!, "utf8")) ?? [];
const DAY = 86_400_000;
async function candles(coin: string, iv: string, n: number) {
  const ms = iv === "15m" ? 900_000 : 3_600_000, end = Date.now(), out: { t: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  for (let s = end - n * ms; s < end; s += 4900 * ms) {
    const r = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: iv, startTime: s, endTime: Math.min(end, s + 4900 * ms) } }) });
    const j = (await r.json()) as { t: number; o: string; h: string; l: string; c: string; v: string }[];
    for (const x of j) if (!out.length || x.t > out.at(-1)!.t) out.push({ t: x.t, o: +x.o, h: +x.h, l: +x.l, c: +x.c, v: +x.v });
    await new Promise((res) => setTimeout(res, 250));
  }
  return out.slice(0, -1); // la dernière bougie n'est pas clôturée
}
async function funding(coin: string, from: number) {
  const out: { t: number; r: number }[] = []; let s = from;
  for (let k = 0; k < 8 && s < Date.now(); k++) {
    const r = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "fundingHistory", coin, startTime: s }) });
    const j = (await r.json()) as { time: number; fundingRate: string }[]; if (!j.length) break;
    for (const x of j) out.push({ t: x.time, r: +x.fundingRate }); s = j.at(-1)!.time + 1; await new Promise((res) => setTimeout(res, 250));
  }
  return out;
}
const FAM: Record<string, Record<string, number[]>> = {}, cache = new Map<string, unknown>();
let used = 0;
for (const r of rows) {
  const B = (FAM[r.family] ??= { "semaine (hors ouverture US)": [], "ouverture US +0-60 min": [], "week-end": [] });
  const coin = (r.symbol ?? r.market.replace(/^Perps /, "").split(" ")[0])!, iv = r.interval === "15m" ? "15m" : "1h";
  let c; try { const key = `${coin}|${iv}`; c = (cache.get(key) as Awaited<ReturnType<typeof candles>>) ?? await candles(coin, iv, iv === "15m" ? 5760 : 2160); cache.set(key, c); } catch { continue; }
  if (c.length < 400) continue;
  const m = { name: r.market, product: r.product, symbol: coin, kind: "perps" as const, interval: iv as "1h" | "15m", feePct: 0.0007, hourlyCost: 0.00002, cap: 10 };
  const needF = r.family === "funding" || Number((r.params as { fund?: number })?.fund) > 0;
  let ctx = {};
  if (needF) { const fk = `f|${coin}`; const f = (cache.get(fk) as { t: number; r: number }[]) ?? await funding(coin, c[0]!.t - DAY).catch(() => []); cache.set(fk, f); if (f.length < 100) continue; ctx = { extra: { funding: f } }; }
  const res = simulate({ market: r.market, product: r.product, symbol: coin, kind: "perps", interval: iv as "1h" | "15m", family: r.family as never, params: r.params as never }, c as never, m as never, ctx);
  used++;
  for (const t of res.log) {
    if (t.reason === "prise_partielle") continue;
    const t0 = t.t0 ?? t.t, d0 = Math.floor(t0 / DAY) * DAY, open = sessionOpen("us", d0), wd = new Date(t0).getUTCDay();
    const k = wd === 0 || wd === 6 || open == null ? "week-end" : t0 >= open && t0 < open + 60 * 60_000 ? "ouverture US +0-60 min" : "semaine (hors ouverture US)";
    B[k]!.push(t.pnlPct);
  }
}
const st = (xs: number[]) => { const w = xs.filter((x) => x > 0), gw = w.reduce((a, x) => a + x, 0), gl = -xs.filter((x) => x <= 0).reduce((a, x) => a + x, 0);
  return `${xs.length} trades · ${xs.length ? Math.round((w.length / xs.length) * 100) : 0} % gagnants · moyenne ${(xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : 0).toFixed(3)} % · PF ${gl > 0 ? (gw / gl).toFixed(2) : "∞"}`; };
console.log(`stratégies rejouées : ${used} sur ${rows.length}`);
for (const [f, B] of Object.entries(FAM)) { console.log(`## ${f}`); for (const [k, xs] of Object.entries(B)) console.log(`  ${k.padEnd(28)} ${st(xs)}`); }
