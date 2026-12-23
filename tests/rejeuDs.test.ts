// 23/12 : D-S (panier fort contre faible, chaque semaine), protocole figé du directeur. Prix inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY, DS, dsAtr, dsLegR, dsRank, dsUniverse, dsVerdict, replayDs, type DsDay, type DsMarket } from "../supabase/functions/pulse/engine/rejeuDs.ts";

const MON = Date.UTC(2026, 0, 5); // lundi 5/01/2026
/** n jours plats à 1,00 (h 1,01 / l 0,99), à partir de start, volume v. */
function flat(start: number, n: number, v = 1000, px = 1): DsDay[] {
  return Array.from({ length: n }, (_, i) => ({ t: start + i * DAY, o: px, h: px * 1.01, l: px * 0.99, c: px, vusd: v }));
}

test("D-S : l'univers ne lit que les 30 jours d'avant le lundi (un pic de volume après ne compte pas)", () => {
  const mk: Record<string, DsMarket> = {};
  for (let k = 0; k < 25; k++) mk[`A${k}`] = { days: flat(MON - 40 * DAY, 50, 1000 + k) };
  mk.A0!.days.forEach((d) => { if (d.t >= MON) d.vusd = 1e12; }); // énorme APRÈS le lundi
  mk.A1!.days.forEach((d) => { if (d.t < MON - 30 * DAY) d.vusd = 1e12; }); // énorme AVANT la fenêtre de 30 j
  const u = dsUniverse(mk, MON);
  assert.equal(u.length, DS.universe);
  assert.ok(!u.includes("A0") && !u.includes("A1"), "ni le futur ni le trop ancien");
  assert.ok(u.includes("A24") && u.includes("A6"));
});

test("D-S : long des 3 plus forts, short des 3 plus faibles, sur 14 jours passés seulement", () => {
  const mk: Record<string, DsMarket> = {};
  const rets = [0.3, 0.2, 0.1, 0.05, 0, -0.05, -0.1, -0.2];
  rets.forEach((r, k) => {
    const days = flat(MON - 30 * DAY, 40);
    days.forEach((d) => { if (d.t >= MON - DAY) { d.c = 1 + r; } if (d.t >= MON) { d.o = d.c = d.h = d.l = k === 7 ? 9 : 1 + r; } });
    mk[`M${k}`] = { days };
  });
  const { longs, shorts } = dsRank(mk, Object.keys(mk), MON);
  assert.deepEqual(longs, ["M0", "M1", "M2"]);
  assert.deepEqual(shorts, ["M7", "M6", "M5"], "le prix du lundi (9) n'entre pas dans le classement");
});

test("D-S : stop de secours à 3 ATR (R ≈ −1 moins les frais), trou sous le stop pire que −1, sortie au lundi suivant", () => {
  const days = flat(MON - 30 * DAY, 30); // ATR 20 j = 0,02 → stop long à 0,94
  const atr = dsAtr(days, 30); assert.ok(Math.abs(atr! - 0.02) < 1e-9);
  const week = flat(MON, 8);
  week[2]!.l = 0.93; // touche le stop le mercredi
  const r1 = dsLegR([...days, ...week], 30, "long", 0.0007, undefined)!;
  assert.equal(r1.why, "stop"); assert.ok(r1.r < -1 && r1.r > -1.1, String(r1.r));
  const gap = flat(MON, 8); gap[1]!.o = 0.9; gap[1]!.l = 0.89;
  const r2 = dsLegR([...days, ...gap], 30, "long", 0.0007, undefined)!;
  assert.ok(r2.r < -1.6, "sortie à l'ouverture sous le stop");
  const up = flat(MON, 8); up[6]!.c = 1.03; // dimanche : clôture = prix du lundi suivant
  const r3 = dsLegR([...days, ...up], 30, "long", 0.0007, undefined)!;
  assert.equal(r3.why, "semaine"); assert.ok(Math.abs(r3.r - (0.03 - 4 * 0.0007) / 0.06) < 1e-9);
  const sh = dsLegR([...days, ...up], 30, "short", 0.0007, undefined)!;
  assert.ok(sh.r < 0);
});

