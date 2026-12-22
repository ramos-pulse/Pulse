// P-A (20/12) : chercheur sur GitHub Actions — entrées-sorties. Lancé par .github/workflows/chercheur.yml :
//   node --experimental-strip-types --no-warnings scripts/chercheur.ts <dossier d'entrée> <dossier de sortie>
// Entrée : db.json (exporté de la base par le workflow) et candles/<COIN>.json (15m Reservoir regroupées par reservoir15m.py).
// Il lit candleSnapshot 15m (Hyperliquid, depuis l'IP de GitHub : limite à part, jamais celle du bot), contrôle chaque marché,
// joint les deux historiques, cherche, et écrit rows.jsonl (lignes research) + trials.json (essais par marché).
// Journal : comptes de bougies, contrôles et nombre d'essais seulement — aucun résultat chiffré (dépôt public).
// 20/12 (T-I) : + C-H (funding relatif figé, un essai par marché en 1 h, funding horaire Hyperliquid en cache FUNDING_DIR),
// D-1 (témoin des prometteuses sur les autres marchés du run) et T-J (tstats.json : t de chaque essai par marché).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { GHA, checkReservoir, fill15m, fundrelCandidate, ghaCoins, ghaDue, ghaKey, ghaRunCoins, ghaHistory, joinHistory, market1h, reservoirHole, revalidateGha, runMarket, to1h, wSeries, type GhaPatch, type GhaRevalRow, type GhaRow } from "../supabase/functions/pulse/engine/chercheurGha.ts";
import { fundBasket, FUNDREL, type FundPoint } from "../supabase/functions/pulse/engine/fundrel.ts";
import { emptyStats, marketKey, seeded, trialsFor, type Candidate, type Market, type ResearchStats } from "../supabase/functions/pulse/engine/research.ts";
import { HL_RESEARCH_FEE } from "../supabase/functions/pulse/engine/perpsHl.ts";
import { researchFee } from "../supabase/functions/pulse/engine/tca.ts";
import { PERPS_RULES, type Candle, type PerpsMarket } from "../supabase/functions/pulse/engine/strategy.ts";
import { HashedSeen, ghaKeep, ghaSeenCsv } from "../supabase/functions/pulse/engine/seenHash.ts"; // 22/12 (chercheur léger)

