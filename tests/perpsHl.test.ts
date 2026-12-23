// Bot perps HYPERLIQUID : tailles, arrondis, mise selon la confiance, et simulation complète contre un faux serveur
// Hyperliquid (ouverture, stop posé chez Hyperliquid, stop déplacé, stop déclenché, dépôt). Aucune requête réelle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addressOf, l1Digest, recoverAddress } from "../supabase/functions/pulse/engine/evm.ts";
import { floatToWire, roundPrice, roundSize, RECOVER } from "../supabase/functions/pulse/engine/hyperliquid.ts";
RECOVER.delaysMs = [0, 0]; RECOVER.sleep = async () => {}; // 11/12 (T-B) : relecture par cloid sans attente dans les simulations
import { livePlansFirst, strayOrders } from "../supabase/functions/pulse/engine/perpsHl.ts";
import { hlSafeLeverage, hlSizing, openRisk, paperOnlyPerps, pushPaper, PAPER_SIGNALS, softFallbackOk, resumeStopDist, runHlTick, stopAtr, HL_RESEARCH_FEE } from "../supabase/functions/pulse/engine/perpsHl.ts";
const MERCREDI = Date.UTC(2026, 11, 2, 12); // mercredi 2/12/2026, 12 h UTC
import { beStop, conviction, setPerpsMarkets, type Candle } from "../supabase/functions/pulse/engine/strategy.ts";
import { EL } from "../supabase/functions/pulse/engine/entreeLong.ts";
EL.on = false; // 10/12 (P1) : simulations d'origine écrites pour l'entrée immédiate ; E-L simulé dans son propre test (fin de fichier)

test("Hyperliquid : arrondis des prix et des tailles", () => {
  assert.equal(floatToWire(100), "100");
  assert.equal(floatToWire(0.0147), "0.0147");
  assert.equal(floatToWire(1670.1), "1670.1");
  assert.equal(roundPrice(61234.567, 5), 61235);     // BTC : 5 chiffres significatifs, 1 décimale max
  assert.equal(roundPrice(70.12345, 2), 70.123);     // SOL : 5 chiffres significatifs
  assert.equal(roundPrice(0.000123456, 0), 0.000123); // petit token : 6 décimales max
  assert.equal(roundSize(0.123456, 2), 0.12);         // toujours vers le bas
  assert.equal(roundSize(1.999999999, 2), 1.99);
});

test("Hyperliquid : levier sûr (liquidation 3 fois plus loin que le stop)", () => {
  const lev = hlSafeLeverage(0.02, 20); // stop à 2 %
  const liqDist = 1 / lev - 1 / 40;      // distance de liquidation ≈ 1/levier − marge de maintien
  assert.ok(liqDist >= 0.02 * 3 - 1e-9, `liquidation à ${liqDist}`);
  assert.ok(lev > 1 && lev < 20);
});

test("Hyperliquid : taille d'une position (minimum 10 $ de TAILLE, marge dans les USDC disponibles)", () => {
  const s = hlSizing(44, 44, 70, 68.6, 0.0225, 5, 0.03)!; // stop 2 %, risque 2,25 % (frais + glissement compris : 2,14 %)
  assert.ok(Math.abs(s.notional - 44 * 0.0225 / 0.0214) < 0.01);
  assert.ok(Math.abs(s.risk - 0.0225) < 1e-9);
  assert.ok(s.margin <= 44 * 0.95 && s.leverage <= 5);
  // petite position voulue (4 $) : montée à 10 $ si le risque reste sous le plafond
  const m = hlSizing(44, 44, 70, 69.3, 0.001, 5, 0.03)!;
  assert.ok(m.notional >= 10 && m.risk <= 0.03);
  // impossible : 10 $ de taille dépasserait le plafond de risque
  assert.equal(hlSizing(5, 5, 70, 63, 0.001, 5, 0.03), null);
  // marge plafonnée par les USDC disponibles
  const c = hlSizing(1000, 10, 70, 68.6, 0.03, 3, 0.03)!;
  assert.ok(c.margin <= 10 * 0.95 + 1e-9);
});

test("Hyperliquid : levier adapté au stop (même perte au stop, beaucoup moins de marge bloquée)", () => {
  // le trade ETH du 28/11 : compte de 39 $, stop à 0,44 %, risque 0,95 %, marché à x25 maximum
  const price = 1657.2, stop = 1664.47;
  const s = hlSizing(39, 39, price, stop, 0.0095, 25, 0.03)!;
  const old = hlSizing(39, 39, price, stop, 0.0095, 3, 0.03)!; // l'ancien plafond x3
  assert.ok(Math.abs(s.risk - old.risk) < 1e-9, "la perte au stop ne dépend pas du levier");
  assert.ok(s.leverage >= 20 && s.leverage <= 25, `levier x${s.leverage}`);
  assert.ok(s.margin < 4 && old.margin > 20, `marge ${s.margin} au lieu de ${old.margin}`);
  // la liquidation reste au moins 3 fois plus loin que le stop
  const dist = Math.abs(stop - price) / price, liq = 1 / s.leverage - 1 / (2 * 25);
  assert.ok(liq >= 3 * dist, `liquidation à ${(liq * 100).toFixed(2)} %, stop à ${(dist * 100).toFixed(2)} %`);
  // stop large (5 %) : levier bas, même sur un marché à x40
  assert.ok(hlSizing(39, 39, 100, 95, 0.01, 40, 0.03)!.leverage <= 6);
});

test("Hyperliquid : position reprise sans mémoire → stop de secours toujours avant la liquidation", () => {
  assert.equal(resumeStopDist({ entryPx: 100, liqPx: 70, leverage: 3 }), 0.04);           // x3 : ±4 % comme avant
  const d = resumeStopDist({ entryPx: 1657, liqPx: 1690, leverage: 25 });                  // x25 : liquidation à +2 %
  assert.ok(d < 0.0067 && d > 0.006, `stop à ${(d * 100).toFixed(2)} %`);
  assert.ok(resumeStopDist({ entryPx: 100, liqPx: null, leverage: 40 }) < 0.01);            // liquidation inconnue : déduite du levier
});

test("Hyperliquid : une position gagnante ne bloque plus les nouvelles entrées (risque mesuré depuis l'entrée)", () => {
  // la situation du 28/11 : XMR long à +3,65 %, stop resté sous l'entrée ; ETH short, stop suiveur
  const xmr = { key: "XMR", symbol: "XMR", side: "long", entry: 418.06, stop: 405.06, coinSize: 0.067, sizeUsd: 29.0, live: { price: 433.3 } };
  const eth = { key: "ETH", symbol: "ETH", side: "short", entry: 1657.2, stop: 1661.6, coinSize: 0.0512, sizeUsd: 84.9, live: { price: 1659 } };
  const r = openRisk([xmr, eth] as never, 40.1);
  assert.ok(r < 0.035 && r > 0.025, `risque ${(r * 100).toFixed(2)} %`); // ≈ 3,1 % (l'ancien calcul donnait 5,4 % : au-dessus du plafond de 4,5 %)
  // stop remonté au-dessus de l'entrée (gain verrouillé au-delà des frais) : plus aucun risque compté
  assert.equal(openRisk([{ ...xmr, stop: 425 }] as never, 40.1), 0);
});

test("Hyperliquid : stop minuscule → taille plafonnée à 10 × le capital", () => {
  const s = hlSizing(39, 39, 100, 99.95, 0.03, 40, 0.03)!; // stop à 0,05 %, risque 3 % : il faudrait 16 × le capital
  assert.ok(Math.abs(s.notional - 390) < 1e-6, `taille ${s.notional}`);
  assert.ok(s.risk < 0.03);
});

test("mise selon la confiance : de ×0,5 à ×1,5 selon le score de la stratégie", () => {
  assert.equal(conviction(undefined), 1);
  assert.equal(conviction(-49), 0.5);
  assert.equal(conviction(1), 0.9);
  assert.ok(conviction(2.6) > 1 && conviction(2.6) < 1.2);
  assert.equal(conviction(50), 1.5);
});

