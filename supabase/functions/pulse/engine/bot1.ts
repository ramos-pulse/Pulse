// 10/12 (décision de Ramos, 04:05, point 7) : bot 1 (spot Solana) débranché. Plus aucun passage du bot spot ni des agents qui ne
// servent qu'à lui : sélectionneur de tokens, agent nouveaux tokens, relevé des frais Jupiter, écarts entre DEX.
// Aucune donnée effacée (trades, token_universe, arb_log restent). Le code mort sera retiré plus tard (point 8, après 3 à 5 jours).
export const BOT1 = { on: false };
export const BOT1_AGENTS = ["selector", "fresh", "arb", "costs"] as const;
export type Bot1Agent = (typeof BOT1_AGENTS)[number];
/** Bots qui font un passage : le spot seulement si le bot 1 est branché. */
export const tickKinds = <K extends string>(kinds: readonly K[], on = BOT1.on): K[] => kinds.filter((k) => on || k !== "spot");
/** Lance un agent du bot 1 seulement si le bot 1 est branché. */
export async function bot1Agent(_name: Bot1Agent, run: () => Promise<string>, on = BOT1.on): Promise<string> {
  return on ? await run() : "bot 1 débranché";
}
