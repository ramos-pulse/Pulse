// 13/12 : REJEU DES ENTRÉES du bot 2 (hors ligne, lecture seule, aucun ordre, aucune clé).
// Bougies : API publique Hyperliquid (info / candleSnapshot), via hlCandles du moteur. Logique : engine/rejeu.ts.
//
// Usage :
//   node --experimental-strip-types --no-warnings scripts/rejeu-entrees.ts [--plans plans.json] [--days 60]
//        [--variants base,confirm2,tendance4h] [--fee 0.0007] [--recul] [--no-lignes | --toutes-lignes] [--bougies dossier]
// Lignes : celles de la 1re variante seulement (la base), sauf --toutes-lignes.
// --plans  : tableau JSON de plans { asset|market, family, params, interval } (ex. config->'plans' du bot 2,
//            ou lignes de research). Sans fichier : plans par défaut (BTC, ETH, SOL × tendance, volume, squeeze, funding).
// --bougies: dossier de bougies déjà téléchargées (<COIN>-<iv>.json, et <COIN>-funding.json) : rejeu sans réseau.
// Sortie : une ligne par entrée rejouée, puis le résumé par famille et variante (n, PF, R moyen), puis l'écart à la base.
// Ajouter une variante : une entrée dans VARIANTS (engine/rejeu.ts), puis --variants base,<id>.
import { readFileSync, existsSync } from "node:fs";
import { hlCandles } from "../supabase/functions/pulse/engine/hyperliquid.ts";
import { fundingHistory } from "../supabase/functions/pulse/engine/funding.ts";
import { HL_RESEARCH_FEE } from "../supabase/functions/pulse/engine/perpsHl.ts";
import { isSetup, needsFunding, sanitizeSetup } from "../supabase/functions/pulse/engine/setups.ts";
import { INTERVAL_MS, RECUL, type Candle, type Interval } from "../supabase/functions/pulse/engine/strategy.ts";
import { REJEU, replayPlan, summarizeReplay, variantOf, VARIANTS, type ReplayPlan, type ReplayTrade } from "../supabase/functions/pulse/engine/rejeu.ts";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (k: string) => process.argv.includes(k);
const days = Number(arg("--days") ?? REJEU.days), fee = Number(arg("--fee") ?? HL_RESEARCH_FEE), dir = arg("--bougies");
const variants = (arg("--variants") ?? VARIANTS.map((v) => v.id).join(",")).split(",").map((id) => { const v = variantOf(id.trim()); if (!v) throw new Error(`variante inconnue : ${id}`); return v; });

export const DEFAULT_PLANS: ReplayPlan[] = ["BTC", "ETH", "SOL"].flatMap((asset) => [
  { asset, family: "tendance", params: { breakout: 48, trailAtr: 3, minTrend: 1.2 }, interval: "1h" },
  { asset, family: "volume", params: { volMult: 2.5, body: 0.8, trailAtr: 2, half: 1 }, interval: "1h" },
  { asset, family: "squeeze", params: { bbPeriod: 20, bbK: 2, lookback: 100, pct: 0.1, trailAtr: 2, half: 1 }, interval: "1h" },
  { asset, family: "funding", params: { level: 0.00004, stopAtr: 2, hold: 16, run: 1 }, interval: "1h" },
] as ReplayPlan[]);

/** Plans lus dans un JSON : PerpsPlan du moteur ou lignes de research (market, family, params, interval). Réglages passés au même filtre qu'en réel. */
export function plansFrom(raw: unknown): ReplayPlan[] {
  const rows = Array.isArray(raw) ? raw : [];
  const out: ReplayPlan[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    const asset = String(r.asset ?? r.market ?? "").replace(/^hl:/, ""), family = String(r.family ?? "tendance");
    const interval: Interval = r.interval === "15m" ? "15m" : "1h";
    if (!asset || family === "grille") continue;
    const params = family === "tendance" ? (r.params as ReplayPlan["params"]) : isSetup(family) ? sanitizeSetup(family, r.params) : null;
    if (!params) continue;
    if (!out.some((x) => x.asset === asset && x.family === family && x.interval === interval && JSON.stringify(x.params) === JSON.stringify(params)))
      out.push({ asset, family: family as ReplayPlan["family"], params, interval });
  }
  return out;
}

