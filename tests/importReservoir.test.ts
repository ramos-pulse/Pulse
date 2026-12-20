// 20/12 (technicien, P-C du brainstorming, vote unanime) : le trou hl_oi du 18/11 au 27/11 n'a jamais été comblé
// (« INSERT 0 0 » aux imports du 15/12 et du 16/12). Cause : import-reservoir.yml prenait pour « mesures de Pulse » toute ligne
// de hl_oi datée ≥ 18/11, y compris les heures déjà importées (Coinalyze, Dune : funding = null). La borne « avant la 1re mesure
// de Pulse » tombait donc sur la 1re heure importée, et le contrôle d'échelle pouvait comparer Reservoir à un autre import.
// Les mesures propres de Pulse sont celles qui portent un funding (recordHlOi l'écrit toujours, les imports jamais).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const yml = readFileSync(new URL("../.github/workflows/import-reservoir.yml", import.meta.url), "utf8");
const sql = yml.slice(yml.indexOf("<<'SQL'"), yml.indexOf("\n          SQL\n"));

test("import reservoir : le contrôle d'échelle ne lit que les mesures propres de Pulse (funding non nul)", () => {
  const p = sql.split("\n").find((l) => /create temp table p as /.test(l));
  assert.ok(p, "table p présente");
  assert.match(p!, /funding is not null/);
});

test("import reservoir : la borne d'ajout est la 1re mesure propre de Pulse, pas la 1re ligne quelconque de hl_oi", () => {
  assert.doesNotMatch(sql, /min\(o\.t\) from hl_oi/);
  assert.match(sql, /create temp table p0 as select coin, min\(t\) t0 from p group by coin/);
  assert.match(sql, /d\.t < p0\.t0/);
  assert.match(sql, /on conflict \(coin, t\) do nothing/);
});

test("import reservoir : le journal compte, marché par marché, les heures déjà en base et les nouvelles avant d'écrire", () => {
  const i = sql.indexOf("deja_en_base"), w = sql.indexOf("insert into hl_oi");
  assert.ok(i > 0 && w > i, "compte affiché avant l'écriture (aussi en mode verifier)");
  assert.ok(sql.indexOf("\\if :imp") > i, "compte hors du bloc d'écriture");
});
