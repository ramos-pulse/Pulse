// 14/12 : grille en réel, version 1 (proposition, gridLive coupé par défaut). Prix et montants inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execGrid, GRID_LIVE, gridBreakTooBig, gridCloid, gridEdge, gridEligible, gridLeverage, gridSize, newGrid, planGrid, type GridAction, type GridLive, type GridObs } from "../supabase/functions/pulse/engine/grilleReel.ts";
import { hlOpenOrders, hlPlaceLimit, type HlAsset } from "../supabase/functions/pulse/engine/hyperliquid.ts";
import { loadPerpsConfig } from "../supabase/functions/pulse/engine/strategy.ts";

const SZ = { capital: 100, center: 100, step: 0.5, n: 3, atr: 1, coin: "SOL", gridsDone: 0, szDecimals: 2, redRoomUsd: 50 };
const EDGE = gridEdge(0.5, 3, 1, 1); // 3 × 0,5 + 1 × 1 = 2,5

test("grille réel : réglage gridLive coupé par défaut", () => {
  assert.equal(loadPerpsConfig({}).gridLive, false);
  assert.equal(loadPerpsConfig({ gridLive: "oui" }).gridLive, false);
  assert.equal(loadPerpsConfig({ gridLive: true }).gridLive, true);
});

test("grille réel : taille du directeur — cassure complète (trou d'1 ATR compris) ≤ 2 % du capital", () => {
  assert.equal(EDGE, 2.5);
  const r = gridSize({ ...SZ, edge: EDGE });
  assert.ok("unitSz" in r, JSON.stringify(r));
  // Σ distances = 2 + 1,5 + 1 = 4,5 ; + 3 × 1 ATR = 7,5 → 7,5 % par $ ; u = 2 ÷ 0,075 = 26,7 $ → 0,26 jeton
  assert.equal(r.unitSz, 0.26);
  assert.ok(r.breakLossUsd <= GRID_LIVE.breakPct * SZ.capital + 1e-9 && r.breakLossUsd > 1.9, String(r.breakLossUsd));
  // plafond 2/n × capital
  const cap = gridSize({ ...SZ, step: 0.1, n: 1, atr: 0.1, edge: gridEdge(0.1, 1, 1, 0.1) });
  assert.ok("unitSz" in cap && cap.unitUsd <= 200 + 1e-9 && cap.unitSz === 2, JSON.stringify(cap));
  // marché sans mesure : demi-taille pendant ses 20 premières grilles
  const x = gridSize({ ...SZ, coin: "XTEN", edge: EDGE });
  assert.ok("unitSz" in x && x.unitSz === 0.13);
  const x2 = gridSize({ ...SZ, coin: "XTEN", gridsDone: 20, edge: EDGE });
  assert.ok("unitSz" in x2 && x2.unitSz === 0.26);
  // refus : sous 10 $, ligne rouge trop proche, n > 3
  assert.match((gridSize({ ...SZ, capital: 20, edge: EDGE }) as { why: string }).why, /minimum/);
  assert.match((gridSize({ ...SZ, redRoomUsd: 2, edge: EDGE }) as { why: string }).why, /ligne rouge/);
  assert.match((gridSize({ ...SZ, n: 4, edge: gridEdge(0.5, 4, 1, 1) }) as { why: string }).why, /invalides/);
});

test("grille réel : levier en marge isolée, liquidation au-delà du bord", () => {
  assert.equal(gridLeverage(0.26, 100, 0.5, 3, EDGE, 100, 20), 1);
  assert.equal(gridLeverage(0.26, 100, 0.5, 3, EDGE, 20, 20), 5);
  assert.equal(gridLeverage(0.26, 100, 0.5, 3, EDGE, 1, 20), null); // marge insuffisante
  assert.equal(gridLeverage(0.26, 100, 0.5, 3, 30, 3, 40), null); // liquidation avant un bord à 30 %
});

