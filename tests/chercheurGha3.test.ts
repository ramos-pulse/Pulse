// 20/12 (tour 4) : pannes du chercheur Actions trouvées par la sonde du chasseur + points non bloquants. Données inventées.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { GHA, ghaHistory, ghaRunCoins, reservoirHole, revalidateGha, runMarket } from "../supabase/functions/pulse/engine/chercheurGha.ts";
import { randomCandidate, seeded, type Market } from "../supabase/functions/pulse/engine/research.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const B = GHA.bar, T0 = Date.UTC(2026, 0, 1);
const m: Market = { name: "Perps XYZ · 15 min", product: "hl:XYZ", symbol: "XYZ", kind: "perps", interval: "15m", feePct: 0.0007, hourlyCost: 0.00002, cap: 3 };
function series(n: number, seed = 1): Candle[] {
  const r = seeded(seed); let p = 1.02; const out: Candle[] = [];
  for (let i = 0; i < n; i++) { const o = p; p = p * (1 + (r() - 0.5) * 0.01); out.push({ t: T0 + i * B, o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p, v: 100 + r() * 50 }); }
  return out;
}

const hasPandas = spawnSync("python3", ["-I", "-c", "import pandas"]).status === 0;
test("reservoir15m.py : minute en microsecondes (ou ns, ou texte) → tranche 15m en millisecondes ; 1 jour = 96 bougies", { skip: !hasPandas && "pandas absent" }, () => {
  const code = [
    "import sys, json; sys.path.insert(0, 'scripts'); import pandas as pd, reservoir15m as r",
    "us = pd.Series(pd.to_datetime(['2026-01-01 00:07:00', '2026-01-01 00:16:00'], utc=True)).astype('datetime64[us, UTC]')",
    "ns = pd.Series(pd.to_datetime(['2026-01-01 00:07:00', '2026-01-01 00:16:00'], utc=True)).astype('datetime64[ns, UTC]')",
    "tx = pd.Series(['2026-01-01T00:07:00Z', '2026-01-01T00:16:00Z'])",
    "day = pd.Series(pd.date_range('2026-01-01', periods=1440, freq='min', tz='UTC')).astype('datetime64[us, UTC]')",
    "b = r.bucket15(day)",
    "print(json.dumps([r.bucket15(us).tolist(), r.bucket15(ns).tolist(), r.bucket15(tx).tolist(), int(b.nunique()), int(b.min()), int(b.max())]))",
  ].join("\n");
  const p = spawnSync("python3", ["-I", "-c", code], { encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  const want = [Date.UTC(2026, 0, 1, 0, 0), Date.UTC(2026, 0, 1, 0, 15)];
  const [a, b, c, n, lo, hi] = JSON.parse(p.stdout);
  assert.deepEqual([a, b, c], [want, want, want]);
  assert.deepEqual([n, lo, hi], [96, Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1, 23, 45)], "une journée de 1 440 minutes en µs = 96 bougies 15m");
});

test("chercheur.yml : pyarrow lisible (venv, jamais python3 -I hors venv) et cache v2 (ancien cache en secondes jamais relu)", () => {
  const y = readFileSync(".github/workflows/chercheur.yml", "utf8");
  assert.match(y, /python3 -m venv /);
  assert.ok(!/^\s*(run: )?python3 -I /m.test(y), "python3 -I hors venv");
  assert.ok(!/pip install -q pandas/.test(y.replace(/\S+\/bin\/pip install -q pandas/g, "")), "pip hors venv");
  assert.match(y, /key: reservoir-15m-v2-/);
  assert.match(y, /restore-keys: reservoir-15m-v2-/);
});

test("reservoirHole : un jour non téléchargé (96 tranches) est vu AVANT fill15m ; de courts creux sans échange sont tolérés", () => {
  const xs = series(500);
  assert.equal(reservoirHole(xs).maxGapBars, 1);
  const quiet = xs.filter((_, i) => i % 7 !== 3); // tranches isolées sans échange
  assert.equal(reservoirHole(quiet).ok, true);
  const day = xs.filter((_, i) => i < 200 || i >= 296); // un jour entier absent
  const h = reservoirHole(day);
  assert.equal(h.ok, false); assert.equal(h.maxGapBars, 97); assert.equal(h.at, T0 + 199 * B);
  assert.equal(reservoirHole([]).ok, false);
});

test("ghaHistory : le sha du jeu Reservoir est noté dans test.history (rejouable), lignes nouvelles et revalidées", () => {
  assert.equal(ghaHistory("0123456789abcdef"), "reservoir-15m@0123456789");
  assert.equal(ghaHistory(""), "reservoir-15m");
  assert.equal(ghaHistory(undefined), "reservoir-15m");
  const out = runMarket({ m, candles: series(3000, 4), seen: new Set(), trialsBefore: 10, rnd: seeded(3), deadline: () => false, max: 2, history: ghaHistory("feedc0ffee99") });
  assert.ok(out.rows.length > 0);
  for (const r of out.rows) assert.equal(r.test.history, "reservoir-15m@feedc0ffee");
  const c = randomCandidate(seeded(2), m, false, false, undefined, false, false);
  const p = revalidateGha({ id: 1, key: "gha|x", family: c.family, params: c.params, verdict: "prometteuse", test: {}, created_at: new Date(T0).toISOString(), validated_at: null },
    m, series(3000, 5), 10, T0 + 3000 * B, ghaHistory("abcdef1234567"));
  assert.equal(p.test.history, "reservoir-15m@abcdef1234");
});

// 20/12 (C-G) : #26492 et #29693 sont sur AAVE, hors des 12 marchés du chercheur Actions : jamais relus. Le run ajoute
// les marchés des plans imposés (produit « hl:<actif> »), sans doublon, XMR toujours exclu ; sans plan, rien ne change.
test("C-G : les marchés des plans imposés hors panier sont ajoutés au run (AAVE), sans doublon, XMR exclu", () => {
  const list = Array.from({ length: 14 }, (_, i) => ({ asset: i === 2 ? "XMR" : `M${i}` }));
  const base = ghaRunCoins(list, []);
  assert.equal(base.length, GHA.markets);
  assert.ok(!base.includes("XMR"));
  const run = ghaRunCoins(list, [{ product: "hl:AAVE" }, { product: "hl:AAVE" }, { product: "hl:M1" }, { product: "hl:XMR" }, { product: "hl:BTC|spot" }]);
  assert.deepEqual(run, [...base, "AAVE"], "AAVE ajouté une fois, M1 déjà présent, XMR et produit invalide écartés");
});
