// Sonde : contrôle Reservoir 15m contre candleSnapshot (fonctions de la proposition), et trous AVANT fill15m.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const { checkReservoir, fill15m } = await import(join(process.cwd(), "supabase/functions/pulse/engine/chercheurGha.ts"));
const [inDir, list] = process.argv.slice(2);
const BAR = 900_000;
for (const coin of list!.split(",")) {
  const f = join(inDir!, "candles", `${coin}.json`);
  if (!existsSync(f)) { console.log(coin, ": pas de fichier"); continue; }
  const raw = (JSON.parse(readFileSync(f, "utf8")) as number[][]).map(([t, o, h, l, c, v]) => ({ t: t!, o: o!, h: h!, l: l!, c: c!, v: v! }));
  let gaps = 0, maxGap = 0, gapAt = 0;
  for (let i = 1; i < raw.length; i++) { const g = (raw[i]!.t - raw[i - 1]!.t) / BAR - 1; if (g > 4) { gaps++; if (g > maxGap) { maxGap = g; gapAt = raw[i - 1]!.t; } } }
  const end = Date.now(), start = end - 5000 * BAR;
  const r = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "15m", startTime: start, endTime: end } }) });
  const snap = ((await r.json()) as { t: number; o: string; h: string; l: string; c: string; v: string }[]).map((x) => ({ t: x.t, o: +x.o, h: +x.h, l: +x.l, c: +x.c, v: +x.v }));
  const chk = checkReservoir(fill15m(raw), snap);
  const d = (t: number) => new Date(t).toISOString().slice(0, 16);
  console.log(`${coin} : ${raw.length} tranches avec échanges, ${d(raw[0]!.t)} → ${d(raw[raw.length - 1]!.t)} | trous > 1 h avant remplissage : ${gaps} (max ${maxGap} tranches vides, après ${gapAt ? d(gapAt) : "-"}) | contrôle : ${chk.ok ? "OK" : "REFUSÉ"} (${chk.why}), communes ${chk.common}, clôtures ${(chk.closeShare * 100).toFixed(2)} %, volume × ${chk.volRatio?.toFixed(4)}`);
  await new Promise((ok) => setTimeout(ok, 6000));
}
