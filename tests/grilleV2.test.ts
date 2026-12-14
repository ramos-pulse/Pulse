// 14/12 GRILLE EN RÉEL, version 2 (go A de Ramos, étape 3) : passage complet d'une grille sur un faux Hyperliquid qui garde
// les ordres au repos (limites Alo, stop déclencheur, exécutions au prix du niveau), sans réseau. Prix inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GRID_LIVE, gridLiveView, runGridTick, type GridIo, type GridOpenOrder, type GridOrder, type GridTickEnv, type GridTickState, type GridTrade } from "../supabase/functions/pulse/engine/grilleReel.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const MIN = 60_000, H = 3_600_000;
interface Rest { oid: number; cloid?: string; isBuy: boolean; px: number; sz: number; reduceOnly: boolean; trigger?: number; sl?: number }
/** Simulateur d'ordres au repos : un seul marché, position nette, frais faiseur / preneur. */
export class FakeBook {
  mid = 1.02; szi = 0; avg = 0; realized = 0; oid = 100; orders: Rest[] = []; placed: string[] = [];
  loseNextPlace = false; rejectStop = false; rejectFlatStop = false; unreadable = false; closeFails = 0;
  private trade(isBuy: boolean, sz: number, px: number, taker: boolean) {
    const d = isBuy ? 1 : -1;
    if (this.szi !== 0 && Math.sign(this.szi) !== d) {
      const red = Math.min(Math.abs(this.szi), sz);
      this.realized += (px - this.avg) * red * Math.sign(this.szi);
      this.szi += d * red; if (Math.abs(this.szi) < 1e-12) { this.szi = 0; this.avg = 0; }
    } else { this.avg = (this.avg * Math.abs(this.szi) + px * sz) / (Math.abs(this.szi) + sz); this.szi += d * sz; }
    this.realized -= sz * px * (taker ? 0.00045 : 0.00015);
  }
  move(px: number) {
    const from = this.mid; this.mid = px;
    // les ordres sont rencontrés dans l'ordre où le prix les croise (un achat à 0,996 avant un stop à 0,976 dans une baisse)
    const lvl = (o: Rest) => o.trigger ?? o.px;
    for (const o of [...this.orders].sort((a, b) => Math.abs(lvl(a) - from) - Math.abs(lvl(b) - from))) {
      if (o.trigger != null) {
        if (o.isBuy ? px >= o.trigger : px <= o.trigger) { this.orders = this.orders.filter((x) => x !== o); const sz = Math.min(o.sz, Math.abs(this.szi)); if (sz > 0) this.trade(o.isBuy, sz, px, true); }
        continue;
      }
      if (o.isBuy ? px <= o.px : px >= o.px) {
        this.orders = this.orders.filter((x) => x !== o);
        const sz = o.reduceOnly ? Math.min(o.sz, this.szi !== 0 && Math.sign(this.szi) !== (o.isBuy ? 1 : -1) ? Math.abs(this.szi) : 0) : o.sz;
        if (sz > 0) this.trade(o.isBuy, sz, o.px, false);
        if (o.sl != null) this.orders.push({ oid: ++this.oid, isBuy: !o.isBuy, px: o.sl, sz: o.sz, reduceOnly: true, trigger: o.sl }); // stop attaché, posé à l'exécution
      }
    }
  }
  open(): GridOpenOrder[] | null { return this.unreadable ? null : this.orders.map((o) => ({ coin: "X", oid: o.oid, sz: o.sz, origSz: o.sz, isTrigger: o.trigger != null, ...(o.cloid ? { cloid: o.cloid } : {}) })); }
  io(): GridIo {
    return {
      stop: async (px, sz, isBuy) => { if (this.rejectStop || (this.rejectFlatStop && this.szi === 0)) throw new Error("stop refusé"); const oid = ++this.oid; this.orders.push({ oid, isBuy, px, sz, reduceOnly: true, trigger: px }); return oid; },
      place: async (o: GridOrder, isBuy, reduceOnly, sl?: number) => {
        if (isBuy ? o.px >= this.mid : o.px <= this.mid) return null; // Alo : prix déjà franchi → refusé
        if (this.orders.some((x) => x.cloid === o.cloid)) return null; // Hyperliquid refuse un cloid déjà utilisé
        const oid = ++this.oid; this.orders.push({ oid, cloid: o.cloid, isBuy, px: o.px, sz: o.sz, reduceOnly, ...(sl != null ? { sl } : {}) }); this.placed.push(o.cloid);
        if (this.loseNextPlace) { this.loseNextPlace = false; throw new Error("réponse perdue"); }
        return oid;
      },
      cancel: async (oid) => { this.orders = this.orders.filter((x) => x.oid !== oid); },
      closeAll: async () => { if (this.closeFails > 0) { this.closeFails--; throw new Error("fermeture refusée"); } this.orders = []; if (this.szi) this.trade(this.szi < 0, Math.abs(this.szi), this.mid, true); },
    };
  }
}

