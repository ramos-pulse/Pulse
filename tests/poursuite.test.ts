// 23/12 (séance ponctuelle, décision A de Ramos 10:46) : « pas de poursuite » rejugé sur les ~11 mois de bougies 15 min Reservoir
// que le rejeu n'a jamais lus. Variante poursuite2 reportée sur main, convertisseur des bougies Reservoir, verdict figé d'avance.
// Prix et volumes inventés, aucune donnée réelle.
import test from "node:test";
import assert from "node:assert/strict";
import { POURSUITE, poursuiteVerdict, variantOf, type ReplayPlan, type ReplayTrade } from "../supabase/functions/pulse/engine/rejeu.ts";
import { bougiesDe, vers1h } from "../supabase/functions/pulse/engine/bougiesReservoir.ts";
import type { Candle } from "../supabase/functions/pulse/engine/strategy.ts";

const H = 3_600_000, Q = 900_000, T0 = Date.UTC(2026, 0, 5);
const flat = (n: number, px = 100): Candle[] => Array.from({ length: n }, (_, k) => ({ t: T0 + k * H, o: px, h: px + 0.2, l: px - 0.2, c: px, v: 1000 }));
const VOL: ReplayPlan = { asset: "TEST", family: "volume", params: { volMult: 2.5, body: 0.8, trailAtr: 2 }, interval: "1h" };
const sig = (price: number) => ({ side: "long" as const, reason: "", price, atr: 0.4, stop: price - 1, candleTime: 0, score: 1 });

test("poursuite2 (même code que le run des 52 jours) : refusé si le prix a fait plus de 2 ATR dans le sens du trade sur 3 bougies", () => {
  const v = variantOf("poursuite2")!;
  assert.ok(v, "variante présente sur main");
  const c = flat(421); c[420] = { ...c[420]!, o: 100, h: 103.1, l: 99.9, c: 103 }; // +3 en une bougie, ATR ≈ 0,4
  assert.equal(v.accept!({ win: c, side: "long", sig: sig(103), plan: VOL, t: 0 }), false, "poursuite : refusé");
  assert.equal(v.accept!({ win: c, side: "short", sig: { ...sig(103), side: "short" }, plan: VOL, t: 0 }), true, "sens opposé : accepté");
  assert.equal(v.accept!({ win: flat(421), side: "long", sig: sig(100), plan: VOL, t: 0 }), true, "pas de poursuite : accepté");
  assert.deepEqual([POURSUITE.k, POURSUITE.bougies, POURSUITE.ecartPF], [2, 3, 0.1], "protocole figé");
});

const tr = (variant: string, r: number, k: number): ReplayTrade => ({ t: T0 + k * H, asset: "TEST", family: "volume", side: "long", r, rExit: r, mfeR: 0, reason: "x", variant, entry: 1, exit: 1 });

test("verdict : faux si le PF avec filtre ne dépasse pas celui sans filtre de +0,1 (mêmes plans, mêmes bougies)", () => {
  const base = [tr("base", 1, 1), tr("base", -1, 2), tr("base", 1, 3), tr("base", -1, 4)]; // PF 1
  let v = poursuiteVerdict([...base, tr("poursuite2", 1.05, 1), tr("poursuite2", -1, 2)]); // PF 1,05
  assert.equal(v.verdict, "FAUX"); assert.match(v.why, /\+0,05/);
  v = poursuiteVerdict([...base, tr("poursuite2", 1.1, 1), tr("poursuite2", -1, 2)]); // PF 1,1 : +0,1 tout juste ne suffit pas (« dépasser »)
  assert.equal(v.verdict, "FAUX");
  v = poursuiteVerdict([...base, tr("poursuite2", 1.2, 1), tr("poursuite2", -1, 2)]); // PF 1,2
  assert.equal(v.verdict, "VRAI"); assert.deepEqual([v.base.n, v.filtre.n], [4, 2]);
  v = poursuiteVerdict([...base, tr("poursuite2", 1, 1)]); // aucune perte : PF infini
  assert.equal(v.verdict, "VRAI");
  assert.equal(poursuiteVerdict(base).verdict, "FAUX", "aucun trade avec filtre : faux");
  assert.equal(poursuiteVerdict([]).verdict, "FAUX", "aucun trade : faux");
});

