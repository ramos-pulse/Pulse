// P-A (20/12, brainstorming tour 2) : chercheur sur GitHub Actions — logique pure. Prix et volumes inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GHA, addTrials, checkReservoir, fill15m, ghaCoins, ghaKey, joinHistory, lockHeld, lockedMarkets, runMarket } from "../supabase/functions/pulse/engine/chercheurGha.ts";
import { candidateKey, emptyStats, marketKey, randomCandidate, recordCycle, seeded, trialsFor, type Market } from "../supabase/functions/pulse/engine/research.ts";
import { luckOf } from "../supabase/functions/pulse/engine/selection.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const B = GHA.bar, T0 = Date.UTC(2026, 0, 1);
const m: Market = { name: "Perps XYZ · 15 min", product: "hl:XYZ", symbol: "XYZ", kind: "perps", interval: "15m", feePct: 0.0007, hourlyCost: 0.00002, cap: 3 };
function series(n: number, seed = 1): Candle[] {
  const r = seeded(seed); let p = 1.02; const out: Candle[] = [];
  for (let i = 0; i < n; i++) { const o = p; p = p * (1 + (r() - 0.5) * 0.01 + Math.sin(i / 200) * 0.0008); out.push({ t: T0 + i * B, o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p, v: 100 + r() * 50 }); }
  return out;
}

test("fill15m : une tranche sans échange prend le close d'avant, volume 0 ; doublons et désordre tolérés", () => {
  const a = { t: T0, o: 1, h: 1.1, l: 0.9, c: 1.05, v: 3 }, b = { t: T0 + 3 * B, o: 1.06, h: 1.07, l: 1, c: 1.01, v: 2 };
  const s = fill15m([b, a, { ...a, c: 9 }]);
  assert.deepEqual(s.map((x) => x.t), [T0, T0 + B, T0 + 2 * B, T0 + 3 * B]);
  assert.deepEqual(s[1], { t: T0 + B, o: 1.05, h: 1.05, l: 1.05, c: 1.05, v: 0 });
  assert.equal(s[0]!.c, 1.05);
});

test("checkReservoir : accepté à 99 % des clôtures à ± 0,05 % et volume × 1 ; refusé sinon ou avec trop peu de bougies", () => {
  const snap = series(300);
  assert.equal(checkReservoir(snap.map((x) => ({ ...x })), snap).ok, true);
  const bad = snap.map((x, i) => (i % 50 === 0 ? { ...x, c: x.c * 1.001 } : { ...x })); // 2 % hors seuil
  assert.match(checkReservoir(bad, snap).why, /clôtures hors seuil/);
  const vol = snap.map((x) => ({ ...x, v: (x.v ?? 0) * 1.03 }));
  assert.match(checkReservoir(vol, snap).why, /volume médian/);
  assert.match(checkReservoir(snap.slice(0, 50), snap).why, /trop peu/);
});

test("joinHistory : Reservoir puis candleSnapshot sans doublon ; un trou de plus d'une heure exclut le marché", () => {
  const s = series(500);
  const j = joinHistory(s.slice(0, 300), s.slice(250))!;
  assert.equal(j.length, 500);
  assert.equal(new Set(j.map((x) => x.t)).size, 500);
  assert.equal(joinHistory(s.slice(0, 300), s.slice(310)), null);
});

test("ghaKey : clé distincte de Supabase pour le même réglage", () => {
  const c = randomCandidate(seeded(3), m);
  assert.equal(ghaKey(c), "gha|" + candidateKey(c));
});

test("runMarket : chaque réglage jugé compte comme essai, chance relue avec le total, aucune ligne sans origine gha", () => {
  const candles = series(3000, 7), seen = new Set<string>();
  let n = 0;
  const out = runMarket({ m, candles, seen, trialsBefore: 5000, rnd: seeded(11), deadline: () => ++n > 40, max: 12 });
  assert.ok(out.tested > 0 && out.tested === out.rows.length);
  for (const r of out.rows) {
    assert.equal(r.origin, "gha"); assert.ok(r.key.startsWith("gha|"));
    assert.equal(r.test.paper, undefined, "pas de papier : le pilote ne peut pas la trader (gatePassed)");
    if (r.verdict === "prometteuse") assert.ok((r.test.luck as number) <= 0.1);
    if ((r.test.trades as number) > 1 && r.test.luck != null) assert.equal(r.test.luck, luckOf(r.test as never, 5000 + out.tested));
    assert.ok(!["funding", "desendettement", "fundrel"].includes(r.family));
  }
  const again = runMarket({ m, candles, seen, trialsBefore: 0, rnd: seeded(11), deadline: () => false, max: 0, forced: out.rows.slice(0, 2).map((r) => ({ c: r as never, rationale: "x" })) });
  assert.equal(again.tested, 0, "déjà vu : pas rejugé");
});

test("runMarket : plans imposés (C-G) jugés d'abord, une seule fois", () => {
  const c = randomCandidate(seeded(5), m);
  const out = runMarket({ m, candles: series(2000, 9), seen: new Set(), trialsBefore: 100, rnd: seeded(1), deadline: () => false, max: 1, forced: [{ c, rationale: "plan #1 relu sur 365 jours" }] });
  assert.equal(out.rows[0]!.key, ghaKey({ ...c, market: m.name }));
  assert.equal(out.rows[0]!.rationale, "plan #1 relu sur 365 jours");
});

test("essais : le compteur Actions s'additionne aux essais Supabase (jamais plus souple)", () => {
  const st = emptyStats();
  recordCycle(st, m, Array.from({ length: 30 }, () => ({ family: "tendance" as never, verdict: "rejetée", origin: "chercheur" })), 0);
  const gha = addTrials(addTrials(null, { [marketKey(m)]: 400 }), { [marketKey(m)]: 100 });
  assert.equal(gha[marketKey(m)], 500);
  assert.equal(trialsFor(st, m, 10, gha), 530);
  assert.equal(trialsFor(st, m, 10), 30);
});

test("marchés et verrou : XMR et marchés « outcome » exclus, 12 au plus ; verrou expiré = libre", () => {
  const list = ["BTC", "XMR", "#123", ...Array.from({ length: 15 }, (_, i) => `C${i}`)].map((asset) => ({ asset }));
  const c = ghaCoins(list);
  assert.equal(c.length, 12); assert.ok(!c.includes("XMR") && !c.includes("#123")); assert.equal(c[0], "BTC");
  const now = Date.now();
  assert.equal(lockHeld({ until: new Date(now + 60_000).toISOString(), markets: ["k"] }, now), true);
  assert.equal(lockHeld({ until: new Date(now - 1).toISOString(), markets: ["k"] }, now), false);
  assert.equal(lockedMarkets(null, now).size, 0);
  assert.ok(lockedMarkets({ until: new Date(now + 1000).toISOString(), markets: ["k"] }, now).has("k"));
});