const EL = { coin: "SOL", gatePassed: true, paperOk: true, testMaxDd: 0.1, ranging: true, spreadPct: 0.0002, open: [] as { coin: string }[], history: [] as never[], capital: 100, botHasPosition: false, reserve: 5000, now: 1_000 * 3_600_000 };
test("grille réel : conditions d'entrée du directeur", () => {
  assert.equal(gridEligible(EL).ok, true);
  const no = (o: Partial<typeof EL> & Record<string, unknown>, re: RegExp) => { const r = gridEligible({ ...EL, ...o } as never); assert.equal(r.ok, false); assert.match(r.why, re); };
  no({ gatePassed: false }, /porte/);
  no({ paperOk: false }, /papier/);
  no({ testMaxDd: 0.16 }, /pire baisse/);
  no({ testMaxDd: null }, /pire baisse/);
  no({ coin: "ENA" }, /exclu/);
  no({ coin: "ZEC" }, /exclu/);
  no({ ranging: false }, /surplace/);
  no({ spreadPct: 0.0006 }, /écart/);
  no({ botHasPosition: true }, /bot 2/);
  no({ reserve: 100 }, /réserve/);
  no({ reserve: null }, /réserve/);
  no({ open: [{ coin: "ETH" }] }, /au plus 1/);
  const h = (k: number, kind: "open" | "break" | "end", coin = "BTC", pnlUsd?: number, ago = 48) => ({ coin, t: EL.now - ago * 3_600_000 - k, kind, ...(pnlUsd != null ? { pnlUsd } : {}) });
  const twenty = Array.from({ length: 20 }, (_, k) => h(k, "open"));
  assert.equal(gridEligible({ ...EL, open: [{ coin: "ETH" }], history: twenty as never }).ok, true, "après 20 grilles : 2 au plus");
  no({ open: [{ coin: "ETH" }, { coin: "BTC" }], history: twenty as never }, /au plus 2/);
  no({ open: [{ coin: "SOL" }], history: twenty as never }, /déjà ouverte sur ce marché/);
  no({ history: [h(0, "break", "SOL", -1, 23)] as never }, /moins de 24 h/);
  assert.equal(gridEligible({ ...EL, history: [h(0, "break", "SOL", -1, 25)] as never }).ok, true, "cassure il y a 25 h");
  no({ history: [h(0, "break", "ETH", -1, 2), h(1, "break", "BTC", -1, 3)] as never }, /2 cassures/);
  no({ history: [h(0, "end", "ETH", -4.1, 2)] as never }, /4 %/);
});

test("grille réel : cloid déterministe, 128 bits en hexadécimal, distinct par ordre", () => {
  const a = gridCloid("SOL-1", "entry", "long", 1, 1);
  assert.match(a, /^0x[0-9a-f]{32}$/);
  assert.equal(a, gridCloid("SOL-1", "entry", "long", 1, 1));
  const all = new Set([a, gridCloid("SOL-1", "entry", "long", 1, 2), gridCloid("SOL-1", "tp", "long", 1, 1), gridCloid("SOL-1", "entry", "short", 1, 1), gridCloid("SOL-1", "entry", "long", 2, 1), gridCloid("SOL-2", "entry", "long", 1, 1)]);
  assert.equal(all.size, 6);
});

// --- un passage après l'autre ---
const T0 = 2_000 * 3_600_000;
const fresh = () => newGrid({ coin: "SOL", center: 100, step: 0.5, edge: EDGE, n: 3, unitSz: 0.26, holdH: 24, now: T0 });
/** Simule un exécuteur qui pose tout : chaque ordre reçoit un oid. */
// 14/12 v2 : les stops globaux demandés par le passage sont posés aussi (oid 1 = bas, 2 = haut)
const posted = (g: GridLive, a: GridAction[] = []) => ({ ...g, orders: g.orders.map((o, k) => ({ ...o, oid: o.oid ?? 1000 + k })),
  stops: { ...(g.stops ?? {}), ...Object.fromEntries(a.filter((x) => x.kind === "stop").map((x) => (x as { isBuy: boolean; sz: number }).isBuy ? ["buy", { oid: 2, sz: (x as { sz: number }).sz }] : ["sell", { oid: 1, sz: (x as { sz: number }).sz }])) } });
const pose = () => { const r = planGrid(fresh(), { mid: 100, szi: 0, open: [] }, T0); return posted(r.g, r.actions); };
const openOf = (g: GridLive, skip: string[] = [], extra: GridObs["open"] = []): GridObs["open"] =>
  [...g.orders.filter((o) => o.oid != null && !skip.includes(o.cloid)).map((o) => ({ cloid: o.cloid, oid: o.oid!, sz: o.sz, origSz: o.sz, isTrigger: false })),
    ...Object.values(g.stops ?? {}).filter((x) => x && !(extra ?? []).some((e) => e.oid === x.oid)).map((x) => ({ oid: x!.oid, sz: x!.sz, isTrigger: true })), ...(extra ?? [])];
