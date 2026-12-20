import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, randomCandidate, seeded, type Market } from "../supabase/functions/pulse/engine/research.ts";
import { GATE, PAPER_TRADES, demoteStrict, demoted, liveFailed, luckOf, paperOf, paperOk, paperStart, planIdOf, requiredT, rOfTrade, testGate } from "../supabase/functions/pulse/engine/selection.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const perps: Market = { name: "Perps SOL", product: "SOL-USD", symbol: "SOL", kind: "perps", interval: "1h", feePct: 0.0012, hourlyCost: 0.00008, cap: 3 };
function walk(seed: number, n: number, p0 = 100, drift = 0.002): Candle[] {
  const rnd = seeded(seed); const c: Candle[] = []; let p = p0;
  for (let i = 0; i < n; i++) { const x = p * Math.exp(Math.sin(i / 250) * drift + (rnd() - 0.5) * 0.014);
    c.push({ t: i * 3_600_000, o: p, h: Math.max(p, x) * 1.003, l: Math.min(p, x) * 0.997, c: x }); p = x; }
  return c;
}
/** Même passé (2 premiers tiers), dernier tiers différent. */
function twin(seed: number): [Candle[], Candle[]] {
  const a = walk(seed, 2160), cut = Math.floor(2160 * 2 / 3);
  const tail = walk(seed + 1000, 2160 - cut, a[cut - 1]!.c, -0.004).map((k, i) => ({ ...k, t: (cut + i) * 3_600_000 }));
  return [a, [...a.slice(0, cut), ...tail]];
}

