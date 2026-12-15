// 15/12 (pivot P1 du directeur, go A de Ramos 12:35) : famille « désendettement » = chute de l'intérêt ouvert (OI, en pièces)
// + gros mouvement du prix dans l'heure → pari sur une reprise partielle. Données : table hl_oi (0 de débit Hyperliquid).
import { test } from "node:test";
import assert from "node:assert/strict";
import { type Candle } from "../supabase/functions/pulse/engine/strategy.ts";
import { backtestSetup, needsOi, oiFromRows, sanitizeSetup, setupExit, setupSignal, describeSetup, PERPS_ONLY, type DesendParams } from "../supabase/functions/pulse/engine/setups.ts";
import { FAMILIES, randomCandidate, SPACE, describe } from "../supabase/functions/pulse/engine/research.ts";

const H = 3_600_000, Q = 900_000;
const T0 = Date.UTC(2026, 10, 2); // un lundi
/** Bougies calmes (oscillation de ±0,2 autour de 100, ATR ≈ 0,5), puis la dernière bougie `last`. */
function series(n: number, step = H, last?: Partial<Candle>): Candle[] {
  const c: Candle[] = [];
  for (let i = 0; i < n; i++) { const m = 100 + (i % 2 ? 0.2 : -0.2); c.push({ t: T0 + i * step, o: 100, h: Math.max(100, m) + 0.15, l: Math.min(100, m) - 0.15, c: m, v: 100 }); }
  if (last) c[n - 1] = { ...c[n - 1]!, ...last };
  return c;
}
const P: DesendParams = { oiDrop: 0.03, move: 1.5 };
/** Lignes hl_oi (oi_usd = OI en pièces × prix) aux heures h−1 et h, h = ouverture de la dernière bougie. */
const rows = (c: Candle[], coins: [number, number], px: [number, number]) => {
  const h = c.at(-1)!.t;
  return [{ t: new Date(h - H).toISOString(), oi_usd: coins[0] * px[0], px: px[0] }, { t: new Date(h).toISOString(), oi_usd: coins[1] * px[1], px: px[1] }];
};

test("désendettement : OI −5 % en pièces et prix −2 (≥ 1,5 ATR) → long ; stop sous les 2 bougies − 1 ATR ; objectif + 0,5 × |dPx|", () => {
  const c = series(300, H, { o: 100, h: 100.1, l: 97.6, c: 97.9 });
  const oi = oiFromRows(rows(c, [1000, 950], [100, 98]));
  const s = setupSignal("desendettement", c, true, P, { oi });
  assert.equal(s.side, "long", s.reason);
  assert.ok(Math.abs(s.target! - (97.9 + 0.5 * 2)) < 1e-9, `objectif ${s.target}`);
  assert.ok(s.stop < Math.min(c.at(-1)!.l, c.at(-2)!.l) - 0.3 && s.stop > Math.min(c.at(-1)!.l, c.at(-2)!.l) - 1.5, `stop ${s.stop}`);
  // même chose à la hausse → short
  const up = series(300, H, { o: 100, h: 102.4, l: 99.9, c: 102.1 });
  const su = setupSignal("desendettement", up, true, P, { oi: oiFromRows(rows(up, [1000, 950], [100, 102])) });
  assert.equal(su.side, "short", su.reason);
  assert.ok(su.stop > 102.4 && Math.abs(su.target! - (102.1 - 1)) < 1e-9);
  assert.equal(setupSignal("desendettement", up, false, P, { oi: oiFromRows(rows(up, [1000, 950], [100, 102])) }).side, null, "pas de short en spot");
});

test("désendettement : une baisse d'OI en DOLLARS due au seul prix n'est pas un signal (OI converti en pièces)", () => {
  const c = series(300, H, { o: 100, h: 100.1, l: 94.8, c: 95 });
  // OI en pièces constant ; oi_usd chute de 5 % parce que le prix chute de 5 %
  const oi = oiFromRows(rows(c, [1000, 1000], [100, 95]));
  assert.equal(setupSignal("desendettement", c, true, P, { oi }).side, null);
});

