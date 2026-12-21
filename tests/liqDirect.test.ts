// 21/12 (séance ponctuelle, décision A de Ramos 08:23) : collecteur de liquidations en direct. Données inventées, aucune adresse réelle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { LIQ_DIRECT, checkFills, coveredHours, eventsCsv, hourly, liqEvents, liquidatedSide, oracleHashes, oracleMaxGap, segmentOk, type HlTrade } from "../supabase/functions/pulse/engine/liqDirect.ts";

const H = 3_600_000, T0 = Date.UTC(2026, 11, 21, 10);
const hx = (n: number) => "0x" + n.toString(16).padStart(64, "0");
const ZERO = "0x" + "0".repeat(64);
const tr = (o: Partial<HlTrade> & { tid: number }): HlTrade => ({ coin: "AAA", side: "B", px: "1.02", sz: "10", time: T0 + 1_000, hash: hx(1), users: ["0xbuyer", "0xseller"], ...o });

test("oracleHashes : seulement les SetGlobalAction (txs ou liste brute), jamais le hash nul", () => {
  const txs = [{ hash: hx(1), time: 5, action: { type: "SetGlobalAction" } }, { hash: hx(2), time: 6, action: { type: "order" } }, { hash: ZERO, time: 7, action: { type: "SetGlobalAction" } }, null];
  assert.deepEqual([...oracleHashes({ txs })], [[hx(1), 5]]);
  assert.deepEqual([...oracleHashes(txs)], [[hx(1), 5]]);
  assert.equal(oracleHashes({ erreur: "x" }).size, 0);
});

test("liqEvents : hash d'oracle → liquidation ; B = short liquidé, A = long liquidé ; une fois par (marché, tid) ; marchés de Pulse seulement", () => {
  const orc = new Map([[hx(1), T0]]);
  const ev = liqEvents([
    tr({ tid: 1 }), tr({ tid: 1 }) /* reçu deux fois */, tr({ tid: 2, side: "A", px: "0.99", sz: "-4" }),
    tr({ tid: 3, hash: hx(9) }) /* trade ordinaire */, tr({ tid: 4, hash: ZERO }), tr({ tid: 5, coin: "xyz:AAA" }) /* marché tiers */,
    tr({ tid: 6, coin: "ZZZ" }) /* hors Pulse */, tr({ tid: 7, px: "0" }), tr({ tid: 8, side: "?" }),
  ], orc, new Set(["AAA"]));
  assert.deepEqual(ev.map((e) => [e.tid, e.side, e.sz]), [[1, "short", 10], [2, "long", 4]]);
  assert.ok(Math.abs(ev[0].usd - 10.2) < 1e-9 && Math.abs(ev[1].usd - 3.96) < 1e-9, "usd = prix × taille");
  assert.equal(liquidatedSide("B"), "short"); assert.equal(liquidatedSide("A"), "long"); assert.equal(liquidatedSide("x"), null);
});

test("oracleMaxGap : trous entre mises à jour d'oracle, bords de la fenêtre compris", () => {
  assert.equal(oracleMaxGap([T0 + 3_000, T0 + 6_000, T0 + 9_000], T0, T0 + 12_000), 3_000);
  assert.equal(oracleMaxGap([T0 + 3_000, T0 + 40_000], T0, T0 + 42_000), 37_000);
  assert.equal(oracleMaxGap([], T0, T0 + 60_000), 60_000, "aucune mise à jour connue = toute la fenêtre");
  assert.equal(oracleMaxGap([T0 - 5_000, T0 + 1_000], T0, T0 + 2_000), 1_000, "hors fenêtre ignoré");
});

test("checkFills : champ liquidation et côté liquidé (acheteur = short, vendeur = long)", () => {
  const t = tr({ tid: 11, side: "B" });
  assert.deepEqual(checkFills([{ tid: 11, liquidation: { liquidatedUser: "0xBUYER" } }], t), { liq: true, sideOk: true });
  assert.deepEqual(checkFills([{ tid: 11, liquidation: { liquidatedUser: "0xseller" } }], t), { liq: true, sideOk: false });
  assert.deepEqual(checkFills([{ tid: 11 }], t), { liq: false, sideOk: null });
  assert.equal(checkFills([{ tid: 12 }], t), null); assert.equal(checkFills({ error: 1 }, t), null);
});

