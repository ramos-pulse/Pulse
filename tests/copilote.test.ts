// 13/12 (solution S1 du directeur) : copilote — le bot prévient Ramos une fois quand un trade atteint +1 R. Prix inventés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { COPILOTE, copiloteAlert, copiloteR } from "../supabase/functions/pulse/engine/copilote.ts";

const long = { key: "AAA", side: "long" as const, entry: 1.0, initialRisk: 0.02 };
const short = { key: "BBB", side: "short" as const, entry: 1.0, initialRisk: 0.02 };

test("copilote : R du prix courant, long et short, risque inconnu → null", () => {
  assert.equal(copiloteR(long, 1.02), 1);
  assert.equal(copiloteR(short, 0.99), 0.5);
  assert.equal(copiloteR({ ...long, initialRisk: undefined }, 1.05), null);
  assert.equal(copiloteR({ ...long, initialRisk: 0 }, 1.05), null);
  assert.equal(copiloteR({ ...long, entry: undefined }, 1.05), null);
});

test("copilote : alerte à +1 R, pas avant", () => {
  assert.equal(COPILOTE.atR, 1);
  assert.equal(copiloteAlert({ ...long }, 1.019, 1000), null);
  const p: Parameters<typeof copiloteAlert>[0] = { ...long };
  const txt = copiloteAlert(p, 1.0202, 1000);
  assert.ok(txt && /AAA/.test(txt) && /\+1(,|\.)0 R/.test(txt));
  assert.deepEqual(p.copilote, { at: 1000, r: 1.01 });
  const s: Parameters<typeof copiloteAlert>[0] = { ...short };
  assert.ok(copiloteAlert(s, 0.979, 5));
});

test("copilote : une seule alerte par trade, même si le prix redescend puis remonte", () => {
  const p: Parameters<typeof copiloteAlert>[0] = { ...long };
  assert.ok(copiloteAlert(p, 1.03, 1));
  assert.equal(copiloteAlert(p, 1.04, 2), null);
  assert.equal(copiloteAlert(p, 1.0, 3), null);
  assert.equal(copiloteAlert(p, 1.05, 4), null);
  assert.deepEqual(p.copilote, { at: 1, r: 1.5 });
});

test("copilote : aucun montant dans le texte (seulement le marché, le sens et le R)", () => {
  const txt = copiloteAlert({ ...long }, 1.04, 1)!;
  assert.ok(!/\$/.test(txt));
});

test("copilote : coupé (atR = 0) → jamais d'alerte", () => {
  assert.equal(copiloteAlert({ ...long }, 1.5, 1, 0), null);
});
