// 13/12 : REJEU DES ENTRÉES du bot 2 (hors ligne, lecture seule, aucun ordre, aucune clé).
// Bougies : API publique Hyperliquid (info / candleSnapshot), via hlCandles du moteur. Logique : engine/rejeu.ts.
//
// Usage :
//   node --experimental-strip-types --no-warnings scripts/rejeu-entrees.ts [--plans plans.json] [--days 60]
//        [--variants base,confirm2,tendance4h] [--fee 0.0007] [--frais2] [--recul] [--sans-echec] [--no-lignes | --toutes-lignes] [--bougies dossier]
// Lignes : celles de la 1re variante seulement (la base), sauf --toutes-lignes.
// --plans  : tableau JSON de plans { asset|market, family, params, interval } (ex. config->'plans' du bot 2,
//            ou lignes de research). Sans fichier : plans par défaut (BTC, ETH, SOL × tendance, volume, squeeze, funding).
// --bougies: dossier de bougies déjà téléchargées (<COIN>-<iv>.json, et <COIN>-funding.json) : rejeu sans réseau.
// Sortie : une ligne par entrée rejouée, puis le résumé par famille et variante (n, PF, R moyen), puis l'écart à la base.
// Ajouter une variante : une entrée dans VARIANTS (engine/rejeu.ts), puis --variants base,<id>.
// 13/12 v2 : --reels reels.json (trades réels du bot 2 : t, asset, family, side, r, entree, risque, qui, reason, iv) → section
// « calage » : part retrouvée, R réel contre R rejeu, écart décomposé et cause principale (fenêtre --calage-jours, 30 par défaut).
// Plans avec « since » (date de validation) → résultats avant / après la validation (hors échantillon).
// Levier par marché lu dans la méta publique Hyperliquid (sorties en % du collatéral) ; à défaut REJEU.maxLev.
import { readFileSync, existsSync } from "node:fs";
import { hlAsset, hlCandles } from "../supabase/functions/pulse/engine/hyperliquid.ts";
import { fundingHistory } from "../supabase/functions/pulse/engine/funding.ts";
import { HL_RESEARCH_FEE } from "../supabase/functions/pulse/engine/perpsHl.ts";
import { isSetup, needsFunding, sanitizeSetup } from "../supabase/functions/pulse/engine/setups.ts";
import { INTERVAL_MS, RECUL, type Candle, type Interval } from "../supabase/functions/pulse/engine/strategy.ts";
import { calage, dpReport, pairedVerdict, parTranche, REJEU, replayPlan, summarizeReplay, variantOf, VARIANTS, type RealTrade, type ReplayPlan, type ReplayTrade } from "../supabase/functions/pulse/engine/rejeu.ts";

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (k: string) => process.argv.includes(k);
const days = Number(arg("--days") ?? REJEU.days), fee = Number(arg("--fee") ?? HL_RESEARCH_FEE) * (flag("--frais2") ? 2 : 1), dir = arg("--bougies"); // 22/12 (D-P) : --frais2 = frais ×2
const variants = (arg("--variants") ?? VARIANTS.map((v) => v.id).join(",")).split(",").map((id) => { const v = variantOf(id.trim()); if (!v) throw new Error(`variante inconnue : ${id}`); return v; });

export const DEFAULT_PLANS: ReplayPlan[] = ["BTC", "ETH", "SOL"].flatMap((asset) => [
  { asset, family: "tendance", params: { breakout: 48, trailAtr: 3, minTrend: 1.2 }, interval: "1h" },
  { asset, family: "volume", params: { volMult: 2.5, body: 0.8, trailAtr: 2, half: 1 }, interval: "1h" },
  { asset, family: "squeeze", params: { bbPeriod: 20, bbK: 2, lookback: 100, pct: 0.1, trailAtr: 2, half: 1 }, interval: "1h" },
  { asset, family: "funding", params: { level: 0.00004, stopAtr: 2, hold: 16, run: 1 }, interval: "1h" },
] as ReplayPlan[]);

/** 22/12 (S29) : nom de marché → actif Hyperliquid. « hl:X » (moteur) et « Perps X · 15 min » / « Perps X » (research.market du
 *  chercheur) donnent X ; « · 15 min » donne l'intervalle quand la ligne n'en a pas. Avant : « Perps ZEC · 15 min » était demandé tel
 *  quel à Hyperliquid (500), et les 40 plans du chercheur de MESURES 8 n'étaient jamais rejoués. */
export function marketOf(raw: unknown): { asset: string; iv: Interval | null } {
  const s = String(raw ?? "").trim(), fifteen = /\s*·\s*15\s*min$/i.test(s);
  return { asset: s.replace(/^hl:/, "").replace(/^Perps\s+/i, "").replace(/\s*·\s*15\s*min$/i, "").trim(), iv: fifteen ? "15m" : null };
}

