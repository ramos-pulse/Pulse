import { test } from "node:test";
import assert from "node:assert/strict";
import { advise, newBandit, observe, sessionOf, toAvoid, type BanditCtx } from "../supabase/functions/pulse/engine/bandit.ts";

const bad: BanditCtx = { bot: "perps", family: "squeeze", regime: "défavorable", session: "europe" };
const good: BanditCtx = { bot: "perps", family: "funding", regime: "favorable", session: "asie" };

test("bandit : sans exemple il dit « prendre » (il ne bloque rien au début)", () => {
  assert.equal(advise(newBandit(), bad, "x").avis, "prendre");
});

test("bandit : apprend qu'un contexte perd, et le compte comme perte évitée sur papier", () => {
  const st = newBandit();
  for (let i = 0; i < 12; i++) observe(st, bad, { at: `2026-11-${10 + i}T10:00:00Z`, symbol: "AAVE", pnl: -0.8 + (i % 3) * 0.05, id: `b${i}` });
  for (let i = 0; i < 12; i++) observe(st, good, { at: `2026-11-${10 + i}T02:00:00Z`, symbol: "XMR", pnl: 0.5 + (i % 2) * 0.2, id: `g${i}` });
  assert.equal(advise(st, bad, "nouveau").avis, "passer");
  assert.equal(advise(st, good, "nouveau").avis, "prendre");
  assert.ok(st.skipped.losses >= 5 && st.skipped.pnl < 0, JSON.stringify(st.skipped)); // pertes qu'il aurait évitées
  assert.equal(st.seen, 24);
  assert.equal(toAvoid(st)[0]!.key, "perps|squeeze|défavorable");
  assert.ok(st.recent.length <= 20);
});

test("bandit : séances UTC", () => {
  assert.deepEqual([3, 9, 16, 22].map((h) => sessionOf(Date.UTC(2026, 10, 29, h))), ["asie", "europe", "us", "nuit"]);
});