// ---------------------------------------------------------------------------------------------------
// Faux serveur Hyperliquid
// ---------------------------------------------------------------------------------------------------
const AGENT_KEY = "0x" + "11".repeat(32), ACCOUNT = "0x" + "ab".repeat(20);
const META = [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }, { name: "ETH", szDecimals: 4, maxLeverage: 25 }, { name: "SOL", szDecimals: 2, maxLeverage: 20 }];
interface FakePos { szi: number; entryPx: number; lev: number }
const hl = {
  cash: 50, mids: { BTC: 60000, ETH: 3000, SOL: 70 } as Record<string, number>, pos: {} as Record<string, FakePos>, orders: [] as { oid: number; coin: string; trig: number; isBuy: boolean; sz: number; tp?: boolean; cloid?: string }[], // 23/12 (T-N) : tp = objectif faiseur (Alo) au repos
  fills: [] as { coin: string; px: string; sz: string; side: string; time: number; closedPnl: string; fee: string; oid: number; dir: string }[],
  ledger: [] as { time: number; delta: { type: string; usdc: string } }[], oid: 100, signers: new Set<string>(), solTrend: 0, dir: 1, rejectStops: false, down: false, rejectMarket: "" as string, calm: false, lostReply: "" as string, multiCoins: false, partial: {} as Record<string, number>, // 20/12 : part exécutée d'un ordre « réduire seulement » (carnet trop mince)
};
/** Bougies 1 h de SOL : tendance haussière régulière, la dernière casse franchement le plus haut. */
function solCandles(start: number, end: number): Candle[] {
  const out: Candle[] = [], nowH = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  for (let t = Math.floor(start / 3_600_000) * 3_600_000; t < end; t += 3_600_000) {
    const k = (t - nowH) / 3_600_000; // -1 = dernière bougie clôturée
    const base = 70 * Math.exp(0.0015 * hl.dir * k) * (1 + hl.dir * hl.solTrend * (k >= -1 ? 1 : 0));
    const wig = hl.calm && k >= -40 ? 0 : Math.sin(k * 1.7) * 0.004, jump = k === -1 ? 0.02 * hl.dir : 0; // la dernière casse franchement le plus haut
    const o = base * (1 + wig), c = base * (1 + wig + 0.002 + jump);
    out.push({ t, o, h: Math.max(o, c) * 1.003, l: Math.min(o, c) * 0.997, c, v: 1000 });
  }
  return out;
}
function value() { return hl.cash + Object.entries(hl.pos).reduce((s, [c, p]) => s + Math.abs(p.szi) * p.entryPx / p.lev + p.szi * (hl.mids[c]! - p.entryPx), 0); }
function fill(coin: string, isBuy: boolean, sz: number, px: number) {
  const p = hl.pos[coin], dir = isBuy ? 1 : -1;
  let closed = 0;
  if (p && Math.sign(p.szi) !== dir) { // réduction
    const red = Math.min(Math.abs(p.szi), sz);
    closed = (px - p.entryPx) * red * Math.sign(p.szi);
    hl.cash += red * p.entryPx / p.lev + closed;
    p.szi += dir * red;
    if (Math.abs(p.szi) < 1e-9) delete hl.pos[coin];
  } else {
    const lev = (hl as unknown as { lev: Record<string, number> }).lev?.[coin] ?? 1;
    hl.cash -= sz * px / lev;
    hl.pos[coin] = p ? { ...p, szi: p.szi + dir * sz } : { szi: dir * sz, entryPx: px, lev };
  }
  const fee = sz * px * 0.00045; hl.cash -= fee;
  hl.fills.push({ coin, px: String(px), sz: String(sz), side: isBuy ? "B" : "A", time: Date.now(), closedPnl: String(closed), fee: String(fee), oid: ++hl.oid, dir: closed ? "Close" : "Open" });
}
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const u = String(url);
  if (!u.startsWith("https://api.hyperliquid.xyz")) throw new Error(`requête inattendue : ${u}`);
  const body = JSON.parse(String(init?.body ?? "{}"));
  const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
  if (hl.down) return new Response("indisponible", { status: 503 });
  if (u.endsWith("/info")) {
    switch (body.type) {
      case "meta": return ok({ universe: META });
      case "allMids": return ok(Object.fromEntries(Object.entries(hl.mids).map(([k, v]) => [k, String(v)])));
      case "clearinghouseState": return ok({ marginSummary: { accountValue: String(value()) }, withdrawable: String(hl.cash), assetPositions: Object.entries(hl.pos).map(([coin, p]) => ({ position: {
        coin, szi: String(p.szi), entryPx: String(p.entryPx), positionValue: String(Math.abs(p.szi) * hl.mids[coin]!), unrealizedPnl: String(p.szi * (hl.mids[coin]! - p.entryPx)), marginUsed: String(Math.abs(p.szi) * p.entryPx / p.lev), leverage: { value: p.lev }, liquidationPx: null } })) });
      case "spotClearinghouseState": return ok({ balances: [] });
      case "candleSnapshot": return ok(body.req.coin === "SOL" || (hl.multiCoins && hl.mids[body.req.coin] != null) ? solCandles(body.req.startTime, body.req.endTime).map((c) => { const k = body.req.coin === "SOL" ? 1 : (hl.mids[body.req.coin]! / hl.mids.SOL!); return { t: c.t, o: String(c.o * k), h: String(c.h * k), l: String(c.l * k), c: String(c.c * k), v: String(c.v) }; }) : []);
      case "userFillsByTime": return ok(hl.fills.filter((f) => f.time >= body.startTime));
      case "userNonFundingLedgerUpdates": if ((hl as { ledgerDown?: boolean }).ledgerDown) return new Response("trop de requêtes", { status: 429 }); return ok(hl.ledger.filter((l) => l.time >= body.startTime));
      case "orderStatus": { const od = hl.orders.find((o) => o.oid === body.oid || (o.cloid != null && o.cloid === body.oid)); const st = od ? "open" : (hl as { statusOf?: Record<number, string> }).statusOf?.[body.oid]; return ok(st ? { status: "order", order: { status: st, ...(od ? { order: { oid: od.oid, origSz: String(od.sz), sz: String(od.sz), limitPx: String(od.trig) } } : {}) } } : { status: "unknownOid" }); } // 16/12 ; 23/12 : relu aussi par cloid
      case "frontendOpenOrders": if ((hl as { ordersDown?: boolean }).ordersDown) return new Response("trop de requêtes", { status: 429 }); return ok(hl.orders.map((o) => ({ coin: o.coin, oid: o.oid, isTrigger: !o.tp, triggerPx: String(o.trig), reduceOnly: true, side: o.isBuy ? "B" : "A", sz: String(o.sz), orderType: o.tp ? "Limit" : "Stop Market", ...(o.cloid ? { cloid: o.cloid } : {}) })));
    }
    throw new Error(`info inconnue ${body.type}`);
  }
  // /exchange : la signature doit venir de l'agent
  hl.signers.add(recoverAddress(l1Digest(body.action, body.nonce, true), body.signature));
  const a = body.action;
  if (a.type === "updateLeverage") { ((hl as unknown as { lev: Record<string, number> }).lev ??= {})[META[a.asset]!.name] = a.leverage; return ok({ status: "ok", response: { type: "default" } }); }
  if (a.type === "cancel" && a.cancels.some((c: { o: number }) => (hl as { cancelFail?: number }).cancelFail === c.o)) { delete (hl as { cancelFail?: number }).cancelFail; return ok({ status: "ok", response: { type: "cancel", data: { statuses: [{ error: "Internal error" }] } } }); } // 23/12 (T-N) : annulation ratée une fois
  if (a.type === "cancel") { for (const c of a.cancels) hl.orders = hl.orders.filter((o) => o.oid !== c.o); return ok({ status: "ok", response: { type: "cancel", data: { statuses: ["success"] } } }); }
  if (a.type === "order") {
    const o = a.orders[0], coin = META[o.a]!.name, sz = Number(o.s);
    if (o.t.trigger && hl.rejectStops) return ok({ status: "ok", response: { type: "order", data: { statuses: [{ error: "Invalid trigger price" }] } } });
    if (o.t.trigger) { const oid = ++hl.oid; hl.orders.push({ oid, coin, trig: Number(o.t.trigger.triggerPx), isBuy: o.b, sz }); return ok({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid } }] } } }); }
    if (hl.rejectMarket === coin) return ok({ status: "ok", response: { type: "order", data: { statuses: [{ error: "Insufficient margin to place order" }] } } }); // 6/12 : ordre refusé
    const px = hl.mids[coin]!;
    if (o.r && (!hl.pos[coin] || Math.sign(hl.pos[coin]!.szi) === (o.b ? 1 : -1))) return ok({ status: "ok", response: { type: "order", data: { statuses: [{ error: "Reduce only order would increase position." }] } } }); // 20/12 : comme Hyperliquid
    if (o.r && o.t.limit?.tif === "Alo") { // 23/12 (T-N) : objectif faiseur au repos (prix pas encore atteint), cloid noté ; coupure possible après la pose
      if (o.b ? Number(o.p) >= px : Number(o.p) <= px) return ok({ status: "ok", response: { type: "order", data: { statuses: [{ error: "Post only order would have immediately matched" }] } } });
      const oid = ++hl.oid; hl.orders.push({ oid, coin, trig: Number(o.p), isBuy: o.b, sz, tp: true, cloid: o.c });
      if (hl.lostReply === "tp:" + coin) { hl.lostReply = ""; return new Response("coupure", { status: 503 }); }
      return ok({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid } }] } } });
    }
    if (hl.lostReply === "!" + coin && !o.r && o.t.limit?.tif === "Ioc") { hl.lostReply = ""; return new Response("coupure", { status: 503 }); } // 11/12 (T-B) : rien d'exécuté, réponse perdue
    if (o.b ? Number(o.p) < px : Number(o.p) > px) return ok({ status: "ok", response: { type: "order", data: { statuses: [{ error: "Order could not immediately match" }] } } });
    const fsz = o.r && hl.partial[coin] ? Math.floor(sz * hl.partial[coin]! * 100) / 100 : sz; // 20/12 : IOC exécuté en partie, le reste annulé
    fill(coin, o.b, fsz, px);
    if (hl.lostReply === coin && !o.r) { hl.lostReply = ""; return new Response("coupure", { status: 503 }); } // 11/12 (T-B) : ordre exécuté, réponse perdue
    return ok({ status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: String(fsz), avgPx: String(px), oid: hl.oid } }] } } });
  }
  throw new Error(`action inconnue ${a.type}`);
}) as typeof fetch;

function store(config: unknown) {
  const b = { kind: "perps", status: "running", goal_usd: 5000, end_at: null, started_at: new Date().toISOString(), start_value_usd: 50, wallet_address: null, position_mint: null, entry_price: null,
    position_pubkey: null, position_asset: null, position_side: null, price_history: null, config, last_value_usd: null, last_tick_at: null, last_message: null } as Record<string, unknown>;
  const trades: Record<string, unknown>[] = [], alerts: string[] = [];
  return { b, trades, alerts, s: { bot: () => b as never, update: (_k: string, p: Record<string, unknown>) => Object.assign(b, p), addTrade: (_k: string, r: Record<string, unknown>) => trades.push(r), alert: (t: string) => alerts.push(t) } };
}

test("simulation : ouverture, stop chez Hyperliquid, stop suiveur, stop déclenché, dépôt", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI }); // 6/12 : heure figée un mercredi, sinon la règle « pas de tendance le week-end » bloque l'entrée le samedi et le dimanche

  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT;
  process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  const plan = { asset: "SOL", params: { breakout: 8, minTrend: 0.3, trailAtr: 2.5 }, interval: "1h", source: "chercheur #5201 · Perps SOL", score: 5.59, confidence: "nouvelle" };
  const { b, s, trades, alerts } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [plan], maxPositions: 3, vaultPct: 25, partialTp: true });
  // prix réel = dernière clôture des bougies
  const lastClose = () => solCandles(Date.now() - 2 * 3_600_000, Math.floor(Date.now() / 3_600_000) * 3_600_000).at(-1)!.c;
  hl.mids.SOL = lastClose();

  const r1 = await runHlTick(s as never);
  if (r1 !== "open") console.log("tick 1 :", r1, b.last_message);
  assert.equal(r1, "open", String(b.last_message));
  assert.ok(hl.pos.SOL && hl.pos.SOL.szi > 0, "position longue ouverte chez Hyperliquid");
  assert.equal(hl.orders.length, 1, "un stop posé chez Hyperliquid");
  const firstStop = hl.orders[0]!.trig;
  assert.ok(firstStop < hl.mids.SOL!, "stop sous le prix pour un long");
  assert.ok(hl.pos.SOL.lev >= 1 && hl.pos.SOL.lev <= 20, "levier adapté au stop, dans la limite du marché (SOL x20)");
  { const p = hl.pos.SOL, liq = 1 / p.lev - 1 / 40, dist = Math.abs(p.entryPx - firstStop) / p.entryPx; assert.ok(liq >= 3 * dist - 1e-9, "liquidation 3 fois plus loin que le stop"); }
  assert.deepEqual([...hl.signers], [addressOf(AGENT_KEY)], "toutes les actions signées par l'agent");
  assert.equal(trades.filter((x) => x.action === "open").length, 1);
  assert.match(String((trades[0]!.detail as { pourquoi: string }).pourquoi), /confiance ×1\.\d+/);
  assert.equal(typeof (trades[0]!.detail as { stop_atr?: number }).stop_atr, "number", "6/12 : stop_atr dans le détail d'entrée");

  // le marché monte fortement : à la bougie suivante, le stop suiveur monte et le stop chez Hyperliquid est déplacé
  const mem = b.price_history as { positions: Record<string, { stopCandle?: number; stop?: number }> };
  mem.positions.SOL!.stopCandle = 0; // force la relecture de la bougie
  hl.solTrend = 0.08; hl.mids.SOL = lastClose();
  const r2 = await runHlTick(s as never);
  assert.equal(r2, "hold", String(b.last_message));
  assert.equal(hl.orders.length, 1, "toujours un seul stop (l'ancien est annulé)");
  assert.ok(hl.orders[0]!.trig > firstStop, `stop remonté (${firstStop} → ${hl.orders[0]!.trig})`);

  // le stop est déclenché chez Hyperliquid : la position disparaît, le bot l'enregistre au 2e tick avec le vrai résultat
  const o = hl.orders.pop()!;
  hl.mids.SOL = o.trig; fill("SOL", false, o.sz, o.trig);
  await runHlTick(s as never);
  assert.equal(trades.filter((x) => x.action === "close").length, 0, "1er tick sans la position : on attend");
  await runHlTick(s as never);
  const close = trades.find((x) => x.action === "close")!;
  assert.ok(close, "fermeture enregistrée");
  assert.equal(close.reason, "stop_hl");
  assert.equal(close.price, o.trig, "6/12 : prix de sortie = exécution réelle du stop, pas le dernier prix vu par le bot");
  assert.ok(Math.abs(Number(close.pnl_usd) - hl.fills.reduce((x, f) => x + Number(f.closedPnl) - Number(f.fee), 0)) < 1e-6, "résultat = gains réalisés − frais");

  // dépôt de 20 $ : point de départ ajusté, ce n'est pas un gain
  const start = Number(b.start_value_usd);
  hl.ledger.push({ time: Date.now() + 1, delta: { type: "deposit", usdc: "20" } }); hl.cash += 20;
  await runHlTick(s as never);
  assert.equal(Number(b.start_value_usd), start + 20);
  assert.equal(alerts.length, 0, alerts.join(" | "));
});

function reset() {
  Object.assign(hl, { cash: 50, pos: {}, orders: [], fills: [], ledger: [], solTrend: 0, dir: 1, rejectStops: false, down: false, rejectMarket: "", calm: false, lostReply: "", multiCoins: false, partial: {} });
  hl.signers.clear();
}
const PLAN = { asset: "SOL", params: { breakout: 8, minTrend: 0.3, trailAtr: 2.5 }, interval: "1h", source: "chercheur #1 · Perps SOL", score: 2, confidence: "nouvelle" };
const lastSol = () => solCandles(Date.now() - 2 * 3_600_000, Math.floor(Date.now() / 3_600_000) * 3_600_000).at(-1)!.c;

test("short sur marché baissier : vente à découvert, stop AU-DESSUS du prix", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI }); // 6/12 : heure figée un mercredi, sinon la règle « pas de tendance le week-end » bloque l'entrée le samedi et le dimanche

  reset(); hl.dir = -1; hl.mids.SOL = lastSol();
  const { b, s } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  const r = await runHlTick(s as never);
  assert.equal(r, "open", String(b.last_message));
  assert.ok(hl.pos.SOL!.szi < 0, "position courte");
  assert.ok(hl.orders[0]!.trig > hl.mids.SOL!, "stop au-dessus du prix pour un short");
  assert.equal(hl.orders[0]!.isBuy, true, "le stop d'un short rachète");
});