/** Plans lus dans un JSON : PerpsPlan du moteur ou lignes de research (market, family, params, interval). Réglages passés au même filtre qu'en réel. */
export function plansFrom(raw: unknown): ReplayPlan[] {
  const rows = Array.isArray(raw) ? raw : [];
  const out: ReplayPlan[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    const { asset, iv } = marketOf(r.asset ?? r.market), family = String(r.family ?? "tendance");
    const interval: Interval = r.interval === "15m" || (r.interval == null && iv === "15m") ? "15m" : "1h";
    if (!asset || family === "grille") continue;
    const params = family === "tendance" ? (r.params as ReplayPlan["params"]) : isSetup(family) ? sanitizeSetup(family, r.params) : null;
    if (!params) continue;
    const since = r.since != null ? (typeof r.since === "number" ? r.since : Date.parse(String(r.since))) : NaN;
    if (!out.some((x) => x.asset === asset && x.family === family && x.interval === interval && JSON.stringify(x.params) === JSON.stringify(params)))
      out.push({ asset, family: family as ReplayPlan["family"], params, interval, ...(Number.isFinite(since) ? { since } : {}) });
  }
  return out;
}

/** 13/12 v2 : trades réels lus dans un JSON (diag) ; heure ISO ou ms, marché « hl:X » accepté, R manquant = null. */
export function reelsFrom(raw: unknown): RealTrade[] {
  const out: RealTrade[] = [];
  const num = (x: unknown) => (x == null || x === "" ? null : Number.isFinite(Number(x)) ? Number(x) : null);
  for (const r of (Array.isArray(raw) ? raw : []) as Record<string, unknown>[]) {
    const t = typeof r.t === "number" ? r.t : Date.parse(String(r.t)), side = r.side === "long" || r.side === "short" ? r.side : null;
    const { asset, iv } = marketOf(r.asset ?? r.market);
    if (!Number.isFinite(t) || !side || !asset) continue;
    const entry = num(r.entree ?? r.entry), risk = num(r.risque ?? r.risk);
    out.push({ t, asset, family: r.family ? String(r.family) : "tendance", side, r: num(r.r), ...(entry != null ? { entry } : {}), ...(risk != null ? { risk } : {}),
      qui: r.qui === "main" ? "main" : "bot", ...(r.reason != null ? { reason: String(r.reason) } : {}), iv: r.iv === "15m" || (r.iv == null && iv === "15m") ? "15m" : "1h" });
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
  const all: ReplayTrade[] = [], notes: string[] = [], replayed: ReplayPlan[] = [], dqDone = new Set<string>();
  const reels = arg("--reels") ? reelsFrom(JSON.parse(readFileSync(arg("--reels")!, "utf8"))) : null;
  const runs = reels && !variants.some((v) => v.id === "base") ? [variantOf("base")!, ...variants] : variants; // le calage se fait sur la base
  for (const plan of plans) {
    const bar = INTERVAL_MS[plan.interval], want = Math.ceil((end - from) / bar) + REJEU.window;
    let c: Candle[];
    try { c = await candlesOf(plan.asset, plan.interval, want, end); } catch (e) { notes.push(`${plan.asset} ${plan.interval} : bougies indisponibles (${(e as Error).message.slice(0, 60)})`); continue; }
    if (c.length < REJEU.window + 50) { notes.push(`${plan.asset} ${plan.interval} : ${c.length} bougies seulement, ignoré`); continue; }
    const start = Math.max(from, c[REJEU.window - 1]!.t + bar);
    if (start > from + 86_400_000) notes.push(`${plan.asset} ${plan.interval} : rejeu sur ${((end - start) / 86_400_000).toFixed(0)} j (Hyperliquid garde 5 000 bougies)`);
    const extra = needsFunding(plan.family, plan.params) ? { funding: await fundingOf(plan.asset, c[0]!.t - 86_400_000, end) } : undefined;
    if (extra && !extra.funding.length) notes.push(`${plan.asset} : historique du funding indisponible, la famille funding n'y donnera aucun signal`);
    const maxLev = (await hlAsset(plan.asset).catch(() => null))?.maxLeverage ?? REJEU.maxLev;
    replayed.push(plan); // 22/12 (S30) : seuls les plans réellement rejoués comptent pour le calage
    for (const v of runs) if (!(v.breakout && dqDone.has(`${plan.asset}|${plan.interval}`))) all.push(...replayPlan(plan, c, { feePct: fee, from: start, btc1h, extra, maxLev, ...(flag("--recul") ? { recul: { ...RECUL, on: true } } : {}), ...(flag("--sans-echec") ? { echec: false } : {}) }, v)); // 22/12 (T-M) : D-K comme en réel, --sans-echec pour l'ancien rejeu
    dqDone.add(`${plan.asset}|${plan.interval}`); // 23/12 (D-Q) : ne dépend pas de la famille du plan → rejouée une seule fois par marché et intervalle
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
  console.log("--- par tranche horaire (UTC, heure d'entrée ; « après » = hors échantillon) ---\ntranche | variante | n | PF | R moyen | somme R | % gagnants");
  for (const s of parTranche(all)) console.log(`${s.family} | ${s.variant} | ${s.n} | ${s.pf ?? "∞"} | ${fmtR(s.avgR)} | ${fmtR(s.sumR)} | ${s.winRate}`);
  const dated = all.filter((t) => t.oos != null);
  if (dated.length) {
    console.log("--- avant / après la validation du plan (après = hors échantillon) ---\nfamille | variante | n | PF | R moyen | somme R | % gagnants");
    for (const s of summarizeReplay(dated.map((t) => ({ ...t, family: `${t.oos ? "après" : "avant"} ${t.family}` })))) console.log(`${s.family} | ${s.variant} | ${s.n} | ${s.pf ?? "∞"} | ${fmtR(s.avgR)} | ${fmtR(s.sumR)} | ${s.winRate}`);
  }
  // 23/12 : critère de rejet COMMUN (gain apparié hors échantillon < +0,1 R par trade, au moins 50 trades ; frais ×2 = --frais2)
  console.log(`--- critère commun (frais ${flag("--frais2") ? "×2" : "×1, À RELANCER AVEC --frais2"}) ---\nvariante | verdict | n hors éch. | gain apparié R | raison`);
  for (const v of variants.filter((x) => x.id !== "base")) {
    const pv = pairedVerdict(all, v.id);
    console.log(`${v.id} | ${pv.verdict} | ${pv.n} | ${pv.gain == null ? "—" : fmtR(pv.gain)} | ${pv.why}`);
  }
  if (variants.some((v) => v.id === "dp")) { // 22/12 (test D-P) : famille volume seulement, mêmes bougies pour toutes les variantes
    const rep = dpReport(all.filter((t) => t.family === "volume"));
    console.log(`--- test D-P (famille volume ; hors échantillon : ${rep.oosDate ? "trades après la validation du plan" : "AUCUNE date de validation, tout est compté"}) ---`);
    console.log("variante | n | PF | R moyen | somme R | pire baisse R | n hors éch. | R moyen hors éch. | haussier | baissier");
    const f = (x: number | null) => (x == null ? "—" : fmtR(x));
    for (const r of rep.rows) console.log(`${r.variant} | ${r.n} | ${r.pf ?? "∞"} | ${fmtR(r.avgR)} | ${fmtR(r.sumR)} | ${r.maxDdR.toFixed(2)} | ${r.oosN} | ${f(r.oosAvgR)} | ${f(r.haussier)} | ${f(r.baissier)}`);
    console.log(`verdict D-P : ${rep.verdict} (${rep.why})`);
  }
  if (reels) {
    const k = calage(reels, all, { from: end - Number(arg("--calage-jours") ?? 30) * 86_400_000, to: end, plans: replayed });
    const withR = k.rows.filter((x) => x.rep && x.real.r != null).length;
    console.log(`--- calage sur les trades réels (base, R au prix de sortie, sans frais) ---`);
    console.log(`calage : ${k.n} trades réels, ${k.found} retrouvés (${k.n ? Math.round((k.found / k.n) * 100) : 0} %) à une bougie près ; ${k.doublons} doublon(s) du rejeu écarté(s)`);
    console.log(`calage utile (22/12, S30) : ${k.foundPlan} retrouvés sur ${k.nPlan} trades réels dont le plan est rejoué (${k.nPlan ? Math.round((k.foundPlan / k.nPlan) * 100) : 0} %) ; ${k.n - k.nPlan} trade(s) de plans retirés ou changés`);
    console.log(`retrouvés : R réel ${fmtR(k.realFound)} | R rejeu ${fmtR(k.repFound)} | écart moyen ${withR ? fmtR((k.repFound - k.realFound) / withR) : "—"} R par trade`);
    console.log(`écart total rejeu − réel : ${fmtR(k.gap)} R = ${k.parts.map((p) => `${p.id} ${fmtR(p.r)} (${p.n})`).join(" | ")}`);
    console.log(`cause principale : ${k.cause.label} (${fmtR(k.cause.r)} R)`);
    console.log("date | actif | famille | côté | qui | R réel | R rejeu | Δ entrée R | sortie réelle | sortie rejeu");
    for (const w of k.rows) console.log(`${new Date(w.real.t).toISOString().slice(0, 16).replace("T", " ")} | ${w.real.asset} | ${w.real.family} | ${w.real.side} | ${w.real.qui ?? "bot"} | ${w.real.r != null ? fmtR(w.real.r) : "?"} | ${w.rep ? fmtR(w.rep.rExit) : "absent"} | ${w.rep ? fmtR(w.entryGapR ?? 0) : "—"} | ${w.real.reason ?? "?"} | ${w.rep?.reason ?? "—"}`);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.log(`rejeu impossible : ${(e as Error).message.slice(0, 120)}`); process.exit(1); });
