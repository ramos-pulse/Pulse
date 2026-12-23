// 23/12 (technicien) : une reprise épinglée qui fait planter la fonction (546 WORKER_RESOURCE_LIMIT) ne doit pas être reprise
// sans fin. Avant : « pins » n'était compté qu'à la fin d'un cycle réussi → un cycle qui plante laissait l'état intact et le
// même marché était repris à chaque cycle perps hors financement (diag du 23/12 : 6 cycles plantés de suite, seuls les cycles
// du financement passaient, et le contrôle d'installation voyait un appel en échec).
import { test } from "node:test";
import assert from "node:assert/strict";
import { MULTI, pinStart, resumeNext, resumePin, type ResumeState } from "../supabase/functions/pulse/engine/multimarche.ts";

const M = "hl:A|perps|1h";
const viaDb = (v: ResumeState): ResumeState => JSON.parse(JSON.stringify(v)); // relu par une instance neuve (après le plantage)
const pend = [{ c: { market: "Perps A", product: "A", symbol: "A", kind: "perps", interval: "1h", family: "tendance", params: {} } as never, o: "chercheur" }];

test("cycle épinglé qui plante à chaque fois : la reprise est abandonnée après MULTI.crashMax essais", () => {
  let state: ResumeState = viaDb(resumeNext(undefined, 5, M, false, [], pend));
  let pinned = 0;
  for (let i = 0; i < 20; i++) {
    if (resumePin(state, 5 + i) !== M) break;
    pinned++;
    state = viaDb(pinStart(state)); // écrit en base AVANT le travail lourd
    // … plantage : resumeSave n'est jamais appelé
  }
  assert.equal(pinned, MULTI.crashMax);
  assert.equal(resumePin(state, 30), null, "rotation normale : un autre marché est étudié");
});

test("cycle épinglé qui finit : le compteur des essais repart de zéro (aucun abandon à tort)", () => {
  let state: ResumeState = viaDb(resumeNext(undefined, 5, M, false, [], pend));
  for (let i = 0; i < 5; i++) {
    assert.equal(resumePin(state, 5), M, `reprise ${i + 1} toujours permise`);
    state = viaDb(pinStart(state));
    state = viaDb(resumeNext(state, 5, M, false, [], pend)); // fin normale, réglage toujours en attente
  }
  assert.equal(state.pins, 5, "les reprises réussies sont comptées une fois chacune");
  assert.equal(state.starts ?? 0, 0);
});

test("pinStart ne touche ni au marché, ni aux réglages en attente, ni aux reprises", () => {
  const s = resumeNext(undefined, 5, M, true, [], pend);
  const t = pinStart(s);
  assert.equal(t.market, M); assert.equal(t.pins, s.pins); assert.deepEqual(t.pending, s.pending); assert.equal(t.starts, 1);
  assert.equal(pinStart(t).starts, 2);
  assert.equal(s.starts, undefined, "pas de mutation de l'état d'origine");
});
