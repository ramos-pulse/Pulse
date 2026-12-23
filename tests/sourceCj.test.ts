// 23/12 (séance groupée, technicien) : source C-J (retour après cascade) et son rejeu apparié à un témoin. Prix et montants inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CJ, HOUR, cjScan, cjSource, type LiqHour } from "../supabase/functions/pulse/engine/sourceCj.ts";
import { CJ_GATE, cjVerdict, fixedTradeR, replayCj, type CjTrade } from "../supabase/functions/pulse/engine/rejeuCj.ts";
import type { SourceCandle } from "../supabase/functions/pulse/engine/sources.ts";

const T0 = Date.UTC(2026, 0, 1);
// marché calme (bougies 100 ± 0,5, 10 000 de longs liquidés par heure) avec des cascades de longs à des heures données
function market(n: number, casc: Record<number, number>, bounce = true): { candles: SourceCandle[]; liq: LiqHour[] } {
  const candles: SourceCandle[] = [], liq: LiqHour[] = [];
  for (let i = 0; i < n; i++) {
    const t = T0 + i * HOUR, r = casc[i];
    if (r) candles.push({ t, o: 100, h: 100.2, l: 97, c: 98 });
    else if (bounce && casc[i - 1]) candles.push({ t, o: 98, h: 102, l: 97.9, c: 101 }); // le retour
    else candles.push({ t, o: 100, h: 100.5, l: 99.5, c: 100 });
    liq.push({ t, long_usd: r ? r * 10_000 : 10_000, short_usd: r ? 1_000 : 10_000 });
  }
  return { candles, liq };
}
const C: Record<number, number> = { 800: 5, 848: 6, 896: 7, 944: 8, 992: 9, 1040: 10, 1088: 11, 1136: 12, 1184: 20, 1232: 4 };

test("C-J : seule une cascade du quart supérieur des cascades connues donne un signal, longs liquidés → long", () => {
  const { candles, liq } = market(1300, C);
  const s = cjScan(candles, liq);
  assert.deepEqual(s.map((x) => (x.at - T0) / HOUR), [1184], "les 8 premières servent d'historique ; 4× la base reste sous le 3e quartile");
  assert.equal(s[0]!.side, "long"); assert.equal(s[0]!.entry, 98);
  assert.ok(s[0]!.stop < 97, "stop au-delà du bas de la cascade");
});

test("C-J : rien ne lit le futur (données ajoutées après une heure → mêmes signaux avant elle)", () => {
  const a = market(1190, C), b = market(1300, { ...C, 1250: 50 });
  const sa = cjScan(a.candles, a.liq), sb = cjScan(b.candles, b.liq).filter((x) => x.at <= a.candles.at(-1)!.t);
  assert.deepEqual(sb, sa);
});

test("C-J : bougie verte pendant des longs liquidés, ou côté non dominant → pas de cascade", () => {
  const { candles, liq } = market(1300, C);
  const i = 1184; candles[i] = { ...candles[i]!, c: 100.1 };
  assert.equal(cjScan(candles, liq).length, 0);
  const m2 = market(1300, C); m2.liq[i] = { ...m2.liq[i]!, short_usd: m2.liq[i]!.long_usd };
  assert.equal(cjScan(m2.candles, m2.liq).length, 0);
});

test("source cj : signal seulement si la dernière bougie close est la cascade, avec la sortie fixe figée", () => {
  const { candles, liq } = market(1300, C);
  assert.equal(cjSource.signal("AAA", candles.slice(0, 1185), { liq }) ?.side, "long");
  const s = cjSource.signal("AAA", candles.slice(0, 1185), { liq })!;
  assert.equal(s.source, "cj"); assert.equal(s.targetR, CJ.targetR); assert.equal(s.maxBars, CJ.maxBars); assert.equal(s.event, `cascade-${T0 + 1184 * HOUR}`);
  assert.equal(cjSource.signal("AAA", candles.slice(0, 1186), { liq }), null);
  assert.equal(cjSource.signal("AAA", candles.slice(0, 1185)), null, "sans liquidations : rien");
});

test("rejeu : sortie fixe sur les bougies suivantes, trou → non jugé, frais ×2 comptés", () => {
  const { candles } = market(1300, C);
  const w = fixedTradeR(candles, 1184, "long", 0.0007)!;
  assert.equal(w.why, "objectif"); assert.ok(w.r < CJ.targetR && w.r > CJ.targetR - 0.5, `R net ${w.r}`);
  const gap = candles.filter((_, i) => i !== 1186);
  assert.equal(fixedTradeR(gap, 1184, "long", 0.0007), null);
});

test("rejeu apparié : le témoin est pris à la même heure sur les marchés sans cascade", () => {
  const A = market(1300, C), B = market(1300, {}), D = market(1300, { 1184: 30 }, false);
  const ts = replayCj({ AAA: A, BBB: B, DDD: D }, 0.0007);
  const a = ts.find((x) => x.asset === "AAA")!;
  assert.ok(a, "signal de AAA rejoué");
  assert.equal(a.nWitness, 1, "BBB seul : DDD a une cascade candidate à la même heure");
  assert.ok(a.witness! < a.r, "le témoin calme ne profite pas du retour");
});

test("verdict : les six conditions du directeur, toutes nécessaires", () => {
  const mk = (i: number, r: number, regime: "haussier" | "baissier"): CjTrade => ({ asset: "A", side: "long", at: T0 + i * 12 * HOUR, r, witness: r - 0.2, nWitness: 3, regime, why: "x" });
  const good = Array.from({ length: 60 }, (_, i) => mk(i, i % 3 === 0 ? -1 : 1, i % 2 ? "haussier" : "baissier"));
  const v = cjVerdict(good);
  assert.equal(v.pass, true, JSON.stringify(v.ok)); assert.ok(v.perWeek >= CJ_GATE.minPerWeek);
  assert.equal(cjVerdict(good.slice(0, 40)).ok.trades, false);
  assert.equal(cjVerdict(good.map((x) => ({ ...x, witness: x.r - 0.05 }))).ok.temoin, false);
  assert.equal(cjVerdict(good.map((x) => (x.regime === "baissier" ? { ...x, r: -1 } : x))).ok.baissier, false);
  assert.equal(cjVerdict(good.map((x, i) => ({ ...x, at: T0 + i * 7 * 86_400_000 }))).ok.frequence, false);
});

test("script du run : dates lues dans les formats de psql et de la ligne de commande", async () => {
  const { tOf } = await import("../scripts/rejeu-cj.ts");
  assert.equal(tOf("2026-12-21"), Date.UTC(2026, 11, 21));
  assert.equal(tOf("2025-07-28 00:00:00+00"), Date.UTC(2025, 6, 28));
  assert.equal(tOf("2025-07-28T01:00:00Z"), Date.UTC(2025, 6, 28, 1));
});
