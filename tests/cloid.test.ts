import { test } from "node:test";
import assert from "node:assert/strict";
import { signL1Action } from "../supabase/functions/pulse/engine/evm.ts";
import { hlMakerEntry, hlMarketOrder, hlPlaceStop, HlUnknownOrder, newCloid, RECOVER, type HlAsset } from "../supabase/functions/pulse/engine/hyperliquid.ts";

// 10/12 (T3) : ordres idempotents. Faux Hyperliquid : on choisit ce que fait l'envoi (réponse, coupure, refus net)
// et ce que renvoie la relecture par cloid. Prix inventés.
const ACC = "0x" + "ab".repeat(20), KEY = "0x" + "11".repeat(32);
process.env.HL_ACCOUNT_ADDRESS = ACC;
RECOVER.delaysMs = [0, 0];
RECOVER.sleep = async () => {};
const ETH: HlAsset = { index: 1, name: "ETH", szDecimals: 3, maxLeverage: 25 };

type Mode = "ok" | "coupure" | "refus" | "http400" | "http502";
const S = { mode: "ok" as Mode, modes: [] as Mode[], sent: [] as Record<string, unknown>[], statusReads: 0, byCloid: "unknown" as "unknown" | "filled" | "open" | "illisible", cancels: 0 };
const reset = () => { S.mode = "ok"; S.modes = []; S.sent = []; S.statusReads = 0; S.byCloid = "unknown"; S.cancels = 0; };
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? "{}"));
  const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
  if (String(url).endsWith("/info")) {
    if (body.type === "l2Book") return ok({ levels: [[{ px: "100" }], [{ px: "100.1" }]] });
    if (body.type === "userFillsByTime") return ok(S.byCloid === "filled" ? [{ coin: "ETH", px: "100.4", sz: "0.5", side: "B", time: Date.now(), closedPnl: "0", fee: "0", oid: 42, dir: "Open" }] : []);
    if (body.type === "orderStatus") {
      if (typeof body.oid === "string") { // relecture par cloid
        S.statusReads++;
        if (S.byCloid === "illisible") throw new TypeError("fetch failed");
        if (S.byCloid === "unknown") return ok({ status: "unknownOid" });
        return ok({ status: "order", order: { status: S.byCloid, order: { oid: 42, origSz: "0.5", sz: S.byCloid === "filled" ? "0" : "0.5", limitPx: "101" } } });
      }
      return ok({ status: "order", order: { status: "canceled", order: { origSz: "0.5", sz: "0.5", limitPx: "100" } } }); // faiseur : rien d'exécuté
    }
    throw new Error(body.type);
  }
  const a = body.action;
  if (a.type === "cancel") { S.cancels++; return ok({ status: "ok", response: { type: "cancel", data: { statuses: ["success"] } } }); }
  S.sent.push(a.orders[0]);
  const m = S.modes.shift() ?? S.mode;
  if (m === "coupure") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  if (m === "http400") return new Response("bad", { status: 400 });
  if (m === "http502") return new Response("bad gateway", { status: 502 });
  if (m === "refus") return ok({ status: "err", response: "refusé" });
  const o = a.orders[0];
  if (o.t.trigger) return ok({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 9 } }] } } });
  return ok({ status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: o.s, avgPx: "100.2", oid: 8 } }] } } });
}) as typeof fetch;

test("T3 : signature d'un ordre avec cloid = vecteur du SDK officiel Hyperliquid", async () => {
  const action = { type: "order", orders: [{ a: 1, b: true, p: "100", s: "100", r: false, t: { limit: { tif: "Gtc" } }, c: "0x00000000000000000000000000000001" }], grouping: "na" };
  assert.deepEqual(await signL1Action("0x0123456789012345678901234567890123456789012345678901234567890123", action, 0, true),
    { r: "0x41ae18e8239a56cacbc5dad94d45d0b747e5da11ad564077fcac71277a946e3", s: "0x3c61f667e747404fe7eea8f90ab0e76cc12ce60270438b2058324681a00116da", v: 27 });
});