/** 100 bougies plates autour de 1,02 (ATR ≈ 0,02) : un marché en surplace. */
const flat = (now: number): Candle[] => Array.from({ length: 100 }, (_, i) => ({ t: now - (100 - i) * H, o: 1.02, h: 1.03, l: 1.01, c: 1.02, v: 1000 }));
const PLAN = { id: 42, coin: "X", interval: "1h" as const, params: { n: 3, stepAtr: 0.4, look: 24, maxDrift: 0.3, stopAtr: 1, holdH: 48 }, gatePassed: true, paperOk: true, testMaxDd: 0.08 };
function env(b: FakeBook, now: number, over: Partial<GridTickEnv> = {}): { e: GridTickEnv; trades: GridTrade[]; alerts: string[] } {
  const trades: GridTrade[] = [], alerts: string[] = [];
  const e: GridTickEnv = {
    now, live: true, paused: false, capital: 1000, redRoomUsd: 500, freeMargin: 900, plans: [PLAN], botCoins: [],
    mid: () => b.mid, szi: () => b.szi, openOrders: async () => b.open(), io: () => b.io(),
    candles: async () => flat(now), spreadPct: async () => 0.0002, reserve: async () => 5000,
    asset: async () => ({ szDecimals: 1, maxLeverage: 10 }), setLeverage: async () => {},
    realized: async () => b.realized, record: (t) => trades.push(t), alert: (m) => alerts.push(m), ...over,
  };
  return { e, trades, alerts };
}
const empty = (): GridTickState => ({ grids: [], hist: [], tries: {} });
const T0 = Date.UTC(2026, 11, 16, 12);

test("grille v2 : pose (stops d'abord), un seul côté chargé, crans encaissés, jamais d'ordre doublé, stop ≥ position", async () => {
  const b = new FakeBook(); let st = empty(), now = T0;
  st = (await runGridTick(st, env(b, now).e)).st;
  assert.equal(st.grids.length, 1, "grille posée");
  const g0 = st.grids[0]!;
  assert.equal(b.orders.filter((o) => !o.reduceOnly).length, 2 * g0.n, "n achats et n ventes au repos");
  assert.equal(st.hist.filter((h) => h.kind === "open").length, 1);
  const path = [1.015, 1.01, 1.016, 1.02, 1.024, 1.013, 1.02, 1.026, 1.02, 1.011, 1.018, 1.022];
  let trades: GridTrade[] = [];
  for (const px of path) {
    b.move(px); now += MIN;
    const x = env(b, now); st = (await runGridTick(st, x.e)).st; trades.push(...x.trades);
    const g = st.grids[0]!;
    assert.ok(Math.abs(b.szi) <= g.n * g.unitSz + 1e-9, "inventaire ≤ n unités");
    const stops = b.orders.filter((o) => o.trigger != null);
    if (b.szi !== 0) { assert.equal(stops.length, 1, "un stop global quand une position est ouverte"); assert.ok(stops[0]!.sz >= Math.abs(b.szi) - 1e-9 && Math.abs(stops[0]!.sz - g.n * g.unitSz) < 1e-9, "stop = n unités, couvre toute la position"); }
    else assert.equal(stops.length, 2, "à plat : un stop de chaque côté");
    const resting = b.orders.filter((o) => !o.reduceOnly);
    if (b.szi > 0) assert.ok(resting.every((o) => o.isBuy), "un seul côté chargé (achats seulement quand long)");
    if (b.szi < 0) assert.ok(resting.every((o) => !o.isBuy));
  }
  assert.equal(new Set(b.placed).size, b.placed.length, "aucun cloid envoyé deux fois");
  const crans = trades.filter((t) => t.reason === "grille_cran");
  assert.ok(crans.length >= 2, `crans encaissés : ${crans.length}`);
  assert.ok(crans.every((t) => (t.pnlUsd ?? 0) > 0));
});

