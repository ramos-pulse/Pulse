import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 23/12 (séance ponctuelle, décision A de Ramos 10:46) : interrupteur « Alerte +1 R » dans les réglages rapides du bot perps, à côté
// de « Extra souple ». Il appelle /api/perps/config {"alerteR": 1} pour allumer, {"alerteR": null} pour couper (S26).
const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
/** Extrait une fonction du script de l'appli par son nom (jusqu'à la ligne « } » qui la ferme). */
function fn(name: string): string {
  const i = html.search(new RegExp(`(async )?function ${name}\\(`));
  assert.ok(i >= 0, `fonction ${name} introuvable`);
  const j = html.indexOf("\n}\n", i);
  return html.slice(i, j + 2);
}

test("interrupteur alerte : quickApply('alerte') envoie {alerteR: 1} puis {alerteR: null} à /api/perps/config", async () => {
  const calls: [string, unknown][] = [], toasts: string[] = [];
  const api = async (u: string, o: { body: string }) => { calls.push([u, JSON.parse(o.body)]); return {}; };
  const S = { bots: { perps: { config: {} }, spot: { config: {} } }, rules: { aggrLevels: [] } };
  const make = new Function("api", "toast", "refresh", "S", "$", "QS_OPEN", `${fn("quickApply")}; return quickApply;`);
  const quickApply = make(api, (t: string) => toasts.push(t), async () => {}, S, () => ({ classList: { contains: () => false } }), false);
  await quickApply("alerte", true);
  await quickApply("alerte", false);
  assert.deepEqual(calls, [["/api/perps/config", { alerteR: 1 }], ["/api/perps/config", { alerteR: null }]]);
  assert.match(toasts[0], /\+1 R/);
});

test("interrupteur alerte : ligne « Alerte +1 R » dans le bloc du bot perps, état lu dans config.alerteR, clic branché", () => {
  const sheet = fn("quickSheet");
  const perps = sheet.slice(sheet.indexOf("BOT 2 · PERPS"), sheet.indexOf("Levier"));
  assert.match(perps, /row\("Alerte \+1 R"/, "ligne dans le bloc perps");
  assert.match(perps, /tg\(pc\.alerteR != null, "qalerte"\)/, "allumé si alerteR est réglé");
  assert.ok(perps.indexOf("Alerte +1 R") > perps.indexOf("Extra souple"), "à côté de « Extra souple »");
  assert.match(html, /if \(t\.dataset\.qalerte\) \{ const on = S\.bots\.perps\.config\?\.alerteR == null; return quickApply\("alerte", on\); \}/);
});