test("S27 (22/12) : glissement en R, à l'entrée et à la sortie (observation seulement)", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  const { glisseR, glisseEntree } = await import("../supabase/functions/pulse/engine/glissement.ts");
  assert.equal(glisseR(true, 1.0, 1.01, 0.05), 0.2, "achat 0,01 au-dessus, risque 0,05 → 0,2 R payé");
  assert.equal(glisseR(false, 1.0, 0.99, 0.05), 0.2, "vente 0,01 au-dessous → 0,2 R payé");
  assert.equal(glisseR(false, 1.0, 1.01, 0.05), -0.2, "vente au-dessus → gagné");
  assert.equal(glisseR(true, 1.0, 1.0, 0.05), 0);
  assert.equal(glisseR(true, 1.0, 1.01, 0), null, "risque nul → rien");
  assert.equal(glisseR(true, null, 1.01, 0.05), null, "référence absente → rien");
  assert.deepEqual(glisseEntree("short", 1.02, 1.0, 0.99, 1.04), { entree_R: 0.6, signal_R: 0.2 });

  reset(); hl.mids.SOL = lastSol();
  const { b, s, trades } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  assert.equal(await runHlTick(s as never), "open", String(b.last_message));
  const g = (trades.find((x) => x.action === "open")!.detail as { glissement?: { entree_R: number; signal_R: number } }).glissement;
  assert.ok(g, "glissement d'entrée inscrit");
  assert.equal(g!.entree_R, 0, "exécuté au prix vu à la décision (faux Hyperliquid)");
  // stop déclenché chez Hyperliquid 1 % plus bas que son prix (trou) : coût positif inscrit à la fermeture
  const mem = b.price_history as { positions: Record<string, { stop: number; initialRisk: number }> };
  const p0 = mem.positions.SOL!, o = hl.orders.pop()!, px = o.trig * 0.99;
  hl.mids.SOL = px; fill("SOL", false, o.sz, px);
  await runHlTick(s as never); await runHlTick(s as never);
  const close = trades.find((x) => x.action === "close")!;
  assert.equal(close.reason, "stop_hl");
  const gs = (close.detail as { glissement_sortie_R?: number }).glissement_sortie_R;
  assert.ok(gs != null && Math.abs(gs - (p0.stop - px) / p0.initialRisk) < 0.002, `glissement de sortie ${gs}`);
  assert.ok(gs! > 0, "vente sous le stop = coût");
});

test("stop refusé par Hyperliquid : la position est refermée aussitôt et une alerte part", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI }); // 6/12 : heure figée un mercredi, sinon la règle « pas de tendance le week-end » bloque l'entrée le samedi et le dimanche

  reset(); hl.rejectStops = true; hl.mids.SOL = lastSol();
  const { s, alerts, b } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  const r = await runHlTick(s as never);
  assert.equal(r, "hold");
  assert.equal(Object.keys(hl.pos).length, 0, "plus aucune position ouverte");
  assert.match(alerts.join(" "), /refermée aussitôt/);
  assert.match(String(b.last_message), /refermée par sécurité/);
});

test("Hyperliquid injoignable : le bot ne touche à rien et le dit", async () => {
  reset(); hl.down = true;
  const { s, b } = store({ autopilot: true, plans: [PLAN] });
  assert.equal(await runHlTick(s as never), "data_unavailable");
  assert.match(String(b.last_message), /stops posés chez Hyperliquid protègent/);
  hl.down = false;
});

test("secrets absents : message clair, aucune action", async () => {
  reset();
  const keep = process.env.HL_AGENT_PRIVATE_KEY;
  delete process.env.HL_AGENT_PRIVATE_KEY;
  const { s, b } = store({ autopilot: true, plans: [PLAN] });
  assert.equal(await runHlTick(s as never), "data_unavailable");
  assert.match(String(b.last_message), /HL_AGENT_PRIVATE_KEY/);
  process.env.HL_AGENT_PRIVATE_KEY = keep;
  assert.equal(hl.signers.size, 0);
});

test("premier passage sur Hyperliquid : point de départ remis à la valeur du compte", async () => {
  reset(); hl.mids.SOL = 1; // pas de signal
  const { s, b } = store({ autopilot: true, plans: [] });
  b.start_value_usd = 46.17; b.price_history = { v: 3, curve: [{ t: 1, v: 46.17 }], venue: "jupiter" };
  await runHlTick(s as never);
  assert.equal(Number(b.start_value_usd), 50);
  assert.match(String(b.last_message), /passé sur Hyperliquid/);
});

test("transfert Spot → Perps sur son propre compte : ni dépôt ni retrait (cas réel du 28/11)", async () => {
  reset(); hl.mids.SOL = 1;
  const { s, b, trades } = store({ autopilot: true, plans: [] });
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() - 1000 };
  b.start_value_usd = 50;
  const me = ACCOUNT;
  (hl.ledger as unknown[]).push({ time: Date.now(), delta: { type: "send", user: me, destination: me, sourceDex: "spot", destinationDex: "", token: "USDC", amount: "39.17", usdcValue: "39.17" } });
  await runHlTick(s as never);
  assert.equal(Number(b.start_value_usd), 50, "point de départ inchangé");
  assert.equal(trades.filter((t) => t.action === "deposit").length, 0);
});

test("pause après une perte : pas de pause quand le stop protégeait déjà l'entrée (sortie à l'équilibre, frais seulement)", async () => {
  const { lossPause, stopProtects } = await import("../supabase/functions/pulse/engine/strategy.ts");
  // l'ETH du 28/11 : short, stop remonté au prix d'entrée, −0,08 $ de frais
  assert.equal(lossPause(-0.08, stopProtects({ side: "short", entry: 1657.2, stop: 1657.2 })), false);
  assert.equal(lossPause(-0.5, stopProtects({ side: "short", entry: 1657.2, stop: 1664.47 })), true);  // vraie perte : pause
  assert.equal(lossPause(-0.3, stopProtects({ side: "long", entry: 418.06, stop: 405.06 })), true);
  assert.equal(lossPause(0.4, false), false);
});

test("30/11 : taille arrondie au pas du marché sans repasser sous 10 $ (XMR, pas de 0,01)", () => {
  const s = hlSizing(77, 77, 407, 403, 0.001, 10, 0.03, 2)!; // mise minuscule → 10 $ demandés
  assert.equal(s.coins, 0.03);                                  // 0,0251 arrondi vers le bas = 0,02 (8,14 $) : refusé avant
  assert.ok(s.coins * 407 >= 10, "au moins 10 $ après arrondi");
  assert.ok(Math.abs(s.notional - 0.03 * 407) < 1e-9);
  const big = hlSizing(77, 77, 407, 403, 0.01, 10, 0.03, 2)!;  // taille normale : arrondie vers le bas au pas
  assert.ok(Math.abs(big.coins * 100 - Math.round(big.coins * 100)) < 1e-9);
  assert.equal(hlSizing(12, 12, 407, 380, 0.001, 10, 0.03, 2), null); // monter au pas dépasserait le risque permis → pas de trade
  // relecture du 30/11 : une vente au marché part jusqu'à 1 % sous le prix moyen → au moins 10 × 1,015 $ au prix moyen
  for (const px of [333.4, 501.7, 249.95, 1012.3]) { const r = hlSizing(77, 77, px, px * 0.99, 0.001, 10, 0.03, 2); if (r) assert.ok(r.coins * px * 0.99 >= 10, `${px} : ${r.coins * px * 0.99}`); }
});

test("règle du week-end : un samedi, pas d'entrée en tendance (6/12)", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 5, 12) }); // samedi 5/12/2026, 12 h UTC
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  reset(); hl.dir = -1; hl.mids.SOL = lastSol();
  const { b, s } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  await runHlTick(s as never); // 1er passage : bascule sur Hyperliquid
  const r = await runHlTick(s as never);
  assert.notEqual(r, "open", "aucune entrée le week-end");
  assert.equal(Object.keys(hl.pos).length, 0, "aucune position ouverte");
  assert.match(JSON.stringify(b), /week-end/, String(b.last_message));
});

test("stop_atr (6/12, accord n° 5) : |entrée − stop| / ATR, arrondi à 0,01 ; ATR absent → rien", () => {
  assert.equal(stopAtr(100, 98, 1), 2);
  assert.equal(stopAtr(100, 101.234, 0.5), 2.47);
  assert.equal(stopAtr(100, 98, 0), null);
  assert.equal(stopAtr(100, 98, Number.NaN), null);
});

/** Ouvre un long SOL (mercredi figé) et renvoie le magasin et la mémoire du bot. */
async function openSol(t: { mock: { timers: { enable: (o: { apis: string[]; now: number }) => void } } }, cfg: Record<string, unknown> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  reset(); hl.mids.SOL = lastSol();
  const st = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3, ...cfg });
  let r = await runHlTick(st.s as never);
  if (r !== "open") r = await runHlTick(st.s as never);
  assert.equal(r, "open", String(st.b.last_message));
  return st;
}
type Mem = { positions: Record<string, Record<string, unknown> & { stop?: number; entry: number; stopCandle?: number }> };

test("fermeture refusée (6/12, accord n° 3) : la position reste suivie, le passage continue pour les autres", async (t) => {
  const { b, s, trades, alerts } = await openSol(t);
  hl.pos.ETH = { szi: 0.01, entryPx: 3000, lev: 5 }; hl.mids.ETH = 3000; // position reprise : ETH
  await runHlTick(s as never);
  const mem = b.price_history as Mem;
  assert.ok(mem.positions.ETH, "ETH reprise");
  mem.positions = { ETH: mem.positions.ETH!, SOL: mem.positions.SOL! }; // ETH passe en premier
  const done: string[] = [];
  Object.assign(s, { closeRequests: new Set(["ETH"]), closeDone: (k: string) => done.push(k) });
  hl.rejectMarket = "ETH";
  const solStop = hl.orders.find((o) => o.coin === "SOL")!.trig;
  mem.positions.SOL!.stopCandle = 0; hl.solTrend = 0.08; hl.mids.SOL = lastSol();
  const r = await runHlTick(s as never);
  assert.notEqual(r, "error", String(b.last_message));
  const m2 = b.price_history as Mem;
  assert.ok(hl.pos.ETH && m2.positions.ETH, "ETH toujours ouverte et suivie");
  assert.equal(trades.filter((x) => x.action === "close").length, 0, "aucune fermeture inscrite");
  assert.equal(done.length, 0, "la demande manuelle est gardée");
  assert.ok(hl.orders.some((o) => o.coin === "ETH"), "le stop d'ETH reste en place");
  assert.match(alerts.join(" "), /ETH/);
  assert.ok(hl.orders.find((o) => o.coin === "SOL")!.trig > solStop, "le stop de SOL a quand même bougé");
});

test("moitié abandonnée après 3 refus (6/12, accord n° 4) : stop remonté au prix d'entrée + frais", async (t) => {
  const { b, s } = await openSol(t, { partialTp: true, half: true });
  const mem = b.price_history as Mem, p = mem.positions.SOL!;
  p.posParams = { ...(p.posParams as object), half: 1, hr: 0.1, hf: 1 };
  const stopBefore = p.stop!;
  assert.ok(stopBefore < p.entry, "stop de départ sous l'entrée");
  hl.rejectMarket = "SOL"; hl.mids.SOL = p.entry * 1.01;
  for (let i = 0; i < 3; i++) await runHlTick(s as never);
  const q = (b.price_history as Mem).positions.SOL!;
  assert.equal(q.halfTries, 3); assert.equal(q.halfDone, true);
  assert.equal(q.stop, beStop("long", stopBefore, q.entry, HL_RESEARCH_FEE), "stop = entrée + frais");
  assert.ok(q.stop! > q.entry, "le stop protège l'entrée");
});