test("T3 : chaque ordre porte un cloid neuf de 128 bits, placé en dernier", async () => {
  reset();
  await hlMarketOrder(KEY, ETH, true, 0.5, 100);
  await hlMarketOrder(KEY, ETH, true, 0.5, 100);
  const [a, b] = S.sent;
  assert.match(String(a!.c), /^0x[0-9a-f]{32}$/);
  assert.notEqual(a!.c, b!.c);
  assert.equal(Object.keys(a!).at(-1), "c");
  assert.match(newCloid(), /^0x[0-9a-f]{32}$/);
});

test("T3 : réponse perdue mais ordre au marché exécuté → on rend l'exécution, aucun 2e ordre", async () => {
  reset(); S.mode = "coupure"; S.byCloid = "filled";
  const f = await hlMarketOrder(KEY, ETH, true, 0.5, 100);
  assert.deepEqual([f.size, f.avgPx, f.oid], [0.5, 100.4, 42]);
  assert.equal(S.sent.length, 1);
});

test("T3 : réponse perdue et ordre inconnu deux fois → erreur d'origine, un seul envoi", async () => {
  reset(); S.mode = "coupure";
  await assert.rejects(hlMarketOrder(KEY, ETH, true, 0.5, 100), /timeout/i);
  assert.deepEqual([S.sent.length, S.statusReads], [1, 2]);
});

test("T3 : réponse perdue et état illisible → HlUnknownOrder", async () => {
  reset(); S.mode = "coupure"; S.byCloid = "illisible";
  await assert.rejects(hlMarketOrder(KEY, ETH, true, 0.5, 100), HlUnknownOrder);
});

test("T3 : refus net (statut err, HTTP 400) → aucune relecture ; HTTP 502 → relecture", async () => {
  reset(); S.mode = "refus";
  await assert.rejects(hlMarketOrder(KEY, ETH, true, 0.5, 100), /refusé/);
  reset(); S.mode = "http400";
  await assert.rejects(hlMarketOrder(KEY, ETH, true, 0.5, 100));
  assert.equal(S.statusReads, 0);
  reset(); S.mode = "http502"; S.byCloid = "filled";
  assert.equal((await hlMarketOrder(KEY, ETH, true, 0.5, 100)).size, 0.5);
  assert.equal(S.statusReads, 1);
});

test("T3 : stop dont la réponse se perd mais posé → on garde son numéro, pas de 2e stop", async () => {
  reset(); S.mode = "coupure"; S.byCloid = "open";
  assert.equal(await hlPlaceStop(KEY, ETH, "long", 0.5, 95), 42);
  assert.equal(S.sent.length, 1);
});

test("T3 (bug de l'entrée faiseur) : ordre posé mais réponse perdue → il est suivi puis annulé, pas de 2e ordre faiseur", async () => {
  reset(); S.modes = ["coupure"]; S.byCloid = "open";
  await hlMakerEntry(KEY, ACC, ETH, true, 0.5, 100, 6, async () => {}, 2);
  const alo = S.sent.filter((o) => (o.t as { limit?: { tif: string } }).limit?.tif === "Alo");
  assert.equal(alo.length, 2); // 2 essais prévus : le 1er (relu par cloid) est annulé avant le 2e, comme une réponse normale
  assert.ok(S.cancels >= 1);
});

test("T3 (bug de l'entrée faiseur) : état illisible après une coupure → plus rien n'est envoyé", async () => {
  reset(); S.modes = ["coupure"]; S.byCloid = "illisible";
  await assert.rejects(hlMakerEntry(KEY, ACC, ETH, true, 0.5, 100, 6, async () => {}, 3), HlUnknownOrder);
  assert.equal(S.sent.length, 1);
});

test("T3 : refus net d'un ordre faiseur → nouvel essai, comme avant", async () => {
  reset(); S.modes = ["refus", "refus"]; // puis le complément au marché passe
  await hlMakerEntry(KEY, ACC, ETH, true, 0.5, 100, 6, async () => {}, 2);
  assert.equal(S.statusReads, 0);
  assert.equal(S.sent.filter((o) => (o.t as { limit?: { tif: string } }).limit?.tif === "Alo").length, 2);
});