test("D-S : le funding réel des 7 jours est compté (un long paie un taux positif, un short le reçoit)", () => {
  const days = [...flat(MON - 30 * DAY, 30), ...flat(MON, 8)];
  const fund = Array.from({ length: 7 * 24 }, (_, h) => ({ t: MON + h * 3_600_000, rate: 0.0001 }));
  const sans = dsLegR(days, 30, "long", 0.0007, undefined)!.r;
  const lg = dsLegR(days, 30, "long", 0.0007, fund)!, sh = dsLegR(days, 30, "short", 0.0007, fund)!;
  assert.ok(Math.abs(sans - lg.r - (168 * 0.0001) / 0.06) < 1e-9);
  assert.ok(sh.r > dsLegR(days, 30, "short", 0.0007, undefined)!.r);
  assert.equal(lg.fundingHours, 168);
  const coupe = (() => { const w = flat(MON, 8); w[1]!.l = 0.9; return dsLegR([...flat(MON - 30 * DAY, 30), ...w], 30, "long", 0.0007, fund)!; })();
  assert.equal(coupe.fundingHours, 48, "funding arrêté à la sortie par le stop (fin du mardi)");
});

/** Marché qui monte (ou baisse) régulièrement : tendance par jour. */
function trend(start: number, n: number, g: number, v: number): DsDay[] {
  return Array.from({ length: n }, (_, i) => { const o = Math.exp(g * i), c = Math.exp(g * (i + 1)); return { t: start + i * DAY, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c, vusd: v }; });
}

test("D-S : rejeu complet, témoin tiré au hasard avec une graine fixe, semaines de la tranche réservée exclues", () => {
  const mk: Record<string, DsMarket> = {};
  for (let k = 0; k < 24; k++) mk[`T${k}`] = { days: trend(MON - 60 * DAY, 200, (k - 12) * 0.002, 1000 + k) };
  const until = MON + 70 * DAY;
  const a = replayDs(mk, 0.0007, { until, witnesses: 50 }), b = replayDs(mk, 0.0007, { until, witnesses: 50 });
  assert.equal(a.weeks.length, 14, "lundis du 8/12/2025 au 9/03/2026");
  assert.ok(a.weeks.every((w) => w.t + 7 * DAY <= until), "aucune semaine qui finit après la coupure");
  assert.equal(a.witness.length, 50);
  assert.deepEqual(a.witness, b.witness, "même graine, même témoin");
  assert.ok(a.weeks.every((w) => w.legs.length === 6));
  const v = dsVerdict(a);
  assert.ok(v.meanR > v.witnessMedian, "la tendance persistante paie le momentum");
  assert.equal(v.ok.funding, false, "sans funding : jamais PASSE");
  assert.equal(v.pass, false);
});

test("D-S : verdict, une moitié négative ou un PF sous 1,2 fait échouer", () => {
  const leg = (r: number) => ({ asset: "X", side: "long" as const, r, why: "semaine", fundingHours: 168 });
  const wk = (t: number, rs: number[]) => ({ t, legs: rs.map(leg), universe: 20 });
  const good = { weeks: Array.from({ length: 10 }, (_, i) => wk(MON + i * 7 * DAY, [1, 1, 1, -0.5, 0.5, 0.2])), witness: [0, 0, 0.1], funding: true };
  const v = dsVerdict(good); assert.equal(v.pass, true, JSON.stringify(v.ok));
  const half = { ...good, weeks: good.weeks.map((w, i) => (i < 5 ? wk(w.t, [-1, -1, -1, 0.2, 0.2, 0.2]) : w)) };
  const vh = dsVerdict(half); assert.equal(vh.ok.moitie1, false); assert.equal(vh.pass, false);
  const weak = { ...good, weeks: good.weeks.map((w) => wk(w.t, [1, -1, 0.15, -0.05, 0.1, 0])) };
  assert.equal(dsVerdict(weak).ok.pf, false);
  const edge = { ...good, witness: [2, 2, 2] }; assert.equal(dsVerdict(edge).ok.temoin, false);
  const juste = { ...good, witness: [0.48, 0.48, 0.48] }; assert.equal(dsVerdict(juste).ok.temoin, false, "+0,05 R sur le témoin ne suffit pas (il faut +0,1 R)");
});
