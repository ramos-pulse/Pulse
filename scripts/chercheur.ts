// P-A (20/12) : chercheur sur GitHub Actions — entrées-sorties. Lancé par .github/workflows/chercheur.yml :
//   node --experimental-strip-types --no-warnings scripts/chercheur.ts <dossier d'entrée> <dossier de sortie>
// Entrée : db.json (exporté de la base par le workflow) et candles/<COIN>.json (15m Reservoir regroupées par reservoir15m.py).
// Il lit candleSnapshot 15m (Hyperliquid, depuis l'IP de GitHub : limite à part, jamais celle du bot), contrôle chaque marché,
// joint les deux historiques, cherche, et écrit rows.jsonl (lignes research) + trials.json (essais par marché).
// Journal : comptes de bougies, contrôles et nombre d'essais seulement — aucun résultat chiffré (dépôt public).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { GHA, checkReservoir, fill15m, ghaCoins, ghaDue, ghaRunCoins, ghaHistory, joinHistory, reservoirHole, revalidateGha, runMarket, type GhaPatch, type GhaRevalRow, type GhaRow } from "../supabase/functions/pulse/engine/chercheurGha.ts";
import { emptyStats, marketKey, seeded, trialsFor, type Candidate, type Market, type ResearchStats } from "../supabase/functions/pulse/engine/research.ts";
import { HL_RESEARCH_FEE } from "../supabase/functions/pulse/engine/perpsHl.ts";
import { researchFee } from "../supabase/functions/pulse/engine/tca.ts";
import { PERPS_RULES, type Candle, type PerpsMarket } from "../supabase/functions/pulse/engine/strategy.ts";

interface Db {
  markets: PerpsMarket[]; tca: { n: number; perSidePct: number } | null; stats: ResearchStats | null; gha: Record<string, number> | null;
  seen: Record<string, string[]>; parents: Record<string, { family: string; params: unknown }[]>; forced: { id: number; product: string; family: string; params: unknown; created_at?: string }[];
  reval?: Record<string, GhaRevalRow[]>; // 20/12 (P-A étape 2) : lignes gha prometteuses ou « à surveiller », par produit
}
const [inDir, outDir] = process.argv.slice(2);
if (!inDir || !outDir) throw new Error("usage : chercheur.ts <entrée> <sortie>");
const db = JSON.parse(readFileSync(join(inDir, "db.json"), "utf8")) as Db;
const start = Date.now(), budget = Math.min(GHA.budgetMs, Number(process.env.BUDGET_MS ?? GHA.budgetMs));
const log = (s: string) => console.log(s);

/** Même marché que Supabase (index.ts, perpsResearchMarkets, branche Hyperliquid), en 15m. */
const marketOf = (a: PerpsMarket): Market => ({ name: `Perps ${a.asset} · 15 min`, product: a.candles, symbol: a.asset, kind: "perps", interval: "15m",
  feePct: researchFee(HL_RESEARCH_FEE, a.feePct, db.tca), hourlyCost: 0.00002, cap: PERPS_RULES.maxLeverage });

async function snapshot(coin: string): Promise<Candle[]> {
  // essai hors ligne (tests locaux) : candleSnapshot lu dans des fichiers
  if (process.env.SNAPSHOT_DIR) return JSON.parse(readFileSync(join(process.env.SNAPSHOT_DIR, `${coin}.json`), "utf8")) as Candle[];
  const end = Date.now(), startTime = end - 5000 * GHA.bar;
  for (let k = 0; k < 3; k++) {
    const r = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "15m", startTime, endTime: end } }) }).catch(() => null);
    if (r?.ok) {
      const xs = await r.json() as { t: number; o: string; h: string; l: string; c: string; v: string }[];
      return xs.map((x) => ({ t: x.t, o: +x.o, h: +x.h, l: +x.l, c: +x.c, v: +x.v })).filter((x) => x.t + GHA.bar <= end); // bougies closes
    }
    await new Promise((ok) => setTimeout(ok, 10_000));
  }
  throw new Error("candleSnapshot indisponible");
}

