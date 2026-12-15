import { test } from "node:test";
import assert from "node:assert/strict";
import { GATE, PAPER_TRADES, manualApplyBlock } from "../supabase/functions/pulse/engine/selection.ts";

// 16/12 : « Appliquer » à la main suit la même porte que le pilote (gatePassed), sinon un plan refusé partait en réel d'un clic.
const ok = () => ({ verdict: "prometteuse", test: { gate: GATE.v, trades: 60, luck: 0.05, paper: { trades: PAPER_TRADES, meanPct: 0.002 } }, live: null as { failed?: boolean; demoted?: boolean } | null });

test("Appliquer : une ligne qui passe la porte v2 et le papier est acceptée", () => {
  assert.equal(manualApplyBlock(ok()), null);
});
test("Appliquer : « déçue en réel » ou « périmée » refusée", () => {
  for (const v of ["déçue en réel", "périmée", "à surveiller"]) {
    const r = { ...ok(), verdict: v };
    assert.match(manualApplyBlock(r) ?? "", new RegExp(v));
  }
});
test("Appliquer : plan déclassé ou abandonné en réel refusé", () => {
  assert.match(manualApplyBlock({ ...ok(), live: { demoted: true } }) ?? "", /déclass/);
  assert.match(manualApplyBlock({ ...ok(), live: { failed: true } }) ?? "", /déclass/);
});
test("Appliquer : ancienne porte, test trop court, chance, papier absent ou perdant → refusé", () => {
  const b = ok();
  assert.match(manualApplyBlock({ ...b, test: { ...b.test, gate: undefined } }) ?? "", /ancienne porte/);
  assert.match(manualApplyBlock({ ...b, test: { ...b.test, trades: 33 } }) ?? "", /33\/50/);
  assert.match(manualApplyBlock({ ...b, test: { ...b.test, luck: 0.2 } }) ?? "", /chance/);
  assert.match(manualApplyBlock({ ...b, test: { ...b.test, paper: undefined } }) ?? "", /papier/);
  assert.match(manualApplyBlock({ ...b, test: { ...b.test, paper: { trades: PAPER_TRADES, meanPct: -0.001 } } }) ?? "", /papier/);
  assert.match(manualApplyBlock({ ...b, test: { ...b.test, paper: { trades: 4, meanPct: 0.01 } } }) ?? "", /4\/15/);
});