const kinds = (a: GridAction[]) => a.map((x) => x.kind === "place" ? `${x.order.role}:${x.order.side}${x.order.level}@${x.order.px}${x.reduceOnly ? ":r" : ""}` : x.kind === "stop" ? `stop@${x.px}x${x.sz}` : x.kind === "cancel" ? `cancel` : `closeAll:${x.reason}`);

test("grille réel : pose → un stop global de chaque côté (n unités) d'abord, puis n achats et n ventes faiseur", () => {
  const r = planGrid(fresh(), { mid: 100, szi: 0, open: [] }, T0);
  assert.deepEqual(kinds(r.actions), ["stop@97.5x0.78", "stop@102.5x0.78", "entry:long1@99.5", "entry:long2@99", "entry:long3@98.5", "entry:short1@100.5", "entry:short2@101", "entry:short3@101.5"]);
  assert.equal(r.g.orders.length, 6, "ordres notés AVANT l'envoi");
  // passage suivant, rien n'a bougé : aucune action (aucun ordre doublé)
  const g = posted(r.g, r.actions);
  assert.deepEqual(planGrid(g, { mid: 100, szi: 0, open: openOf(g) }, T0 + 60_000).actions, []);
});

test("grille réel : achat exécuté → stop du haut annulé (le bas reste, n unités), ventes annulées, revente un cran plus haut", () => {
  const g = pose();
  const l1 = g.orders.find((o) => o.side === "long" && o.level === 1)!.cloid;
  const r = planGrid(g, { mid: 99.4, szi: 0.26, open: openOf(g, [l1]) }, T0 + 60_000);
  assert.deepEqual(kinds(r.actions), ["cancel", "cancel", "cancel", "cancel", "tp:long1@100:r"]);
  assert.deepEqual(r.g.stops, { sell: { oid: 1, sz: 0.78 } });
  assert.equal(r.g.side, "long");
  assert.deepEqual(r.g.filled, [1]);
});

test("grille réel : revente exécutée → niveau reposé, stop du haut reposé à plat", async () => {
  let g = pose();
  const l1 = g.orders.find((o) => o.side === "long" && o.level === 1)!.cloid;
  let r = planGrid(g, { mid: 99.4, szi: 0.26, open: openOf(g, [l1]) }, T0 + 60_000);
  const ex = await execGrid(r.g, r.actions, { stop: async () => 77, place: async () => 555, cancel: async () => {}, closeAll: async () => { throw new Error("pas attendu"); } });
  g = ex.g;
  assert.equal(g.stops?.sell?.oid, 1);
  assert.equal(g.orders.filter((o) => o.side === "short").length, 0, "ventes annulées");
  const tp = g.orders.find((o) => o.role === "tp")!;
  r = planGrid(g, { mid: 100.1, szi: 0, open: openOf(g, [tp.cloid]) }, T0 + 120_000);
  assert.equal(r.g.side, null);
  assert.deepEqual(r.g.filled, []);
  assert.deepEqual(kinds(r.actions), ["stop@102.5x0.78", "entry:long1@99.5", "entry:short1@100.5", "entry:short2@101", "entry:short3@101.5"]);
});

test("grille réel : cassure, durée maximale → tout fermer", () => {
  const g = pose();
  assert.deepEqual(kinds(planGrid(g, { mid: 97.5, szi: 0, open: openOf(g) }, T0).actions), ["closeAll:grille_cassure"]);
  assert.deepEqual(kinds(planGrid(g, { mid: 102.6, szi: 0, open: openOf(g) }, T0).actions), ["closeAll:grille_cassure"]);
  assert.deepEqual(kinds(planGrid(g, { mid: 100, szi: 0, open: openOf(g) }, T0 + 24 * 3_600_000).actions), ["closeAll:grille_temps"]);
});