test("grille v2 : krach à travers l'échelle → stop chez Hyperliquid, grille fermée, cassure inscrite, marché bloqué 24 h", async () => {
  const b = new FakeBook(); let st = empty(), now = T0;
  st = (await runGridTick(st, env(b, now).e)).st;
  const g = st.grids[0]!;
  for (const px of [1.012, 1.004, 0.998]) { b.move(px); now += MIN; st = (await runGridTick(st, env(b, now).e)).st; }
  assert.ok(b.szi > 0 && st.grids.length === 1, "3 achats exécutés, grille encore ouverte");
  b.move(g.center - g.edge - 0.01); // le stop global se déclenche entre deux passages
  assert.equal(b.szi, 0, "le stop posé chez Hyperliquid a fermé la position");
  now += MIN; const x = env(b, now);
  st = (await runGridTick(st, x.e)).st;
  assert.equal(st.grids.length, 0, "grille retirée");
  assert.equal(b.orders.length, 0, "plus aucun ordre au repos");
  const cut = x.trades.find((t) => t.reason === "grille_cassure");
  assert.ok(cut && (cut.pnlUsd ?? 0) < 0, "cassure inscrite avec sa perte");
  assert.ok(-(cut!.pnlUsd ?? 0) <= GRID_LIVE.breakPct * 1000 * 1.25, `perte de la cassure bornée (~2 % du capital) : ${cut!.pnlUsd}`);
  assert.equal(st.hist.filter((h) => h.kind === "break").length, 1);
  b.move(1.0); now += 2 * H;
  st = (await runGridTick(st, env(b, now, { candles: async () => flat(now).map((k) => ({ ...k, o: 1.0, h: 1.01, l: 0.99, c: 1.0 })) }).e)).st;
  assert.equal(st.grids.length, 0, "pas de nouvelle grille sur ce marché avant 24 h");
});

test("grille v2 : gridLive coupé → la grille ouverte est fermée (annulations + position au marché) et inscrite", async () => {
  const b = new FakeBook(); let st = empty(), now = T0;
  st = (await runGridTick(st, env(b, now).e)).st;
  b.move(1.011); now += MIN; st = (await runGridTick(st, env(b, now).e)).st;
  assert.ok(b.szi > 0);
  now += MIN; const x = env(b, now, { live: false });
  st = (await runGridTick(st, x.e)).st;
  assert.equal(st.grids.length, 0); assert.equal(b.szi, 0); assert.equal(b.orders.length, 0);
  assert.equal(x.trades.at(-1)?.reason, "grille_arret");
});