test("sélection (13/12) : le score qui classe les variantes ne lit jamais le test (dernier tiers)", () => {
  const rnd = seeded(4); let compared = 0;
  for (let s = 1; s <= 3; s++) {
    const [a, b] = twin(s * 13);
    for (let i = 0; i < 5; i++) {
      const c = randomCandidate(rnd, perps), ea = evaluate(c, a, perps), eb = evaluate(c, b, perps);
      if (ea.verdict === "rejetée" && /trop peu/.test(ea.why)) continue;
      assert.equal(ea.score, eb.score, `même passé → même score (${ea.why} / ${eb.why})`); compared++;
    }
  }
  assert.ok(compared >= 3, `au moins 3 comparaisons (${compared})`);
});
test("sélection (13/12) : trois périodes, validation exposée, porte écrite sur le test", () => {
  const e = evaluate(randomCandidate(seeded(7), perps), walk(5, 2160), perps, { trials: 500 });
  assert.ok(e.valid && typeof e.valid.trades === "number", "segment de validation présent");
  assert.equal(e.test.gate, GATE.v);
});
test("sélection (13/12) : jamais « prometteuse » sous 50 trades de test", () => {
  const rnd = seeded(11);
  for (let s = 1; s <= 4; s++) { const c = walk(s * 31, 2160, 100, 0.004);
    for (let i = 0; i < 8; i++) { const e = evaluate(randomCandidate(rnd, perps), c, perps, { trials: 10 });
      if (e.test.trades < GATE.minTestTrades) assert.notEqual(e.verdict, "prometteuse", e.why); } }
});
test("sélection (13/12) : seuil relevé avec le nombre d'essais", () => {
  assert.ok(requiredT(20) < requiredT(500) && requiredT(500) < requiredT(6419), `${requiredT(20)} ${requiredT(500)} ${requiredT(6419)}`);
  const s = { trades: 60, meanPct: 0.3, sdPct: 1.2 }; // t ≈ 1,94
  assert.ok((luckOf(s, 20) ?? 1) <= GATE.maxLuck, "un seul essai : passe");
  assert.ok((luckOf(s, 6419) ?? 0) > GATE.maxLuck, "6 419 essais : probablement de la chance");
  assert.equal(testGate({ ...s, profitFactor: 1.6 }, { trades: 50, profitFactor: 1.3 }, 6419).ok, false);
  assert.equal(testGate({ ...s, profitFactor: 1.6 }, { trades: 50, profitFactor: 1.3 }, 20).ok, true);
  assert.match(testGate({ trades: 16, profitFactor: 3.9, meanPct: 1, sdPct: 1 }, { trades: 20, profitFactor: 2 }, 20).why, /pas assez de trades/);
});
test("sélection (13/12) : papier = trades entrés après la découverte, PAPER_TRADES au moins, gain moyen > 0", () => {
  const since = 1_000_000;
  const log = Array.from({ length: 40 }, (_, i) => ({ t0: since - 10 * 3_600_000 + i * 3_600_000, t: since + i * 3_600_000, pnlPct: i % 2 ? 0.4 : -0.3 }));
  const p = paperOf(log, since);
  assert.equal(p.trades, 30); assert.ok(p.ok && paperOk(p));
  assert.equal(paperOf(log.slice(0, 10 + PAPER_TRADES - 1), since).ok, false, "PAPER_TRADES − 1 trades après la découverte : pas encore");
  assert.equal(paperOf(log.map((x) => ({ ...x, pnlPct: x.pnlPct - 0.1 })), since).ok, false, "gain moyen négatif");
  assert.equal(paperOk(null), false);
});
test("sélection (13/12) : déclassement après 10 trades réels (PF < 0,8 ou R cumulé < −3 R)", () => {
  assert.equal(demoted([-1, -1, -1, -1, -1, -1, -1, -1, -1], Array(9).fill(-1)), false, "9 trades : trop tôt");
  assert.equal(demoted([2, -1, 2, -1, 2, -1, 2, -1, 2, -1], Array(10).fill(null)), false, "PF 2");
  assert.equal(demoted([1, -1, 1, -1, 1, -1, -1, -1, 1, -1], Array(10).fill(null)), false, "PF 0,67 à 10 trades : trop tôt pour le PF (13/12, correction b)");
  assert.equal(demoted([3, -1, -1, -1, -1, -1, 3, -1, 0.5, 0.2], [3, -1, -1, -1, -1, -1, 0.5, -1, -1, -1]), false, "R cumulé −4,5 : au-dessus de −5 R");
  assert.equal(rOfTrade({ sorties: { r_atteint: -1.02 } }), -1.02); assert.equal(rOfTrade(null), null);
  assert.equal(planIdOf("chercheur #123 · Perps SOL"), 123); assert.equal(planIdOf("réglages de l'app"), null);
});
test("sélection (13/12) : le pilote n'accepte que la porte complète (nouvelle porte, 50 trades, chance, papier, pas déclassé)", async () => {
  const { gatePassed } = await import("../supabase/functions/pulse/engine/selection.ts");
  const ok = { verdict: "prometteuse", test: { gate: GATE.v, trades: 60, luck: 0.05, paper: { trades: 31, meanPct: 0.1 } }, live: null };
  assert.equal(gatePassed(ok), true);
  assert.equal(gatePassed({ ...ok, test: { ...ok.test, gate: undefined } }), false, "jugée avec l'ancienne porte : rejugée d'abord");
  assert.equal(gatePassed({ ...ok, test: { ...ok.test, trades: 16 } }), false, "16 trades de test");
  assert.equal(gatePassed({ ...ok, test: { ...ok.test, luck: 0.4 } }), false, "chance");
  assert.equal(gatePassed({ ...ok, test: { ...ok.test, paper: { trades: 12, meanPct: 0.5 } } }), false, "papier pas fini");
  assert.equal(gatePassed({ ...ok, verdict: "à surveiller" }), false);
  assert.equal(gatePassed({ ...ok, live: { demoted: true } }), false, "déclassée");
});
test("déclassement (13/12, correction b du directeur) : PF < 0,8 dès 20 trades, R cumulé < −5 R dès 10 trades", () => {
  const pf067 = [1, -1, 1, -1, 1, -1, -1, -1, 1, -1];
  assert.equal(demoted([...pf067, ...pf067], Array(20).fill(null)), true, "PF 0,67 sur 20 trades");
  assert.equal(demoted([...pf067, ...pf067].slice(0, 19), Array(19).fill(null)), false, "19 trades : PF pas encore jugé");
  assert.equal(demoted(Array(10).fill(-0.6), Array(10).fill(-0.6)), true, "R cumulé −6 dès 10 trades");
  assert.equal(demoted(Array(10).fill(-0.5), Array(10).fill(-0.5)), false, "R cumulé −5 : pas sous −5");
  assert.equal(demoted(Array(10).fill(-0.6), Array(10).fill(null)), false, "R inconnus : la règle R ne joue pas, PF pas avant 20");
  assert.equal(GATE.demotePFTrades, 20); assert.equal(GATE.demoteR, -5);
});
test("déclassement (13/12) : un plan passé par la nouvelle porte n'est plus abandonné par l'ancien seuil à 4-6 trades", () => {
  const early = true; // ancienne règle LIVE : PF < 0,8 dès 6 trades ou PF < 0,3 dès 4 trades
  assert.equal(liveFailed(early, false, GATE.v), false, "plan de la nouvelle porte : seul le déclassement compte");
  assert.equal(liveFailed(early, false, undefined), true, "ligne de l'ancienne porte : règle inchangée");
  assert.equal(liveFailed(false, true, GATE.v), true, "déclassé → retiré du réel");
  assert.equal(liveFailed(false, false, GATE.v), false);
});
test("déclassement (13/12) : sur 30 trades, un vrai plan (PF 1,3) est gardé bien plus souvent qu'un plan perdant (PF 0,7)", () => {
  const rnd = seeded(11), live = { minTrades: 6, failPF: 0.8, earlyTrades: 4, earlyFailPF: 0.3 };
  const rate = (win: number) => { let k = 0;
    for (let s = 0; s < 4000; s++) { const p: number[] = [];
      for (let i = 0; i < 30; i++) { p.push(rnd() < 0.4 ? win : -1);
        const gw = p.filter((x) => x > 0).reduce((a, x) => a + x, 0), gl = -p.filter((x) => x <= 0).reduce((a, x) => a + x, 0), pf = gl > 0 ? gw / gl : 99;
        const early = (p.length >= live.minTrades && pf < live.failPF) || (p.length >= live.earlyTrades && pf < live.earlyFailPF);
        if (liveFailed(early, demoted(p, p), GATE.v)) { k++; break; } } }
    return k / 4000; };
  const good = rate(1.95), bad = rate(1.05);
  assert.ok(good < 0.35, `vrai plan abandonné ${Math.round(good * 100)} % (53 % avec l'ancien seuil)`);
  assert.ok(bad > 0.7, `plan perdant abandonné ${Math.round(bad * 100)} %`);
});
test("papier (13/12, tour 2) : le nombre de trades de papier est une constante visible et réglable (PAPER_TRADES)", () => {
  assert.equal(PAPER_TRADES, 15, "choix de Ramos du 13/12 (15:06)");
  assert.equal(GATE.paperTrades, PAPER_TRADES, "la porte lit la constante");
  const since = 1_000, log = Array.from({ length: PAPER_TRADES }, (_, i) => ({ t: since + i, pnlPct: 0.2 }));
  assert.equal(paperOf(log.slice(1), since).ok, false, "PAPER_TRADES − 1 : pas encore");
  assert.equal(paperOf(log, since).ok, true, "PAPER_TRADES : validé");
  assert.equal(paperOk({ trades: PAPER_TRADES, meanPct: 0.1 }), true);
});

