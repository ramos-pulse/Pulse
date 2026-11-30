import { test } from "node:test";
import assert from "node:assert/strict";
import { backtestSetup, describeSetup, needsFunding, sanitizeSetup, setupExit, setupSignal, type RetournementParams } from "../supabase/functions/pulse/engine/setups.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";
import { FAMILIES, randomCandidate, seeded, type Market } from "../supabase/functions/pulse/engine/research.ts";

const T0 = 1_790_000_000_000, H = 3_600_000;
/** Marché calme (±0,2 %), puis un V : chute de `drop` % en 4 bougies (volume ×vol), et remontée régulière de `up` % par bougie. */
function vSeries(opts: { calm?: number; drop?: number; up?: number; upBars?: number; vol?: number; flip?: boolean } = {}): Candle[] {
  const { calm = 240, drop = 6, up = 1.2, upBars = 8, vol = 4, flip = false } = opts;
  const out: Candle[] = []; let p = 100;
  const push = (r: number, v = 1000) => { const o = p, c = o * (1 + (flip ? -r : r)); out.push({ t: T0 + out.length * H, o, h: Math.max(o, c) * 1.001, l: Math.min(o, c) * 0.999, c, v }); p = c; };
  for (let i = 0; i < calm; i++) push(0.002 * Math.sin(i));
  for (let i = 0; i < 4; i++) push(-drop / 400, i === 3 ? 1000 * vol : 1000);
  for (let i = 0; i < upBars; i++) push(up / 100);
  return out;
}
const P: RetournementParams = { look: 12, drop: 4, reclaim: 0.382, tgt: 1, hold: 12 };

test("retournement : jamais au creux ; entrée à la PREMIÈRE clôture au-delà de 38,2 % de reprise, stop sous le creux, objectif au sommet d'avant", () => {
  const c = vSeries();
  const lowAt = 243; // dernière bougie de chute
  for (let k = lowAt + 1; k <= lowAt + 2; k++) assert.equal(setupSignal("retournement", c.slice(0, k), false, P).side, null, `pas d'achat au creux (${k})`);
  // trouve la première bougie qui donne le signal
  let first = -1; for (let k = lowAt + 2; k <= c.length; k++) if (setupSignal("retournement", c.slice(0, k), false, P).side) { first = k; break; }
  assert.ok(first > 0, "un signal finit par venir");
  const s = setupSignal("retournement", c.slice(0, first), false, P);
  assert.equal(s.side, "long");
  const win = c.slice(first - 1 - P.look, first - 1), low = Math.min(...win.map((x) => x.l)), high = Math.max(...win.slice(0, win.findIndex((x) => x.l === low)).map((x) => x.h));
  assert.ok(s.stop < low && s.stop > low * 0.99, "stop juste sous le creux");
  assert.ok(Math.abs(s.target! - high) < 1e-9, "objectif : sommet d'avant la chute");
  assert.ok(s.price >= low + 0.382 * (high - low), "reprise confirmée");
  assert.equal(setupSignal("retournement", c.slice(0, first + 1), false, P).side, null, "pas de 2e entrée sur le même V");
});

