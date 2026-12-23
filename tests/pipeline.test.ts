// 23/12 (séance groupée, technicien) : contrôle d'installation de deploy.yml. Le lot du 23/12 a été refusé deux fois (run
// 51234036728) pour UN appel 546 (WORKER_RESOURCE_LIMIT) de la recherche, alors que le bot tournait ; le retour arrière, sur
// l'ancienne version, a vu le même 546 et a laissé le bot en pause. Le verdict est testé ici en lançant le vrai bout de bash.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const yml = readFileSync(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8");
const fn = (name: string): string => {
  const m = yml.match(new RegExp(`^( *)${name}\\(\\) \\{[\\s\\S]*?^\\1\\}`, "m"));
  assert.ok(m, `fonction ${name} absente de deploy.yml`);
  return m![0];
};
const passe = (ok: string, k546: string, autres: string): boolean => {
  try { execFileSync("bash", ["-c", `${fn("verdict")}\nverdict "$1" "$2" "$3"`, "x", ok, k546, autres]); return true; } catch { return false; }
};

test("verdict : un 546 isolé est toléré, pas deux, et jamais un autre échec", () => {
  assert.equal(passe("3", "0", "0"), true);
  assert.equal(passe("3", "1", "0"), true, "cas du 23/12 : 3 réussis, 1 en 546");
  assert.equal(passe("3", "2", "0"), false, "deux 546 : la version a un vrai problème");
  assert.equal(passe("3", "0", "1"), false, "500, délai dépassé… : refusé comme avant");
  assert.equal(passe("1", "0", "0"), false, "moins de 2 appels réussis");
  assert.equal(passe("", "", ""), false, "base illisible : refusé");
});

test("santé : appel d'échauffement non compté, 546 compté à part, bot relancé toujours vérifié", () => {
  const s = fn("sante");
  assert.match(s, /sleep 60/, "une minute d'échauffement avant la fenêtre comptée");
  assert.match(s, /status_code = 546/);
  assert.match(s, /verdict "\$OK" "\$K546" "\$KO"/);
  assert.match(s, /last_tick_at < '\$T0'/, "le bot doit avoir tourné dans la fenêtre comptée");
});

test("base de données : option valide pour la CLI 2.62.10 (plus de « unknown flag: --remote »)", () => {
  assert.doesNotMatch(yml, /db push --remote/);
  assert.match(yml, /supabase db push --linked --password "\$SUPABASE_DB_PASSWORD" --yes/);
});
