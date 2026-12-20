import { test } from "node:test";
import assert from "node:assert/strict";
import { hlMakerEntry, isBotEntryCloid, type HlAsset } from "../supabase/functions/pulse/engine/hyperliquid.ts";

// faux Hyperliquid minimal pour l'entrée « faiseur »
const S = { fills: [] as { coin: string; px: string; sz: string; side: string; time: number; closedPnl: string; fee: string; oid: number; dir: string }[], sent: [] as string[], cloids: [] as string[], cancelFails: false, aloFill: 0, fillsLag: false };
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? "{}"));
  const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
  if (String(url).endsWith("/info")) {
    if (body.type === "l2Book") return ok({ levels: [[{ px: "100" }], [{ px: "100.1" }]] });
    if (body.type === "userFillsByTime") return ok(S.fillsLag ? [] : S.fills);
    if (body.type === "orderStatus") return ok({ status: "order", order: { status: S.aloFill >= 0.5 ? "filled" : "canceled", order: { origSz: "0.5", sz: String(0.5 - S.aloFill), limitPx: "100" } } });
    throw new Error(body.type);
  }
  const a = body.action;
  if (a.type === "cancel") { S.sent.push("cancel"); return ok(S.cancelFails ? { status: "err", response: "réseau" } : { status: "ok", response: { type: "cancel", data: { statuses: ["success"] } } }); }
  const o = a.orders[0];
  if (o.t.limit.tif === "Alo") {
    S.sent.push(`alo@${o.p}`); S.cloids.push(String(o.c));
    if (S.aloFill) S.fills.push({ coin: "ETH", px: "100", sz: String(S.aloFill), side: "B", time: Date.now(), closedPnl: "0", fee: "0", oid: 7, dir: "Open" });
    return ok({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 7 } }] } } });
  }
  S.sent.push(`marché ${o.s}`);
  return ok({ status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: o.s, avgPx: "100.2", oid: 8 } }] } } });
}) as typeof fetch;

const KEY = "0x" + "11".repeat(32), ACC = "0x" + "ab".repeat(20);
const ETH: HlAsset = { index: 1, name: "ETH", szDecimals: 3, maxLeverage: 25 };
const reset = () => { S.fills = []; S.sent = []; S.cloids = []; S.cancelFails = false; S.aloFill = 0; S.fillsLag = false; };
const run = () => hlMakerEntry(KEY, ACC, ETH, true, 0.5, 100, 6, async () => {}, 1); // un seul essai (comportement de base)

test("entrée faiseur : exécutée en entier au meilleur prix d'achat → aucun ordre au marché", async () => {
  reset(); S.aloFill = 0.5;
  const f = await run();
  assert.deepEqual([f.size, f.avgPx, f.makerSize], [0.5, 100, 0.5]);
  assert.ok(S.sent[0] === "alo@100" && !S.sent.some((x) => x.startsWith("marché")));
});

test("entrée faiseur : partiellement exécutée → le reste au marché, prix moyen juste", async () => {
  reset(); S.aloFill = 0.2;
  const f = await run();
  assert.equal(f.size, 0.5); assert.equal(f.makerSize, 0.2);
  assert.ok(Math.abs(f.avgPx - (0.2 * 100 + 0.3 * 100.2) / 0.5) < 1e-9);
  assert.deepEqual(S.sent, ["alo@100", "cancel", "marché 0.3"]);
});

test("entrée faiseur : annulation impossible → RIEN de plus n'est envoyé (pas de position doublée)", async () => {
  reset(); S.cancelFails = true;
  await assert.rejects(run());
  assert.ok(!S.sent.some((x) => x.startsWith("marché")));
});

test("entrée faiseur (bug XRP du 28/11) : exécutions affichées en retard → la taille vient de l'état de l'ordre, pas de doublon", async () => {
  reset(); S.aloFill = 0.5; S.fillsLag = true; // l'ordre est exécuté, mais la liste des exécutions ne le montre pas encore
  const f = await run();
  assert.equal(f.size, 0.5);
  assert.ok(!S.sent.some((x) => x.startsWith("marché")), `envoyé : ${S.sent.join(", ")}`);
});