// 8/12 (P7, décision de Ramos) : « recul depuis le meilleur » en réel. Pic ≥ 1 R puis R ≤ 0,6 × pic → fermeture reduceOnly « recul ».
async function reculCase(t: Parameters<typeof openSol>[0], peakR: number, nowR: number, cfg: Record<string, unknown> = { recul: { on: true, actif: true, minPeakR: 1, share: 0.4 } }) { // 10/12 (T1) : coupé par défaut, rallumé ici
  (t.mock.timers as unknown as { reset: () => void }).reset(); // plusieurs cas dans un même test
  const st = await openSol(t, cfg);
  const mem = st.b.price_history as Mem, p = mem.positions.SOL! as Mem["positions"][string] & { initialRisk: number; peak?: number };
  assert.ok(p.initialRisk > 0, "risque de départ connu");
  p.peak = p.entry + peakR * p.initialRisk;
  hl.mids.SOL = p.entry + nowR * p.initialRisk;
  const closesBefore = hl.fills.filter((f) => f.dir === "Close").length;
  return { ...st, p, closesBefore, closes: () => hl.fills.filter((f) => f.dir === "Close").length - closesBefore };
}
test("P7 : pic 2 R puis prix 1,1 R → une seule fermeture reduceOnly, raison « recul », pic et R de sortie notés", async (t) => {
  const { b, s, trades, closes } = await reculCase(t, 2, 1.1);
  const r = await runHlTick(s as never);
  assert.equal(r, "close", String(b.last_message));
  assert.equal(closes(), 1, "un seul ordre de fermeture");
  assert.equal(hl.pos.SOL, undefined, "position fermée chez Hyperliquid");
  const c = trades.filter((x) => x.action === "close");
  assert.equal(c.length, 1); assert.equal(c[0]!.reason, "recul");
  const rec = ((c[0]!.detail as { sorties: { recul: { pic_R: number; r_sortie: number } } }).sorties).recul;
  assert.ok(Math.abs(rec.pic_R - 2) < 1e-6 && Math.abs(rec.r_sortie - 1.1) < 1e-6, JSON.stringify(rec));
  await runHlTick(s as never);
  assert.equal(closes(), 1, "aucun doublon au passage suivant");
});
test("P7 : pic 0,8 R → aucune fermeture ; pic 2 R et prix 1,3 R → aucune", async (t) => {
  for (const [pk, now] of [[0.8, 0.3], [2, 1.3]] as const) {
    const { b, s, trades, closes } = await reculCase(t, pk, now);
    await runHlTick(s as never);
    assert.equal(closes(), 0, `pic ${pk}, prix ${now}`); assert.ok((b.price_history as Mem).positions.SOL);
    assert.equal(trades.filter((x) => x.action === "close").length, 0);
  }
});
test("P7 : interrupteur coupé dans la config → aucune fermeture", async (t) => {
  const { b, s, closes } = await reculCase(t, 2, 1.1, { recul: { on: false } });
  await runHlTick(s as never);
  assert.equal(closes(), 0); assert.ok((b.price_history as Mem).positions.SOL);
});
test("P7 : fermeture refusée puis acceptée → une seule fermeture ; avec une demande manuelle → une seule aussi", async (t) => {
  const { b, s, trades, closes } = await reculCase(t, 2, 1.1);
  hl.rejectMarket = "SOL";
  await runHlTick(s as never);
  assert.equal(closes(), 0); assert.ok((b.price_history as Mem).positions.SOL, "position suivie"); assert.ok(hl.orders.some((o) => o.coin === "SOL"), "stop en place");
  hl.rejectMarket = "";
  await runHlTick(s as never); await runHlTick(s as never);
  assert.equal(closes(), 1); assert.equal(trades.filter((x) => x.action === "close").length, 1);
  const m = await reculCase(t, 2, 1.1), done: string[] = [];
  Object.assign(m.s, { closeRequests: new Set(["SOL"]), closeDone: (k: string) => done.push(k) });
  await runHlTick(m.s as never); await runHlTick(m.s as never);
  assert.equal(m.closes(), 1); const c = m.trades.filter((x) => x.action === "close");
  assert.equal(c.length, 1); assert.equal(c[0]!.reason, "fermeture_manuelle", "la demande manuelle passe d'abord");
});

// 10/12 (C2, décision de Ramos) : squeeze sur papier pour le bot 2. Le signal est noté, aucun ordre réel.
const SQ_PLAN = { asset: "SOL", family: "squeeze", params: { bbPeriod: 20, bbK: 2, lookback: 100, pct: 0.2, trailAtr: 2.5 }, interval: "1h", source: "chercheur #2 · Perps SOL", score: 2, confidence: "nouvelle" };
test("C2 (10/12) : un signal squeeze ne passe aucun ordre réel et laisse une trace papier", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  reset(); hl.calm = true; hl.mids.SOL = lastSol(); // 40 bougies calmes puis cassure : vraie compression
  const { b, s, trades } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [SQ_PLAN], maxPositions: 3 });
  await runHlTick(s as never); // 1er passage : bascule sur Hyperliquid
  const r = await runHlTick(s as never);
  assert.notEqual(r, "open", String(b.last_message));
  assert.equal(Object.keys(hl.pos).length, 0, "aucune position chez Hyperliquid");
  assert.equal(hl.orders.length, 0, "aucun ordre posé");
  assert.equal(hl.signers.size, 0, "aucune action signée envoyée");
  assert.equal(trades.length, 0, "aucun trade inscrit");
  const paper = (b.price_history as { paperSignals?: { asset: string; family: string; side: string; price: number; stop: number }[] }).paperSignals ?? [];
  assert.equal(paper.length, 1, String(b.last_message));
  assert.equal(paper[0]!.asset, "SOL"); assert.equal(paper[0]!.family, "squeeze"); assert.equal(paper[0]!.side, "long");
  assert.ok(paper[0]!.stop < paper[0]!.price, "stop sous le prix d'un long");
  assert.match(String(b.last_message), /papier/);
  await runHlTick(s as never); // même bougie : pas de 2e trace
  assert.equal(((b.price_history as { paperSignals?: unknown[] }).paperSignals ?? []).length, 1);
});

test("C2 (10/12) : squeeze est papier seulement en perps ; les autres familles restent en réel ; anneau borné", () => {
  assert.equal(paperOnlyPerps("squeeze"), true);
  for (const f of ["tendance", "volume", "orb", undefined, null]) assert.equal(paperOnlyPerps(f as never), false);
  let l: { t: number }[] | undefined;
  for (let i = 0; i < PAPER_SIGNALS.max + 5; i++) l = pushPaper(l, { t: i });
  assert.equal(l!.length, PAPER_SIGNALS.max); assert.equal(l![0]!.t, 5); assert.equal(l!.at(-1)!.t, PAPER_SIGNALS.max + 4);
});

test("C2 (10/12) : le repli « extra souple » ne choisit jamais squeeze en perps (ni une grille)", () => {
  assert.equal(softFallbackOk("perps", "squeeze"), false);
  assert.equal(softFallbackOk("perps", "grille"), false);
  assert.equal(softFallbackOk("spot", "grille"), false);
  assert.equal(softFallbackOk("perps", "tendance"), true);
  assert.equal(softFallbackOk("spot", "squeeze"), true, "le bot 1 n'est pas concerné");
});

// 10/12 tour 2 (P1, E-L, go de Ramos) : un signal long n'ouvre rien tout de suite ; il entre au passage qui suit la clôture de la
// bougie en cours, seulement si elle clôture au-dessus du prix du signal, avec le stop au prix de stop du signal.
async function elSim(t: Parameters<typeof openSol>[0], trendAtConfirm: number) {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  reset(); hl.mids.SOL = lastSol();
  const st = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  type ElMem = { elPending?: Record<string, { px: number; stop: number; candle: number }>; elLog?: { d: string }[] };
  let r = await runHlTick(st.s as never);
  if (!(st.b.price_history as ElMem).elPending?.SOL) r = await runHlTick(st.s as never); // 1er passage : mise en route du compte
  assert.notEqual(r, "open", "pas d'entrée au signal");
  assert.ok(!hl.pos.SOL, "aucune position chez Hyperliquid");
  assert.equal(st.trades.filter((x) => x.action === "open").length, 0);
  const pend = (st.b.price_history as ElMem).elPending?.SOL;
  assert.ok(pend && pend.stop < pend.px, "signal long en attente, stop sous le prix");
  assert.equal((st.b.price_history as ElMem).elLog?.at(-1)?.d, "signal", "signal noté au journal du garde-fou");
  t.mock.timers.setTime(MERCREDI + 10 * 60_000); hl.mids.SOL = lastSol(); // même bougie : rien ne bouge
  assert.notEqual(await runHlTick(st.s as never), "open"); assert.ok(!hl.pos.SOL);
  hl.solTrend = trendAtConfirm; // la bougie de confirmation clôture plus haut (ou pas)
  t.mock.timers.setTime(MERCREDI + 3_600_000 + 60_000); hl.mids.SOL = lastSol();
  const r2 = await runHlTick(st.s as never), mem = st.b.price_history as ElMem;
  return { st, r2, pend: pend!, mem, verdict: mem.elLog?.find((x, i) => i > 0 && x.d !== "signal")?.d };
}
test("E-L simulé : signal long en attente (aucun ordre), puis entrée confirmée avec le stop du signal", async (t) => {
  EL.on = true;
  try {
    const { st, r2, pend, mem, verdict } = await elSim(t, 0.02);
    assert.equal(verdict, "confirme");
    assert.equal(r2, "open", String(st.b.last_message));
    assert.ok(hl.pos.SOL && hl.pos.SOL.szi > 0, "long ouvert après confirmation");
    assert.ok(Math.abs(hl.orders[0]!.trig - pend.stop) / pend.stop < 0.002, "stop au prix de stop du signal");
    const d = st.trades.find((x) => x.action === "open")!.detail as { el?: { px_signal: number } };
    assert.equal(d.el?.px_signal, pend.px, "détail E-L noté pour le garde-fou");
    assert.equal(mem.elPending?.SOL, undefined, "signal consommé");
  } finally { EL.on = false; hl.solTrend = 0; }
});
test("E-L simulé : bougie de confirmation sous le prix du signal → aucune entrée", async (t) => {
  EL.on = true;
  try {
    const { r2, pend, mem, verdict } = await elSim(t, -0.02);
    assert.equal(verdict, "refuse"); assert.notEqual(r2, "open"); assert.ok(!hl.pos.SOL, "pas d'entrée");
    assert.ok(!mem.elPending?.SOL || mem.elPending.SOL.candle > pend.candle, "ancien signal consommé");
  } finally { EL.on = false; hl.solTrend = 0; }
});

test("T-B (11/12) : entrée exécutée mais réponse perdue → stop de la stratégie posé au même passage, sur la taille réelle", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  reset(); hl.mids.SOL = lastSol(); hl.lostReply = "SOL";
  const { b, s, trades, alerts } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  const r = await runHlTick(s as never);
  assert.ok(hl.pos.SOL && hl.pos.SOL.szi > 0, "la position est bien ouverte chez Hyperliquid");
  assert.equal(r, "open", String(b.last_message));
  assert.equal(hl.orders.length, 1, "un stop posé dès ce passage");
  const mem = b.price_history as { positions: Record<string, { stop: number; coinSize: number; source?: string; initialRisk: number; entry: number }> };
  const p = mem.positions.SOL!;
  assert.ok(p && p.source !== "position trouvée sur Hyperliquid", "suivie comme une entrée du bot, pas comme une reprise");
  assert.equal(hl.orders[0]!.sz, Math.abs(hl.pos.SOL.szi), "stop sur la taille réelle");
  assert.ok(Math.abs(hl.orders[0]!.trig - p.stop) < 0.01 && p.stop < p.entry, "stop de la stratégie, sous l'entrée");
  assert.ok(Math.abs(Math.abs(p.entry - p.stop) - p.initialRisk) < 1e-9, "distance du signal");
  assert.equal(trades.filter((x) => x.action === "open").length, 1);
  assert.match(alerts.join(" "), /réponse perdue|interrompue/);
});

test("T-B (11/12) : réponse perdue et rien d'exécuté → aucune position, aucun stop, erreur comme avant", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  reset(); hl.mids.SOL = lastSol(); hl.lostReply = "!SOL";
  const { s, alerts } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  const r = await runHlTick(s as never);
  assert.equal(r, "error");
  assert.equal(Object.keys(hl.pos).length, 0);
  assert.equal(hl.orders.length, 0);
  assert.doesNotMatch(alerts.join(" "), /interrompue/);
});

test("T-A (11/12) : squeeze (papier) ne prend plus la place d'une stratégie réelle sur le même marché", () => {
  const P = (asset: string, family: string) => ({ asset, family });
  const key = (p: { asset: string }) => p.asset, fam = (p: { family: string }) => p.family;
  // classement : squeeze BTC devant tendance BTC ; places : 3
  const ranked = [P("BTC", "squeeze"), P("BTC", "tendance"), P("ETH", "volume"), P("SOL", "squeeze"), P("LIT", "tendance")];
  const out = livePlansFirst(ranked, 3, key, fam);
  assert.deepEqual(out.map((p) => `${p.asset}:${p.family}`), ["BTC:tendance", "ETH:volume", "LIT:tendance"], "les places vont d'abord aux familles réelles");
  // places en trop : squeeze les prend, sur des marchés libres seulement (papier)
  const big = livePlansFirst(ranked, 5, key, fam);
  assert.deepEqual(big.map((p) => `${p.asset}:${p.family}`), ["BTC:tendance", "ETH:volume", "LIT:tendance", "SOL:squeeze"]);
  // une ancienne place squeeze gardée ne bloque plus le marché
  const kept = livePlansFirst(ranked, 3, key, fam, [P("BTC", "squeeze")]);
  assert.ok(kept.some((p) => p.asset === "BTC" && p.family === "tendance") && !kept.some((p) => p.family === "squeeze"));
  assert.ok(out.length <= 3 && kept.length <= 3, "jamais plus de places qu'avant");
});