const stats = db.stats ?? emptyStats();
// 20/12 (tour 4) : sha du jeu Reservoir (écrit par reservoir15m.py) noté dans test.history, pour rejouer un essai sur les mêmes données
const history = ghaHistory(existsSync(join(inDir, "sha.txt")) ? readFileSync(join(inDir, "sha.txt"), "utf8") : null);
log(`historique : ${history}`);
const coins = ghaRunCoins(db.markets, db.forced); // 20/12 : + marchés des plans imposés (C-G) hors panier
const rows: GhaRow[] = [], trials: Record<string, number> = {}, patches: GhaPatch[] = [];
const ready: { m: Market; candles: Candle[] }[] = [];
for (const coin of coins) {
  const a: PerpsMarket = db.markets.find((x) => x.asset === coin) ?? { asset: coin, candles: `hl:${coin}` }; // plan imposé hors hl_markets : frais par défaut
  const f = join(inDir, "candles", `${coin}.json`);
  const raw = existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as number[][]).map(([t, o, h, l, c, v]) => ({ t: t!, o: o!, h: h!, l: l!, c: c!, v: v! })) : [];
  // 20/12 (tour 4) : creux contrôlé AVANT fill15m (un jour non téléchargé serait rempli à plat sans alerte)
  const hole = reservoirHole(raw);
  if (!hole.ok) { log(`${coin} : Reservoir ${raw.length} bougies, creux de ${hole.maxGapBars} tranches${hole.at != null ? ` après ${new Date(hole.at).toISOString().slice(0, 16)}` : ""}, exclu`); continue; }
  const res = fill15m(raw);
  let snap: Candle[] = [];
  try { snap = await snapshot(coin); } catch (e) { log(`${coin} : ${(e as Error).message}, exclu`); continue; }
  if (!process.env.SNAPSHOT_DIR) await new Promise((ok) => setTimeout(ok, 6_000)); // ~104 de poids par demande : 10 par minute au plus (limite 1 200)
  const chk = checkReservoir(res, snap);
  if (!chk.ok) { log(`${coin} : Reservoir ${res.length} bougies, contrôle refusé (${chk.why}), exclu`); continue; }
  const candles = joinHistory(res, snap);
  if (!candles) { log(`${coin} : trou entre Reservoir et candleSnapshot, exclu`); continue; }
  log(`${coin} : ${candles.length} bougies (${new Date(candles[0]!.t).toISOString().slice(0, 10)} → ${new Date(candles[candles.length - 1]!.t).toISOString().slice(0, 10)}), contrôle sur ${chk.common} bougies communes ok`);
  ready.push({ m: marketOf(a), candles });
}
for (const [i, { m, candles }] of ready.entries()) {
  const left = budget - (Date.now() - start);
  if (left <= 0) break;
  const until = Date.now() + left / (ready.length - i); // part égale du temps restant
  const k = marketKey(m), seen = new Set(db.seen[m.product] ?? []);
  const parents: Candidate[] = (db.parents[m.product] ?? []).map((p) => ({ market: m.name, product: m.product, symbol: m.symbol, kind: "perps", interval: "15m", family: p.family as never, params: p.params as never }));
  const forced = db.forced.filter((p) => p.product === m.product).map((p) => ({ c: { market: m.name, product: m.product, symbol: m.symbol, kind: "perps" as const, interval: "15m" as const, family: p.family as never, params: p.params as never }, rationale: `plan #${p.id} relu une fois sur l'historique long (C-G)`, ...(p.created_at ? { frozenAt: p.created_at } : {}) })); // papier à partir du gel
  const trialsBefore = trialsFor(stats, m, seen.size, db.gha);
  // 20/12 (P-A étape 2) : d'abord la revalidation et le papier des lignes gha (au plus la moitié de la part du marché), puis la recherche
  const revalUntil = Date.now() + (until - Date.now()) / 2;
  let revalN = 0;
  for (const r of ghaDue(db.reval?.[m.product] ?? [], Date.now())) { if (Date.now() > revalUntil) break; patches.push(revalidateGha(r, m, candles, trialsBefore, Date.now(), history)); revalN++; }
  const out = runMarket({ m, candles, seen, trialsBefore, rnd: seeded(start % 100_000 + i * 7919), deadline: () => Date.now() > until, parents, forced, history });
  rows.push(...out.rows); trials[k] = out.tested;
  log(`${m.symbol} : ${out.tested} réglages jugés${forced.length ? `, dont ${forced.length} plan(s) imposé(s)` : ""}, ${revalN} ligne(s) revalidée(s)`);
}
writeFileSync(join(outDir, "rows.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
writeFileSync(join(outDir, "trials.json"), JSON.stringify(trials));
writeFileSync(join(outDir, "updates.jsonl"), patches.map((x) => JSON.stringify(x)).join("\n") + (patches.length ? "\n" : ""));
log(`total : ${rows.length} lignes, ${patches.length} revalidée(s), ${Math.round((Date.now() - start) / 60_000)} min`);
