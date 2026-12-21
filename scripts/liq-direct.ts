// 21/12 (séance ponctuelle, décision A de Ramos, technicien, proposition) : COLLECTEUR DE LIQUIDATIONS EN DIRECT — entrées-sorties.
// Lancé par .github/workflows/liq-direct.yml (Node 22 : fetch et WebSocket intégrés). Logique testée : engine/liqDirect.ts.
//   node --experimental-strip-types --no-warnings scripts/liq-direct.ts oracle <fichier de hash> <fichier de sortie>
//     → comptes qui envoient SetGlobalAction (explorateur public, txDetails) ; le journal n'affiche que leur NOMBRE.
//   node --experimental-strip-types --no-warnings scripts/liq-direct.ts segment <dossier de sortie>
//     env : COINS (marchés de Pulse, séparés par des virgules), ORACLE_FILE, SEG_MS (durée d'écoute, défaut LIQ_DIRECT.segmentMs)
//     → events.csv (liquidations, sans adresse ni hash) et run.json (fenêtre, validité, compteurs).
// Données publiques seulement : aucune clé, aucun ordre, aucune adresse écrite ou affichée, aucun effet sur les bots.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { LIQ_DIRECT, checkFills, eventsCsv, liqEvents, oracleHashes, oracleMaxGap, segmentOk, type FillCheck, type HlTrade } from "../supabase/functions/pulse/engine/liqDirect.ts";

// adresses publiques d'Hyperliquid ; LIQ_API / LIQ_EXP / LIQ_WS servent seulement à l'essai local avec un faux serveur
const API = process.env.LIQ_API || "https://api.hyperliquid.xyz/info", EXP = process.env.LIQ_EXP || "https://rpc.hyperliquid.xyz/explorer", WS = process.env.LIQ_WS || "wss://api.hyperliquid.xyz/ws";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function post(url: string, body: unknown): Promise<unknown> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function oracle(hashFile: string, outFile: string) {
  const hashes = readFileSync(hashFile, "utf8").split(/\s+/).filter((h) => /^0x[0-9a-f]{64}$/i.test(h));
  const senders = new Set<string>(); let err = 0;
  for (const h of hashes) {
    try {
      const r = await post(EXP, { type: "txDetails", hash: h }) as { tx?: { action?: { type?: string }; user?: string } };
      if (r?.tx?.action?.type === "SetGlobalAction" && typeof r.tx.user === "string") senders.add(r.tx.user);
    } catch { err++; }
    await sleep(1_500);
  }
  writeFileSync(outFile, [...senders].join("\n") + (senders.size ? "\n" : ""));
  console.log(`comptes d'oracle trouvés : ${senders.size} (hash lus : ${hashes.length}, erreurs : ${err})`);
  if (!senders.size) process.exitCode = 1;
}