// 13/12 (go de Ramos 09:10, consigne 2 du défi) : ligne rouge du bot 2, dans le simulateur. Montants inventés.
test("ligne rouge (c) : capital ≤ seuil → tout fermé (reduceOnly), stops annulés, bot arrêté, alerte — même en pause", async () => {
  reset(); hl.mids.SOL = 70;
  hl.pos.SOL = { szi: 1, entryPx: 70, lev: 5 }; hl.cash = 11; // valeur du compte sous le seuil par défaut
  hl.orders.push({ oid: 7, coin: "SOL", trig: 66, isBuy: false, sz: 1 });
  const { s, b, alerts, trades } = store({ autopilot: true, plans: [] });
  b.status = "paused";
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(), positions: { SOL: { key: "SOL", symbol: "SOL", side: "long", entry: 70, stop: 66, best: 70, initialRisk: 4, openedAt: Date.now() - 3_600_000, coinSize: 1, stopOid: 7 } } };
  const r = await runHlTick(s as never);
  assert.equal(r, "red_line", String(b.last_message));
  assert.equal(Object.keys(hl.pos).length, 0, "position fermée chez Hyperliquid");
  assert.equal(hl.orders.length, 0, "stop annulé");
  assert.equal(b.status, "stopped");
  assert.match(alerts.join(" "), /Ligne rouge/);
  assert.match(String(b.last_message), /Ligne rouge/);
  assert.ok(trades.some((x) => x.action === "close" && x.reason === "stopped"));
});

test("ligne rouge (a) : entrée refusée quand le risque ×1,5 ferait passer le capital sous le seuil", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  reset(); hl.dir = -1; hl.mids.SOL = lastSol(); // un short (pas d'attente E-L)
  const { s, b } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3, redLineUsd: 49.9 });
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() };
  const r = await runHlTick(s as never);
  assert.equal(r, "hold", String(b.last_message));
  assert.equal(Object.keys(hl.pos).length, 0, "aucune position ouverte");
  assert.match(String(b.last_message), /ligne rouge/);
  assert.equal(b.status, "running", "capital au-dessus du seuil : le bot n'est pas arrêté");
});

test("ligne rouge : un dépôt relève le seuil d'autant", async () => {
  reset(); hl.mids.SOL = 1; hl.cash = 45;
  const { s, b } = store({ autopilot: true, plans: [] });
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() - 1000 };
  hl.ledger.push({ time: Date.now(), delta: { type: "deposit", usdc: "20" } });
  const r = await runHlTick(s as never);
  assert.equal((b.price_history as { redLineAdj?: number }).redLineAdj, 20);
  assert.equal(r, "red_line", "capital sous seuil + dépôt");
});

// 14/12 (technicien) : registre Hyperliquid — virements vers / depuis un sous-compte et dépôts / retraits dans un coffre (vault)
// étaient ignorés : comptés comme gain ou perte, et le seuil de la ligne rouge n'était pas décalé. Montants inventés.
test("registre : sous-compte et coffre Hyperliquid comptés comme dépôts / retraits (ni gain ni perte)", async () => {
  reset(); hl.cash = 500;
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  const { s, b, trades } = store({ autopilot: true, plans: [] });
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() - 1000 };
  const other = "0x" + "cd".repeat(20), now = Date.now();
  (hl.ledger as unknown as { time: number; delta: Record<string, string> }[]).push(
    { time: now, delta: { type: "subAccountTransfer", usdc: "20", user: ACCOUNT, destination: other } },  // vers un sous-compte : retrait
    { time: now, delta: { type: "subAccountTransfer", usdc: "7", user: other, destination: ACCOUNT } },   // depuis un sous-compte : dépôt
    { time: now, delta: { type: "vaultDeposit", usdc: "10", vault: other } },                             // dans un coffre : retrait
    { time: now, delta: { type: "vaultWithdraw", vault: other, user: ACCOUNT, requestedUsd: "4.2", netWithdrawnUsd: "4" } }, // sortie du coffre : dépôt net
  );
  await runHlTick(s as never);
  assert.equal((b.price_history as { redLineAdj?: number }).redLineAdj, -19, "seuil décalé de −20 + 7 − 10 + 4");
  assert.deepEqual(trades.filter((x) => x.action === "deposit" || x.action === "withdraw").map((x) => `${x.action} ${x.collateral_usd}`).sort(),
    ["deposit 4", "deposit 7", "withdraw 10", "withdraw 20"]);
});

// 13/12 tour 2 (correction 2 du directeur) : un plan multi-marché n'ouvre qu'une position du même côté par heure, même passage compris.
test("plan multi : 3 signaux short du même plan dans la même heure → 1 position ; 3 plans simples → plusieurs", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  const run = async (multi: boolean) => {
    reset(); hl.dir = -1; hl.multiCoins = true; hl.mids = { BTC: 60000, ETH: 3000, SOL: 70 }; hl.mids.SOL = lastSol(); hl.mids.ETH = hl.mids.SOL * 3000 / 70; hl.mids.BTC = hl.mids.SOL * 60000 / 70; hl.cash = 500;
    const plans = ["SOL", "ETH", "BTC"].map((asset) => ({ ...PLAN, asset, ...(multi ? { multi: 1 } : {}) }));
    const { b, s } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans, maxPositions: 3 });
    for (let k = 0; k < 3; k++) { await runHlTick(s as never); t.mock.timers.tick(60_000); } // 3 passages, même bougie (un passage ouvre au plus 1 position)
    return { n: Object.keys(hl.pos).length, msg: String(b.last_message) };
  };
  const m = await run(true);
  assert.equal(m.n, 1, m.msg);
  const sp = await run(false);
  assert.ok(sp.n >= 2, `plans simples : comportement inchangé (${sp.n} positions) — ${sp.msg}`);
  hl.multiCoins = false; hl.mids = { BTC: 60000, ETH: 3000, SOL: 70 };
});

// 14/12 GRILLE EN RÉEL v2 (go A de Ramos, étape 3) : branchement dans runHlTick.
const gridMem = (coin: string, px: number, sz: number, stopOid: number) => ({ id: `${coin}-1`, coin, center: px, step: px * 0.005, edge: px * 0.03, n: 3, unitSz: sz / 2, startedAt: Date.now() - 3_600_000, holdMs: 48 * 3_600_000,
  gen: 6, side: "long", filled: [1, 2], orders: [], stops: { sell: { oid: stopOid, sz: sz * 1.5 } }, planId: 7, breakLossUsd: 1 });
test("grille v2 : la position d'une grille n'est jamais reprise comme « position trouvée » ; grille coupée → fermée et inscrite", async () => {
  reset(); hl.mids.ETH = 3000;
  hl.pos.ETH = { szi: 0.01, entryPx: 3000, lev: 2 } as never; hl.orders.push({ oid: 501, coin: "ETH", trig: 2910, isBuy: false, sz: 0.015 });
  const { s, b, trades } = store({ autopilot: true, plans: [] }); // gridLive absent = coupé
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() - 1000, grids: [gridMem("ETH", 3000, 0.01, 501)] };
  await runHlTick(s as never);
  const mem = b.price_history as { positions?: Record<string, unknown>; grids?: unknown[] };
  assert.equal(mem.positions?.ETH, undefined, "pas reprise par le bot 2");
  assert.equal(hl.pos.ETH, undefined, "position de la grille fermée");
  assert.equal(hl.orders.filter((o) => o.coin === "ETH").length, 0, "ordres de la grille annulés");
  assert.deepEqual(mem.grids, []);
  assert.ok(trades.some((t) => t.reason === "grille_arret"), JSON.stringify(trades.map((t) => t.reason)));
});
test("grille v2 : le nettoyage des ordres orphelins n'annule jamais le stop d'une grille ouverte", async () => {
  reset(); hl.mids.ETH = 3000;
  hl.pos.ETH = { szi: 0.01, entryPx: 3000, lev: 2 } as never; hl.orders.push({ oid: 502, coin: "ETH", trig: 2910, isBuy: false, sz: 0.015 });
  const { s, b } = store({ autopilot: true, plans: [], gridLive: true });
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() - 1000, grids: [gridMem("ETH", 3030, 0.01, 502)] }; // niveaux 1-2 exécutés (3015, 3000), reventes au-dessus du prix
  await runHlTick(s as never);
  assert.ok(hl.orders.some((o) => o.oid === 502), "stop de la grille toujours en place");
  assert.ok(hl.pos.ETH, "position de la grille gardée");
  assert.equal((b.price_history as { positions?: Record<string, unknown> }).positions?.ETH, undefined);
  assert.equal((b.price_history as { grids?: unknown[] }).grids?.length, 1, "grille toujours suivie");
});

// 14/12 (technicien) : un retrait fait baisser le capital au même passage que le registre devient illisible (429, coupure).
// Avant : le seuil n'était pas décalé, la ligne rouge fermait tout et arrêtait le bot sur un simple retrait. Montants inventés.
test("ligne rouge : registre illisible → pas de fermeture générale sur un retrait ; confirmée après 3 passages", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  reset(); hl.mids.SOL = 70;
  hl.pos.SOL = { szi: 1, entryPx: 70, lev: 10 }; hl.cash = 18; // capital 25 : sous le seuil par défaut (30)
  hl.orders.push({ oid: 7, coin: "SOL", trig: 66, isBuy: false, sz: 1 });
  const { s, b } = store({ autopilot: true, plans: [] });
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() - 60_000, positions: { SOL: { key: "SOL", symbol: "SOL", side: "long", entry: 70, stop: 66, best: 70, initialRisk: 4, openedAt: Date.now() - 3_600_000, coinSize: 1, stopOid: 7 } } };
  hl.ledger.push({ time: Date.now() - 30_000, delta: { type: "withdraw", usdc: "20" } }); // le retrait qui explique la baisse
  (hl as { ledgerDown?: boolean }).ledgerDown = true;
  try {
    const r1 = await runHlTick(s as never);
    assert.notEqual(r1, "red_line", String(b.last_message));
    assert.equal(Object.keys(hl.pos).length, 1, "position gardée");
    assert.equal(b.status, "running");
    (hl as { ledgerDown?: boolean }).ledgerDown = false; t.mock.timers.tick(60_000);
    const r2 = await runHlTick(s as never); // registre relu : seuil 30 − 20 = 10, capital 25 → rien à fermer
    assert.notEqual(r2, "red_line", String(b.last_message));
    assert.equal((b.price_history as { redLineAdj?: number }).redLineAdj, -20);
    assert.equal(Object.keys(hl.pos).length, 1);
    // vraie baisse sous le seuil, registre en panne : la fermeture attend au plus 2 passages, puis a lieu
    (hl as { ledgerDown?: boolean }).ledgerDown = true; hl.cash = 2; // capital 9 ≤ seuil 10
    const rs: string[] = [];
    for (let k = 0; k < 3; k++) { t.mock.timers.tick(60_000); rs.push(await runHlTick(s as never)); }
    assert.deepEqual(rs.map((x) => x === "red_line"), [false, false, true], rs.join(","));
    assert.equal(b.status, "stopped");
  } finally { (hl as { ledgerDown?: boolean }).ledgerDown = false; }
});