test("résultat d'un trade (bug XMR du 28/11) : la fermeture du trade précédent n'est plus comptée deux fois", async () => {
  const { realizedPnl } = await import("../supabase/functions/pulse/engine/perpsHl.ts");
  const t = (iso: string) => Date.parse(iso);
  S.fills = [
    { coin: "XMR", dir: "Close Long", px: "433.88", sz: "0.067", closedPnl: "1.05994", fee: "0.013081", time: t("2026-11-28T09:00:26Z"), oid: 1, side: "A" },
    { coin: "XMR", dir: "Open Long", px: "439.92", sz: "0.051", closedPnl: "0", fee: "0.010096", time: t("2026-11-28T09:01:06Z"), oid: 2, side: "B" },
    { coin: "XMR", dir: "Close Long", px: "440.99", sz: "0.051", closedPnl: "0.05457", fee: "0.01012", time: t("2026-11-28T13:00:05Z"), oid: 3, side: "A" },
  ];
  S.fillsLag = false;
  const pnl = await realizedPnl("0x" + "ab".repeat(20), "XMR", t("2026-11-28T09:01:07Z"));
  assert.ok(Math.abs(pnl! - 0.034354) < 1e-6, `résultat ${pnl}`);
});

test("résultat d'un trade : si la fermeture n'est pas encore visible chez Hyperliquid, pas de faux « −frais » (estimation à la place)", async () => {
  const { realizedPnl } = await import("../supabase/functions/pulse/engine/perpsHl.ts");
  const t = (iso: string) => Date.parse(iso);
  S.fills = [{ coin: "XMR", dir: "Open Long", px: "439.92", sz: "0.051", closedPnl: "0", fee: "0.010096", time: t("2026-11-28T09:01:06Z"), oid: 2, side: "B" }];
  S.fillsLag = false;
  assert.equal(await realizedPnl("0x" + "ab".repeat(20), "XMR", t("2026-11-28T09:01:07Z"), { tries: 2, waitMs: 0 }), null);
});

test("objectif faiseur : posé en ordre « ajout de liquidité seulement » ET « réduction seulement », au prix objectif", async () => {
  const { hlPlaceTakeProfit } = await import("../supabase/functions/pulse/engine/hyperliquid.ts");
  reset();
  let order: { b: boolean; r: boolean; p: string; t: { limit: { tif: string } } } | null = null;
  const prev = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    order = body.action?.orders?.[0] ?? null;
    return new Response(JSON.stringify({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 42 } }] } } }), { status: 200 });
  }) as typeof fetch;
  assert.equal(await hlPlaceTakeProfit(KEY, ETH, "short", 0.5, 95.04), 42);
  assert.deepEqual([order!.b, order!.r, order!.t.limit.tif], [true, true, "Alo"]); // short → achat de fermeture, réduction seulement
  globalThis.fetch = (async () => new Response(JSON.stringify({ status: "ok", response: { type: "order", data: { statuses: [{ error: "Post only order would have immediately matched" }] } } }), { status: 200 })) as typeof fetch;
  assert.equal(await hlPlaceTakeProfit(KEY, ETH, "long", 0.5, 99), null); // prix déjà au-delà : refusé → le bot sortira au marché
  globalThis.fetch = prev;
});


test("entrée faiseur (29/11) : 3 essais, reposée au nouveau meilleur prix ; pas de course au-delà de 0,3 % ; le reste au marché", async () => {
  const prev = globalThis.fetch;
  const orders = new Map<number, { sz: number; filled: number; px: number }>(); let bid = 100, nextOid = 100; const sent: string[] = [];
  const plan = [0.2, 0.1, 0]; // quantité exécutée à chaque essai
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (String(url).endsWith("/info")) {
      if (body.type === "l2Book") return ok({ levels: [[{ px: String(bid) }], [{ px: String(bid + 0.1) }]] });
      if (body.type === "orderStatus") { const o = orders.get(body.oid)!; return ok({ status: "order", order: { status: "canceled", order: { origSz: String(o.sz), sz: String(o.sz - o.filled), limitPx: String(o.px) } } }); }
      throw new Error(body.type);
    }
    const a = body.action;
    if (a.type === "cancel") { sent.push("cancel"); bid += 0.1; return ok({ status: "ok", response: { type: "cancel", data: { statuses: ["success"] } } }); } // le marché monte entre deux essais
    const o = a.orders[0];
    if (o.t.limit.tif === "Alo") { const oid = nextOid++; orders.set(oid, { sz: Number(o.s), filled: plan[orders.size] ?? 0, px: Number(o.p) }); sent.push(`alo ${o.s}@${o.p}`); return ok({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid } }] } } }); }
    sent.push(`marché ${o.s}`);
    return ok({ status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: o.s, avgPx: "100.5", oid: 9 } }] } } });
  }) as typeof fetch;
  const f = await hlMakerEntry(KEY, ACC, ETH, true, 0.5, 100, 6, async () => {}, 3);
  assert.deepEqual(sent, ["alo 0.5@100", "cancel", "alo 0.3@100.1", "cancel", "alo 0.2@100.2", "cancel", "marché 0.2"]);
  assert.equal(f.makerSize, 0.3); assert.equal(f.size, 0.5);
  assert.ok(Math.abs(f.avgPx - (0.2 * 100 + 0.1 * 100.1 + 0.2 * 100.5) / 0.5) < 1e-9);
  // le prix a filé de plus de 0,3 % : pas de nouvel ordre faiseur, directement au marché
  orders.clear(); sent.length = 0; bid = 100.5;
  const g = await hlMakerEntry(KEY, ACC, ETH, true, 0.5, 100, 6, async () => {}, 3);
  assert.deepEqual(sent, ["marché 0.5"]); assert.equal(g.makerSize, 0);
  globalThis.fetch = prev;
});

