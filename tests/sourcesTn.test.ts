// 23/12 (T-N, séance ponctuelle) : sources actives, SPRT par source, sortie fixe, source D-P et circuit papier. Prix inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sourcesActives, SOURCES_ACTIVES, SPRT, sprtStep, sourceLive } from "../supabase/functions/pulse/engine/selection.ts";
import { fixedR, fixedExitOnCandles, type Source, type SourceCandle } from "../supabase/functions/pulse/engine/sources.ts";
import { dpDetect } from "../supabase/functions/pulse/engine/sourceDp.ts";
import { paperStep } from "../supabase/functions/pulse/engine/sourcesPapier.ts";

const H = 3_600_000;
const k = (t: number, o: number, h: number, l: number, c: number, v = 1): SourceCandle => ({ t, o, h, l, c, v });

test("T-N : liste des sources VIDE par défaut, réglage lu prudemment", () => {
  assert.deepEqual(SOURCES_ACTIVES, []);
  assert.deepEqual(sourcesActives(undefined), []);
  assert.deepEqual(sourcesActives({ id: "dp" }), [], "pas une liste");
  assert.deepEqual(sourcesActives([{ id: "dp", etat: "papier" }, { id: "dp", etat: "normal" }, { id: "zz", etat: "papier" }, { id: "cj", etat: "réel" }, { id: "cj", etat: "mini" }]),
    [{ id: "dp", etat: "papier" }, { id: "cj", etat: "mini" }], "doublon, source inconnue et état illisible ignorés");
});

test("T-N : SPRT du directeur (0 contre +0,4 R, σ 1,37) : arrêt à Σ(R − 0,2) ≤ −7,3 R, puis figé", () => {
  assert.equal(SPRT.stopAt, -7.3); assert.equal(SPRT.k, 0.2);
  let st = undefined as ReturnType<typeof sprtStep> | undefined;
  for (let i = 0; i < 6; i++) st = sprtStep(st, -1, 0);
  assert.equal(st!.verdict, "continuer", "−7,2 R : on continue");
  st = sprtStep(st, -1, 5);
  assert.equal(st.verdict, "arreter"); assert.equal(st.n, 7); assert.equal(st.at, 5);
  const after = sprtStep(st, 3, 9);
  assert.deepEqual(after, st, "arrêtée : un gain ne relance rien");
  let w = undefined as ReturnType<typeof sprtStep> | undefined;
  for (let i = 0; i < 16; i++) w = sprtStep(w, 1, 0);
  assert.equal(w!.verdict, "continuer");
  w = sprtStep(w, 1, 0);
  assert.equal(w.verdict, "accepter", "+13,6 R ≥ +13 R");
  assert.equal(sprtStep(w, -1, 0).verdict, "accepter", "accepter reste acquis (le passage d'état reste une décision)");
});

test("T-N : une source ne passe un ordre réel ni en papier, ni après un arrêt SPRT", () => {
  assert.equal(sourceLive({ id: "dp", etat: "papier" }, undefined), false);
  assert.equal(sourceLive({ id: "dp", etat: "mini" }, undefined), true);
  assert.equal(sourceLive({ id: "dp", etat: "normal" }, { n: 7, sumR: -7, s: -8.4, verdict: "arreter" }), false);
});

test("T-N : résultat net en R avec frais ×2, sortie fixe sur bougies (stop d'abord si les deux sont touchés)", () => {
  assert.ok(Math.abs(fixedR("long", 100, 99, 102, 0.0007)! - 1.72) < 1e-9);
  assert.ok(Math.abs(fixedR("short", 100, 101, 102, 0.0007)! + 2.28) < 1e-9);
  assert.equal(fixedR("long", 100, 101, 102, 0.0007), null, "stop du mauvais côté");
  const p = { side: "long" as const, stop: 99, target: 102, openedAt: 10 * H, maxBars: 3 };
  assert.equal(fixedExitOnCandles(p, [k(9 * H, 100, 103, 98, 100)], H), null, "bougie d'avant l'ouverture ignorée");
  assert.deepEqual(fixedExitOnCandles(p, [k(10 * H, 100, 103, 98, 101)], H), { px: 99, why: "stop_loss", t: 10 * H });
  assert.deepEqual(fixedExitOnCandles(p, [k(10 * H, 100, 102.5, 99.5, 101)], H), { px: 102, why: "objectif", t: 10 * H });
  assert.deepEqual(fixedExitOnCandles(p, [k(10 * H, 100, 101, 99.5, 100), k(11 * H, 100, 101, 99.5, 100.4)], H), null);
  assert.deepEqual(fixedExitOnCandles(p, [k(10 * H, 100, 101, 99.5, 100), k(11 * H, 100, 101, 99.5, 100.4), k(12 * H, 100, 101, 99.5, 100.6)], H), { px: 100.6, why: "temps", t: 13 * H });
});