test("retournement : chute trop petite, pause au fond, volume ordinaire → rien ; V inversé = short en perps seulement", () => {
  const small = vSeries({ drop: 0.3, up: 0.3 });
  for (let k = 245; k <= small.length; k++) assert.equal(setupSignal("retournement", small.slice(0, k), false, P).side, null);
  // pause au fond : 10 bougies plates après la chute, puis la reprise
  const c = vSeries({ upBars: 0 }); let p = c.at(-1)!.c;
  for (let i = 0; i < 10; i++) c.push({ t: T0 + c.length * H, o: p, h: p * 1.001, l: p * 0.999, c: p, v: 1000 });
  for (let i = 0; i < 8; i++) { const o = p; p = o * 1.012; c.push({ t: T0 + c.length * H, o, h: p * 1.001, l: o * 0.999, c: p, v: 1000 }); }
  for (let k = 255; k <= c.length; k++) assert.equal(setupSignal("retournement", c.slice(0, k), false, P).side, null, `pause au fond (${k})`);
  // « V étendu » (pause: 1) : la même pause est acceptée, une seule entrée
  const ext = Array.from({ length: c.length - 254 }, (_, i) => setupSignal("retournement", c.slice(0, 255 + i), false, { ...P, pause: 1 }).side).filter(Boolean);
  assert.deepEqual(ext, ["long"], "V étendu : pause acceptée");
  // volume : le V standard a un pic ×4 au creux ; exigé ×5 → rien, ×3 → signal
  const v = vSeries();
  const any = (q: RetournementParams) => Array.from({ length: v.length - 244 }, (_, i) => setupSignal("retournement", v.slice(0, 245 + i), false, q).side).some(Boolean);
  assert.equal(any({ ...P, volMult: 5 }), false); assert.equal(any({ ...P, volMult: 3 }), true);
  // V inversé (envolée puis rechute)
  const top = vSeries({ flip: true });
  const sides = (allow: boolean) => Array.from({ length: top.length - 244 }, (_, i) => setupSignal("retournement", top.slice(0, 245 + i), allow, P).side).filter(Boolean);
  assert.deepEqual(sides(false), [], "le spot ne vend jamais à découvert");
  assert.deepEqual(sides(true), ["short"]);
});

test("retournement : nettoyage, sortie, description, funding, exploration par le chercheur", () => {
  assert.equal(sanitizeSetup("retournement", { look: 12, drop: 4, reclaim: 0.6, tgt: 0.5, hold: 12 }), null, "objectif sous le niveau d'entrée : refusé");
  assert.deepEqual(sanitizeSetup("retournement", { look: 12.4, drop: 4, reclaim: 0.382, tgt: 1, hold: 12, volMult: 0, fund: 0 }), { look: 12, drop: 4, reclaim: 0.382, tgt: 1, hold: 12 });
  assert.equal((sanitizeSetup("retournement", { ...P, pause: 1 }) as RetournementParams).pause, 1);
  assert.match(describeSetup("retournement", { ...P, pause: 1 }, "spot"), /V étendu/);
  assert.equal(setupExit("retournement", vSeries(), "long", P, 12, 0), "retournement_temps");
  assert.equal(setupExit("retournement", vSeries(), "long", P, 11, 0), null);
  assert.match(describeSetup("retournement", P, "perps"), /retournement en V : mouvement ≥ 4 ATR en 12 bougies.*38 % sont repris/);
  assert.equal(needsFunding("retournement", { fund: 0.00001 }), true); assert.equal(needsFunding("retournement", P), false); assert.equal(needsFunding("funding", {}), true);
  assert.ok(FAMILIES.spot.includes("retournement") && FAMILIES.perps.includes("retournement"));
  const spot: Market = { name: "Spot X", product: "X", symbol: "X", kind: "spot", interval: "1h", feePct: 0.003, hourlyCost: 0, cap: 1 } as unknown as Market;
  const rnd = seeded(7);
  for (let i = 0; i < 400; i++) { const c = randomCandidate(rnd, spot, false, true); if (c.family === "retournement") assert.ok(!Number((c.params as { fund?: number }).fund), "pas de funding en spot"); }
});

test("retournement : backtest sur des V répétés → gagnant, frais compris", () => {
  const c: Candle[] = []; let p = 100;
  const push = (r: number, v = 1000) => { const o = p, x = o * (1 + r); c.push({ t: T0 + c.length * H, o, h: Math.max(o, x) * 1.001, l: Math.min(o, x) * 0.999, c: x, v }); p = x; };
  for (let k = 0; k < 12; k++) { for (let i = 0; i < 60; i++) push(0.002 * Math.sin(i)); for (let i = 0; i < 4; i++) push(-0.015, i === 3 ? 4000 : 1000); for (let i = 0; i < 8; i++) push(0.009); }
  const r = backtestSetup("retournement", c, P, { allowShort: false, feePct: 0.001, hourlyCost: 0, leverageCap: 1, partial: "breakeven", minEdge: 0.008 });
  assert.ok(r.trades >= 5, `trades : ${r.trades}`);
  assert.ok(r.returnPct > 0 && r.winRate > 50, `rendement ${r.returnPct} %, ${r.winRate} % gagnants`);
});