test("grille réel : état incertain (position ≠ inventaire, ordres illisibles) → on attend 1 passage, puis tout fermer", () => {
  const g = pose();
  const r1 = planGrid(g, { mid: 100, szi: 0.6, open: openOf(g) }, T0);
  assert.deepEqual(r1.actions, []);
  assert.deepEqual(kinds(planGrid(r1.g, { mid: 100, szi: 0.6, open: openOf(g) }, T0).actions), ["closeAll:grille_incertaine"]);
  const r2 = planGrid(g, { mid: 100, szi: 0, open: null }, T0);
  assert.deepEqual(r2.actions, []);
  assert.deepEqual(kinds(planGrid(r2.g, { mid: 100, szi: 0, open: null }, T0).actions), ["closeAll:grille_incertaine"]);
  // un passage incertain puis un passage normal : le compteur repart de zéro
  const ok = planGrid(r1.g, { mid: 100, szi: 0, open: openOf(g) }, T0);
  assert.equal(ok.g.unsure, 0);
  // exécution partielle d'un achat encore ouvert : comptée, pas d'incertitude
  const l1 = g.orders.find((o) => o.side === "long" && o.level === 1)!;
  const part = (openOf(g) ?? []).map((o) => (o.cloid === l1.cloid ? { ...o, sz: 0.16 } : o));
  assert.equal(planGrid(g, { mid: 99.5, szi: 0.1, open: part }, T0).g.unsure, 0);
});

test("grille réel : réponse perdue → ordre gardé sans oid, retrouvé par son cloid, jamais doublé", async () => {
  const r = planGrid(fresh(), { mid: 100, szi: 0, open: [] }, T0);
  let n = 0;
  let k = 0;
  const ex = await execGrid(r.g, r.actions, { stop: async () => ++k, place: async () => { if (++n === 2) throw new Error("coupure"); return 900 + n; }, cancel: async () => {}, closeAll: async () => {} });
  assert.equal(ex.error, "coupure");
  const lost = ex.g.orders.find((o) => o.side === "long" && o.level === 2)!;
  assert.equal(lost.oid, undefined);
  // l'ordre était bien posé : il est dans les ordres ouverts sous son cloid → reconnu, pas reposé
  const open = [...(openOf(ex.g) ?? []), { cloid: lost.cloid, oid: 4242, sz: 0.26, origSz: 0.26, isTrigger: false }];
  const r2 = planGrid(ex.g, { mid: 100, szi: 0, open }, T0 + 60_000);
  assert.equal(r2.g.orders.find((o) => o.cloid === lost.cloid)!.oid, 4242);
  assert.ok(!r2.actions.some((a) => a.kind === "place" && a.order.side === "long" && a.order.level === 2), "pas de 2e ordre au niveau 2");
});

test("grille réel : stop refusé AVEC une position → tout fermé ; ordre refusé net → oublié", async () => {
  // 14/12 soir : à plat, un stop refusé passe au repli « stop attaché » (test plus bas) ; avec une position, tout est fermé
  let closed = 0;
  const ex = await execGrid(pose(), [{ kind: "stop", px: 97.5, sz: 0.78, isBuy: false }], { stop: async () => { throw new Error("refus"); }, place: async () => 1, cancel: async () => {}, closeAll: async () => { closed++; } });
  assert.equal(ex.end, "stop_refuse");
  assert.equal(closed, 1);
  const r2 = planGrid(fresh(), { mid: 100, szi: 0, open: [] }, T0);
  let k2 = 0;
  const ex2 = await execGrid(r2.g, r2.actions, { stop: async () => ++k2, place: async () => null, cancel: async () => {}, closeAll: async () => {} });
  assert.equal(ex2.g.orders.length, 0);
});

test("grille réel : actions plafonnées par passage, stop jamais coupé", () => {
  assert.ok(GRID_LIVE.maxActions <= 6);
  const r = planGrid(fresh(), { mid: 100, szi: 0, open: [] }, T0);
  assert.ok(r.actions.filter((a) => a.kind !== "stop").length <= GRID_LIVE.maxActions); // 14/12 v2 : les stops ne sont jamais coupés par le plafond
  assert.equal(r.actions.filter((a) => a.kind === "stop").length, 2);
});

test("grille réel : cassure qui coûte plus de 3 % du capital → retour au papier", () => {
  assert.equal(gridBreakTooBig(3.1, 100), true);
  assert.equal(gridBreakTooBig(2, 100), false);
});