test("désendettement : données manquantes, mouvement trop petit, OI pas assez en baisse, 15 min → aucun signal", () => {
  const c = series(300, H, { o: 100, h: 100.1, l: 97.6, c: 97.9 });
  assert.equal(setupSignal("desendettement", c, true, P, {}).side, null, "sans hl_oi");
  assert.equal(setupSignal("desendettement", c, true, P, { oi: oiFromRows(rows(c, [1000, 950], [100, 98]).slice(1)) }).side, null, "ligne h−1 absente");
  assert.equal(setupSignal("desendettement", c, true, P, { oi: oiFromRows(rows(c, [1000, 990], [100, 98])) }).side, null, "OI −1 % seulement");
  assert.equal(setupSignal("desendettement", c, true, P, { oi: oiFromRows(rows(c, [1000, 950], [100, 99.8])) }).side, null, "prix −0,2 seulement");
  const q = series(300, Q, { o: 100, h: 100.1, l: 97.6, c: 97.9 });
  assert.equal(setupSignal("desendettement", q, true, P, { oi: oiFromRows(rows(q, [1000, 950], [100, 98])) }).side, null, "1h seulement");
  // pas de donnée future : une ligne mesurée APRÈS la clôture (h + 1 h) ne sert pas
  const late = rows(c, [1000, 950], [100, 98]).map((r) => ({ ...r, t: new Date(Date.parse(r.t) + H).toISOString() }));
  assert.equal(setupSignal("desendettement", c, true, P, { oi: oiFromRows(late) }).side, null, "ligne future");
});

test("désendettement : sortie au bout de 12 bougies ; backtest → objectif atteint", () => {
  assert.equal(setupExit("desendettement", series(300), "long", P, 11, T0), null);
  assert.equal(setupExit("desendettement", series(300), "long", P, 12, T0), "desendettement_temps");
  // backtest : événement à la bougie 299, reprise à la bougie 300
  const c = series(300, H, { o: 100, h: 100.1, l: 97.6, c: 97.9 });
  const after = { t: c.at(-1)!.t + H, o: 97.9, h: 99.2, l: 97.8, c: 99, v: 100 };
  const r = backtestSetup("desendettement", [...c, after], P, { allowShort: true, feePct: 0.0005, extra: { oi: oiFromRows(rows(c, [1000, 950], [100, 98])) } });
  assert.equal(r.trades, 1);
  assert.equal(r.log[0]!.reason, "objectif");
  assert.ok(r.log[0]!.pnlPct > 0);
});

test("désendettement : réglages bornés, perps 1h seulement, 4 essais, jamais tiré sans hl_oi ni en 15 min", () => {
  assert.deepEqual(sanitizeSetup("desendettement", { oiDrop: 0.05, move: 2 }), { oiDrop: 0.05, move: 2 });
  assert.equal(sanitizeSetup("desendettement", { oiDrop: "x", move: 2 }), null);
  assert.ok(PERPS_ONLY.includes("desendettement"));
  assert.ok(FAMILIES.perps.includes("desendettement") && !FAMILIES.spot.includes("desendettement"));
  assert.deepEqual(SPACE.desendettement, { oiDrop: [0.03, 0.05], move: [1.5, 2] });
  assert.equal(needsOi("desendettement"), true); assert.equal(needsOi("funding"), false);
  const m = { name: "Perps SOL", product: "hl:SOL", symbol: "SOL", kind: "perps" as const, interval: "1h" as const, feePct: 0.0005 };
  let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const fams = (iv: "1h" | "15m", oi: boolean) => new Set([...Array(3000)].map(() => randomCandidate(rnd, { ...m, interval: iv }, false, false, undefined, oi).family));
  assert.ok(fams("1h", true).has("desendettement"), "tirée avec hl_oi en 1h");
  assert.ok(!fams("1h", false).has("desendettement"), "jamais sans hl_oi");
  assert.ok(!fams("15m", true).has("desendettement"), "jamais en 15 min");
  assert.match(describeSetup("desendettement", P, "perps"), /intérêt ouvert/);
  assert.match(describe({ family: "desendettement", params: P, kind: "perps", interval: "1h" }), /intérêt ouvert/);
});