test("déclassement strict des lignes Actions (20/12, tour 4, directeur) : PF < 0,8 jugé dès 15 trades réels au lieu de 20", () => {
  const pf067 = [1, -1, 1, -1, 1, -1, -1, -1, 1, -1, 1, -1, 1, -1, -1]; // 15 trades, PF 6/9 = 0,67, R cumulé −3 (au-dessus de −5 R)
  assert.equal(demoted(pf067, Array(15).fill(null)), false, "règle normale : PF jugé seulement à 20 trades");
  assert.equal(demoted(pf067, Array(15).fill(null), true), true, "ligne gha : PF < 0,8 dès 15 trades");
  assert.equal(demoted(pf067.slice(0, 14), Array(14).fill(null), true), false, "14 trades : trop tôt même en strict");
  assert.equal(demoted([2, -1, 1, -1, 2, -1, 1, -1, 2, -1, 1, -1, 2, -1, 1], Array(15).fill(null), true), false, "PF 1,71 : gardée");
  assert.equal(demoteStrict({ key: "gha|hl:SOL|perps|15m|x" }), true);
  assert.equal(demoteStrict({ key: "hl:SOL|perps|15m|x" }), false);
  assert.equal(demoteStrict({ key: null }), false);
  assert.equal(GATE.demoteStrictPFTrades, 15);
});