// 16/12 (technicien) : un stop suivi par le bot disparaît chez Hyperliquid (annulé à la main, reduceOnlyCanceled, scheduledCancel…).
// Avant : syncStop ne regardait que p.stopOid ; tant que le stop ne bougeait pas, la position restait SANS stop chez Hyperliquid
// (seules les sorties logicielles la protégeaient, et seulement quand le serveur tourne). Prix inventés.
test("stop disparu chez Hyperliquid : reposé au contrôle des 10 min ; rien si l'ordre a été exécuté ou si la liste est illisible", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  const setup = (status: string) => {
    reset(); hl.mids.SOL = 70; hl.pos.SOL = { szi: 1, entryPx: 70, lev: 10 }; hl.cash = 60;
    (hl as { statusOf?: Record<number, string> }).statusOf = { 7: status }; // le stop n° 7 n'est plus dans les ordres ouverts
    const { s, b, alerts } = store({ autopilot: true, plans: [] });
    const closed = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000;
    b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() - 60_000, positions: { SOL: { key: "SOL", symbol: "SOL", side: "long", entry: 70, stop: 66, best: 70, initialRisk: 4, openedAt: Date.now() - 3_600_000, coinSize: 1, stopOid: 7, stopPx: 66, stopCandle: closed, posInterval: "1h" } } };
    return { s, b, alerts };
  };
  const pos = (b: Record<string, unknown>) => (b.price_history as { positions: Record<string, { stopOid?: number }> }).positions.SOL!;
  try {
    { const { s, b, alerts } = setup("canceled");
      await runHlTick(s as never);
      const st = hl.orders.filter((o) => o.coin === "SOL");
      assert.equal(st.length, 1, "un stop reposé chez Hyperliquid");
      assert.ok(Math.abs(st[0]!.trig - 66) < 1e-9 && st[0]!.sz === 1 && !st[0]!.isBuy, "au même prix, sur la taille réelle, côté vente");
      assert.equal(pos(b).stopOid, st[0]!.oid, "le nouveau stop est suivi (pas annulé comme orphelin)");
      assert.ok(alerts.some((a) => /stop/i.test(a) && /SOL/.test(a)), "alerte envoyée");
      t.mock.timers.tick(11 * 60_000); await runHlTick(s as never);
      assert.equal(hl.orders.filter((o) => o.coin === "SOL").length, 1, "toujours un seul stop au contrôle suivant"); }
    { const { s, b } = setup("filled"); // le stop vient d'être exécuté : la réconciliation s'en charge, rien n'est reposé
      await runHlTick(s as never);
      assert.equal(hl.orders.length, 0); assert.equal(pos(b).stopOid, 7); }
    { const { s, b } = setup("canceled"); (hl as { ordersDown?: boolean }).ordersDown = true; // liste illisible : on ne conclut rien
      await runHlTick(s as never);
      assert.equal(hl.orders.length, 0); assert.equal(pos(b).stopOid, 7); }
  } finally { (hl as { ordersDown?: boolean }).ordersDown = false; (hl as { statusOf?: unknown }).statusOf = undefined; }
});

// 20/12 : un ordre de fermeture au marché (IOC, 1 % de glissement au plus) peut n'être exécuté qu'en partie sur un carnet mince.
// Avant : la position était effacée de la mémoire et son stop annulé ; le reste restait SANS stop (et, à la ligne rouge, le bot
// s'arrêtait : plus personne pour le protéger).
test("fermeture partielle (20/12) : le reste garde son stop et reste suivi, fermé au passage suivant", async (t) => {
  const { b, s, trades, alerts } = await openSol(t);
  const done: string[] = [];
  Object.assign(s, { closeRequests: new Set(["SOL"]), closeDone: (k: string) => done.push(k) });
  hl.partial = { SOL: 0.5 };
  const r = await runHlTick(s as never);
  assert.notEqual(r, "close", String(b.last_message));
  assert.ok(hl.pos.SOL, "reste ouvert chez Hyperliquid");
  assert.ok((b.price_history as Mem).positions.SOL, "reste suivi par le bot");
  assert.ok(hl.orders.some((o) => o.coin === "SOL"), "le stop du reste est toujours en place");
  assert.equal(trades.filter((x) => x.action === "close").length, 0, "pas de fermeture inscrite");
  assert.equal(done.length, 0, "la demande manuelle est gardée");
  assert.match(alerts.join(" "), /partielle/);
  hl.partial = {};
  assert.equal(await runHlTick(s as never), "close", String(b.last_message));
  assert.equal(Object.keys(hl.pos).length, 0, "tout est fermé");
  assert.equal(hl.orders.length, 0, "stop annulé une fois tout fermé");
  assert.equal(trades.filter((x) => x.action === "close").length, 1, "une seule fermeture inscrite");
  assert.deepEqual(done, ["SOL"]);
});

test("ligne rouge + fermeture partielle ou refusée (20/12) : stop gardé, bot pas arrêté ; fermé et arrêté au passage suivant", async () => {
  for (const mode of ["partiel", "refus"] as const) {
    reset(); hl.mids.SOL = 70;
    hl.pos.SOL = { szi: 1, entryPx: 70, lev: 5 }; hl.cash = 11;
    hl.orders.push({ oid: 7, coin: "SOL", trig: 66, isBuy: false, sz: 1 });
    const { s, b, trades } = store({ autopilot: true, plans: [] });
    b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(), positions: { SOL: { key: "SOL", symbol: "SOL", side: "long", entry: 70, stop: 66, best: 70, initialRisk: 4, openedAt: Date.now() - 3_600_000, coinSize: 1, stopOid: 7 } } };
    if (mode === "partiel") hl.partial = { SOL: 0.5 }; else hl.rejectMarket = "SOL";
    assert.equal(await runHlTick(s as never), "red_line", mode);
    assert.ok(hl.pos.SOL, `${mode} : reste ouvert`);
    assert.equal(hl.orders.length, 1, `${mode} : le stop du reste n'est pas annulé`);
    assert.equal(b.status, "running", `${mode} : le bot garde la main`);
    assert.equal(trades.filter((x) => x.action === "close").length, 0, `${mode} : rien d'inscrit`);
    hl.partial = {}; hl.rejectMarket = "";
    assert.equal(await runHlTick(s as never), "red_line", mode);
    assert.equal(Object.keys(hl.pos).length, 0, `${mode} : tout fermé`);
    assert.equal(hl.orders.length, 0, `${mode} : stop annulé`);
    assert.equal(b.status, "stopped", mode);
    assert.equal(trades.filter((x) => x.action === "close").length, 1, `${mode} : une fermeture inscrite`);
  }
});

test("stop refusé à l'entrée + fermeture de secours partielle (20/12) : le reste est suivi et une alerte part", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  reset(); hl.rejectStops = true; hl.partial = { SOL: 0.5 }; hl.mids.SOL = lastSol();
  const { s, alerts, b } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  await runHlTick(s as never);
  assert.ok(hl.pos.SOL, "reste ouvert chez Hyperliquid");
  assert.ok((b.price_history as Mem).positions.SOL, "reste suivi (stop retenté à chaque passage)");
  assert.match(alerts.join(" "), /fermeture de secours/);
});

// 20/12 : après la vente de la moitié, le passage s'arrêtait (« partial ») avant syncStop : chez Hyperliquid, le stop restait
// à son ancien prix (sous l'entrée) jusqu'au passage suivant, alors que le bot le croyait déjà à l'entrée + frais.
test("moitié vendue (20/12) : le stop chez Hyperliquid monte à l'entrée + frais dans le même passage", async (t) => {
  const { b, s } = await openSol(t, { partialTp: true, half: true });
  const mem = b.price_history as Mem, p = mem.positions.SOL!;
  p.posParams = { ...(p.posParams as object), half: 1, hr: 0.1, hf: 0.5 };
  assert.ok(hl.orders.find((o) => o.coin === "SOL")!.trig < p.entry, "stop de départ sous l'entrée");
  hl.mids.SOL = p.entry * 1.01;
  assert.equal(await runHlTick(s as never), "partial", String(b.last_message));
  const q = (b.price_history as Mem).positions.SOL!;
  const st = hl.orders.filter((o) => o.coin === "SOL");
  assert.equal(st.length, 1, "un seul stop");
  assert.ok(Math.abs(st[0]!.trig - q.stop!) / q.stop! < 0.001, `stop Hyperliquid ${st[0]!.trig} = stop du bot ${q.stop}`);
  assert.ok(st[0]!.trig > q.entry, "le stop protège l'entrée chez Hyperliquid");
  assert.ok(Math.abs(st[0]!.sz - hl.pos.SOL!.szi) < 1e-9, "stop sur la taille restante");
});

// 20/12 (soir) : Ramos trade aussi à la main sur le même compte. Une position du bot retournée hors du bot (long suivi, short réel
// sur le même marché) était gérée comme si elle avait toujours le sens du bot : stop posé du mauvais côté, fermeture « réduire
// seulement » dans le mauvais sens (refusée par Hyperliquid), et la vraie position sans aucun stop du bot.
test("position retournée hors du bot (20/12) : l'ancienne est inscrite fermée, la nouvelle reprise dans son vrai sens avec son stop", async () => {
  reset(); hl.mids.SOL = 70;
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  hl.pos.SOL = { szi: -1, entryPx: 70, lev: 5 }; hl.cash = 40;
  hl.orders.push({ oid: 7, coin: "SOL", trig: 66, isBuy: false, sz: 1 }); // ancien stop du long
  const { s, b, trades, alerts } = store({ autopilot: true, plans: [] });
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(), positions: { SOL: { key: "SOL", symbol: "SOL", side: "long", entry: 69, stop: 66, best: 70, initialRisk: 3, openedAt: Date.now() - 3_600_000, coinSize: 1, stopOid: 7, stopPx: 66 } } };
  await runHlTick(s as never);
  const p = (b.price_history as Mem).positions.SOL!;
  assert.equal(p.side, "short", "suivie dans son vrai sens");
  const closes = trades.filter((x) => x.action === "close");
  assert.equal(closes.length, 1, "l'ancienne position longue est inscrite fermée");
  assert.equal(closes[0]!.reason, "fermee_ailleurs");
  const st = hl.orders.filter((o) => o.coin === "SOL");
  assert.ok(!st.some((o) => !o.isBuy), "l'ancien stop (vente) est annulé");
  assert.equal(st.filter((o) => o.isBuy).length, 1, "un stop d'achat protège le short");
  assert.ok(st.find((o) => o.isBuy)!.trig > 70, "stop au-dessus du prix pour un short");
  assert.ok(!alerts.some((a) => /refus/.test(a)), alerts.join(" | "));
  assert.equal(hl.pos.SOL?.szi, -1, "aucun ordre ne touche la position");
});

// 20/12 (soir) : la ligne rouge se déclenche souvent JUSTE après un stop perdant (c'est lui qui fait passer le capital sous le
// seuil). Au 1er passage sans la position, la réconciliation attend un 2e passage ; liquidateHl ne fermait que les positions
// encore ouvertes et arrêtait le bot : la position fermée par son stop restait « ouverte » dans la mémoire et dans l'app,
// et sa perte n'était jamais inscrite (le bot arrêté ne repasse plus).
test("ligne rouge juste après un stop (20/12) : la position fermée par son stop est inscrite, plus rien n'est suivi", async () => {
  reset(); hl.mids.ETH = 3000;
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  fill("ETH", true, 0.01, 3000); fill("ETH", false, 0.01, 2900); // ouverte puis fermée par son stop chez Hyperliquid
  hl.cash = 11; // capital sous le seuil par défaut
  const { s, b, trades } = store({ autopilot: true, plans: [] });
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(), positions: { ETH: { key: "ETH", symbol: "ETH", side: "long", entry: 3000, stop: 2900, best: 3000, initialRisk: 100, openedAt: Date.now() - 3_600_000, coinSize: 0.01, stopOid: 9 } } };
  b.position_asset = "ETH"; b.position_side = "long";
  assert.equal(await runHlTick(s as never), "red_line", String(b.last_message));
  assert.equal(b.status, "stopped");
  assert.deepEqual(Object.keys((b.price_history as Mem).positions), [], "plus aucune position suivie");
  assert.equal(b.position_asset, null, "l'app n'affiche plus de position");
  const c = trades.find((x) => x.action === "close" && x.asset === "ETH");
  assert.ok(c, "fermeture inscrite");
  assert.equal(c!.reason, "stop_hl");
  assert.ok(Math.abs(Number(c!.pnl_usd) - hl.fills.reduce((x, f) => x + Number(f.closedPnl) - Number(f.fee), 0)) < 1e-6, "résultat réel (perte du stop − frais)");
});