function spikeWin(lastRed: boolean): SourceCandle[] {
  const w: SourceCandle[] = [];
  for (let i = 0; i < 25; i++) w.push(k(i * H, 100, 100.5, 99.5, 100, 1));
  w.push(k(25 * H, 100, 106, 100, 105.5, 6)); // pic de volume haussier (×6)
  w.push(lastRed ? k(26 * H, 105.5, 105.8, 102, 102.4, 2) : k(26 * H, 105.5, 106.2, 104.8, 106, 2));
  return w;
}

test("T-N : source D-P = contre-pied du pic (bougie opposée au-delà du milieu), stop au-delà de l'extrême", () => {
  const d = dpDetect(spikeWin(true), () => "long")!;
  assert.equal(d.side, "short"); assert.equal(d.stop, 106); assert.equal(d.entry, 102.4); assert.equal(d.event, `pic-${25 * H}`);
  assert.equal(dpDetect(spikeWin(false), () => "long"), null, "pas de bougie opposée : rien");
  assert.equal(dpDetect(spikeWin(true), () => null), null, "le pic doit donner un signal volume du moteur");
});

const fake = (side: "long" | "short" | null, asset = "SOL"): Source => ({ id: "dp", signal: (a, c) => side ? { source: "dp", asset: a, side, entry: c.at(-1)!.c, stop: side === "long" ? c.at(-1)!.c - 1 : c.at(-1)!.c + 1, targetR: 2, maxBars: 3, at: c.at(-1)!.t } : null });

test("T-N : circuit papier — ouvre, juge, compte le SPRT ; liste vide = rien ; règles communes appliquées", () => {
  const act = [{ id: "dp", etat: "papier" as const }];
  const c1 = [k(0, 100, 100.5, 99.5, 100), k(H, 100, 100.5, 99.5, 100)];
  assert.equal(paperStep(undefined, [], [{ source: fake("long"), asset: "SOL", ivMs: H, candles: c1 }], [], 2 * H, () => 0.0007).st.open.length, 0, "aucune source active : rien");
  assert.equal(paperStep(undefined, act, [{ source: fake("long"), asset: "SOL", ivMs: H, candles: c1 }], [{ asset: "SOL", side: "short" }], 2 * H, () => 0.0007).st.open.length, 0, "marché déjà tenu par le bot");
  const a = paperStep(undefined, act, [{ source: fake("long"), asset: "SOL", ivMs: H, candles: c1 }], [], 2 * H, () => 0.0007);
  assert.equal(a.st.open.length, 1); assert.equal(a.st.open[0]!.target, 102); assert.equal(a.st.open[0]!.openedAt, 2 * H);
  const again = paperStep(a.st, act, [{ source: fake("long"), asset: "SOL", ivMs: H, candles: c1 }], [], 2 * H + 60_000, () => 0.0007);
  assert.equal(again.st.open.length, 1, "même bougie close : pas de 2e lecture");
  const eth = paperStep(a.st, act, [{ source: fake("long", "ETH"), asset: "ETH", ivMs: H, candles: [...c1, k(2 * H, 100, 100.5, 99.5, 100)] }], [], 2 * H + 120_000, () => 0.0007);
  assert.equal(eth.st.open.length, 1, "une position par côté et par heure, toutes sources confondues");
  const c2 = [...c1, k(2 * H, 100, 102.3, 99.8, 102)];
  const b = paperStep(a.st, act, [{ source: fake(null), asset: "SOL", ivMs: H, candles: c2 }], [], 3 * H, () => 0.0007);
  assert.equal(b.st.open.length, 0); assert.equal(b.st.closed.length, 1);
  assert.equal(b.st.closed[0]!.why, "objectif"); assert.ok(Math.abs(b.st.closed[0]!.r - 1.72) < 1e-9);
  assert.equal(b.st.sprt.dp!.n, 1); assert.equal(b.st.sprt.dp!.verdict, "continuer");
  const stopped = paperStep({ ...a.st, open: [], sprt: { dp: { n: 7, sumR: -7, s: -8.4, verdict: "arreter" } } }, act, [{ source: fake("long"), asset: "SOL", ivMs: H, candles: c2 }], [], 3 * H, () => 0.0007);
  assert.equal(stopped.st.open.length, 0, "source arrêtée par le SPRT : plus aucun papier");
});