test("entrée faiseur (1/12, technicien) : partie faiseur sous 10 $ et reste sous 10 $ → complétée au marché, jamais une position < 10 $", async () => {
  reset(); S.aloFill = 0.03; // 3 $ exécutés sur 10,50 $ voulus, reste 7,50 $ : avant, le bot gardait une position de 3 $ (stop risquant d'être refusé)
  const f = await hlMakerEntry(KEY, ACC, ETH, true, 0.105, 100, 6, async () => {}, 1);
  assert.deepEqual(S.sent, ["alo@100", "cancel", "marché 0.102"]); // au moins 10,2 $ au marché : ordre accepté par Hyperliquid
  assert.ok(f.size * 100 >= 10, `taille finale ${f.size}`);
  assert.equal(f.makerSize, 0.03);
});

test("entrée faiseur (1/12) : partie faiseur déjà ≥ 10 $ et reste < 10 $ → on garde la partie faiseur, rien au marché", async () => {
  reset(); S.aloFill = 0.12; // 12 $ exécutés sur 15 $ voulus, reste 3 $
  const f = await hlMakerEntry(KEY, ACC, ETH, true, 0.15, 100, 6, async () => {}, 1);
  assert.equal(f.size, 0.12);
  assert.ok(!S.sent.some((x) => x.startsWith("marché")));
});

test("prix de sortie réel (6/12, accord n° 2) : deux « Close » à 1,00 et 1,02, même taille → sortie 1,01", async () => {
  const { realizedClose, realizedPnl } = await import("../supabase/functions/pulse/engine/perpsHl.ts");
  const t0 = Date.parse("2026-12-02T10:00:00Z");
  S.fills = [
    { coin: "ENA", dir: "Open Long", px: "0.99", sz: "20", closedPnl: "0", fee: "0.01", time: t0, oid: 1, side: "B" },
    { coin: "ENA", dir: "Close Long", px: "1.00", sz: "10", closedPnl: "0.1", fee: "0.005", time: t0 + 60_000, oid: 2, side: "A" },
    { coin: "ENA", dir: "Close Long", px: "1.02", sz: "10", closedPnl: "0.3", fee: "0.005", time: t0 + 61_000, oid: 3, side: "A" },
  ];
  S.fillsLag = false;
  const r = await realizedClose(ACC, "ENA", t0);
  assert.ok(r && Math.abs(r.exitPx! - 1.01) < 1e-9, `sortie ${r?.exitPx}`);
  assert.ok(Math.abs(r!.pnl - 0.38) < 1e-9, `résultat ${r?.pnl}`);
  assert.equal(await realizedPnl(ACC, "ENA", t0), r!.pnl, "realizedPnl = enveloppe de realizedClose");
});

test("entrée faiseur (20/12) : annulation impossible → l'ordre laissé sur le carnet porte la marque du bot (nettoyable plus tard)", async () => {
  reset(); S.cancelFails = true;
  await assert.rejects(run());
  assert.equal(S.cloids.length, 1);
  assert.match(S.cloids[0]!, /^0x[0-9a-f]{32}$/); // cloid valide pour Hyperliquid (128 bits)
  assert.ok(isBotEntryCloid(S.cloids[0]), `cloid ${S.cloids[0]} non reconnu comme entrée du bot`);
  assert.ok(!isBotEntryCloid("0x" + "ab".repeat(16)) && !isBotEntryCloid(undefined), "un ordre manuel ou sans cloid n'est jamais pris pour une entrée du bot");
});