test("segmentOk : flux coupé, oracle troué ou contrôles faux → segment non valable (l'heure n'ira pas dans hl_liq)", () => {
  const base = { t0: T0, t1: T0 + 570_000, downMs: 0, oracleGapMs: 4_000, checks: [] };
  assert.equal(segmentOk(base).ok, true);
  assert.equal(segmentOk({ ...base, downMs: 11_000 }).ok, false);
  assert.equal(segmentOk({ ...base, oracleGapMs: 16_000 }).ok, false);
  assert.equal(segmentOk({ ...base, t1: T0 }).ok, false);
  const ok = { liq: true, sideOk: true }, no = { liq: false, sideOk: null };
  assert.equal(segmentOk({ ...base, checks: [ok, ok, ok] }).ok, true);
  assert.equal(segmentOk({ ...base, checks: [ok, no, no] }).ok, false, "précision < 80 %");
  assert.equal(segmentOk({ ...base, checks: [ok, no] }).ok, true, "moins de 3 contrôles : pas de verdict sur la précision");
  assert.equal(segmentOk({ ...base, checks: [ok, { liq: true, sideOk: false }, { liq: true, sideOk: false }] }).ok, false, "sens contredit");
});

test("eventsCsv : colonnes de hl_liq_direct, aucune adresse ni hash", () => {
  const csv = eventsCsv(liqEvents([tr({ tid: 1 })], new Set([hx(1)])));
  assert.equal(csv.split("\n")[0], "coin,tid,time,side,px,sz,usd");
  assert.ok(!/0xbuyer|0xseller|0x0+1\b/.test(csv));
  assert.match(csv, /^AAA,1,2026-12-21T10:00:01\.000Z,short,1\.02,10,/m);
});

test("coveredHours + hourly : seules les heures terminées et couvertes à ≥ 55 min par des segments valables", () => {
  const seg = (a: number, b: number, ok = true) => ({ t0: T0 + a * 60_000, t1: T0 + b * 60_000, ok });
  const runs = [seg(0, 29), seg(30, 59.5), seg(60, 80), seg(80, 100, false), seg(100, 125), seg(125, 170)];
  assert.deepEqual(coveredHours(runs, T0 + 3 * H), [T0], "10 h : 58,5 min ; 11 h : 40 min valables ; 12 h : 50 min");
  assert.deepEqual(coveredHours(runs, T0 + 30 * 60_000), [], "heure pas finie");
  assert.equal(LIQ_DIRECT.hourMinCoveredS, 3_300);
  const ev = liqEvents([tr({ tid: 1, time: T0 + 1 }), tr({ tid: 2, side: "A", time: T0 + 2 }), tr({ tid: 3, time: T0 + H + 5 })], new Set([hx(1)]));
  assert.deepEqual(hourly(ev, new Set([T0])), [{ coin: "AAA", t: T0, long_usd: 10.2, short_usd: 10.2, n_long: 1, n_short: 1 }]);
});

test("workflow : horaire seulement (rien ne part d'une branche), un job à la fois, aucune clé de trading, arrêt documenté", () => {
  const y = readFileSync(".github/workflows/liq-direct.yml", "utf8");
  assert.match(y, /schedule:/); assert.ok(!/^\s*push:/m.test(y), "jamais sur push");
  assert.match(y, /concurrency:\s*\n\s*group: liq-direct\s*\n\s*cancel-in-progress: false/);
  assert.ok(!/PRIVATE_KEY|WALLET|HL_KEY|HL_SECRET|api\/perps|functions\/v1/.test(y), "aucune clé ni appel à Pulse");
  assert.match(y, /add-mask::\$a/, "comptes d'oracle masqués dans le journal");
  assert.match(y, /ARRÊT/);
});

test("écriture SQL et migration : création et insertion seules (on conflict do nothing), rien modifié ni supprimé", () => {
  const sql = readFileSync("scripts/liq-direct.sql", "utf8").replace(/--.*$/gm, "").replace(/on commit drop/g, ""); // tables temporaires seulement
  assert.equal((sql.match(/on conflict[^;]*do nothing/gi) ?? []).length, 3);
  assert.ok(!/\b(update|delete|drop|truncate|alter)\b/i.test(sql));
  const mig = readFileSync("supabase/migrations/20261221120000_hl_liq_direct.sql", "utf8").replace(/--.*$/gm, "").replace(/^grant .*$/gm, ""); // droits comme hl_liq
  assert.ok(!/\b(update|delete|drop|truncate|insert)\b/i.test(mig) && !/alter table (?!public\.hl_liq_direct(_runs)? enable row level security)/i.test(mig));
});

test("import Reservoir : complète les heures absentes de hl_liq (plus de « après la dernière heure », bloqué par le direct)", () => {
  const y = readFileSync(".github/workflows/import-reservoir.yml", "utf8");
  assert.ok(!/q\.t > coalesce\(\(select max\(h\.t\) from hl_liq/.test(y));
  assert.match(y, /insert into hl_liq select \* from q\s*\n\s*on conflict \(coin, t\) do nothing;/);
});

test("script : se charge sans réseau et refuse un mode inconnu", () => {
  const p = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/liq-direct.ts"], { encoding: "utf8" });
  assert.equal(p.status, 2, p.stderr);
});
