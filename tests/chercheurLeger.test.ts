// 22/12 (séance ponctuelle, technicien) : CHERCHEUR LÉGER après la saturation de la base (nuit du 21 au 22/12).
// Le chercheur Actions relisait toutes les lignes research 15m (select *, CTE matérialisée) et écrivait chaque réglage jugé,
// rejetés compris (des milliers de lignes jsonb par heure, effacées 3 jours plus tard par Supabase).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { keyHash, HashedSeen, ghaKeep, ghaSeenCsv } from "../supabase/functions/pulse/engine/seenHash.ts";

test("keyHash = 16 premiers caractères du md5, comme left(md5(key), 16) en SQL", () => {
  assert.equal(keyHash("abc"), "900150983cd24fb0");
  assert.equal(keyHash("gha|x").length, 16);
});

test("HashedSeen : lu depuis les hash de la base, interrogé et complété avec les clés en clair ; la taille compte les essais", () => {
  const s = new HashedSeen([keyHash("gha|a"), keyHash("gha|b")]);
  assert.equal(s.size, 2);
  assert.equal(s.has("gha|a"), true); assert.equal(s.has("gha|c"), false);
  s.add("gha|c"); s.add("gha|a");
  assert.equal(s.has("gha|c"), true); assert.equal(s.size, 3);
});

test("ghaKeep : un réglage rejeté au hasard n'est plus écrit dans research ; prometteuse, à surveiller et plan imposé le sont", () => {
  const r = (verdict: string, rationale: string | null) => ({ verdict, rationale }) as never;
  assert.equal(ghaKeep(r("rejetée", null)), false);
  assert.equal(ghaKeep(r("rejetée", "plan #1 relu une fois (C-G)")), true); // une seule lecture : la trace reste
  assert.equal(ghaKeep(r("à surveiller", null)), true);
  assert.equal(ghaKeep(r("prometteuse", null)), true);
});

test("ghaSeenCsv : une ligne hash,produit par réglage jugé (aucun chiffre, aucune clé en clair)", () => {
  const csv = ghaSeenCsv([{ key: "gha|a", product: "hl:AAA" }, { key: "gha|b", product: "hl:BBB" }] as never);
  assert.equal(csv, `${keyHash("gha|a")},hl:AAA\n${keyHash("gha|b")},hl:BBB\n`);
  assert.equal(ghaSeenCsv([]), "");
});

test("chercheur.yml : requêtes plafonnées, export sans select * ni CTE matérialisée, rejetés hors de research, research_seen lu et écrit", () => {
  const y = readFileSync(".github/workflows/chercheur.yml", "utf8");
  assert.match(y, /statement_timeout=\d+s/);
  assert.match(y, /lock_timeout=\d+s/);
  assert.doesNotMatch(y, /select \* from research/);
  assert.match(y, /left\(md5\(key\), 16\)/);
  assert.match(y, /from research_seen/);
  assert.match(y, /insert into research_seen/);
  assert.match(y, /delete from research_seen where at < now\(\) - interval '30 days'/);
});

test("migration : les deux index faits à la main et research_seen, idempotents, sans concurrently ni suppression", () => {
  const sql = readFileSync("supabase/migrations/20261222190000_chercheur_leger.sql", "utf8");
  assert.match(sql, /create index if not exists research_created_at on public\.research \(created_at desc\)/);
  assert.match(sql, /create index if not exists research_market on public\.research \(product, kind, interval\)/);
  assert.match(sql, /create table if not exists public\.research_seen/);
  assert.match(sql, /on conflict do nothing/);
  const code = sql.replace(/--.*$/gm, ""); // commentaires retirés : seules les instructions comptent
  assert.doesNotMatch(code, /concurrently|drop |delete from|update \S+ set|truncate/i);
});