test("grille réel : hlPlaceLimit envoie un ordre Alo avec le cloid imposé ; hlOpenOrders lit cloid et taille d'origine", async () => {
  const sent: Record<string, unknown>[] = [];
  const prev = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (String(url).endsWith("/info")) return ok([{ coin: "SOL", oid: 7, isTrigger: false, triggerPx: "0", reduceOnly: false, side: "B", sz: "0.16", origSz: "0.26", limitPx: "99.5", orderType: "Limit", cloid: "0xABC" }]);
    sent.push(body.action.orders[0]);
    return ok({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 31 } }] } } });
  }) as typeof fetch;
  try {
    const SOL: HlAsset = { index: 5, name: "SOL", szDecimals: 2, maxLeverage: 20 };
    const c = gridCloid("SOL-1", "entry", "long", 1, 1);
    assert.equal(await hlPlaceLimit("0x" + "11".repeat(32), SOL, true, 0.26, 99.5, false, c), 31);
    assert.equal(sent[0]!.c, c);
    assert.deepEqual(sent[0]!.t, { limit: { tif: "Alo" } });
    const [o] = await hlOpenOrders("0x" + "ab".repeat(20));
    assert.equal(o!.cloid, "0xabc");
    assert.equal(o!.origSz, 0.26);
  } finally { globalThis.fetch = prev; }
});

// 14/12 soir (relecture du directeur, tour 1) : repli si Hyperliquid refuse un stop « réduire seulement » sans position
test("repli grille : stop refusé à plat → pas de fermeture ; entrées au repos sans stop annulées ; aucune entrée prévue envoyée", async () => {
  const r = planGrid(fresh(), { mid: 100, szi: 0, open: [] }, T0);
  assert.ok(r.actions.filter((a) => a.kind === "stop").every((a) => a.kind === "stop" && a.flat), "stops de pose marqués « à plat »");
  const g = { ...r.g, orders: [...r.g.orders, { cloid: "0xold", role: "entry" as const, side: "long" as const, level: 9, px: 95, sz: 0.26, oid: 4242 }] };
  const canceled: number[] = []; let closed = 0, placed = 0;
  const ex = await execGrid(g, r.actions, { stop: async () => { throw new Error("Reduce only order would increase position"); }, place: async () => ++placed, cancel: async (oid) => { canceled.push(oid); }, closeAll: async () => { closed++; } });
  assert.equal(ex.end, undefined, "la grille reste ouverte");
  assert.equal(closed, 0);
  assert.equal(ex.g.attached, 1);
  assert.equal(placed, 0, "aucune entrée sans stop envoyée");
  assert.deepEqual(canceled, [4242], "l'entrée déjà au repos (sans stop attaché) est annulée");
  assert.equal(ex.g.orders.length, 0);
  // annulation impossible → tout est fermé
  let closed2 = 0;
  const ex2 = await execGrid(g, r.actions, { stop: async () => { throw new Error("refus"); }, place: async () => 1, cancel: async () => { throw new Error("coupure"); }, closeAll: async () => { closed2++; } });
  assert.equal(ex2.end, "stop_refuse"); assert.equal(closed2, 1);
});
test("repli grille : à plat, chaque entrée porte son stop au bord ; position (même partielle) → stop global de son côté d'abord", () => {
  const g0 = { ...fresh(), attached: 1 as const };
  const r = planGrid(g0, { mid: 100, szi: 0, open: [] }, T0);
  assert.equal(r.actions.filter((a) => a.kind === "stop").length, 0, "à plat : aucun stop global (refusé par Hyperliquid)");
  const places = r.actions.filter((a) => a.kind === "place") as Extract<GridAction, { kind: "place" }>[];
  assert.equal(places.length, 6);
  for (const a of places) assert.equal(a.slPx, a.order.side === "long" ? 100 - EDGE : 100 + EDGE, "stop attaché au bord de son côté");
  // achat à moitié exécuté (Hyperliquid ne pose le stop attaché qu'à l'exécution complète) : le stop global part en premier
  const g = posted(r.g);
  const l1 = g.orders.find((o) => o.side === "long" && o.level === 1)!;
  const open = openOf(g).map((o) => (o.cloid === l1.cloid ? { ...o, sz: 0.13, origSz: 0.26 } : o));
  const r2 = planGrid(g, { mid: 99.5, szi: 0.13, open }, T0 + 60_000);
  assert.equal(r2.actions[0]!.kind, "stop");
  const st = r2.actions[0] as Extract<GridAction, { kind: "stop" }>;
  assert.equal(st.isBuy, false); assert.equal(st.px, 100 - EDGE); assert.ok(!st.flat, "position ouverte : un refus fermera tout");
});