test("grille v2 : fermeture refusée → grille gardée, alerte, nouvel essai au passage suivant", async () => {
  const b = new FakeBook(); let st = empty(), now = T0;
  st = (await runGridTick(st, env(b, now).e)).st;
  b.move(1.011); now += MIN; st = (await runGridTick(st, env(b, now).e)).st;
  b.closeFails = 1; now += MIN;
  const x = env(b, now, { live: false });
  st = (await runGridTick(st, x.e)).st;
  assert.equal(st.grids.length, 1, "grille toujours suivie"); assert.ok(x.alerts.length >= 1); assert.ok(b.szi > 0);
  now += MIN; st = (await runGridTick(st, env(b, now, { live: false }).e)).st;
  assert.equal(st.grids.length, 0); assert.equal(b.szi, 0);
});

test("grille v2 : réponse perdue sur un ordre → reconnu par son cloid au passage suivant, jamais doublé", async () => {
  const b = new FakeBook(); b.loseNextPlace = true; let st = empty(), now = T0;
  st = (await runGridTick(st, env(b, now).e)).st;
  for (let i = 0; i < 3; i++) { now += MIN; st = (await runGridTick(st, env(b, now).e)).st; }
  assert.equal(new Set(b.placed).size, b.placed.length);
  const lv = b.orders.filter((o) => !o.reduceOnly).map((o) => `${o.isBuy}|${o.px}`);
  assert.equal(new Set(lv).size, lv.length, "un seul ordre par niveau");
  assert.equal(lv.length, 2 * st.grids[0]!.n);
});

test("grille v2 : pas de pose en pause, si le bot 2 tient ce marché, si le marché tend, ou si le plan est déclassé", async () => {
  const b = new FakeBook();
  for (const over of [{ paused: true }, { botCoins: ["X"] }, { candles: async () => flat(T0).map((k, i) => ({ ...k, o: 1 + i * 0.01, h: 1.01 + i * 0.01, l: 0.99 + i * 0.01, c: 1 + i * 0.01 })) }] as Partial<GridTickEnv>[]) {
    const st = (await runGridTick(empty(), env(b, T0, over).e)).st;
    assert.equal(st.grids.length, 0, JSON.stringify(Object.keys(over)));
  }
  assert.equal((await runGridTick({ ...empty(), demoted: [42] }, env(b, T0).e)).st.grids.length, 0, "plan déclassé");
  assert.equal(b.orders.length, 0, "aucun ordre envoyé");
});

test("grille v2 : une cassure qui coûte plus de 3 % du capital déclasse le plan (plus jamais posé) et alerte", async () => {
  const b = new FakeBook(); let st = empty(), now = T0;
  st = (await runGridTick(st, env(b, now).e)).st;
  for (const px of [1.012, 1.004, 0.998]) { b.move(px); now += MIN; st = (await runGridTick(st, env(b, now).e)).st; }
  b.move(0.80); now += MIN; // trou énorme : le stop s'exécute bien plus bas
  const x = env(b, now, { capital: 100 });
  st = (await runGridTick(st, x.e)).st;
  assert.deepEqual(st.demoted, [42]);
  assert.ok(x.alerts.some((a) => /déclass/i.test(a)));
});

test("vue de l'appli : carte « Grille en réel »", () => {
  const v = gridLiveView(false, null);
  assert.deepEqual(v, { on: false, grids: [], last: [] });
  const g = { id: "X-1", coin: "X", center: 1.02, step: 0.008, edge: 0.044, n: 3, unitSz: 10, startedAt: T0, holdMs: 48 * H, gen: 6, side: "long" as const, filled: [1, 2], orders: [], stops: { sell: { oid: 7, sz: 30 } }, breakLossUsd: 1.5, crans: 2, cranPnl: 0.12, planId: 42 };
  const w = gridLiveView(true, { grids: [g], gridHist: [{ coin: "X", t: T0, kind: "open" }] });
  assert.equal(w.on, true);
  assert.deepEqual(w.grids[0], { coin: "X", planId: 42, center: 1.02, low: 1.02 - 0.044, high: 1.02 + 0.044, n: 3, side: "long", filled: 2, stopPx: 1.02 - 0.044, stops: 1, breakLossUsd: 1.5, crans: 2, cranPnl: 0.12, startedAt: T0, endsAt: T0 + 48 * H });
  assert.equal(w.last.length, 1);
});