async function segment(outDir: string) {
  const coins = (process.env.COINS ?? "").split(",").map((c) => c.trim()).filter(Boolean);
  const senders = readFileSync(process.env.ORACLE_FILE ?? "", "utf8").split(/\s+/).filter(Boolean);
  const dur = Number(process.env.SEG_MS) > 0 ? Number(process.env.SEG_MS) : LIQ_DIRECT.segmentMs;
  if (!coins.length || !senders.length) throw new Error("marchés ou comptes d'oracle manquants");
  const trades = new Map<string, HlTrade>(), orc = new Map<string, number>();
  let downMs = 0, downSince: number | null = Date.now(), reconnects = -1, pollErr = 0, stop = false;
  const t0 = Date.now(), end = t0 + dur;

  const poll = async () => { for (const u of senders) { try { for (const [h, t] of oracleHashes(await post(EXP, { type: "userDetails", user: u }))) orc.set(h, t); } catch { pollErr++; } } };
  const poller = (async () => { while (!stop) { await poll(); for (let i = 0; i < 45 && !stop; i++) await sleep(1_000); } })(); // 300 txs ≈ 13 min : 45 s suffit largement

  let ws: WebSocket | null = null;
  const open = () => new Promise<void>((resolve) => {
    reconnects++;
    const w = new WebSocket(WS); ws = w;
    w.onopen = () => { for (const c of coins) w.send(JSON.stringify({ method: "subscribe", subscription: { type: "trades", coin: c } })); if (downSince != null) { downMs += Date.now() - downSince; downSince = null; } resolve(); };
    w.onmessage = (m) => {
      let d: { channel?: string; data?: HlTrade[] }; try { d = JSON.parse(String(m.data)); } catch { return; }
      if (d.channel === "trades" && Array.isArray(d.data)) for (const t of d.data) if (t && Number.isFinite(t.tid)) trades.set(`${t.coin}|${t.tid}`, t);
    };
    w.onclose = () => { if (downSince == null) downSince = Date.now(); resolve(); };
    w.onerror = () => { try { w.close(); } catch { /* déjà fermé */ } };
  });
  await open();
  let lastPing = Date.now();
  while (Date.now() < end) {
    await sleep(Math.min(1_000, Math.max(0, end - Date.now())));
    const w = ws as WebSocket | null;
    if (w && w.readyState === WebSocket.OPEN) { if (Date.now() - lastPing >= 20_000) { w.send(JSON.stringify({ method: "ping" })); lastPing = Date.now(); } } // Hyperliquid ferme après 60 s sans message
    else if (w && w.readyState === WebSocket.CONNECTING) continue;
    else if (Date.now() < end) { await open(); await sleep(1_000); } // reconnexion tout de suite (le temps coupé est compté)
  }
  const t1 = Date.now();
  if (downSince != null) { downMs += t1 - downSince; downSince = null; }
  try { (ws as WebSocket | null)?.close(); } catch { /* rien */ }
  stop = true; await poller;
  await sleep(4_000); await poll(); // dernières mises à jour d'oracle (une liquidation des dernières secondes)

  const inWin = [...trades.values()].filter((t) => t.time >= t0 && t.time < t1);
  const ev = liqEvents(inWin, orc, new Set(coins));
  // contrôle par les exécutions publiques (au plus 3 par segment) : champ liquidation et côté liquidé
  const checks: FillCheck[] = [];
  const byKey = new Map(inWin.map((t) => [`${t.coin}|${t.tid}`, t]));
  for (const e of ev.filter((_, i, a) => i % Math.max(1, Math.ceil(a.length / LIQ_DIRECT.checksPerSegment)) === 0).slice(0, LIQ_DIRECT.checksPerSegment)) {
    const t = byKey.get(`${e.coin}|${e.tid}`);
    for (const u of t?.users ?? []) {
      try {
        const c = checkFills(await post(API, { type: "userFillsByTime", user: u, startTime: e.time - 5_000, endTime: e.time + 5_000 }), t!);
        if (c) { checks.push(c); break; }
      } catch { /* contrôle perdu, pas une erreur du segment */ }
      await sleep(1_200);
    }
  }
  const stats = { t0, t1, downMs, oracleGapMs: oracleMaxGap(orc.values(), t0, t1), checks };
  const v = segmentOk(stats);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(`${outDir}/events.csv`, eventsCsv(ev));
  const run = { t0: new Date(t0).toISOString(), t1: new Date(t1).toISOString(), ok: v.ok, why: v.why, coins, trades: inWin.length, liq: ev.length,
    oracle: [...orc.values()].filter((x) => x >= t0 && x <= t1).length, oracle_gap_s: Math.round(stats.oracleGapMs / 100) / 10, down_s: Math.round(downMs / 100) / 10,
    reconnects: Math.max(0, reconnects), poll_err: pollErr, checks: checks.length, confirmed: checks.filter((c) => c.liq).length, side_ok: checks.filter((c) => c.sideOk).length };
  writeFileSync(`${outDir}/run.json`, JSON.stringify(run));
  console.log(`segment ${run.t0} → ${run.t1} : ${v.ok ? "valable" : `NON valable (${v.why})`} ; trades ${run.trades}, liquidations ${run.liq}, mises à jour d'oracle ${run.oracle}, contrôles ${run.confirmed}/${run.checks}, reconnexions ${run.reconnects}`);
}

const [mode, a, b] = process.argv.slice(2);
if (mode === "oracle") await oracle(a, b);
else if (mode === "segment") await segment(a);
else { console.error("usage : liq-direct.ts oracle <hash> <sortie> | segment <dossier>"); process.exit(2); }
