// 17/12 (séance urgente « débit du chercheur », technicien) : chargement du panier en parallèle borné, écriture des bougies en
// base seulement quand elle est périmée, réglages nouveaux mis en attente au lieu d'arrêter la recherche, puis jugés sur le
// panier aux cycles suivants (simulations reprises). Prix inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MULTI, SIM_CACHE, SIM_TOUCH, cacheStale, evaluateMulti, mapLimit, queuePending, resumeNext, resumePin, simExport, simImport, snapSets, type MultiSet, type ResumeState } from "../supabase/functions/pulse/engine/multimarche.ts";
import { candidateKey, evaluate, randomCandidate, seeded, type Market } from "../supabase/functions/pulse/engine/research.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, Q = 900_000;
const mk = (s: string, iv: "1h" | "15m" = "15m"): Market => ({ name: `Perps ${s}`, product: `hl:${s}`, symbol: s, kind: "perps", interval: iv, feePct: 0.0012, hourlyCost: 0.00002, cap: 3 });
function series(seed: number, n: number, end: number, step = Q): Candle[] {
  const rnd = seeded(seed), c: Candle[] = []; let p = 100;
  for (let i = 0; i < n; i++) { const x = p * Math.exp(Math.sin(i / 120) * 0.004 + (rnd() - 0.5) * 0.016);
    c.push({ t: end - (n - i) * step, o: p, h: Math.max(p, x) * 1.003, l: Math.min(p, x) * 0.997, c: x, v: 1 }); p = x; }
  return c;
}
const viaDb = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("chargement : 11 compléments Hyperliquid de 250 ms en parallèle par 4 → moins de 1 s (avant, l'un après l'autre : 2,75 s), ordre gardé", async () => {
  let inFlight = 0, peak = 0;
  const t0 = performance.now();
  const out = await mapLimit([...Array(11).keys()], MULTI.loadParallel, async (i) => { inFlight++; peak = Math.max(peak, inFlight); await wait(250); inFlight--; return i * 2; });
  const ms = performance.now() - t0;
  assert.deepEqual(out, [...Array(11).keys()].map((i) => i * 2));
  assert.ok(peak <= MULTI.loadParallel, `au plus ${MULTI.loadParallel} à la fois (${peak})`);
  assert.ok(ms < 1000, `chargement ${Math.round(ms)} ms`);
  assert.deepEqual(await mapLimit([], 4, async () => 1), []);
});

test("bougies en base réécrites seulement quand la ligne a plus de MULTI.saveEveryMs (avant : 12 lignes, ~2,9 Mo, à chaque cycle)", () => {
  const c = series(1, 100, 1000 * Q), last = c.at(-1)!.t;
  assert.equal(cacheStale({ candles: c, dirty: true }), true, "chargée en entier chez Hyperliquid : écrite");
  assert.equal(cacheStale({ candles: c, dirty: false, dbLast: last - 10 * H }), false, "rien de nouveau : jamais écrite");
  assert.equal(cacheStale({ candles: c, dirty: true, dbLast: last - Q }), false, "une bougie de plus : gardée en mémoire seulement");
  assert.equal(cacheStale({ candles: c, dirty: true, dbLast: last - MULTI.saveEveryMs }), true, "6 h de retard : réécrite");
});

test("file d'attente des réglages à juger sur le panier : sans doublon, bornée", () => {
  const rnd = seeded(2), a = randomCandidate(rnd, mk("A"), false), b = randomCandidate(rnd, mk("A"), false);
  const q: { c: typeof a; o: string }[] = [];
  assert.equal(queuePending(q, a, "chercheur"), true);
  assert.equal(queuePending(q, { ...a }, "chercheur"), false, "déjà en attente");
  assert.equal(queuePending(q, b, "mathématicien"), true);
  for (let i = 0; i < 10; i++) queuePending(q, randomCandidate(rnd, mk("A"), false), "chercheur");
  assert.equal(q.length, MULTI.pendingMax);
  // un marché avec des réglages en attente est repris, même après le changement de tranche (les simulations, elles, sont refaites)
  const st: ResumeState = resumeNext(undefined, 5, "hl:A|perps|15m", false, [], viaDb(q));
  assert.equal(resumePin(st, 6), "hl:A|perps|15m");
  assert.equal(resumePin(resumeNext(st, 5, "hl:A|perps|15m", false, [], []), 5), null, "file vide et rien de coupé : rotation normale");
  assert.equal(candidateKey(viaDb(st).pending![0]!.c), candidateKey(a), "relu de la base à l'identique");
});

test("simulation réaliste (budget en simulations) : réglages testés à chaque cycle ET paniers jugés régulièrement", () => {
  // panier de 12 ≈ 12 × le temps du marché seul ; budget d'un cycle = 8 simulations, part reprise = 70 % (MULTI.pinShare)
  const end = 20_000 * Q, slice = 3, M = "hl:A|perps|15m";
  const others = Array.from({ length: 11 }, (_, i) => ({ m: mk(`O${i}`), candles: series(70 + i, 900, end) }));
  const sets: MultiSet[] = snapSets([{ m: mk("A"), candles: series(9, 900, end) }, ...others]);
  const rnd = seeded(11);
  const run = (fix: boolean) => {
    let state: ResumeState | undefined; let tested = 0, judged = 0, cyclesWithTests = 0;
    for (let cycle = 0; cycle < 12; cycle++) {
      SIM_CACHE.clear(); if (state?.slice === slice) simImport(viaDb(state.entries));
      let left = 8; const more = (keep = 0) => () => left-- > keep;
      const pending = fix && resumePin(state, slice) === M ? [...(state!.pending ?? [])] : [];
      SIM_TOUCH.keys.clear(); SIM_TOUCH.on = true;
      while (fix && pending.length) { // 1. réglages en attente, au plus pinShare du budget
        const em = evaluateMulti(pending[0]!.c, sets, 1, more(Math.round(8 * (1 - MULTI.pinShare)))); if (!em) break;
        pending.shift(); judged++; tested++;
      }
      let n = 0;
      while (left > 0) { // 2. réglages nouveaux : marché seul (1 simulation) puis panier s'il le mérite
        left--; const c = randomCandidate(rnd, sets[0]!.m, false); evaluate(c, sets[0]!.candles, sets[0]!.m, {});
        if (rnd() < 0.5) { tested++; n++; continue; } // ne mérite pas le panier : écrit
        const em = left >= sets.length ? evaluateMulti(c, sets, 1, more()) : null; // fitCount : le panier tient-il dans le reste ?
        if (em) { judged++; tested++; n++; continue; }
        if (!fix) break; // avant : la recherche s'arrête au premier panier qui ne tient pas
        queuePending(pending, c, "chercheur"); // après : en attente (sans simulation), la recherche continue
      }
      if (n) cyclesWithTests++;
      SIM_TOUCH.on = false;
      state = viaDb(resumeNext(state, slice, M, false, pending.length ? simExport(SIM_TOUCH.keys) : [], pending));
    }
    SIM_CACHE.clear();
    return { tested, judged, cyclesWithTests };
  };
  const before = run(false), after = run(true);
  assert.equal(before.judged, 0, "avant : aucun panier jugé");
  assert.ok(after.judged >= 2, `après : ${after.judged} paniers jugés en 12 cycles`);
  assert.ok(after.tested > before.tested, `réglages écrits : ${before.tested} → ${after.tested}`);
  assert.ok(after.cyclesWithTests >= 6, `des réglages écrits sur ${after.cyclesWithTests} cycles sur 12`);
});