test("bougies Reservoir : CSV du cache (reservoir15m.py), tableaux et objets lus pareil ; 1 h = 4 tranches de 15 min complètes", () => {
  const csv = `t,o,h,l,c,v\n${T0 + Q},2,3,1,2.5,5\n${T0},1,2,0.5,1.5,4\n${T0 + Q},2,3,1,2.5,5\n`; // désordre + doublon
  assert.deepEqual(bougiesDe(csv, "x.csv").map((b) => b.t), [T0, T0 + Q]);
  assert.deepEqual(bougiesDe(JSON.stringify([[T0, 1, 2, 0.5, 1.5, 4]]), "x.json")[0], { t: T0, o: 1, h: 2, l: 0.5, c: 1.5, v: 4 });
  assert.deepEqual(bougiesDe(JSON.stringify([{ t: T0, o: 1, h: 2, l: 0.5, c: 1.5, v: 4 }]), "x.json")[0], { t: T0, o: 1, h: 2, l: 0.5, c: 1.5, v: 4 });
  const q: Candle[] = [0, 1, 2, 3, 4, 5].map((k) => ({ t: T0 + k * Q, o: 10 + k, h: 20 + k, l: 5 - k * 0.1, c: 11 + k, v: 1 }));
  const h = vers1h(q);
  assert.equal(h.length, 1, "heure incomplète (2 tranches) écartée");
  assert.deepEqual(h[0], { t: T0, o: 10, h: 23, l: 5 - 0.3, c: 14, v: 4 });
  const q2: Candle[] = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ t: T0 + k * Q, o: 1, h: 2, l: 0.5, c: 1, v: 1 }));
  assert.deepEqual(vers1h(q2).map((b) => b.t), [T0 + H], "début et fin en milieu d'heure : seule l'heure complète reste");
});

test("bout à bout hors ligne : CSV Reservoir → convertisseur → rejeu --hors-ligne --fin --frais2 imprime le verdict", async () => {
  const { coinOf } = await import("../scripts/bougies-reservoir.ts");
  assert.deepEqual(["BTC_2026-03.csv", "BTC.json", "ETH-15m.json", "ETH-1h.json", "LISEZMOI.txt", "manifest.json"].map(coinOf), ["BTC", "BTC", "ETH", null, null, "manifest"]);
  const { mkdtempSync, writeFileSync } = await import("node:fs"), { execFileSync } = await import("node:child_process"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
  const inp = mkdtempSync(join(tmpdir(), "res-")), out = mkdtempSync(join(tmpdir(), "bg-"));
  let s = 7, px = 100; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647); // graine fixe : prix inventés
  for (const coin of ["BTC", "TEST"]) {
    const lines = ["t,o,h,l,c,v"];
    for (let k = 0; k < 90 * 96; k++) { const o = px; px = Math.max(1, px * (1 + (rnd() - 0.495) * 0.01)); lines.push(`${Date.UTC(2026, 6, 1) + k * Q},${o},${Math.max(o, px) * 1.002},${Math.min(o, px) * 0.998},${px},${100 + rnd() * 900}`); }
    writeFileSync(join(inp, `${coin}_2026-07.csv`), lines.join("\n"));
  }
  const node = ["--experimental-strip-types", "--no-warnings"];
  assert.match(execFileSync("node", [...node, "scripts/bougies-reservoir.ts", inp, out], { encoding: "utf8" }), /marchés convertis : 2/);
  writeFileSync(join(out, "plans.json"), JSON.stringify([{ asset: "TEST", family: "tendance", params: { breakout: 24, trailAtr: 3, minTrend: 1 }, interval: "1h" }]));
  const r = execFileSync("node", [...node, "scripts/rejeu-entrees.ts", "--plans", join(out, "plans.json"), "--bougies", out, "--hors-ligne", "--fin", "2026-09-28", "--days", "60", "--frais2", "--variants", "base,poursuite2", "--no-lignes"], { encoding: "utf8", timeout: 120_000 });
  assert.match(r, /frais 0,?\.?\d+ % par côté|frais \d/);
  assert.match(r, /VERDICT POURSUITE : (VRAI|FAUX) — /);
  assert.match(r, /frais ×2, fin 2026-09-28/);
  assert.doesNotMatch(r, /rejeu impossible/);
});