test("hlPlaceLimit avec stop attaché : regroupement normalTpsl, stop « réduire seulement » opposé ; stop refusé → entrée retirée", async () => {
  const sent: Record<string, unknown>[] = [];
  let childErr = false;
  const prev = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push(body.action);
    const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (body.action.type === "cancel") return ok({ status: "ok", response: { type: "cancel", data: { statuses: ["success"] } } });
    return ok({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 31 } }, childErr ? { error: "Invalid TP/SL price." } : "waitingForFill"] } } });
  }) as typeof fetch;
  try {
    const SOL: HlAsset = { index: 5, name: "SOL", szDecimals: 2, maxLeverage: 20 };
    const c = gridCloid("SOL-1", "entry", "long", 1, 1);
    assert.equal(await hlPlaceLimit("0x" + "11".repeat(32), SOL, true, 0.26, 99.5, false, c, 97.5), 31);
    const a = sent[0]! as { grouping: string; orders: Record<string, any>[] };
    assert.equal(a.grouping, "normalTpsl");
    assert.equal(a.orders.length, 2);
    assert.equal(a.orders[0]!.c, c);
    assert.equal(a.orders[1]!.b, false); assert.equal(a.orders[1]!.r, true);
    assert.deepEqual(a.orders[1]!.t, { trigger: { isMarket: true, triggerPx: "97.5", tpsl: "sl" } });
    childErr = true; sent.length = 0;
    assert.equal(await hlPlaceLimit("0x" + "11".repeat(32), SOL, true, 0.26, 99.5, false, c, 97.5), null, "stop attaché refusé → entrée retirée");
    assert.equal((sent[1] as { type: string }).type, "cancel");
    sent.length = 0;
    assert.equal(await hlPlaceLimit("0x" + "11".repeat(32), SOL, true, 0.26, 99.5, false, c, 99.9), null, "stop du mauvais côté : rien n'est envoyé");
    assert.equal(sent.length, 0);
    childErr = false; sent.length = 0;
    await hlPlaceLimit("0x" + "11".repeat(32), SOL, true, 0.26, 99.5, false, c);
    assert.equal((sent[0] as { grouping: string }).grouping, "na", "sans stop attaché : inchangé");
  } finally { globalThis.fetch = prev; }
});

// 20/12 (tour 3) : closeAll des grilles. Avant : tous les ordres annulés (stops compris) PUIS fermeture au marché ; un refus ou une
// exécution partielle (IOC sur carnet mince) laissait la position sans stop, et la grille était oubliée (fermeture partielle = « fermée »).
import { gridCloseAll, type GridCloseIo } from "../supabase/functions/pulse/engine/grilleReel.ts";
function closeSim(o: { fill: number | "refus"; size?: number }) {
  const log: string[] = [];
  const orders = [{ coin: "SOL", oid: 1, isTrigger: false }, { coin: "SOL", oid: 2, isTrigger: true }, { coin: "ETH", oid: 3, isTrigger: true }];
  let size = o.size ?? 3;
  const io: GridCloseIo = {
    openOrders: async () => orders.filter((x) => !log.includes(`cancel ${x.oid}`)),
    cancel: async (oid) => { log.push(`cancel ${oid}`); },
    position: async () => (size > 0 ? { size, side: "long" as const } : null),
    marketClose: async (sz) => { if (o.fill === "refus") throw new Error("refusé"); log.push(`close ${sz}`); const f = Math.min(sz, o.fill); size = Math.round((size - f) * 100) / 100; return { size: f }; },
  };
  return { io, log };
}
test("grille closeAll : exécution complète → entrées annulées, fermeture, puis stops annulés", async () => {
  const { io, log } = closeSim({ fill: 3 });
  await gridCloseAll("SOL", 2, io);
  assert.deepEqual(log, ["cancel 1", "close 3", "cancel 2"]); // l'ordre ETH n'est jamais touché
});
test("grille closeAll : fermeture partielle → exception (grille suivie) et stop gardé", async () => {
  const { io, log } = closeSim({ fill: 1 });
  await assert.rejects(gridCloseAll("SOL", 2, io), /partielle, reste 2/);
  assert.ok(!log.includes("cancel 2"), "le stop protège encore le reste");
});
test("grille closeAll : fermeture refusée → exception et stop gardé", async () => {
  const { io, log } = closeSim({ fill: "refus" });
  await assert.rejects(gridCloseAll("SOL", 2, io), /refusé/);
  assert.deepEqual(log, ["cancel 1"]);
});
test("grille closeAll : à plat → tout annulé, aucun ordre au marché", async () => {
  const { io, log } = closeSim({ fill: 0, size: 0 });
  await gridCloseAll("SOL", 2, io);
  assert.deepEqual(log, ["cancel 1", "cancel 2"]);
});