// 20/12 (décision A de Ramos, 17:01 puis 17:09) : essai réel à mise minimale de plans précis (#26492 et #29693, squeeze AAVE).
// Ici un plan tendance sur SOL tient le rôle du plan d'essai, et SOL est retiré des marchés (comme AAVE, absent de hl_markets).
// Montants inventés.
import { essaiOf, essaiSizing, essaiRecord, essaiActive, isEssai } from "../supabase/functions/pulse/engine/essai.ts";
import { minOrderSize } from "../supabase/functions/pulse/engine/hyperliquid.ts";
const ESSAI_DEBUT = "2026-12-02T00:00:00.000Z";
const essaiPlan = (src = "essai #7 · Perps SOL") => ({ ...PLAN, source: src });
function essaiStore(t: Parameters<typeof openSol>[0], essai: unknown, extraCfg: Record<string, unknown> = {}) {
  try { t.mock.timers.enable({ apis: ["Date"], now: MERCREDI }); } catch { (t.mock.timers as unknown as { setTime: (n: number) => void }).setTime(MERCREDI); } // déjà activé (plusieurs cas dans un test)
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }]); // SOL hors des marchés, comme AAVE
  reset(); hl.mids.SOL = lastSol();
  const st = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [], maxPositions: 3, ...extraCfg });
  Object.assign(st.s, { essai });
  return st;
}
const essaiOn = (plans = [essaiPlan()], o: Record<string, unknown> = {}) => ({ cfg: essaiOf({ on: true, plans: [7], plafondUsd: 3, debut: ESSAI_DEBUT, ...o }), plans });

test("essai (20/12) : réglage lu prudemment, taille = ordre minimum de Hyperliquid, levier au plus celui du bot", () => {
  assert.equal(essaiOf(null), null);
  assert.equal(essaiOf({ on: true, plans: [], debut: ESSAI_DEBUT }), null, "sans plan : pas d'essai");
  assert.equal(essaiOf({ on: true, plans: [7], debut: ESSAI_DEBUT, plafondUsd: 50 })!.plafondUsd, 10, "plafond borné à 10 $");
  assert.equal(essaiOf({ plans: [7], debut: ESSAI_DEBUT })!.on, false, "coupé par défaut");
  // 21/12 (D-L) : 2 squeeze AAVE + 4 tendance 15m = 6 plans, aucun perdu ; au-delà de ESSAI.maxPlans, coupé
  assert.deepEqual(essaiOf({ on: true, plans: [26492, 29693, 14829, 8813, 6744, 29333], debut: ESSAI_DEBUT })!.plans, [26492, 29693, 14829, 8813, 6744, 29333]);
  assert.equal(essaiOf({ on: true, plans: [1, 2, 3, 4, 5, 6, 7, 8, 9], debut: ESSAI_DEBUT })!.plans.length, 8);
  const z = essaiSizing(300, 6, 2, 50, 40, 25, 3, 50)!;
  assert.equal(z.coins, minOrderSize(300, 2));
  assert.ok(z.notional >= 10 && z.notional <= 12.01, `valeur minimale (${z.notional} $)`);
  assert.equal(z.leverage, 3, "levier au plus celui du bot");
  assert.equal(essaiSizing(300, 6, 2, 50, 1, 25, 3, 50), null, "marge insuffisante : rien");
  assert.ok(isEssai("essai #26492 · Perps AAVE") && !isEssai("chercheur #26492 · Perps AAVE"));
});

test("essai (20/12) : arrêt dès que la somme réalisée atteint −3 $, plus aucune entrée", () => {
  const cfg = essaiOf({ on: true, plans: [7], debut: ESSAI_DEBUT })!;
  const st = { debut: ESSAI_DEBUT, pnlUsd: 0, trades: 0 } as { debut: string; pnlUsd: number; trades: number; stoppedAt?: string };
  assert.equal(essaiRecord(st, -1.5, cfg, 0), false); assert.ok(essaiActive(cfg, st));
  assert.equal(essaiRecord(st, 0.4, cfg, 0), false);
  assert.equal(essaiRecord(st, -1.9, cfg, 0), true, "−3,0 $ atteint");
  assert.equal(essaiActive(cfg, st), false);
  assert.equal(essaiRecord(st, 5, cfg, 0), false, "un gain après l'arrêt ne relance rien");
  assert.equal(essaiActive(cfg, st), false);
});

test("essai (20/12) : position d'essai ouverte à la taille minimale sur un marché hors hl_markets, stop posé, source « essai »", async (t) => {
  const { b, s, trades } = essaiStore(t, essaiOn());
  let r = await runHlTick(s as never); if (r !== "open") r = await runHlTick(s as never);
  assert.equal(r, "open", String(b.last_message));
  const p = hl.pos.SOL!;
  assert.ok(p && p.szi > 0, "position ouverte");
  assert.ok(Math.abs(p.szi) * p.entryPx >= 10 && Math.abs(p.szi) * p.entryPx < 11, `taille minimale (${Math.abs(p.szi) * p.entryPx} $)`);
  assert.ok(p.lev <= 5, "levier ≤ celui du bot");
  assert.equal(hl.orders.filter((o) => o.coin === "SOL").length, 1, "stop posé chez Hyperliquid");
  const o = trades.find((x) => x.action === "open")!;
  assert.match(String(o.source), /^essai #7/);
  assert.equal((o.detail as { plan_id?: number }).plan_id, undefined, "jamais compté comme un plan du chercheur");
});

test("essai (20/12) : une seule position d'essai à la fois", async (t) => {
  const { b, s } = essaiStore(t, essaiOn([essaiPlan()]));
  hl.pos.ETH = { szi: 0.004, entryPx: 3000, lev: 3 }; hl.mids.ETH = 3000;
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(), positions: { ETH: { key: "ETH", symbol: "ETH", side: "long", entry: 3000, stop: 2900, best: 3000, initialRisk: 100, openedAt: Date.now(), coinSize: 0.004, source: "essai #8 · Perps ETH" } } };
  await runHlTick(s as never); await runHlTick(s as never);
  assert.equal(hl.pos.SOL, undefined, "pas de 2e position d'essai");
});

test("essai (20/12) : coupé → aucun effet ; plan sans source « essai » jamais ajouté ; arrêté → plus d'entrée", async (t) => {
  for (const essai of [essaiOn([essaiPlan()], { on: false }), essaiOn([essaiPlan("chercheur #7 · Perps SOL")]), null]) {
    const { b, s, trades } = essaiStore(t, essai);
    await runHlTick(s as never); await runHlTick(s as never);
    assert.equal(hl.pos.SOL, undefined, `rien d'ouvert (${JSON.stringify(essai?.cfg ?? null)})`);
    assert.equal(trades.filter((x) => x.action === "open").length, 0);
    if (!essai?.cfg?.on) assert.doesNotMatch(String(b.last_message), /essai/, "message inchangé quand l'essai est coupé");
  }
  const { b, s } = essaiStore(t, essaiOn());
  b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(), essai: { debut: ESSAI_DEBUT, pnlUsd: -3, trades: 4, stoppedAt: ESSAI_DEBUT } };
  await runHlTick(s as never); await runHlTick(s as never);
  assert.equal(hl.pos.SOL, undefined, "essai arrêté : aucune entrée");
  assert.match(String(b.last_message), /essai ARRÊTÉ/);
});

test("essai (20/12) : un stop perdant qui fait passer la somme sous −3 $ arrête l'essai, inscrit et alerte", async (t) => {
  const { b, s, trades, alerts } = essaiStore(t, essaiOn());
  b.price_history = { v: 3, essai: { debut: ESSAI_DEBUT, pnlUsd: -2.99, trades: 3 } };
  let r = await runHlTick(s as never); if (r !== "open") r = await runHlTick(s as never);
  assert.equal(r, "open", String(b.last_message));
  const o = hl.orders.find((x) => x.coin === "SOL")!; hl.orders = hl.orders.filter((x) => x !== o);
  hl.mids.SOL = o.trig; fill("SOL", false, o.sz, o.trig);
  await runHlTick(s as never); await runHlTick(s as never);
  const c = trades.find((x) => x.action === "close")!;
  assert.ok(c, "fermeture inscrite");
  const e = (c.detail as { essai?: { somme_usd: number; arret?: string } }).essai!;
  assert.ok(e.somme_usd <= -3 && e.arret, "arrêt inscrit dans le trade");
  assert.match(alerts.join(" "), /essai réel arrêté/);
  assert.ok((b.price_history as { essai: { stoppedAt?: string } }).essai.stoppedAt);
});

// 20/12 (technicien) : stop refusé à l'entrée. Avant : l'aller-retour (ouverture + fermeture de secours) n'était inscrit nulle part,
// et le même marché pouvait rouvrir à la bougie suivante (même refus, frais payés à chaque bougie).
test("stop refusé à l'entrée : aller-retour inscrit avec son vrai résultat, marché mis en attente 6 h", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  reset(); hl.dir = -1; hl.rejectStops = true; hl.mids.SOL = lastSol();
  const { s, trades, b } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3 });
  let r = await runHlTick(s as never);
  if (!hl.fills.length) r = await runHlTick(s as never); // 1er passage : mise en route du compte
  assert.equal(r, "hold", String(b.last_message));
  assert.equal(Object.keys(hl.pos).length, 0, "position refermée");
  const paid = hl.fills.reduce((x, f) => x + Number(f.closedPnl) - Number(f.fee), 0);
  assert.equal(trades.filter((x) => x.action === "open").length, 1, "ouverture inscrite");
  const close = trades.find((x) => x.action === "close");
  assert.ok(close, "fermeture de secours inscrite");
  assert.equal(close!.reason, "stop_refuse");
  assert.ok(Math.abs(Number(close!.pnl_usd) - paid) < 1e-6, `résultat réel (frais compris) : ${close!.pnl_usd} contre ${paid}`);
  const n = hl.fills.length;
  // bougie suivante, même signal : pas de nouvel aller-retour sur SOL pendant l'attente
  t.mock.timers.setTime(MERCREDI + 3_600_000 + 60_000); hl.mids.SOL = lastSol();
  await runHlTick(s as never);
  assert.equal(hl.fills.length, n, "aucun nouvel ordre sur SOL dans les 6 h");
  assert.match(String(b.last_message), /stop refusé/);
  // après 6 h, le marché est de nouveau ouvert aux entrées
  t.mock.timers.setTime(MERCREDI + 7 * 3_600_000 + 60_000); hl.mids.SOL = lastSol(); hl.rejectStops = false;
  assert.equal(await runHlTick(s as never), "open", String(b.last_message));
  hl.dir = 1;
});

test("ordres à nettoyer (20/12) : une entrée « faiseur » du bot restée sur le carnet est annulée, un ordre manuel jamais", async () => {
  const { entryCloid } = await import("../supabase/functions/pulse/engine/hyperliquid.ts");
  const bot = entryCloid(), od = (x: Partial<{ coin: string; oid: number; isTrigger: boolean; reduceOnly: boolean; cloid: string }>) => ({ coin: "ETH", oid: 1, isTrigger: false, reduceOnly: false, ...x });
  const ctx = { tracked: new Set([5]), unprotected: new Set<string>(), onGrid: (c: string) => c === "SOL" };
  const out = strayOrders([
    od({ oid: 1, cloid: bot }),                          // entrée du bot laissée après une annulation ratée → annulée
    od({ oid: 2 }),                                      // ordre limite manuel sans cloid → gardé
    od({ oid: 3, cloid: "0x" + "cd".repeat(16) }),       // ordre manuel avec un autre cloid → gardé
    od({ oid: 4, coin: "SOL", cloid: bot }),             // marché d'une grille → jamais touché ici
    od({ oid: 5, reduceOnly: true, isTrigger: true }),   // stop suivi → gardé
    od({ oid: 6, reduceOnly: true, isTrigger: true }),   // stop orphelin → annulé (règle d'avant)
    od({ oid: 7, reduceOnly: true }),                    // objectif faiseur orphelin → annulé (règle d'avant)
  ], ctx).map((o) => o.oid);
  assert.deepEqual(out, [1, 6, 7]);
  // position sans stop connu : ses stops sont gardés (peut-être sa seule protection), règle d'avant inchangée
  assert.deepEqual(strayOrders([od({ oid: 6, reduceOnly: true, isTrigger: true })], { ...ctx, unprotected: new Set(["ETH"]) }), []);
});

// 23/12 (T-N, séance ponctuelle) : SORTIE FIXE d'une position du bot 2 et injection de pannes sur le circuit d'ordres. Rien de
// ceci ne s'active en réel sans source active (liste vide par défaut). Montants inventés.
function fixeStore(t: Parameters<typeof openSol>[0], extra: Record<string, unknown> = {}, cfg: Record<string, unknown> = {}) {
  try { t.mock.timers.enable({ apis: ["Date"], now: MERCREDI }); } catch { /* déjà activé */ }
  reset(); hl.mids.SOL = 71;
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  hl.pos.SOL = { szi: 1, entryPx: 70, lev: 5 };
  hl.orders.push({ oid: 7, coin: "SOL", trig: 66, isBuy: false, sz: 1 });
  const st = store({ autopilot: true, plans: [], ...cfg });
  st.b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(), positions: { SOL: { key: "SOL", symbol: "SOL", side: "long", entry: 70, stop: 66, best: 70, initialRisk: 4, openedAt: Date.now() - 3_600_000,
    coinSize: 1, stopOid: 7, stopPx: 66, posInterval: "1h", exitMode: "fixe", target: 78, maxBars: 3, sourceId: "dp", source: "source dp · Perps SOL", ...extra } } };
  st.b.position_asset = "SOL"; st.b.position_side = "long";
  return st;
}
type FixeMem = { positions: Record<string, { stop?: number; tpOid?: number }> };
const tps = () => hl.orders.filter((o) => o.tp);

