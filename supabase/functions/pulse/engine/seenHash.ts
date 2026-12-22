// 22/12 (séance ponctuelle, technicien) : CHERCHEUR LÉGER. Utilisé par scripts/chercheur.ts (GitHub Actions) seulement, jamais
// par index.ts. Les réglages déjà jugés ne voyagent plus en clair (clés de ~120 caractères) mais en hash de 16 caractères,
// identiques à left(md5(key), 16) en SQL ; les réglages rejetés au hasard ne vont plus dans research (table research_seen).
import { createHash } from "node:crypto";
import type { GhaRow } from "./chercheurGha.ts";

export const keyHash = (key: string): string => createHash("md5").update(key).digest("hex").slice(0, 16);

/** Ensemble des réglages déjà jugés, rempli de hash ; has / add prennent la clé en clair (runMarket inchangé). size = essais vus. */
export class HashedSeen extends Set<string> {
  constructor(hashes: Iterable<string> = []) { super(); for (const h of hashes) super.add(h); }
  override has(key: string): boolean { return super.has(keyHash(key)); }
  override add(key: string): this { return super.add(keyHash(key)); }
}

/** Ligne écrite dans research : tout sauf un réglage tiré au hasard et rejeté. Un plan imposé (rationale : C-G, C-H) garde sa trace. */
export const ghaKeep = (r: Pick<GhaRow, "verdict" | "rationale">): boolean => r.verdict !== "rejetée" || r.rationale != null;

/** research_seen : « hash,produit » par réglage jugé (CSV sans en-tête). */
export const ghaSeenCsv = (rows: Pick<GhaRow, "key" | "product">[]): string => rows.map((r) => `${keyHash(r.key)},${r.product}\n`).join("");