import { gridPlanOf } from "../supabase/functions/pulse/engine/grilleReel.ts";
import { GATE } from "../supabase/functions/pulse/engine/selection.ts";
import { GRID_REPLAY_V } from "../supabase/functions/pulse/engine/grid.ts";
test("plans de grille pour le réel : seulement porte v2 + papier + rejeu corrigé, pire baisse lue en fraction", () => {
  const now = T0, P = { n: 3, stepAtr: 0.4, look: 24, maxDrift: 0.3, stopAtr: 1, holdH: 48 };
  const test0 = { gate: GATE.v, gridV: GRID_REPLAY_V, trades: 80, luck: 0.01, maxDrawdownPct: 9, paper: { trades: 20, meanPct: 0.05 } };
  const row = { id: 9, kind: "perps", family: "grille", product: "hl:X", interval: "15m", params: P, verdict: "prometteuse", test: test0, live: null, validated_at: new Date(now - 86_400_000).toISOString(), created_at: new Date(now - 5 * 86_400_000).toISOString() };
  assert.deepEqual(gridPlanOf(row, now), { id: 9, coin: "X", interval: "15m", params: P, gatePassed: true, paperOk: true, testMaxDd: 0.09 });
  assert.equal(gridPlanOf({ ...row, test: { ...test0, gridV: undefined } }, now), null, "jugée avec l'ancien rejeu");
  assert.equal(gridPlanOf({ ...row, verdict: "à surveiller" }, now), null);
  assert.equal(gridPlanOf({ ...row, family: "rebond" }, now), null);
  assert.equal(gridPlanOf({ ...row, live: { failed: true } }, now), null);
  assert.equal(gridPlanOf({ ...row, validated_at: new Date(now - 30 * 86_400_000).toISOString() }, now), null, "trop ancienne");
  assert.equal(gridPlanOf({ ...row, test: { ...test0, paper: { trades: 3, meanPct: 0.1 } } }, now), null, "papier pas fini");
  assert.equal(gridPlanOf({ ...row, test: { ...test0, maxDrawdownPct: undefined } }, now)?.testMaxDd, null, "pire baisse inconnue : gridEligible refusera");
});

test("grille v2, repli : Hyperliquid refuse le stop à plat → la grille tient, jamais une position sans stop, krach arrêté", async () => {
  const b = new FakeBook(); b.rejectFlatStop = true; let st = empty(), now = T0;
  st = (await runGridTick(st, env(b, now).e)).st;
  assert.equal(st.grids.length, 1, "la grille n'est pas fermée");
  assert.equal(st.hist.filter((h) => h.kind === "break").length, 0, "pas comptée comme une cassure");
  now += MIN; st = (await runGridTick(st, env(b, now).e)).st;
  const g = st.grids[0]!;
  assert.equal(g.attached, 1);
  const entries = b.orders.filter((o) => !o.reduceOnly);
  assert.equal(entries.length, 2 * g.n, "entrées reposées");
  assert.ok(entries.every((o) => o.sl != null), "chaque entrée porte son stop attaché");
  for (const px of [1.015, 1.01, 1.016, 1.02, 1.024, 1.013, 1.02, 1.012, 1.004, 0.998]) {
    b.move(px);
    const cover = b.orders.filter((o) => o.trigger != null && (b.szi > 0 ? !o.isBuy : o.isBuy)).reduce((s, o) => s + o.sz, 0);
    assert.ok(b.szi === 0 || cover >= Math.abs(b.szi) - 1e-9, `exécution sans stop à ${px}`);
    now += MIN; st = (await runGridTick(st, env(b, now).e)).st;
  }
  assert.ok(b.szi > 0 && st.grids.length === 1);
  b.move(g.center - g.edge - 0.01);
  assert.equal(b.szi, 0, "le krach est arrêté chez Hyperliquid");
});