interface Db {
  markets: PerpsMarket[]; tca: { n: number; perSidePct: number } | null; stats: ResearchStats | null; gha: Record<string, number> | null;
  seen: Record<string, string[]>; /* 22/12 (chercheur léger) : hash left(md5(key), 16) des réglages déjà jugés, par produit */ parents: Record<string, { family: string; params: unknown }[]>; forced: { id: number; product: string; family: string; params: unknown; created_at?: string }[];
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
// 20/12 (T-J) : histogramme des t de chaque essai, par marché (app_kv « research_t_gha », additif ; sans effet sur la porte)
const tstats: Record<string, Record<string, number>> = {};
const addHist = (k: string, h: Record<string, number>) => { const o = (tstats[k] ??= {}); for (const [b, n] of Object.entries(h)) o[b] = (o[b] ?? 0) + n; };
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
// 20/12 (T-I, C-H) : funding relatif, réglage figé, un essai par marché en 1 h. Funding horaire lu chez Hyperliquid (gratuit,
// sans secret, IP de GitHub), gardé en cache (FUNDING_DIR) : seule la fin manquante est relue. Seulement s'il reste un marché
// où l'essai n'est pas encore fait, ou une ligne funding relatif à revalider.
const is1h = (r: GhaRevalRow) => r.key.includes("|1h|");
const seenOf = (product: string) => new HashedSeen(db.seen[product] ?? []); // 22/12 (chercheur léger)
const fundTodo = ready.filter(({ m }) => !seenOf(m.product).has(ghaKey(fundrelCandidate(market1h(m)))) || ghaDue((db.reval?.[m.product] ?? []).filter(is1h), Date.now()).length > 0);
const funding = new Map<string, FundPoint[]>();
if (fundTodo.length && ready.length >= FUNDREL.minMarkets) {
  const dir = process.env.FUNDING_DIR ?? join(outDir, "funding");
  mkdirSync(dir, { recursive: true });
  for (const { m, candles } of ready) {
    const f = join(dir, `${m.symbol}.json`);
    const pts: FundPoint[] = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) as FundPoint[] : [];
    let from = pts.length ? pts[pts.length - 1]!.t + 1 : candles[0]!.t - 4 * 86_400_000, calls = 0, ok = true;
    while (from < Date.now() - 3_600_000 && calls < 40) {
      calls++;
      const r = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "fundingHistory", coin: m.symbol, startTime: from }) }).catch(() => null);
      if (!r?.ok) { ok = false; break; }
      const xs = await r.json() as { time: number; fundingRate: string }[];
      for (const x of xs) if (x.time >= from && Number.isFinite(Number(x.fundingRate))) pts.push({ t: x.time, r: Number(x.fundingRate) });
      if (xs.length < 500) break;
      from = xs[xs.length - 1]!.time + 1;
      await new Promise((ok2) => setTimeout(ok2, 3_000)); // ~45 de poids par demande : < 1 200 par minute
    }
    writeFileSync(f, JSON.stringify(pts));
    funding.set(m.symbol, pts);
    log(`${m.symbol} : funding ${pts.length} points${ok ? "" : " (lecture interrompue)"}`);
  }
}
const hourly = new Map(ready.map(({ m, candles }) => [m.symbol, to1h(candles)]));
for (const { m } of ready) {
  if (!fundTodo.some((x) => x.m === m) || funding.size < FUNDREL.minMarkets) continue;
  const m1 = market1h(m), c1 = hourly.get(m.symbol)!;
  const own = funding.get(m.symbol) ?? [], others = [...funding].filter(([k]) => k !== m.symbol).map(([, v]) => v);
  const extra = { fundBasket: fundBasket(own, others, c1[0]!.t, c1[c1.length - 1]!.t + 3_600_000) };
  const pool = ready.filter((x) => x.m !== m).map((x) => wSeries(x.m.symbol, hourly.get(x.m.symbol)!));
  const seen = seenOf(m.product), k = marketKey(m1);
  const trialsBefore = trialsFor(stats, m1, 0, db.gha);
  let revalN = 0;
  for (const r of ghaDue((db.reval?.[m.product] ?? []).filter(is1h), Date.now())) { patches.push(revalidateGha(r, m1, c1, trialsBefore, Date.now(), history, extra, pool)); revalN++; }
  const out = runMarket({ m: m1, candles: c1, seen, trialsBefore, rnd: seeded(1), deadline: () => false, forced: [{ c: fundrelCandidate(m1), rationale: "C-H : funding relatif, réglage figé, un seul essai sur un an (T-I, 20/12)" }], max: 0, history, extra, pool });
  rows.push(...out.rows); trials[k] = (trials[k] ?? 0) + out.tested; addHist(k, out.tHist);
  log(`${m.symbol} : funding relatif ${out.tested} essai, ${revalN} ligne(s) revalidée(s)`);
}
for (const [i, { m, candles }] of ready.entries()) {
  const left = budget - (Date.now() - start);
  if (left <= 0) break;
  const until = Date.now() + left / (ready.length - i); // part égale du temps restant
  const k = marketKey(m), seen = seenOf(m.product);
  const parents: Candidate[] = (db.parents[m.product] ?? []).map((p) => ({ market: m.name, product: m.product, symbol: m.symbol, kind: "perps", interval: "15m", family: p.family as never, params: p.params as never }));
  const forced = db.forced.filter((p) => p.product === m.product).map((p) => ({ c: { market: m.name, product: m.product, symbol: m.symbol, kind: "perps" as const, interval: "15m" as const, family: p.family as never, params: p.params as never }, rationale: `plan #${p.id} relu une fois sur l'historique long (C-G)`, ...(p.created_at ? { frozenAt: p.created_at } : {}) })); // papier à partir du gel
  const trialsBefore = trialsFor(stats, m, seen.size, db.gha);
  // 20/12 (P-A étape 2) : d'abord la revalidation et le papier des lignes gha (au plus la moitié de la part du marché), puis la recherche
  const revalUntil = Date.now() + (until - Date.now()) / 2;
  let revalN = 0;
  const pool = ready.filter((x) => x.m !== m).map((x) => wSeries(x.m.symbol, x.candles)); // 20/12 (D-1) : témoin sur les autres marchés du run
  for (const r of ghaDue((db.reval?.[m.product] ?? []).filter((r) => !is1h(r)), Date.now())) { if (Date.now() > revalUntil) break; patches.push(revalidateGha(r, m, candles, trialsBefore, Date.now(), history, undefined, pool)); revalN++; }
  const out = runMarket({ m, candles, seen, trialsBefore, rnd: seeded(start % 100_000 + i * 7919), deadline: () => Date.now() > until, parents, forced, history, pool });
  rows.push(...out.rows); trials[k] = (trials[k] ?? 0) + out.tested; addHist(k, out.tHist);
  log(`${m.symbol} : ${out.tested} réglages jugés${forced.length ? `, dont ${forced.length} plan(s) imposé(s)` : ""}, ${revalN} ligne(s) revalidée(s)`);
}
// 22/12 (chercheur léger) : research ne reçoit plus les réglages tirés au hasard et rejetés (effacés 3 jours plus tard par Supabase) ;
// chaque réglage jugé laisse seulement son hash dans research_seen (jamais rejugé, essais comptés comme avant).
const kept = rows.filter(ghaKeep);
writeFileSync(join(outDir, "rows.jsonl"), kept.map((r) => JSON.stringify(r)).join("\n") + (kept.length ? "\n" : ""));
writeFileSync(join(outDir, "seen.csv"), ghaSeenCsv(rows));
writeFileSync(join(outDir, "trials.json"), JSON.stringify(trials));
writeFileSync(join(outDir, "tstats.json"), JSON.stringify(tstats));
writeFileSync(join(outDir, "updates.jsonl"), patches.map((x) => JSON.stringify(x)).join("\n") + (patches.length ? "\n" : ""));
log(`total : ${rows.length} réglages jugés, ${kept.length} lignes écrites, ${patches.length} revalidée(s), ${Math.round((Date.now() - start) / 60_000)} min`);