test("déclassement strict des lignes Actions : −5 R jugé dès le premier trade (sans attendre 10), jamais pour une ligne Supabase", () => {
  const rs = [-1.2, -1.1, -1, -1.3, -0.9]; // 5 trades, R cumulé −5,5
  const pnl = rs.map((x) => x * 2);
  assert.equal(demoted(pnl, rs), false, "règle normale : −5 R seulement dès 10 trades");
  assert.equal(demoted(pnl, rs, true), true, "ligne gha : −5 R dès le premier trade");
  assert.equal(demoted(pnl.slice(0, 4), rs.slice(0, 4), true), false, "R cumulé −4,6 : au-dessus de −5 R");
  assert.equal(demoted([2, -1, 2, -1], [2, -1, 2, -1], true), false, "4 trades gagnants : gardée");
});

// 20/12 (S1 du directeur, 6e passage) : le papier d'une grille jugée avant le rejeu actuel relisait sa période de test
// (papier = test, même nombre de trades). Le papier repart de la date où le verdict actuel a été pris.
test("papier (20/12) : départ = création, ou date du verdict pour une grille ancienne ou une ligne rejugée", () => {
  const H = 3_600_000, NOW = Date.parse("2026-12-21T10:00:00Z");
  const old = { created_at: "2026-12-01T00:00:00Z", family: "grille", test: {} as Record<string, unknown> };
  // grille créée avant le rejeu actuel, sans date de papier : le papier repart maintenant, et la date est écrite
  const a = paperStart(old, NOW, false);
  assert.equal(a.since, NOW); assert.equal(a.from, new Date(NOW).toISOString());
  // date déjà écrite : gardée (pas de remise à zéro à chaque revalidation)
  const b = paperStart({ ...old, test: { paper_from: "2026-12-19T19:40:00Z" } }, NOW, false);
  assert.equal(b.since, Date.parse("2026-12-19T19:40:00Z")); assert.equal(b.from, "2026-12-19T19:40:00Z");
  // grille récente (créée avec le rejeu actuel) : création, rien d'écrit
  const c = paperStart({ ...old, created_at: "2026-12-18T00:00:00Z" }, NOW, false);
  assert.equal(c.since, Date.parse("2026-12-18T00:00:00Z")); assert.equal(c.from, undefined);
  // autre famille, pas rejugée : création, inchangé
  const d = paperStart({ ...old, family: "squeeze" }, NOW, false);
  assert.equal(d.since, Date.parse(old.created_at)); assert.equal(d.from, undefined);
  // ligne rejugée avec une porte nouvelle (ancienne porte) : le papier repart, même si une date existait
  const e = paperStart({ ...old, family: "squeeze", test: { paper_from: "2026-12-02T00:00:00Z" } }, NOW, true);
  assert.equal(e.since, NOW); assert.equal(e.from, new Date(NOW).toISOString());
  // date illisible : traitée comme absente
  assert.equal(paperStart({ ...old, test: { paper_from: "x" } }, NOW, false).since, NOW);
  // effet : 386 trades sur 20 jours avant NOW → 0 trade au papier, la grille ne passe plus
  const log = Array.from({ length: 386 }, (_, i) => ({ t0: NOW - 20 * 24 * H + i * H, t: NOW - 20 * 24 * H + i * H + H, pnlPct: 0.3 }));
  assert.equal(paperOf(log, Date.parse(old.created_at)).ok, true, "avant : tout le test compté comme papier");
  assert.equal(paperOf(log, a.since).trades, 0, "après : aucun trade d'avant le verdict");
});