test("T-N sortie fixe : objectif posé en faiseur reduce-only, stop jamais suivi, fermeture à l'objectif sans ordre orphelin", async (t) => {
  const { s, b, trades } = fixeStore(t);
  assert.equal(await runHlTick(s as never), "hold", String(b.last_message));
  assert.equal(tps().length, 1, "objectif posé chez Hyperliquid");
  assert.deepEqual([tps()[0]!.trig, tps()[0]!.isBuy, tps()[0]!.sz], [78, false, 1]);
  assert.ok(/^0x[0-9a-f]{32}$/.test(tps()[0]!.cloid ?? ""), "objectif avec cloid");
  assert.equal((b.price_history as FixeMem).positions.SOL!.stop, 66, "pas de stop suiveur en sortie fixe");
  hl.mids.SOL = 78.5;
  assert.equal(await runHlTick(s as never), "close", String(b.last_message));
  assert.equal(hl.pos.SOL, undefined, "position fermée");
  assert.equal(hl.orders.length, 0, "ni stop ni objectif restés");
  assert.equal(trades.find((x) => x.action === "close")!.reason, "objectif");
});

test("T-N pannes : annulation de l'objectif ratée avant la fermeture → retentée après (pas d'objectif orphelin)", async (t) => {
  const { s, b } = fixeStore(t);
  await runHlTick(s as never);
  const tp = tps()[0]!; (hl as { cancelFail?: number }).cancelFail = tp.oid;
  hl.mids.SOL = 78.5;
  assert.equal(await runHlTick(s as never), "close", String(b.last_message));
  assert.equal(hl.orders.length, 0, "objectif annulé après la fermeture");
});

test("T-N pannes : réponse perdue à la pose de l'objectif → relu par son cloid, un seul objectif", async (t) => {
  const { s, b } = fixeStore(t);
  hl.lostReply = "tp:SOL";
  await runHlTick(s as never);
  assert.equal(tps().length, 1, "un seul objectif");
  assert.equal((b.price_history as FixeMem).positions.SOL!.tpOid, tps()[0]!.oid, "oid retrouvé par le cloid");
  await runHlTick(s as never);
  assert.equal(tps().length, 1, "pas de 2e objectif au passage suivant");
});

test("T-N pannes : stop refusé sur une position fixe → position suivie, aucune fermeture, nouvel essai", async (t) => {
  const { s, b, trades } = fixeStore(t, { stopOid: undefined, stopPx: undefined });
  hl.orders = []; hl.rejectStops = true;
  assert.equal(await runHlTick(s as never), "hold", String(b.last_message));
  assert.match(String(b.last_message), /non posé/);
  assert.ok(hl.pos.SOL, "position gardée");
  assert.ok(!trades.some((x) => x.action === "close"));
});

test("T-N sortie fixe : barrière de temps (3 bougies) → fermée, libellé « temps_fixe »", async (t) => {
  const { s, b, trades } = fixeStore(t, { openedAt: MERCREDI - 3 * 3_600_000 });
  assert.equal(await runHlTick(s as never), "close", String(b.last_message));
  assert.equal(trades.find((x) => x.action === "close")!.reason, "temps_fixe");
  assert.equal(hl.orders.length, 0);
});

test("T-N papier : sans réglage `sources` rien ne change ; source dp en papier → aucun ordre réel", async (t) => {
  try { t.mock.timers.enable({ apis: ["Date"], now: MERCREDI }); } catch { /* déjà activé */ }
  process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
  setPerpsMarkets([{ asset: "BTC", candles: "hl:BTC" }, { asset: "ETH", candles: "hl:ETH" }, { asset: "SOL", candles: "hl:SOL" }]);
  const VOL = { asset: "SOL", family: "volume", params: { volMult: 3, body: 1, trailAtr: 2.5 }, interval: "1h", source: "chercheur #3 · Perps SOL", score: 1, confidence: "nouvelle" };
  for (const sources of [undefined, [{ id: "dp", etat: "papier" }]]) {
    reset(); hl.mids.SOL = lastSol();
    const { s, b } = store({ autopilot: true, plans: [VOL], ...(sources ? { sources } : {}) });
    b.status = "paused"; b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now() };
    await runHlTick(s as never);
    assert.equal(hl.orders.length + Object.keys(hl.pos).length, 0, "aucun ordre réel");
    const sp = (b.price_history as { srcPaper?: { seen: Record<string, number> } }).srcPaper;
    if (!sources) assert.equal(sp, undefined, "réglage absent : pas de circuit papier");
    else assert.ok(sp && Object.keys(sp.seen).length === 1, "source dp lue sur la bougie close");
  }
});

test("S26 (22/12) : alerte « +x R » — une seule notification par position, coupée par défaut, trace dans la fermeture", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MERCREDI });
  const { alerteROf, alerteRDue, alerteRText } = await import("../supabase/functions/pulse/engine/alerteR.ts");
  assert.equal(alerteROf(undefined), null, "absente → coupée");
  assert.equal(alerteROf(null), null);
  assert.equal(alerteROf("1"), null, "texte refusé");
  assert.equal(alerteROf(0.2), null, "sous 0,5 R → coupée");
  assert.equal(alerteROf(9), null, "au-dessus de 5 R → coupée");
  assert.equal(alerteROf(1), 1);
  assert.equal(alerteRDue(1, undefined, 0.99), false);
  assert.equal(alerteRDue(1, undefined, 1), true);
  assert.equal(alerteRDue(1, 123, 3), false, "déjà alertée");
  assert.equal(alerteRDue(null, undefined, 3), false, "coupée");
  assert.doesNotMatch(alerteRText("SOL", "long", 1.27), /\$/, "ni montant ni taille");
  assert.match(alerteRText("SOL", "long", 1.27), /\+1,2 R/);

  reset(); hl.mids.SOL = lastSol();
  const { b, s, alerts, trades } = store({ aggr: 3, maxLev: 5, autopilot: true, pilotAggressive: true, plans: [PLAN], maxPositions: 3, alerteR: 1 });
  assert.equal(await runHlTick(s as never), "open", String(b.last_message));
  const mem = b.price_history as { positions: Record<string, { entry: number; initialRisk: number; alerteR?: number }> };
  const p0 = mem.positions.SOL!;
  hl.mids.SOL = p0.entry + 0.8 * p0.initialRisk;
  await runHlTick(s as never);
  assert.equal(alerts.length, 0, "+0,8 R : pas encore");
  hl.mids.SOL = p0.entry + 1.2 * p0.initialRisk;
  await runHlTick(s as never);
  assert.equal(alerts.length, 1, alerts.join(" | "));
  assert.match(alerts[0]!, /SOL \(long\) à \+1,\d R/);
  await runHlTick(s as never);
  assert.equal(alerts.length, 1, "pas de 2e alerte pour la même position");
  assert.equal(hl.pos.SOL!.szi > 0, true, "aucun ordre : la position reste ouverte");
  // fermeture (stop chez Hyperliquid) : l'heure de l'alerte est inscrite dans le trade
  const o = hl.orders.pop()!;
  hl.mids.SOL = o.trig; fill("SOL", false, o.sz, o.trig);
  await runHlTick(s as never); await runHlTick(s as never);
  const close = trades.find((x) => x.action === "close");
  assert.ok(close, "fermeture enregistrée");
  assert.equal(typeof (close!.detail as { alerte_r?: string }).alerte_r, "string", "trace de l'alerte dans le détail");
});

// 23/12 (technicien, S33) : liquidateHl (ligne rouge, plancher, fin de mission) inscrivait la fermeture d'une position SUIVIE à la
// main : sans plan_id (le déclassement −5 R ne voyait pas la perte), sans entrée ni stop, hors coffre, et hors somme de l'essai
// (l'arrêt à −3 $ ne comptait pas cette perte). Maintenant elle passe par recordClose, comme toute autre fermeture. Montants inventés.
test("ligne rouge (S33) : fermeture d'une position suivie inscrite avec plan_id, entrée, stop et somme de l'essai", async () => {
  for (const [src, tag] of [["chercheur #42 · Perps SOL", { plan_id: 42 }], ["essai #7 · Perps SOL", {}]] as const) {
    reset(); hl.mids.SOL = 68;
    process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
    hl.pos.SOL = { szi: 1, entryPx: 70, lev: 5 }; hl.cash = 11; // capital sous le seuil par défaut
    hl.orders.push({ oid: 7, coin: "SOL", trig: 66, isBuy: false, sz: 1 });
    const { s, b, trades } = store({ autopilot: true, plans: [] });
    Object.assign(s, { essai: { cfg: essaiOf({ on: true, plans: [7], plafondUsd: 3, debut: ESSAI_DEBUT }), plans: [] } });
    b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(), essai: { debut: ESSAI_DEBUT, pnlUsd: 0, trades: 0 },
      positions: { SOL: { key: "SOL", symbol: "SOL", side: "long", entry: 70, stop: 66, best: 70, initialRisk: 4, openedAt: Date.now() - 3_600_000, coinSize: 1, stopOid: 7, source: src } } };
    b.position_asset = "SOL"; b.position_side = "long";
    assert.equal(await runHlTick(s as never), "red_line", String(b.last_message));
    assert.equal(Object.keys(hl.pos).length, 0, "position fermée chez Hyperliquid");
    const c = trades.find((x) => x.action === "close" && x.asset === "SOL")!;
    assert.ok(c, "fermeture inscrite");
    assert.equal(c.reason, "stopped");
    const d = c.detail as Record<string, unknown>;
    assert.equal(d.plan_id, (tag as { plan_id?: number }).plan_id, `plan_id pour ${src}`);
    assert.equal(d.entree, 70, "prix d'entrée inscrit");
    assert.equal(d.stop, 66, "stop inscrit");
    assert.ok(Number(c.pnl_usd) < 0, "perte réelle");
    const e = (b.price_history as { essai: { trades: number; pnlUsd: number } }).essai;
    if (src.startsWith("essai")) { assert.equal(e.trades, 1, "comptée dans l'essai"); assert.ok(Math.abs(e.pnlUsd - Number(c.pnl_usd)) < 1e-9, "somme de l'essai = perte"); }
    else assert.equal(e.trades, 0, "un plan du chercheur ne compte pas dans l'essai");
  }
});

// 23/12 (technicien, D-M) : la fermeture inscrit le risque en $ de la position (detail.risque_usd), pour que le coupe-circuit v1
// compte le R réel frais compris (résultat ÷ risque). Montants inventés.
test("D-M : fermeture d'une position v1 inscrite avec risque_usd (figé à l'ouverture, sinon écart du stop × taille)", async () => {
  for (const [extra, want] of [[{}, 4], [{ riskUsd: 3 }, 3]] as const) {
    reset(); hl.mids.SOL = 68;
    process.env.HL_ACCOUNT_ADDRESS = ACCOUNT; process.env.HL_AGENT_PRIVATE_KEY = AGENT_KEY;
    hl.pos.SOL = { szi: 1, entryPx: 70, lev: 5 }; hl.cash = 11;
    hl.orders.push({ oid: 7, coin: "SOL", trig: 66, isBuy: false, sz: 1 });
    const { s, b, trades } = store({ autopilot: true, plans: [] });
    b.price_history = { v: 3, venue: "hyperliquid", hlLedgerAt: Date.now(),
      positions: { SOL: { key: "SOL", symbol: "SOL", side: "long", entry: 70, stop: 66, best: 70, initialRisk: 4, openedAt: Date.now() - 3_600_000, coinSize: 1, stopOid: 7, source: "v1 #42 · Perps SOL", ...extra } } };
    b.position_asset = "SOL"; b.position_side = "long";
    assert.equal(await runHlTick(s as never), "red_line", String(b.last_message));
    const c = trades.find((x) => x.action === "close" && x.asset === "SOL")!;
    const d = c.detail as Record<string, unknown>;
    assert.equal(d.v1_id, 42);
    assert.equal(d.risque_usd, want, `risque_usd ${JSON.stringify(extra)}`);
  }
});