const cache = new Map<string, Promise<Candle[]>>();
function candlesOf(coin: string, iv: Interval, count: number, end: number): Promise<Candle[]> {
  const key = `${coin}-${iv}`;
  if (!cache.has(key)) cache.set(key, dir && existsSync(`${dir}/${key}.json`) ? Promise.resolve(JSON.parse(readFileSync(`${dir}/${key}.json`, "utf8"))) : hlCandles(coin, iv, Math.min(count, 5000), end));
  return cache.get(key)!;
}
const fundCache = new Map<string, Promise<{ t: number; r: number }[]>>();
const fundingOf = (coin: string, from: number, end: number) => {
  if (!fundCache.has(coin)) fundCache.set(coin, dir && existsSync(`${dir}/${coin}-funding.json`) ? Promise.resolve(JSON.parse(readFileSync(`${dir}/${coin}-funding.json`, "utf8"))) : fundingHistory(coin, from, end).catch(() => []));
  return fundCache.get(coin)!;
};

const fmtR = (x: number) => (x >= 0 ? "+" : "") + x.toFixed(2);
async function main() {
  const plans = arg("--plans") ? plansFrom(JSON.parse(readFileSync(arg("--plans")!, "utf8"))) : plansFrom(DEFAULT_PLANS);
  const end = Math.floor(Date.now() / 900_000) * 900_000, from = end - days * 86_400_000;
  const btc1h = await candlesOf("BTC", "1h", days * 24 + REJEU.window + 10, end).catch(() => []);
  const all: ReplayTrade[] = [], notes: string[] = [];
  for (const plan of plans) {
    const bar = INTERVAL_MS[plan.interval], want = Math.ceil((end - from) / bar) + REJEU.window;
    let c: Candle[];
    try { c = await candlesOf(plan.asset, plan.interval, want, end); } catch (e) { notes.push(`${plan.asset} ${plan.interval} : bougies indisponibles (${(e as Error).message.slice(0, 60)})`); continue; }
    if (c.length < REJEU.window + 50) { notes.push(`${plan.asset} ${plan.interval} : ${c.length} bougies seulement, ignoré`); continue; }
    const start = Math.max(from, c[REJEU.window - 1]!.t + bar);
    if (start > from + 86_400_000) notes.push(`${plan.asset} ${plan.interval} : rejeu sur ${((end - start) / 86_400_000).toFixed(0)} j (Hyperliquid garde 5 000 bougies)`);
    const extra = needsFunding(plan.family, plan.params) ? { funding: await fundingOf(plan.asset, c[0]!.t - 86_400_000, end) } : undefined;
    if (extra && !extra.funding.length) notes.push(`${plan.asset} : historique du funding indisponible, la famille funding n'y donnera aucun signal`);
    for (const v of variants) all.push(...replayPlan(plan, c, { feePct: fee, from: start, btc1h, extra, ...(flag("--recul") ? { recul: { ...RECUL, on: true } } : {}) }, v));
  }
  console.log(`rejeu des entrées : ${plans.length} plan(s), ${days} j, frais ${(fee * 100).toFixed(3)} % par côté, variantes ${variants.map((v) => v.id).join(", ")}`);
  for (const n of notes) console.log(`note : ${n}`);
  if (!flag("--no-lignes")) {
    console.log("date | actif | famille | côté | R | mfe R | sortie | variante");
    for (const t of all.filter((x) => flag("--toutes-lignes") || x.variant === variants[0]!.id).sort((a, b) => a.t - b.t)) console.log(`${new Date(t.t).toISOString().slice(0, 16).replace("T", " ")} | ${t.asset} | ${t.family} | ${t.side} | ${fmtR(t.r)} | ${t.mfeR.toFixed(2)} | ${t.reason} | ${t.variant}`);
  }
  const S = summarizeReplay(all);
  console.log("--- résumé par famille ---\nfamille | variante | n | PF | R moyen | somme R | % gagnants");
  for (const s of S) console.log(`${s.family} | ${s.variant} | ${s.n} | ${s.pf ?? "∞"} | ${fmtR(s.avgR)} | ${fmtR(s.sumR)} | ${s.winRate}`);
  const tot = summarizeReplay(all.map((t) => ({ ...t, family: "TOUTES" })));
  for (const s of tot) console.log(`${s.family} | ${s.variant} | ${s.n} | ${s.pf ?? "∞"} | ${fmtR(s.avgR)} | ${fmtR(s.sumR)} | ${s.winRate}`);
  console.log("--- écart à la base (mêmes bougies) ---");
  for (const s of [...S, ...tot].filter((x) => x.variant !== "base")) {
    const b = [...S, ...tot].find((x) => x.family === s.family && x.variant === "base");
    if (b) console.log(`${s.family} | ${s.variant} | n ${s.n - b.n >= 0 ? "+" : ""}${s.n - b.n} | somme R ${fmtR(s.sumR - b.sumR)} | PF ${b.pf ?? "∞"} → ${s.pf ?? "∞"}`);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.log(`rejeu impossible : ${(e as Error).message.slice(0, 120)}`); process.exit(1); });
