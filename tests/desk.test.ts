import { test } from "node:test";
import assert from "node:assert/strict";
import { NEWS, newsBlock, newsText, nextEvents, parseCalendar } from "../supabase/functions/pulse/engine/calendar.ts";
import { entryCost, researchFee, summarizeTca, TCA, type TcaFill } from "../supabase/functions/pulse/engine/tca.ts";

test("desk calendrier : lecture du flux, fenêtre de 30 min avant et après, seulement les annonces américaines à fort impact", () => {
  const ev = parseCalendar([
    { title: "CPI m/m", country: "USD", date: "2026-12-10T08:30:00-05:00", impact: "High" },
    { title: "German ZEW", country: "EUR", date: "2026-12-10T05:00:00-05:00", impact: "High" },
    { title: "Crude Oil Inventories", country: "USD", date: "2026-12-10T10:30:00-05:00", impact: "Medium" },
    { title: "mauvaise ligne", date: "pas une date" }, null,
  ]);
  assert.equal(ev.length, 3, "lignes illisibles ignorées");
  const cpi = Date.parse("2026-12-10T13:30:00Z");
  assert.equal(newsBlock(ev, cpi - 31 * 60_000), null);
  assert.equal(newsBlock(ev, cpi - 29 * 60_000)?.title, "CPI m/m");
  assert.equal(newsBlock(ev, cpi + 30 * 60_000)?.title, "CPI m/m");
  assert.equal(newsBlock(ev, Date.parse("2026-12-10T10:00:00Z")), null, "annonce européenne : ignorée");
  assert.equal(newsBlock(ev, Date.parse("2026-12-10T15:30:00Z")), null, "impact moyen : ignorée");
  assert.deepEqual(nextEvents(ev, cpi - 3_600_000).map((e) => e.title), ["CPI m/m"]);
  assert.match(newsText(ev[1]!.title === "CPI m/m" ? ev[1]! : ev.find((e) => e.title === "CPI m/m")!, cpi - 12 * 60_000), /« CPI m\/m » dans 12 min/);
  assert.deepEqual(parseCalendar({ pas: "une liste" }), []);
  assert.equal(NEWS.windowMin, 30);
});

test("analyste des coûts : frais réels + glissement, bilan, coût compté par le chercheur", () => {
  const f = (o: Partial<TcaFill>): TcaFill => ({ t: 0, asset: "SOL", side: "long", arrival: 100, fill: 100, makerPct: 100, ...o });
  assert.ok(Math.abs(entryCost(f({})).total - TCA.maker) < 1e-12, "faiseur sans glissement : 0,015 %");
  assert.ok(Math.abs(entryCost(f({ makerPct: 0, fill: 100.1 })).total - (TCA.taker + 0.001)) < 1e-12, "preneur + 0,1 % de glissement");
  assert.ok(entryCost(f({ side: "short", fill: 100.1 })).slip < 0, "short vendu plus haut : glissement favorable");
  const s = summarizeTca([f({}), f({ makerPct: 0, fill: 100.1 }), f({ asset: "ZEC", makerPct: 50, fill: 100.05 })]);
  assert.equal(s.n, 3); assert.equal(s.makerPct, 50);
  assert.ok(Math.abs(s.slipPct - 0.05) < 1e-9, `glissement moyen ${s.slipPct}`);
  assert.ok(Math.abs(s.perSidePct - (s.entryPct + s.exitPct) / 2) < 1e-4);
  assert.equal(researchFee(0.0007, undefined, { n: 5, perSidePct: 0.2 }), 0.0007, "moins de 20 entrées : coût supposé");
  assert.equal(researchFee(0.0007, 0.001, { n: 5, perSidePct: 0.2 }), 0.001, "marché peu échangé : son coût propre");
  assert.equal(researchFee(0.0007, undefined, { n: 25, perSidePct: 0.06 }), 0.0006, "mesuré dès 20 entrées");
  assert.equal(researchFee(0.0007, 0.001, { n: 25, perSidePct: 0.06 }), 0.001, "jamais sous le coût propre du marché");
  assert.equal(researchFee(0.0007, undefined, { n: 25, perSidePct: 0.9 }), TCA.ceil, "plafonné");
  assert.equal(researchFee(0.0007, undefined, null), 0.0007);
});
