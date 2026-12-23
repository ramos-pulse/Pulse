// Fonction Supabase « pulse » : appelée chaque minute par le cron (tick des deux bots) et par l'app (API).
//   POST /pulse/tick                 cron (en-tête x-cron-secret)
//   GET  /pulse/api/state            état des deux missions
//   POST /pulse/api/{spot|perps}/{start|pause|stop|goal}
//   GET  /pulse/api/backtest?market=N
import { createClient } from "npm:@supabase/supabase-js@2";
import { riskPerTrade } from "./engine/brain.ts";
import { candles as getCandles, hourlyCandles } from "./engine/candles.ts";
import { env, listTokenAccounts, rpc, SOL_RESERVE as SOL_KEEP, token2022Danger } from "./engine/solana.ts";
import { currentPerpsValue, getPerpsWalletAddress, liquidatePerps, runPerpsTick } from "./engine/perps.ts";
import { currentHlValue, getHlAddress, HL_RESEARCH_FEE, liquidateHl, livePlansFirst, runHlTick, softFallbackOk } from "./engine/perpsHl.ts";
import { hlAccount, hlAgents, hlCredentials, hlMarkets, hlMids, hlOpenOrders, hlSpotBalances } from "./engine/hyperliquid.ts";
import { currentValue, getWalletAddress, liquidate, runTick } from "./engine/spot.ts";
import { SOL_MINT, USDC_MINT, tradable, formOf, FORM, PLAN_RISK, AGGR_LEVELS, perpsConfigNote, AGGRESSIVE, BREAKER_STEPS, dayKey, effectiveAggr, LEVERAGES, marketFilter, type Candle, migratePositions, NERVE_LEVELS, PARTIAL, VAULT_STEPS, backtest, backtestRsi, loadConfig, loadMemory, loadPerpsConfig, PERPS_ASSETS, PERPS_RULES, PRESETS, RISK, RULES, sanitizeRsi, sanitizeTrend, STRATEGY, TOKENS, researchSide, EXTRA_SOFT, allTokens, setExtraTokens, perpsMarkets, setPerpsMarkets, PERPS_PLANS_MAX, type PerpsMarket, type TokenInfo, type Memory, type Interval, type Params, type PerpsPlan, type RsiParams, type SpotPlan } from "./engine/strategy.ts";
import { candidateKey, setExitBias, describe, evaluate, mutate, randomCandidate, seeded, simulate, tempo, type Candidate, type Evaluation, type Market, pickMarket, recordCycle, trialsFor, familyWeights, mathShare, emptyStats, marketKey, type ResearchStats, FAMILIES, type Family, recordIdeas, ideaChance, MATH_GRID } from "./engine/research.ts";
import { lockedMarkets, type Lock } from "./engine/chercheurGha.ts"; // 20/12 (P-A)
import { DbStore, notify, pushHook, type BotKind, type BotState } from "./store.ts";
import { copycatCheck, freshRecord, freshShouldStop, type FreshRecord, freshAffordable, jupTokens, arbScan, bestPools, FRESH, freshCandidates, freshRefusal, impersonates, rankSelection, SELECT, selectionCandidates } from "./engine/agents.ts";
import { newVapid, sendPush, type Subscription, type Vapid } from "./engine/webpush.ts";
import { cleanWallet, CLEANER } from "./engine/cleaner.ts";
import { analyze, LUCK, luckProbability, propose } from "./engine/math.ts";
import { MULTI, SIM_TOUCH, cacheStale, mapLimit, pinStart, queuePending, resumeNext, resumePin, type Pending, type ResumeState, adoptBasket, applyPlans, cacheBars, fitCount, mergeTail, packCandles, planBasketLoad, simExport, simImport, snapSets, unpackCandles, basketCount, basketOf, cyclePlan, evaluateMulti, multiAssets, multiKey, paperMulti, paperSetsOf, worthMulti, type MultiSet } from "./engine/multimarche.ts";
import { essaiOf, essaiSource, type EssaiCfg } from "./engine/essai.ts";
import { gardeEchec, GARDE_ECHEC, type GardeEchec } from "./engine/echec.ts"; // 21/12 (D-K)
import { GATE, demoteStrict, demoted, gatePassed, porteModeOf, type PorteMode, v1CoupeEtat, v1Depuis, v1Pick, planRefOf, planSourceOf, historyMin, historyOf, liveFailed, luckOf, paperOf, paperOk, paperSince, planIdOf, rOfTrade } from "./engine/selection.ts";
import { CHEAP, costChanged, costFromRoundTrip, COSTS, isCheap, tooExpensive, dueForMeasure, setSpotCosts, spotCosts, spotFee, type SpotCosts } from "./engine/costs.ts";
import { getPrices, getQuote } from "./engine/jupiter.ts";
import { BOT1, bot1Agent, tickKinds } from "./engine/bot1.ts";
import { dexPrices } from "./engine/dex.ts";
import { mergePartials, type TradeRow } from "./engine/trades.ts";
import { newBandit, observe, sessionOf, toAvoid, type BanditState } from "./engine/bandit.ts";
import { budgetFor, candlesFor, extendHistory, setsFor, type Extended } from "./engine/reservoir.ts";
import { OBJECTIF, objectifDefi, type ObjRow } from "./engine/objectif.ts"; // 23/12 : objectif de Ramos
import { examenFilter, examenModeOf, type ExamStore } from "./engine/examen.ts"; // 23/12 : examen sur 11 mois (interrupteur éteint par défaut)
import { FAMILY_NAMES, isSetup, PERPS_ONLY, sanitizeSetup, type Extra, type SetupParams, needsFunding, needsOi, oiFromRows, type OiPoint, needsFundBasket } from "./engine/setups.ts";
import { fundBasket, planFundingFetch, emptyAdvance, FUNDREL, type FundBasketPoint, type FundPoint } from "./engine/fundrel.ts";
import { fundingHistory } from "./engine/funding.ts";
import { backtestGrid, gridStale, type GridParams } from "./engine/grid.ts";
import { gridLiveView, gridPlanOf, type GridPlanIn } from "./engine/grilleReel.ts";
import { addToLab, labBias, labView, loadLab, loadRetro, manualView, retroMature, retroPurge, retroRecord, retroRow, retroTodo, retroView, watchLog, RULES as EXIT_RULES, EXIT_LAB, type ExitTrade, type LabState, type ManualTrade } from "./engine/exitlab.ts";
import { settingChanges, type BotSettings } from "./engine/settingslog.ts";
import { NEWS, newsBlock, newsText, nextEvents, parseCalendar, type EcoEvent } from "./engine/calendar.ts";
import { researchFee, summarizeTca, type TcaFill, type TcaSummary } from "./engine/tca.ts";
import { diversify, equityFilter, EQ, mergeEq, SQN, sqnOfList, sqnRisk, strategySqn, traderView, TRADER, weakIsolated, weakIsolatedVeto, demotedTwin, type TwinRow, type EqFilter } from "./engine/trader.ts";
import { familyFactor, FIG, FIG_STD, merge as mergeFig, studyEvents, summarize as summarizeFig, type FigSummary } from "./engine/figstats.ts";
import { backtestFundingCarousel, backtestTokenCarousel, CAROUSEL, CAROUSEL_RUN_MS, carouselValid, loadCarouselState, shuffledGrid, stepPaper, stepTrack, TOKEN_CAROUSEL, type CarouselMarket, type CarouselResult, type CarouselState, type FundingCarousel, type TokenCarousel, type TokenSeries } from "./engine/carousel.ts";

const SUPABASE_URL = env("SUPABASE_URL") ?? "";

/** Clé « service » : son nom varie selon l'âge du projet Supabase. */
function serviceKey(): string | undefined {
  const direct = env("SUPABASE_SERVICE_ROLE_KEY") ?? env("SUPABASE_SECRET_KEY") ?? env("PULSE_SERVICE_KEY");
  if (direct) return direct;
  const many = env("SUPABASE_SECRET_KEYS"); // format JSON {"default": "sb_secret_..."} sur les projets récents
  if (many) { try { const o = JSON.parse(many) as Record<string, string>; return o["default"] ?? Object.values(o)[0]; } catch { /* ignore */ } }
  return undefined;
}
const KEY = serviceKey();
// Créé seulement si la clé existe : sinon la fonction répond avec une erreur claire au lieu de planter au démarrage.
const db = (KEY && SUPABASE_URL ? createClient(SUPABASE_URL, KEY, { auth: { persistSession: false } }) : null) as ReturnType<typeof createClient>;
const TOKEN = (env("DASHBOARD_TOKEN") ?? "").trim().replace(/^["']|["']$/g, ""); // tolère espaces ou guillemets collés par erreur
const KINDS: BotKind[] = ["spot", "perps"];

const MARKETS = [
  ...TOKENS.map((t) => ({ name: `Spot ${t.symbol}`, product: t.candles, allowShort: false, feePct: 0.003, hourlyCost: 0, cap: RISK.maxSpotFraction })),
  { name: "Perps SOL", product: "SOL-USD", allowShort: true, feePct: 0.0012, hourlyCost: 0.00008, cap: PERPS_RULES.maxLeverage },
];

// 30/11 QUOTA : « max-age » = le navigateur garde la vérification CORS 2 h (maximum de Chrome) au lieu de la refaire avant
// chaque demande (≈ 7 200 appels de fonction par jour économisés sur les 500 000 par mois du plan gratuit).
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "x-token, content-type", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-max-age": "7200" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const cronSecret = () => sha256(`${TOKEN}:pulse-cron`);
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ------------------------------------------------------------------ plateforme du bot perps
/** Bot perps sur Hyperliquid quand le secret PERPS_VENUE vaut « hyperliquid » ; sinon Jupiter (comportement actuel). */
const onHl = () => env("PERPS_VENUE")?.trim().toLowerCase() === "hyperliquid";
const perpsTick = (s: DbStore) => (onHl() ? runHlTick(s) : runPerpsTick(s));
const perpsValueNow = () => (onHl() ? currentHlValue() : currentPerpsValue());
const perpsAddress = () => (onHl() ? getHlAddress() : getPerpsWalletAddress());
const perpsLiquidate = (s: DbStore, b: Parameters<typeof liquidatePerps>[1], o: Parameters<typeof liquidatePerps>[2], m: string) => (onHl() ? liquidateHl(s, b, o, m) : liquidatePerps(s, b, o, m));

// ------------------------------------------------------------------ tick
/**
 * 29/11 : demandes de fermeture d'un trade précis (bouton « Fermer ce trade »), valables 15 min.
 * 1/12 (bug 3 du technicien) : UNE CLÉ PAR BOT (« close_requests_spot » / « close_requests_perps ») — avant, les deux bots
 * relisaient et réécrivaient la même clé en même temps et pouvaient effacer une demande toute fraîche de l'appli.
 */
type CloseReq = Record<string, string>;
const closeKey = (kind: BotKind) => `close_requests_${kind}`;
async function readCloseRequests(kind: BotKind): Promise<CloseReq> {
  const { data } = await db.from("app_kv").select("value").eq("key", closeKey(kind)).limit(1);
  return ((data?.[0] as { value?: CloseReq } | undefined)?.value) ?? {};
}
async function updateCloseRequests(kind: BotKind, fn: (r: CloseReq) => void) {
  const r = await readCloseRequests(kind); fn(r);
  const fresh = Date.now() - 15 * 60_000;
  for (const [key, at] of Object.entries(r)) if (Date.parse(at) < fresh) delete r[key];
  await db.from("app_kv").upsert({ key: closeKey(kind), value: r, updated_at: new Date().toISOString() }, { onConflict: "key" });
}

/**
 * 29/11 VEILLE RAPIDE : tant qu'une position « nouveau token » est ouverte, le prix est relu toutes les 10 s pendant le
 * passage (au lieu d'une fois par minute). S'il touche le stop, l'objectif ou le stop suiveur, le passage complet du bot est
 * relancé aussitôt : c'est lui qui vérifie avec une vraie cotation et vend (mêmes règles, même journal).
 */
export const FRESH_WATCH = { everyMs: 10_000, maxMs: 45_000, margin: 0.01 };
async function freshWatch(store: DbStore, out: string): Promise<string> {
  const t0 = Date.now();
  const watched = () => {
    const bot = store.bot("spot"), mem = loadMemory(bot.price_history);
    if (mem.pending || !(bot.status === "running" || bot.status === "paused")) return [];
    return Object.values(mem.positions ?? {}).filter((p) => p.strategy === "nouveau" && p.stop);
  };
  let list = watched();
  while (list.length && Date.now() - t0 < FRESH_WATCH.maxMs) {
    await sleep(FRESH_WATCH.everyMs);
    const px = await getPrices(list.map((p) => p.key)).catch(() => ({} as Record<string, number>));
    const near = list.some((p) => { const v = px[p.key]; return v > 0 && (v <= p.stop! * (1 + FRESH_WATCH.margin) || (p.target != null && v >= p.target * (1 - FRESH_WATCH.margin))); });
    if (near) { out = await runTick(store); list = watched(); }
  }
  return out;
}
/** 30/11 DESK CALENDRIER ÉCONOMIQUE : flux relu toutes les 6 h (gardé dans app_kv), en mémoire 10 min entre deux passages. */
let CAL: { at: number; events: EcoEvent[]; ok: boolean } | null = null;
async function calendarState(): Promise<{ at: number; events: EcoEvent[]; ok: boolean }> {
  if (CAL && Date.now() - CAL.at < 10 * 60_000) return CAL;
  const { data } = await db.from("app_kv").select("value").eq("key", "calendar").limit(1);
  const kept = data?.[0]?.value as { fetchedAt?: number; events?: EcoEvent[]; ok?: boolean } | undefined;
  if (kept?.fetchedAt && Date.now() - kept.fetchedAt < (kept.ok === false ? NEWS.refreshMs / 6 : NEWS.refreshMs)) return (CAL = { at: Date.now(), events: kept.events ?? [], ok: kept.ok !== false });
  let events = kept?.events ?? [], ok = false;
  try {
    const r = await fetch(NEWS.url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (r.ok) { const parsed = parseCalendar(await r.json()); if (parsed.length) { events = parsed; ok = true; } }
  } catch { /* flux indisponible : on garde l'ancien, rien n'est bloqué en plus */ }
  await db.from("app_kv").upsert({ key: "calendar", value: { fetchedAt: Date.now(), events, ok }, updated_at: new Date().toISOString() }, { onConflict: "key" }).then(() => null, () => null);
  return (CAL = { at: Date.now(), events, ok });
}
const calendar = async () => (await calendarState()).events;
/** 30/11 : dernière erreur notée au journal par bot (une ligne toutes les 30 min au plus pour la même erreur). */
const ERR_LOGGED: Partial<Record<BotKind, { msg: string; at: number }>> = {};
async function tickBot(kind: BotKind): Promise<string> {
  const store = await DbStore.claim(db, kind);
  if (!store) return "occupé (tick précédent en cours)";
  const reqs = await readCloseRequests(kind).catch(() => null);
  const fresh = Date.now() - 15 * 60_000, done: string[] = [];
  store.closeRequests = new Set(Object.entries(reqs ?? {}).filter(([, at]) => Date.parse(at) >= fresh).map(([k]) => k));
  store.closeDone = (key) => { done.push(key); };
  if (kind === "perps" && onHl()) store.extraPlans = await carouselPlans(store).catch(() => []);
  if (kind === "perps" && onHl()) store.oiOf = loadOi;
  if (kind === "perps" && onHl()) store.essai = await essaiLive().catch(() => null); // 20/12 (décision A) : essai réel à mise minimale (app_kv « essai_reel »)
  if (kind === "perps" && onHl()) store.fundBasketOf = liveFundBasket; // 15/12 (pivot P2) : funding du panier lu en base, seulement pour un plan funding relatif // 15/12 (pivot P1) : intérêt ouvert lu en base, seulement si un plan désendettement donne un signal
  if (kind === "perps" && onHl() && loadPerpsConfig(store.bot("perps").config).gridLive) store.gridPlans = await gridPlansLive().catch(() => []); // 14/12 : lu seulement si la grille en réel est allumée
  { const ev = newsBlock(await calendar().catch(() => []), Date.now()); store.news = ev ? newsText(ev, Date.now()) : null; } // 30/11 : desk calendrier économique
  try {
    if (store.closeRequests.size) await updateCloseRequests(kind, () => {}).catch(() => null); // purge des demandes périmées
    let out = kind === "spot" ? await runTick(store) : await perpsTick(store);
    if (kind === "spot") out = await freshWatch(store, out).catch(() => out); // 29/11 : nouveaux tokens surveillés toutes les 10 s
    // 30/11 : les bots attrapent eux-mêmes leurs erreurs (ils renvoient « error » sans la relancer) : on la garde ici aussi,
    // sinon elle n'apparaît que dans le dernier message, effacé au passage suivant (erreur de minuit du 30/11 restée sans trace)
    if (out === "error") {
      const msg = String(store.bot(kind).last_message ?? "erreur sans message");
      console.error(`[pulse] passage ${kind} en erreur : ${msg}`);
      // 30/11 (relecture) : même erreur répétée → une ligne toutes les 30 min au plus (une panne longue ne remplit pas la base)
      const prev = ERR_LOGGED[kind];
      if (!prev || prev.msg !== msg || Date.now() - prev.at > 30 * 60_000) {
        ERR_LOGGED[kind] = { msg, at: Date.now() };
        await db.from("agent_log").insert({ agent: "erreur", wallet: kind, action: "passage", detail: msg.slice(0, 500) }).then(() => null, () => null);
      }
    }
    if (done.length) await updateCloseRequests(kind, (r) => { for (const k of done) delete r[k]; }).catch(() => null);
    return out;
  } catch (e) {
    store.update(kind, { last_tick_at: new Date().toISOString(), last_message: `Erreur inattendue : ${(e as Error).message}`.slice(0, 280) + " — je réessaie." });
    // 29/11 : l'erreur est gardée (journal des agents + journaux Supabase) au lieu d'être effacée au passage suivant
    const err = e as Error;
    console.error(`[pulse] passage ${kind} en erreur : ${err.message}\n${(err.stack ?? "").slice(0, 1500)}`);
    await db.from("agent_log").insert({ agent: "erreur", wallet: kind, action: "passage", detail: `${err.message}`.slice(0, 300) + ((err.stack ?? "").split("\n")[1] ? ` · ${(err.stack ?? "").split("\n")[1]!.trim().slice(0, 190)}` : "") }).then(() => null, () => null);
    return "error";
  } finally {
    await store.release();
  }
}

// ------------------------------------------------------------------ installation automatique du cron
let cronReady = false;
async function ensureCron() {
  if (cronReady) return;
  const args = { fn_url: `${SUPABASE_URL}/functions/v1/pulse/tick`, secret: await cronSecret() };
  let { error } = await db.rpc("pulse_install_cron", args);
  // 28/11 : deux installations simultanées (juste après une mise à jour) : l'autre a fait le travail, on revérifie une fois
  if (error && /concurrently|deadlock/i.test(error.message)) ({ error } = await db.rpc("pulse_install_cron", args));
  if (error) throw new Error(`cron : ${error.message}`);
  cronReady = true;
}

// ------------------------------------------------------------------ actions de l'app
async function readBots(): Promise<Record<BotKind, BotState>> {
  const { data, error } = await db.from("bot_state").select("*");
  if (error) throw new Error(error.message);
  const out = {} as Record<BotKind, BotState>;
  for (const r of data as BotState[]) out[r.kind] = r;
  return out;
}

async function setBot(kind: BotKind, patch: Partial<BotState>) {
  const { error } = await db.from("bot_state").update(patch).eq("kind", kind);
  if (error) throw new Error(error.message);
}

/** Nouvelle mission : perte du jour, pause après perte, références de soldes et courbe repartent de zéro (le cerveau et les positions sont gardés). */
function freshMissionMemory(ph: unknown, startValue: number | null) {
  const mem = loadMemory(ph);
  mem.day = dayKey(Date.now()); mem.dayStartValue = startValue ?? undefined; mem.cooldownUntil = undefined;
  delete mem.lastUsdc; delete mem.lastSol;
  mem.hlLedgerAt = Date.now(); // Hyperliquid : un dépôt fait AVANT le lancement est déjà dans la valeur de départ, il ne doit pas être recompté
  mem.curve = startValue ? [{ t: Date.now(), v: Math.round(startValue * 100) / 100 }] : [];
  return mem;
}

async function startMission(kind: BotKind, body: { goal_usd?: number; days?: number }) {
  if (kind === "spot" && !BOT1.on) throw new Error("Bot 1 débranché le 10/12 : il ne peut plus être lancé."); // point 7
  const bot = (await readBots())[kind];
  if (bot.status === "running") return { ok: true };
  const isNew = !bot.started_at || ["success", "destroyed", "stopped"].includes(bot.status);
  const goal = Number(body.goal_usd ?? bot.goal_usd) || 5000;
  const days = Number(body.days ?? 30) || 30;
  let startValue = bot.start_value_usd;
  // après un déclenchement du disjoncteur : il repart de zéro avec la nouvelle mission
  const sc0 = loadConfig((await readBots()).spot.config);
  if (sc0.breakerTrippedAt) await setBot("spot", { config: { ...sc0, breakerTrippedAt: null, breakerBase: null } });
  if (isNew) {
    try { startValue = (kind === "spot" ? await currentValue() : await perpsValueNow()).valueUsd; } catch { startValue = null; }
    // compte vide : la mission s'arrêterait aussitôt (« capital sous le plancher ») — on refuse avec une explication
    if (kind === "perps" && startValue != null && startValue < 10)
      throw new Error(`Compte perps à ${startValue.toFixed(2)} $ : dépose au moins 10 $ d'USDC${onHl() ? " côté « Perps » sur Hyperliquid" : ""} avant de lancer la mission.`);
  }
  await setBot(kind, {
    status: "running", goal_usd: goal, last_tick_at: new Date().toISOString(), // le chien de garde ne doit pas croire à une panne juste après le lancement
    ...(isNew ? { started_at: new Date().toISOString(), start_value_usd: startValue, end_at: new Date(Date.now() + days * 86_400_000).toISOString(), price_history: freshMissionMemory(bot.price_history, startValue) as never } : {}),
    last_message: isNew ? "Mission lancée. J'analyse le marché." : "Je reprends la mission.",
  });
  await notify(`${kind === "spot" ? "Bot spot" : "Bot perps"} : mission ${isNew ? "lancée" : "reprise"} (objectif ${goal} $)`);
  return { ok: true };
}

/**
 * DISJONCTEUR GLOBAL : si la valeur totale des deux bots baisse de plus de X % depuis le départ, tout s'arrête
 * (positions fermées, bots arrêtés) et une alerte est envoyée. Remis à zéro au lancement d'une nouvelle mission.
 */
async function checkBreaker(): Promise<string | null> {
  const bots = await readBots();
  const sc = loadConfig(bots.spot.config);
  if (!sc.breakerPct || sc.breakerTrippedAt) return null;
  const active = KINDS.map((k) => bots[k]).filter((b) => (b.status === "running" || b.status === "paused") && Number(b.start_value_usd) > 0 && b.last_value_usd != null);
  if (!active.length) return null;
  const base = sc.breakerBase ?? active.reduce((a, b) => a + Number(b.start_value_usd), 0);
  const now = active.reduce((a, b) => a + Number(b.last_value_usd), 0);
  const drop = 1 - now / base;
  if (drop < sc.breakerPct / 100) return null;
  await setBot("spot", { config: { ...sc, breakerTrippedAt: Date.now() } });
  const msg = `Disjoncteur : les bots ont perdu ${(drop * 100).toFixed(1)} % ensemble (${base.toFixed(2)} $ → ${now.toFixed(2)} $), au-delà de ta limite de ${sc.breakerPct} %. Tout est arrêté et les positions sont fermées.`;
  await notify(`⚠ ${msg}`);
  for (const b of active) {
    await emergencyStop(b.kind).catch(() => null);
    await setBot(b.kind, { last_message: msg.slice(0, 300) });
  }
  return `DÉCLENCHÉ : ${msg}`;
}

async function emergencyStop(kind: BotKind) {
  await setBot(kind, { status: "paused", last_message: "Arrêt d'urgence en cours : je ferme les positions…" });
  const store = await DbStore.claimWait(db, kind, 60_000);
  if (!store) return { ok: false, error: "Un tick est encore en cours. Le bot est en pause ; réessaie l'arrêt d'urgence dans une minute." };
  try {
    if (kind === "spot") await liquidate(store, store.bot(kind), "stopped", "Arrêt d'urgence : positions vendues en USDC.");
    else await perpsLiquidate(store, store.bot(kind), "stopped", "Arrêt d'urgence : positions fermées.");
    if (store.bot(kind).status === "running") store.update(kind, { status: "paused" }); // vente impossible : on garde la position mais en pause
  } catch (e) {
    store.update(kind, { status: "paused", last_message: `Arrêt d'urgence : ${(e as Error).message}`.slice(0, 280) });
  } finally {
    await store.release();
  }
  return { ok: true };
}

/** Courbe allégée pour l'app : au plus n points, le dernier toujours gardé. */
function downsample(c: { t: number; v: number }[], n: number) {
  if (c.length <= n) return c;
  const step = c.length / n;
  const out = Array.from({ length: n - 1 }, (_, i) => c[Math.floor(i * step)]!);
  out.push(c.at(-1)!);
  return out;
}

async function state() {
  const bots = await readBots();
  const out: Record<string, unknown> = {};
  for (const k of KINDS) {
    const b = bots[k];
    const mem = loadMemory(b.price_history);
    const { data: trades } = await db.from("trades").select("*").eq("bot", k).order("created_at", { ascending: false }).limit(60);
    out[k] = {
      ...b, price_history: undefined, lock_until: undefined, config: k === "spot" ? loadConfig(b.config) : loadPerpsConfig(b.config),
      positions: Object.values(migratePositions(mem, b)).map((p) => ({ key: p.key, symbol: p.symbol, side: p.side, entry: p.entry, stop: p.stop, best: p.best, live: p.live, openedAt: p.openedAt, strategy: p.strategy,
        source: p.source, partialDone: !!p.partialDone, interval: p.posInterval, target: p.target, why: p.why, initialRisk: p.initialRisk, // 28/11 : pour l'objectif 2R de l'app (risque de départ, pas le stop actuel)
        costUsd: (p as { costUsd?: number }).costUsd, collateralUsd: (p as { collateralUsd?: number }).collateralUsd, sizeUsd: (p as { sizeUsd?: number }).sizeUsd, lastValueUsd: (p as { lastValueUsd?: number }).lastValueUsd,
        // 30/11 : champs lus par l'appli mais oubliés ici (meilleur/pire prix, 🔒 sur 2R, réel bénéfice, « moitié/tiers vendu »)
        peak: p.peak, trough: p.trough, halfDone: !!(p as { halfDone?: boolean }).halfDone, posParams: (p as { posParams?: unknown }).posParams,
        coinSize: (p as { coinSize?: number }).coinSize, quoteErr: (p as { quoteErr?: unknown }).quoteErr, lev: (p as { lev?: number }).lev })),
      vault: Math.round((mem.vault ?? 0) * 100) / 100,
      curve: downsample(mem.curve ?? [], 120),
      memory: { strategy: mem.strategy, stop: mem.stop, best: mem.best, signal: mem.signal, mindset: mem.mindset, live: mem.live, asset: mem.asset, side: mem.side, openedAt: mem.openedAt, costUsd: mem.costUsd, pending: mem.pending ? { kind: mem.pending.kind, at: mem.pending.at } : null, errStreak: mem.errStreak ?? 0, cooldownUntil: mem.cooldownUntil ?? null },
      brain: mem.brain ? { risk: riskPerTrade(mem.brain), streak: mem.brain.streak, benched: mem.brain.benched, disabled: mem.brain.disabled, report: mem.brain.report ?? {}, preset: mem.brain.preset } : null,
      trades: trades ?? [],
    };
  }
  const [spotWallet, perpsWallet, { data: bilan }] = await Promise.all([getWalletAddress(), perpsAddress(),
    db.from("agent_log").select("created_at, detail").eq("agent", "bilan").order("created_at", { ascending: false }).limit(1)]);
  return {
    now: new Date().toISOString(), wallets: { spot: spotWallet, perps: perpsWallet }, bilan: bilan?.[0] ?? null,
    protections: (({ breakerPct, breakerTrippedAt }) => ({ breakerPct, breakerTrippedAt }))(loadConfig(bots.spot.config)), bots: out, markets: MARKETS.map((m) => m.name),
    perpsVenue: onHl() ? "hyperliquid" : "jupiter",
    secrets: { hyperliquid: !!(env("HL_ACCOUNT_ADDRESS") && env("HL_AGENT_PRIVATE_KEY")), anthropic: !!env("ANTHROPIC_API_KEY"), spotWallet: !!env("BOT_WALLET_PRIVATE_KEY"), perpsWallet: !!env("PERPS_WALLET_PRIVATE_KEY"), customRpc: !!env("SOLANA_RPC_URL"), telegram: !!(env("TELEGRAM_BOT_TOKEN") && env("TELEGRAM_CHAT_ID")), cron: cronReady },
    rules: { strategy: STRATEGY, risk: RISK, perps: PERPS_RULES, rules: RULES, presets: PRESETS, aggressive: AGGRESSIVE, aggrLevels: AGGR_LEVELS, leverages: LEVERAGES, vaultSteps: VAULT_STEPS, breakerSteps: BREAKER_STEPS, partial: PARTIAL },
  };
}

/** Un marché par appel : reste sous la limite de 2 s de calcul des fonctions Supabase. */
async function backtestMarket(i: number) {
  const m = MARKETS[i];
  if (!m) throw new Error("marché inconnu");
  const candles = await hourlyCandles(m.product, 1440);
  type R = ReturnType<typeof backtest>;
  const row = (name: string, r: R) => ({ name, trades: r.trades, winRate: r.winRate, profitFactor: Number.isFinite(r.profitFactor) ? r.profitFactor : null, returnPct: r.returnPct, maxDrawdownPct: r.maxDrawdownPct });
  const bots = await readBots();
  const pc = loadPerpsConfig(bots.perps.config);
  const bias = m.allowShort ? pc.bias : 0; // la barre longs/shorts s'applique au bot perps
  const presets = Object.entries(PRESETS).map(([name, params]) =>
    row(name, backtest(candles, { allowShort: m.allowShort, feePct: m.feePct, hourlyCost: m.hourlyCost, leverageCap: m.cap, params, bias })));
  if (m.allowShort) presets.push(row("agressif", backtest(candles, { allowShort: true, feePct: m.feePct, hourlyCost: m.hourlyCost,
    leverageCap: AGGRESSIVE.maxLeverage, params: PRESETS.rapide, risk: AGGRESSIVE.maxRisk, bias })));
  if (!m.allowShort) { // marchés spot : on compare aussi la stratégie RSI (tes réglages) et sa version naïve
    const rsi = loadConfig(bots.spot.config).rsi;
    presets.push(row("RSI", backtestRsi(candles, { ...rsi, naive: false }, m.feePct)));
    presets.push(row("RSI naïf", backtestRsi(candles, { ...rsi, naive: true }, m.feePct)));
  }
  return { market: m.name, days: Math.round(candles.length / 24), presets };
}

// ------------------------------------------------------------------ agent chercheur
type LiveStats = { trades: number; wins: number; pnlUsd: number; profitFactor: number; confirmed: boolean; failed: boolean; lastAt: string; sqn?: number; demoted?: boolean }; // demoted (13/12) : déclassé (R cumulé < −5 R dès 10 trades, PF < 0,8 dès 20) // sqn (30/11) : qualité en réel (Van Tharp)
type ResearchRow = { id: number; key?: string | null; created_at: string; market: string; product: string; symbol?: string | null; interval?: string | null; kind: "spot" | "perps"; family: Candidate["family"]; params: Candidate["params"]; train: Record<string, number>; test: Record<string, number>; score: number; verdict: string; why: string; live?: LiveStats | null; origin?: string | null; rationale?: string | null; validated_at?: string | null };

// ------------------------------------------------------------------ apprentissage croisé : le chercheur apprend des vrais trades des bots
// 6 trades réels minimum avant de confirmer ou d'abandonner une stratégie (4, c'était trop peu : la chance pouvait trancher)
const LIVE = { minTrades: 6, failPF: 0.8, confirmPF: 1.2, boost: 1.3, days: 45, earlyTrades: 4, earlyFailPF: 0.3 }; // 29/11 : abandon dès 4 trades si gains/pertes < 0,3 (réel très loin du test)
/** Score effectif : une stratégie confirmée en réel passe devant, une stratégie qui déçoit en réel est écartée par son verdict. */
const effScore = (r: ResearchRow) => r.score * (r.live?.confirmed ? LIVE.boost : r.live?.failed ? 0 : 1);
// le réel prime sur le backtest : confirmées d'abord, puis non testées, déçues en dernier
const tier = (r: ResearchRow) => (r.live?.confirmed ? 2 : r.live?.failed ? 0 : 1);
const byRank = (a: ResearchRow, b: ResearchRow) => tier(b) - tier(a) || effScore(b) - effScore(a);

async function learnFromBots(): Promise<string[]> {
  await loadPorte(); // 21/12 : porte v1 ou v2
  const since = new Date(Date.now() - LIVE.days * 86_400_000).toISOString();
  const { data } = await db.from("trades").select("*").gt("created_at", since).limit(5000);
  const by = new Map<number, { pnl: number[]; rs: (number | null)[]; lastAt: string }>();
  // 30/11 : dans l'ordre chronologique (qualité SQN et filtre de courbe de capital sur papier en dépendent)
  for (const t of mergePartials((data ?? []) as TradeRow[]).sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const id = planRefOf(t.source); // 21/12 : « chercheur #id » et « v1 #id » (un plan pris par la porte v1 apprend aussi de ses trades)
    if (id == null || typeof t.pnl_usd !== "number") continue; // seuls les trades clôturés comptent
    const e = by.get(id) ?? { pnl: [], rs: [], lastAt: t.created_at };
    e.pnl.push(t.pnl_usd); e.rs.push(rOfTrade((t as { detail?: unknown }).detail)); if (t.created_at > e.lastAt) e.lastAt = t.created_at;
    by.set(id, e);
  }
  const news: string[] = [], eqs: EqFilter[] = [];
  for (const [id, e] of by) {
    eqs.push(equityFilter(e.pnl)); const sq = sqnOfList(e.pnl);
    const wins = e.pnl.filter((x) => x > 0), gw = wins.reduce((a, x) => a + x, 0), gl = -e.pnl.filter((x) => x <= 0).reduce((a, x) => a + x, 0);
    const pf = gl > 0 ? gw / gl : gw > 0 ? 99 : 0;
    const live: LiveStats = { trades: e.pnl.length, wins: wins.length, pnlUsd: Math.round((gw - gl) * 100) / 100, profitFactor: Math.round(pf * 100) / 100,
      confirmed: e.pnl.length >= LIVE.minTrades && pf >= LIVE.confirmPF, failed: (e.pnl.length >= LIVE.minTrades && pf < LIVE.failPF) || (e.pnl.length >= LIVE.earlyTrades && pf < LIVE.earlyFailPF), lastAt: e.lastAt, ...(sq != null ? { sqn: sq } : {}), ...(demoted(e.pnl, e.rs) ? { demoted: true } : {}) };
    const { data: rows } = await db.from("research").select("*").eq("id", id).limit(1);
    const row = rows?.[0] as ResearchRow | undefined;
    if (!row) continue;
    if (!live.demoted && demoteStrict(row) && demoted(e.pnl, e.rs, true)) live.demoted = true; // 20/12 (tour 4) : ligne Actions → −5 R dès le 1er trade, PF < 0,8 dès 15
    live.failed = liveFailed(live.failed, !!live.demoted, (row.test as { gate?: number } | null)?.gate, PORTE === "v1" && !gatePassed({ ...row, live: null })); // 21/12 : plan v1 → abandon rapide d'avant // 13/12 : nouvelle porte → seul le déclassement retire du réel
    if (live.demoted) live.confirmed = false; // déclassé → retiré du réel (une variante proche repasse par le papier)
    const patch: Record<string, unknown> = { live };
    if (live.failed && row.verdict !== "déçue en réel") {
      patch.verdict = "déçue en réel"; patch.why = `perd en réel : ${live.trades} trades, PF ${live.profitFactor}, ${live.pnlUsd} $`;
      news.push(`#${id} ${row.market} déçoit en réel (PF ${live.profitFactor} sur ${live.trades} trades) : abandonnée`);
    } else if (live.confirmed && !row.live?.confirmed) news.push(`#${id} ${row.market} confirmée en réel (PF ${live.profitFactor} sur ${live.trades} trades) : priorité et risque plein`);
    await db.from("research").update(patch).eq("id", id);
  }
  if (news.length) await notify(`Chercheur : ${news.join(" ; ")}`);
  // 30/11 ANALYSTE DES COÛTS : chaque entrée du bot 2 comparée au prix du marché au moment de la décision
  type OpenRow = TradeRow & { action?: string; side?: string; price?: number | null; detail?: Record<string, unknown> | null };
  const fills: TcaFill[] = ((data ?? []) as OpenRow[]).filter((t) => t.bot === "perps" && t.action === "open" && t.price && Number((t.detail as Record<string, unknown> | null)?.arrivee) > 0)
    .map((t) => { const d = t.detail!; return { t: Date.parse(t.created_at), asset: String(t.asset ?? t.symbol ?? ""), side: t.side === "short" ? "short" as const : "long" as const, arrival: Number(d.arrivee), fill: Number(t.price), makerPct: Number(d.entree_faiseur_pct) || 0 }; });
  const tca = summarizeTca(fills); TCA_NOW = tca;
  await db.from("app_kv").upsert({ key: "tca", value: { at: new Date().toISOString(), ...tca, researchFeePct: Math.round(researchFee(HL_RESEARCH_FEE, undefined, tca) * 1e6) / 1e4, assumedPct: HL_RESEARCH_FEE * 100 }, updated_at: new Date().toISOString() }, { onConflict: "key" }).then(() => null, () => null);
  // 30/11 : filtre de la courbe de capital, sur papier seulement (comparaison « avec / sans » sur les vrais trades)
  await db.from("app_kv").upsert({ key: "equity_filter", value: { at: new Date().toISOString(), window: EQ.window, all: mergeEq(eqs), strategies: eqs.filter((x) => x.trades > EQ.window).length }, updated_at: new Date().toISOString() }, { onConflict: "key" }).then(() => null, () => null);
  return news;
}
const INTERVALS: Interval[] = ["1h", "15m"];
/** Marchés étudiés : liste fixe + tokens choisis par le sélectionneur (historique on-chain). */
/** Spot : coût par côté MESURÉ pour chaque token (cotation Jupiter aller-retour), l'ancien coût fixe en attendant la mesure. */
const researchMarkets = (): Market[] => [...RESEARCH_MARKETS.map((m) => ({ ...m, feePct: spotFee(m.symbol, m.feePct) })), ...perpsResearchMarkets(), ...INTERVALS.flatMap((interval) => allTokens().filter((t) => t.extra === "selection" && t.active !== false).map((t) => ({
  name: `Spot ${t.symbol}${interval === "15m" ? " · 15 min" : ""}`, product: t.candles, symbol: t.symbol, kind: "spot" as const, interval, feePct: spotFee(t.symbol, COSTS.defaultSelected), hourlyCost: 0, cap: RISK.maxSpotFraction })))];
const RESEARCH_MARKETS: Market[] = INTERVALS.flatMap((interval) => [
  ...TOKENS.filter((t) => t.symbol !== "JUP").map((t) => ({ name: `Spot ${t.symbol}${interval === "15m" ? " · 15 min" : ""}`, product: t.candles, symbol: t.symbol,
    kind: "spot" as const, interval, feePct: 0.003, hourlyCost: 0, cap: RISK.maxSpotFraction })),

]);
/** Marchés perps étudiés : ceux de la plateforme active (Jupiter : SOL, ETH, BTC ; Hyperliquid : les plus échangés du jour). */
const PERPS_COSTS = { jupiter: { feePct: 0.0012, hourlyCost: 0.00008 }, hyperliquid: { feePct: HL_RESEARCH_FEE, hourlyCost: 0.00002 } }; // HL : 0,045 % + glissement ; funding moyen
/** 30/11 : dernier bilan de l'analyste des coûts (le chercheur compte le coût MESURÉ dès 20 entrées). */
let TCA_NOW: TcaSummary | null = null;
const perpsResearchMarkets = (): Market[] => INTERVALS.flatMap((interval) => perpsMarkets().map((a) => ({ name: `Perps ${a.asset}${interval === "15m" ? " · 15 min" : ""}`, product: a.candles, symbol: a.asset,
  kind: "perps" as const, interval, ...PERPS_COSTS[onHl() ? "hyperliquid" : "jupiter"], ...(onHl() ? { feePct: researchFee(HL_RESEARCH_FEE, a.feePct, TCA_NOW) } : {}), cap: PERPS_RULES.maxLeverage })));
/** Historique utilisé : historyOf (selection.ts) — perps 1h 200 jours (13/12), spot 1h 90 jours, 15m 60 jours ; 3 tiers : entraînement, validation, test. */
/** Re-validation : chaque stratégie retenue est rejouée sur les données récentes au moins une fois par semaine. */
const REVALIDATE = { everyDays: 7, maxAgeDays: 10, perCycle: 3 };

/** Filtre BTC du bot spot rejoué dans le passé : à l'instant t, le BTC chutait-il ? (pour un backtest identique au réel) */
function btcFilterSeries(btc: Candle[]): (t: number) => boolean {
  const blocked = new Set<number>();
  for (let i = 30; i < btc.length; i++) if (marketFilter(btc.slice(Math.max(0, i - 229), i + 1)).blocked) blocked.add(btc[i]!.t);
  return (t: number) => blocked.has(Math.floor(t / 3_600_000) * 3_600_000 - 3_600_000);
}
const RESEARCH_BUDGET_MS = 1100; // calcul total d'un cycle (mathématicien + re-validation + chercheur), sous la limite de 2 s de Supabase
const RESEARCH_MAX = 40;

/**
 * Stratégies tradées en ce moment par les bots (n° du chercheur dans leurs plans) : jamais effacées par le ménage.
 * En extra souple, le pilote peut choisir une stratégie « rejetée » : l'effacer ferait perdre son suivi en réel et son backtest.
 */
async function planIds(): Promise<number[]> {
  const bots = await readBots();
  const plans = [...(loadConfig(bots.spot.config).plans ?? []), ...(loadPerpsConfig(bots.perps.config).plans ?? [])];
  return [...new Set(plans.map((p) => Number(/#(\d+)/.exec(p.source ?? "")?.[1])).filter((n) => Number.isFinite(n) && n > 0))];
}
// deno-lint-ignore no-explicit-any
async function keepPlans(q: any) {
  const ids = await planIds().catch(() => null);
  if (ids === null) return; // plans illisibles : on n'efface rien plutôt que de risquer d'effacer une stratégie en cours
  return ids.length ? await q.not("id", "in", `(${ids.join(",")})`) : await q;
}

/** Statistiques du chercheur (réussite par famille, marché, mathématicien) : app_kv « research_stats ». */
async function loadResearchStats(): Promise<ResearchStats> {
  const { data } = await db.from("app_kv").select("value").eq("key", "research_stats").limit(1);
  const v = data?.[0]?.value as ResearchStats | undefined;
  if (v?.family && v?.market && v?.math) return v;
  // première fois : reconstruites depuis les 3 derniers jours de recherche
  const st = emptyStats();
  const { data: rows } = await db.from("research").select("product, kind, interval, family, verdict, origin, created_at").gt("created_at", new Date(Date.now() - 3 * 86_400_000).toISOString()).limit(20000);
  if (!TCA_NOW) TCA_NOW = await db.from("app_kv").select("value").eq("key", "tca").limit(1).then((x) => (x.data?.[0]?.value as TcaSummary | undefined) ?? null, () => null); // 30/11 : coûts mesurés
  const all = researchMarkets();
  const by = new Map<string, { m: Market; rows: { family: Family; verdict: string; origin: string }[]; last: number }>();
  for (const r of (rows ?? []) as { product: string; kind: BotKind; interval: Interval; family: Family; verdict: string; origin: string; created_at: string }[]) {
    const m = all.find((x) => x.product === r.product && x.kind === r.kind && x.interval === r.interval);
    if (!m) continue;
    const k = marketKey(m), e = by.get(k) ?? { m, rows: [], last: 0 };
    e.rows.push(r); e.last = Math.max(e.last, Date.parse(r.created_at)); by.set(k, e);
  }
  for (const e of by.values()) recordCycle(st, e.m, e.rows, e.last);
  return st;
}
async function saveResearchStats(st: ResearchStats) {
  await db.from("app_kv").upsert({ key: "research_stats", value: st, updated_at: new Date().toISOString() }, { onConflict: "key" });
}

/**
 * 13/12 (multi-marché) : panier du marché étudié — lui d'abord (bougies et financement déjà chargés), puis les plus échangés du
 * jour, même intervalle, même historique, sans l'historique du financement (trop lourd pour la limite Hyperliquid : les réglages
 * qui en ont besoin restent jugés seuls). Un marché indisponible est sauté ; moins de MULTI.min marchés → null (marché seul, comme avant).
 */
/**
 * 15/12 (pivot P1) : intérêt ouvert horaire d'un marché Hyperliquid, lu dans la table hl_oi (0 de débit Hyperliquid), OI en pièces.
 * Lu par pages de 1 000 lignes (plafond de l'API Supabase), au plus 5 pages (15/12 : 200 jours de bougies 1h = 4 800 lignes,
 * historique importé de Dune par import-oi.yml).
 */
async function loadOi(coin: string, sinceMs: number): Promise<OiPoint[]> {
  const rows: { t: string; oi_usd: number; px: number }[] = [];
  for (let page = 0; page < 5; page++) {
    const { data, error } = await db.from("hl_oi").select("t, oi_usd, px").eq("coin", coin).gte("t", new Date(sinceMs).toISOString()).order("t").range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as typeof rows));
    if ((data ?? []).length < 1000) break;
  }
  return oiFromRows(rows);
}
/** 15/12 (pivot P1) : contexte d'un marché perps 1h complété par l'intérêt ouvert (au moins 24 h de mesures, sinon rien). */
async function withOi(m: Market, candles: Candle[], ctx: { extra?: Extra }): Promise<{ extra?: Extra }> {
  if (m.kind !== "perps" || m.interval !== "1h" || !onHl() || !candles.length) return ctx;
  const oi = await loadOi(m.symbol, candles[0]!.t - 3_600_000).catch(() => null);
  return oi && oi.length >= 24 ? { ...ctx, extra: { ...ctx.extra, oi } } : ctx;
}
/**
 * 15/12 (spécification 2 du directeur) : historique 1h allongé par les bougies Reservoir (table hl_candles_1h, remplie une
 * fois par le workflow import-bougies). Lu en base (0 de débit Hyperliquid) : seulement jusqu'à 30 jours après la première
 * bougie Hyperliquid (heures communes du contrôle), pages de 1 000, au plus 10. Gardé 6 h en mémoire (données figées).
 * Table absente, vide ou marché refusé par le contrôle → l'ancien historique, tel quel (extendHistory).
 */
const RES_CACHE = new Map<string, { at: number; rows: Candle[] }>();
async function loadReservoir(coin: string, untilMs: number): Promise<Candle[]> {
  const hit = RES_CACHE.get(coin);
  if (hit && Date.now() - hit.at < 6 * 3_600_000) return hit.rows; // la jonction avance d'au plus 6 h : heures communes toujours là
  const rows: Candle[] = [];
  for (let page = 0; page < 10; page++) {
    const { data, error } = await db.from("hl_candles_1h").select("t, o, h, l, c, v").eq("coin", coin).lt("t", new Date(untilMs).toISOString()).order("t").range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(error.message);
    for (const x of (data ?? []) as { t: string; o: number; h: number; l: number; c: number; v: number }[]) rows.push({ t: Date.parse(x.t), o: Number(x.o), h: Number(x.h), l: Number(x.l), c: Number(x.c), v: Number(x.v) });
    if ((data ?? []).length < 1000) break;
  }
  RES_CACHE.set(coin, { at: Date.now(), rows });
  return rows;
}
async function withReservoir(m: Market, candles: Candle[]): Promise<Extended | null> {
  if (m.kind !== "perps" || m.interval !== "1h" || !onHl() || !candles.length) return null;
  const res = await loadReservoir(m.symbol, candles[0]!.t + 30 * 86_400_000).catch(() => null);
  return res ? extendHistory(res, candles) : null;
}
/** 15/12 (pivot P2) : funding réglé de plusieurs marchés depuis la table hl_funding (pages de 1 000, ≤ 6 par marché, 0 de débit Hyperliquid). */
type FundPanel = Map<string, FundPoint[]>;
async function loadFundPanel(coins: readonly string[], sinceMs: number): Promise<FundPanel> {
  const one = async (coin: string): Promise<[string, FundPoint[]]> => {
    const out: FundPoint[] = [];
    for (let page = 0; page < 6; page++) {
      const { data, error } = await db.from("hl_funding").select("t, r").eq("coin", coin).gte("t", new Date(sinceMs).toISOString()).order("t").range(page * 1000, page * 1000 + 999);
      if (error) throw new Error(error.message);
      for (const x of (data ?? []) as { t: string; r: number }[]) { const t = Date.parse(x.t), r = Number(x.r); if (Number.isFinite(t) && Number.isFinite(r)) out.push({ t, r }); }
      if ((data ?? []).length < 1000) break;
    }
    return [coin, out];
  };
  return new Map(await Promise.all([...new Set(coins)].map(one)));
}
/** Panier du funding relatif d'un marché : lui + les plus échangés du jour (même liste que le multi-marché). */
const fundPanelCoins = (coin: string): string[] => basketOf(perpsMarkets(), coin, MULTI.fundPanel)?.map((x) => x.asset) ?? [coin];
/** 15/12 (pivot P2) : contexte d'un marché perps 1h complété par le funding du panier (rien si moins de 5 marchés présents). */
function withFundBasket(m: Market, candles: Candle[], ctx: { extra?: Extra }, panel: FundPanel | null): { extra?: Extra } {
  if (!panel || m.kind !== "perps" || m.interval !== "1h" || !candles.length) return ctx;
  const own = panel.get(m.symbol);
  if (!own?.length) return ctx;
  const fb = fundBasket(own, [...panel].filter(([k]) => k !== m.symbol).map(([, v]) => v), candles[0]!.t, candles.at(-1)!.t + 3_600_000);
  return fb.length ? { ...ctx, extra: { ...ctx.extra, fundBasket: fb } } : ctx;
}
/** Réel (bot 2) : funding du panier des 4 derniers jours pour un marché. */
async function liveFundBasket(coin: string, now: number): Promise<FundBasketPoint[]> {
  const panel = await loadFundPanel(fundPanelCoins(coin), now - 4 * 86_400_000);
  const own = panel.get(coin) ?? [];
  return fundBasket(own, [...panel].filter(([k]) => k !== coin).map(([, v]) => v), now - 2 * 86_400_000, now);
}
/** 15/12 (pivot P2) : range des fundings réglés dans hl_funding et note le dernier point par marché (app_kv « hl_funding_last »). */
async function storeFunding(coin: string, pts: readonly FundPoint[], upTo?: number): Promise<void> {
  for (let i = 0; i < pts.length; i += 1000) {
    const { error } = await db.from("hl_funding").upsert(pts.slice(i, i + 1000).map((p) => ({ coin, t: new Date(p.t).toISOString(), r: p.r })), { onConflict: "coin,t" });
    if (error) throw new Error(error.message);
  }
  const top = Math.max(pts.at(-1)?.t ?? 0, upTo ?? 0); // tranche ANCIENNE lue sans point (marché pas encore listé) : on avance quand même (emptyAdvance)
  if (!top) return;
  const { data } = await db.from("app_kv").select("value").eq("key", "hl_funding_last").limit(1);
  const last = { ...((data?.[0]?.value as Record<string, number> | undefined) ?? {}) };
  last[coin] = Math.max(last[coin] ?? 0, top);
  await db.from("app_kv").upsert({ key: "hl_funding_last", value: last, updated_at: new Date().toISOString() }, { onConflict: "key" });
}
/**
 * 15/12 (pivot P2) : ENREGISTREUR du funding réglé des marchés perps suivis (toutes les 5 min, avec l'agent). Un marché à jour
 * est sauté ; ≤ FUNDREL.budget (250) de poids Hyperliquid par passage, rattrapage de 200 jours par tranches de 40 (planFundingFetch).
 */
async function recordHlFunding(): Promise<string> {
  if (!onHl()) return "plateforme Jupiter : rien à faire";
  const { data } = await db.from("app_kv").select("value").eq("key", "hl_funding_last").limit(1);
  const last = (data?.[0]?.value as Record<string, number> | undefined) ?? {};
  const now = Date.now(), plan = planFundingFetch(perpsMarkets().map((x) => x.asset), last, now);
  const done: string[] = [];
  for (const p of plan) { // l'un après l'autre (limite partagée avec le bot)
    const pts = await fundingHistory(p.coin, p.from, p.to).catch(() => null);
    if (pts) { await storeFunding(p.coin, pts, pts.length ? undefined : emptyAdvance(p.to, now)); done.push(p.coin); } // 15/12 : lecture vide récente → on relira
  }
  if (new Date(now).getUTCHours() === 3 && new Date(now).getUTCMinutes() < 5) await db.from("hl_funding").delete().lt("t", new Date(now - FUNDREL.keepDays * 86_400_000).toISOString());
  return done.length ? `${done.length} marché(s) à jour` : "rien à relire";
}
/**
 * 16/12 (panier 12) : bougies des marchés du panier gardées en mémoire, puis complétées par les dernières bougies.
 * 16/12 (bougies en base, choix A de Ramos) : la mémoire de l'instance est perdue à presque chaque appel (multi.warm = 0) ; les
 * bougies sont donc aussi gardées dans hl_candles_cache (une ligne par marché et intervalle), lue AVANT Hyperliquid.
 */
type CandleHit = { n: number; candles: Candle[]; db?: boolean; dirty?: boolean; dbLast?: number }; // dbLast : dernière bougie de la ligne en base (17/12)
const BASKET_CANDLES = new Map<string, CandleHit>();
const BASKET_LOAD = { weight: 0, warm: 0, fromDb: 0, dbMs: 0, saved: 0, hlMs: 0, saveMs: 0 };
const stepOf = (iv: string) => (iv === "1h" ? 3_600_000 : 900_000);
/** Lignes de hl_candles_cache des marchés demandés (une seule requête) ; erreur → rien (on charge chez Hyperliquid comme avant). */
async function loadCandleCache(coins: readonly string[], iv: string): Promise<Map<string, CandleHit>> {
  const out = new Map<string, CandleHit>();
  if (!coins.length) return out;
  const { data, error } = await db.from("hl_candles_cache").select("coin, n, candles").eq("iv", iv).in("coin", [...new Set(coins)]);
  if (error) return out;
  for (const r of (data ?? []) as { coin: string; n: number; candles: unknown }[]) { const c = unpackCandles(r.candles); if (c?.length) out.set(r.coin, { n: Number(r.n), candles: c, db: true, dbLast: c.at(-1)!.t }); }
  return out;
}
/** Écrit les bougies relues ce cycle (seulement les lignes changées) ; nettoyage quotidien des lignes non relues depuis MULTI.keepDays. */
async function saveCandleCache(iv: string): Promise<number> {
  const rows = [...BASKET_CANDLES].filter(([k, h]) => cacheStale(h) && k.endsWith(`|${iv}`)) // 17/12 : seulement les lignes périmées de MULTI.saveEveryMs
    .map(([k, h]) => ({ coin: k.split("|")[0]!, iv, n: h.n, t_last: h.candles.at(-1)!.t, candles: packCandles(h.candles), updated_at: new Date().toISOString() }));
  let ok = 0;
  for (let i = 0; i < rows.length; i += 3) { // par paquets de 3 (~0,8 Mo) : jamais une requête de plusieurs Mo
    const part = rows.slice(i, i + 3), { error } = await db.from("hl_candles_cache").upsert(part, { onConflict: "coin,iv" });
    if (!error) { ok += part.length; for (const r of part) { const h = BASKET_CANDLES.get(`${r.coin}|${iv}`); if (h) { h.dirty = false; h.dbLast = r.t_last; } } }
  }
  const now = new Date();
  if (now.getUTCHours() === 3 && now.getUTCMinutes() < 5) await db.from("hl_candles_cache").delete().lt("updated_at", new Date(Date.now() - MULTI.keepDays * 86_400_000).toISOString()).then(() => null, () => null);
  return ok;
}
async function basketCandles(mm: Market, count: number, bars: number | null): Promise<Candle[] | null> {
  const k = `${mm.symbol}|${mm.interval}`, hit = BASKET_CANDLES.get(k), step = stepOf(mm.interval);
  if (bars != null && hit) {
    const fresh = await getCandles(mm.product, mm.interval, bars).catch(() => null);
    const merged = fresh ? mergeTail(hit.candles, fresh, count, step) : null;
    if (!merged) { // trou ou refus : rechargé en entier à un prochain cycle (jamais hors budget) ; la ligne en base aussi
      BASKET_CANDLES.delete(k);
      if (fresh) await db.from("hl_candles_cache").delete().eq("coin", mm.symbol).eq("iv", mm.interval).then(() => null, () => null);
      return null;
    }
    BASKET_CANDLES.set(k, { n: count, candles: merged, dirty: merged.at(-1)!.t !== hit.candles.at(-1)!.t || !!hit.dirty, dbLast: hit.dbLast });
    return merged;
  }
  const c = await getCandles(mm.product, mm.interval, count).catch(() => null);
  if (c?.length) BASKET_CANDLES.set(k, { n: count, candles: c, dirty: true });
  return c;
}
async function loadBasket(m: Market, candles: Candle[], ctx: { extra?: Extra }, budget: number, panel: FundPanel | null = null, long: Candle[] = candles): Promise<MultiSet[] | null> {
  const basket = basketOf(perpsMarkets(), m.symbol, MULTI.size + 2, MULTI.size + 2); // 2 de réserve si un historique manque
  if (!basket) return null;
  // 13/12 tour 2 (correction 3) : jamais plus de bougies que Hyperliquid n'en sert (pas de demande vide payée), budget = 600 − déjà dépensé
  const all = perpsResearchMarkets().filter((x) => x.interval === m.interval), count = basketCount(historyOf("perps", m.interval));
  const now = Date.now(), step = stepOf(m.interval);
  // 16/12 (bougies en base) : le marché étudié vient d'être chargé en entier chez Hyperliquid → rangé gratuitement pour les autres paniers
  if (candles.length >= count) { const k = `${m.symbol}|${m.interval}`, last = BASKET_CANDLES.get(k)?.candles.at(-1)?.t; if (last !== candles.at(-1)!.t) BASKET_CANDLES.set(k, { n: count, candles: candles.slice(-count), dirty: true, dbLast: BASKET_CANDLES.get(k)?.dbLast }); }
  // l'un après l'autre et dans la limite de poids Hyperliquid du cycle (le bot partage la limite par adresse IP)
  const sets: MultiSet[] = [{ m, candles, ...(long !== candles ? { long } : {}), ctx: { ...ctx } }];
  // 16/12 (bougies en base) : d'abord la mémoire de l'instance, sinon hl_candles_cache (une requête), sinon Hyperliquid en entier
  const t0 = performance.now();
  const missing = basket.slice(1).map((a) => a.asset).filter((a) => cacheBars(BASKET_CANDLES.get(`${a}|${m.interval}`), count, now, step) == null);
  for (const [coin, h] of await loadCandleCache(missing, m.interval).catch(() => new Map<string, CandleHit>())) if (cacheBars(h, count, now, step) != null) BASKET_CANDLES.set(`${coin}|${m.interval}`, h);
  BASKET_LOAD.dbMs = Math.round(performance.now() - t0);
  // un marché en mémoire ou en base (moins de MULTI.tailMs) ne relit que ses dernières bougies (≤ 25 de poids au lieu de 100)
  const plan = planBasketLoad(basket.slice(1).map((a) => ({ asset: a.asset, bars: cacheBars(BASKET_CANDLES.get(`${a.asset}|${m.interval}`), count, now, step) })), count, budget, MULTI.size + 1);
  BASKET_LOAD.weight = 0; BASKET_LOAD.warm = 0; BASKET_LOAD.fromDb = 0;
  // 17/12 (débit du chercheur) : marchés chargés par MULTI.loadParallel à la fois (bougies Hyperliquid, puis Reservoir et intérêt
  // ouvert en base, qui se recouvrent) ; avant : l'un après l'autre, 3,4 à 14 s. Même liste, même poids : on ne lit une réserve
  // que si un marché manque, comme avant. Ordre du panier gardé.
  const one = async (a: (typeof plan)[number]): Promise<MultiSet | null> => {
    const mm = all.find((x) => x.symbol === a.asset); if (!mm) return null;
    BASKET_LOAD.weight += a.weight;
    const wasDb = !!BASKET_CANDLES.get(`${a.asset}|${m.interval}`)?.db;
    const c = await basketCandles(mm, count, a.bars);
    if (c && a.bars != null) { BASKET_LOAD.warm++; if (wasDb) BASKET_LOAD.fromDb++; }
    if (!c || c.length < historyMin(mm.interval)) return null;
    const [x, oi] = await Promise.all([withReservoir(mm, c), withOi(mm, c, {})]);
    return { m: mm, candles: c, ...(x?.ok ? { long: x.candles } : {}), ctx: withFundBasket(mm, c, oi, panel) }; // sans financement (voir MULTI.weightPerCycle) ; intérêt ouvert lu en base (15/12)
  };
  const tHl = performance.now();
  for (let i = 0; i < plan.length && sets.length < MULTI.size;) {
    const batch = plan.slice(i, i + MULTI.size - sets.length); i += batch.length;
    for (const s of await mapLimit(batch, MULTI.loadParallel, (a) => one(a).catch(() => null))) if (s) sets.push(s);
  }
  BASKET_LOAD.hlMs = Math.round(performance.now() - tHl);
  const tSave = performance.now();
  BASKET_LOAD.saved = await saveCandleCache(m.interval).catch(() => 0);
  BASKET_LOAD.saveMs = Math.round(performance.now() - tSave);
  return sets.length >= MULTI.min ? sets : null;
}
/**
 * 16/12 (bougies en base) : simulations d'une revalidation de panier coupée par le budget, gardées dans app_kv
 * (« multi_resume », tranche de 6 h de la photo snapSets) : une instance neuve les relit et reprend où l'autre s'est arrêtée.
 */
const RESUME: { slice: number; imported: number; now: number; cut: boolean; state?: ResumeState; pinned: boolean } = { slice: -1, imported: 0, now: 0, cut: false, pinned: false };
async function resumeLoad(): Promise<void> {
  const slice = Math.floor(Date.now() / MULTI.cacheMs);
  if (RESUME.slice === slice) return;
  RESUME.slice = slice; RESUME.imported = 0;
  const { data } = await db.from("app_kv").select("value").eq("key", "multi_resume").limit(1);
  const v = data?.[0]?.value as ResumeState | undefined;
  RESUME.state = v; // 17/12 : marché coupé et nombre de reprises (resumePin)
  if (v?.slice === slice) RESUME.imported = RESUME.now = simImport(v.entries);
}
async function resumeSave(cut: boolean, market: string, pending: Pending[] = []): Promise<void> {
  const slice = Math.floor(Date.now() / MULTI.cacheMs);
  if (!cut && !pending.length && !RESUME.imported && !RESUME.state?.cut && !RESUME.state?.pending?.length) return; // rien à garder ni à effacer
  const value = resumeNext(RESUME.state, slice, market, cut, cut || pending.length ? simExport(SIM_TOUCH.keys) : [], pending);
  await db.from("app_kv").upsert({ key: "multi_resume", value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  RESUME.state = value;
  if (!cut) RESUME.imported = 0;
}

async function runResearch() {
  const cycle = Math.floor(Date.now() / 300_000);
  const A = agentSettings((await readBots()).spot.config);
  const fast = A.nerve >= 2;
  // nerveux : 2 cycles sur 3 consacrés au scalping 15 min
  const all = researchMarkets();
  // barre du chercheur : ce cycle est consacré au bot spot ou au bot perps selon la répartition choisie
  const side = researchSide(cycle, A.perps ?? 50);
  const bySide = all.filter((x) => x.kind === side);
  const base = bySide.length ? bySide : all;
  // 29/11 : bot 1 — tokens dont l'aller-retour mesuré dépasse 0,5 % : plus étudiés ; tokens bon marché en 15 min : prioritaires
  const affordable = base.filter((x) => x.kind !== "spot" || !tooExpensive(x.symbol));
  const pool0 = affordable.length ? affordable : base;
  const pool = fast && cycle % 3 !== 0 ? pool0.filter((x) => x.interval === "15m") : pool0;
  // 28/11 : marché choisi selon le retard (le moins récemment étudié d'abord) et la réussite passée (voir pickMarket)
  const stats = await loadResearchStats();
  // 20/12 (P-A) : chercheur sur GitHub Actions — ses essais comptent pour la chance ; ses marchés lui sont laissés tant qu'il tient
  // le verrou (app_kv « research_lock ») : jamais deux chercheurs sur le même marché
  const { data: ghaKv } = await db.from("app_kv").select("key, value").in("key", ["research_trials_gha", "research_lock"]).then((x) => x, () => ({ data: null }));
  const ghaTrials = ((ghaKv ?? []) as { key: string; value: unknown }[]).find((x) => x.key === "research_trials_gha")?.value as Record<string, number> | undefined ?? null;
  const ghaBusy = lockedMarkets(((ghaKv ?? []) as { key: string; value: unknown }[]).find((x) => x.key === "research_lock")?.value as Lock | undefined, Date.now());
  // 17/12 : une revalidation de panier coupée au cycle perps précédent est reprise sur le même marché (même tranche de 6 h, au
  // plus MULTI.pinMax fois), sauf aux cycles du financement (sans panier). Avant : un autre marché, reprise écrasée, rien jugé.
  if (side === "perps") await resumeLoad().catch(() => null);
  const pin = side === "perps" && !cyclePlan(cycle, historyOf("perps", "1h")).funding ? resumePin(RESUME.state, Math.floor(Date.now() / MULTI.cacheMs)) : null;
  const pinned = pin ? base.find((x) => marketKey(x) === pin) : undefined;
  RESUME.pinned = !!pinned;
  // 23/12 : essai compté en base avant le travail lourd ; si ce cycle plante (546), le suivant le voit (resumePin, crashMax)
  if (pinned && RESUME.state) {
    RESUME.state = pinStart(RESUME.state);
    await db.from("app_kv").upsert({ key: "multi_resume", value: RESUME.state, updated_at: new Date().toISOString() }, { onConflict: "key" }).then(() => null, () => null);
  }
  const free = (xs: Market[]) => { const f = xs.filter((x) => !ghaBusy.has(marketKey(x))); return f.length ? f : xs; }; // 20/12 (P-A)
  const m = pinned ?? pickMarket(free(pool.length ? pool : pool0), stats, Date.now(), seeded(cycle * 31 + 7), (x) => (x.kind === "spot" && x.interval === "15m" && isCheap(x.symbol) ? CHEAP.priority15m : 1));
  const skip = async (note: string) => { recordCycle(stats, m, [], Date.now()); await saveResearchStats(stats); return { market: m.name, tested: 0, note }; }; // compté comme visité : pas de boucle sur un marché indisponible
  let candles;
  try { candles = await getCandles(m.product, m.interval, historyOf(m.kind, m.interval)); }
  catch (e) { return await skip(`historique indisponible : ${(e as Error).message}`); }
  if (candles.length < historyMin(m.interval)) return await skip("historique insuffisant");
  // 15/12 (spécification 2) : perps 1h — historique allongé par Reservoir si le marché passe le contrôle ; les familles à
  // données datées (financement, intérêt ouvert, funding du panier) restent sur les bougies Hyperliquid (candlesFor / setsFor)
  const ext = await withReservoir(m, candles), long = ext?.ok ? ext.candles : candles;
  // contexte identique au réel : filtre BTC (spot) et taux de financement (perps)
  const ctx: { blockedAt?: (t: number) => boolean; extra?: Extra } = {};
  if (m.kind === "spot") { const btc = await getCandles("BTC-USD", "1h", Math.ceil(historyOf("spot", m.interval) * (m.interval === "15m" ? 0.25 : 1)) + 240).catch(() => null); if (btc?.length) ctx.blockedAt = btcFilterSeries(btc); }
  // 13/12 tour 2 (correction 3 du directeur) : un cycle perps pèse au plus MULTI.cycleMax (600) chez Hyperliquid. Il charge
  // SOIT le financement du marché étudié (1 cycle sur MULTI.fundingEvery, sans panier), SOIT le panier (familles funding sautées).
  const cp = m.kind === "perps" ? cyclePlan(cycle, historyOf("perps", m.interval)) : null;
  if (cp?.funding) { const f = await fundingHistory(m.symbol, candles[0]!.t - 86_400_000).catch(() => null); if (f && f.length > 100) ctx.extra = { funding: f }; }
  // 15/12 (pivot P2) : funding du panier, lu en base (0 de débit) ; le financement chargé ce cycle est rangé au passage (gratuit)
  if (ctx.extra?.funding) await storeFunding(m.symbol, ctx.extra.funding).catch(() => null);
  const panel = m.kind === "perps" && m.interval === "1h" && onHl() ? await loadFundPanel(fundPanelCoins(m.symbol), candles[0]!.t - 4 * 86_400_000).catch(() => null) : null;
  Object.assign(ctx, withFundBasket(m, candles, ctx, panel));
  Object.assign(ctx, await withOi(m, candles, ctx)); // 15/12 (pivot P1) : intérêt ouvert, lu en base à chaque cycle perps 1h (0 de débit Hyperliquid)
  // 13/12 MULTI-MARCHÉ (go de Ramos 13:20) : en perps, chaque réglage est jugé sur un panier de 5 à 10 marchés liquides (le marché
  // étudié + les plus échangés du jour). Chargés l'un après l'autre, dans la limite de poids Hyperliquid du cycle, hors budget de calcul.
  const tLoad = performance.now();
  const sets = cp && !cp.funding ? await loadBasket(m, candles, ctx, cp.basketBudget, panel, long).catch(() => null) : null;
  // sans historique du financement ce cycle : aucun réglage qui en a besoin n'est jugé (il serait jugé à tort sans signal)
  const noFunding = (c: { family: string; params: unknown }) => (needsFunding(c.family as never, c.params as never) && !ctx.extra?.funding) || (needsOi(c.family) && !ctx.extra?.oi) || (needsFundBasket(c.family) && !ctx.extra?.fundBasket); // 15/12 : idem sans intérêt ouvert ni funding du panier
  const loadMs = Math.round(performance.now() - tLoad);
  const [{ data: known }, { data: best }] = await Promise.all([
    db.from("research").select("key").eq("product", m.product).eq("kind", m.kind).eq("interval", m.interval).limit(20000),
    db.from("research").select("*").eq("product", m.product).eq("kind", m.kind).eq("interval", m.interval).not("key", "like", "gha|%").order("score", { ascending: false }).limit(6), // 20/12 (P-A) : parents de Supabase seulement
  ]);
  const seen = new Set<string>((known ?? []).map((r: { key: string }) => r.key));
  // 13/12 (sélection sans hasard) : nombre de variantes déjà essayées sur ce marché ; le seuil du test monte avec lui
  const trialsOf = () => trialsFor(stats, m, seen.size, ghaTrials); // 20/12 (T-H) : essais cumulés, sans oubli ; P-A : + essais Actions
  const parents: Candidate[] = (best ?? []).filter((r: { score: number }) => r.score > 0)
    .map((r: ResearchRow) => ({ market: r.market, product: r.product, symbol: m.symbol, kind: r.kind, interval: m.interval, family: r.family, params: r.params }));
  const rnd = seeded(cycle * 7919 + Date.now() % 1000);
  const rows = [];
  const t0 = performance.now();
  // 15/12 (spécification 2) : historique allongé → budget réduit pour que le pire cas (budget + une évaluation) reste celui d'avant
  const BUDGET = budgetFor(RESEARCH_BUDGET_MS, long.length, historyOf(m.kind, m.interval));
  const left = () => BUDGET - (performance.now() - t0);
  // 13/12 (multi-marché) : d'abord le marché étudié (rapide) ; si le réglage n'y perd pas déjà sur l'entraînement ou la validation,
  // il est jugé sur tout le panier (trades de même heure et même côté comptés une fois). null = budget épuisé (rien d'écrit).
  let multiMs = 0, multiN = 0, multiTrim = 0, pendingDone = 0;
  // 17/12 (débit du chercheur) : réglages nouveaux qui méritent le panier mais n'ont pas tenu dans un cycle → en attente (app_kv
  // « multi_resume »), jugés aux cycles suivants sur la même photo (snapSets, simulations reprises) ; la recherche continue.
  RESUME.cut = false;
  const pending: Pending[] = sets && RESUME.state?.market === marketKey(m) ? [...(RESUME.state.pending ?? [])] : [];
  if (sets) { SIM_TOUCH.keys.clear(); SIM_TOUCH.on = true; }
  const assess = (c: Candidate, origin: string): { key: string; e: Evaluation } | null => {
    const a0 = performance.now();
    const e = evaluate(c, candlesFor(c, candles, long), m, { ...ctx, trials: trialsOf() });
    if (!sets || !worthMulti(e) || needsFunding(c.family, c.params)) return { key: candidateKey(c), e }; // financement non chargé pour le panier : jugé seul
    // 16/12 (panier 12) : panier réduit à ce qui tient dans le temps restant (le marché étudié sert d'estimation), jamais sous MULTI.min
    const ss = setsFor(c, sets)!, k = fitCount(performance.now() - a0, left(), ss.length);
    if (!k) { queuePending(pending, c, origin); return null; } // 17/12 : en attente (avant : la recherche s'arrêtait là)
    if (k < ss.length) multiTrim++;
    const a = performance.now();
    const em = evaluateMulti(c, snapSets(ss.slice(0, k)), trialsOf(), () => left() > 0); // 17/12 : photo figée → simulations reprises
    if (!em) { queuePending(pending, c, origin); return null; }
    multiMs += performance.now() - a; multiN++;
    return { key: multiKey(c), e: em };
  };
  // 1. le mathématicien analyse la partie entraînement (jamais la période de validation) et propose ses stratégies en premier
  const train = candles.slice(0, Math.floor(candles.length * 2 / 3));
  const insight = analyze(train);
  const liveInsight = analyze(candles.slice(-300)); // régime EN DIRECT (300 dernières bougies) : oriente le pilote
  let proposed = 0;
  // 17/12 : marché repris → la revalidation coupée passe AVANT le mathématicien et le chercheur, avec tout le budget
  if (pinned && !sets && RESUME.state) { // panier non chargé ce cycle : la reprise compte quand même (jamais bloqué sur ce marché)
    RESUME.state = { ...RESUME.state, pins: (RESUME.state.pins ?? 0) + 1 };
    await db.from("app_kv").upsert({ key: "multi_resume", value: RESUME.state, updated_at: new Date().toISOString() }, { onConflict: "key" }).then(() => null, () => null);
  }
  // 17/12 (débit) : d'abord les réglages en attente, puis la revalidation reprise, au plus MULTI.pinShare du budget ; le reste
  // va aux réglages nouveaux (avant : la reprise prenait tout, ou rien n'était repris)
  const keep = BUDGET * (1 - MULTI.pinShare);
  for (const p of [...pending]) {
    if (left() <= keep) break;
    const drop = () => pending.splice(pending.indexOf(p), 1);
    const ss = setsFor(p.c, sets);
    if (!ss || seen.has(multiKey(p.c)) || noFunding(p.c)) { drop(); continue; }
    const a = performance.now();
    const em = evaluateMulti(p.c, snapSets(ss), trialsOf(), () => left() > keep);
    if (!em) break;
    multiMs += performance.now() - a; multiN++; pendingDone++; drop();
    const key = multiKey(p.c); seen.add(key);
    rows.push({ key, market: p.c.market, product: p.c.product, symbol: p.c.symbol, interval: p.c.interval, kind: p.c.kind, family: p.c.family, params: p.c.params, train: em.train, test: { ...em.test, valid_trades: em.valid.trades, valid_pf: em.valid.profitFactor }, score: em.score, verdict: em.verdict, why: em.why, origin: p.o, rationale: null });
  }
  const revalidated0 = pinned && sets ? await revalidate(m, candles, { ...ctx, trials: trialsOf() }, () => left() > keep, sets, long).catch(() => [] as string[]) : null;
  const mrnd = seeded(cycle * 104729 + 13), ideas: { idea: string; verdict: string }[] = [];
  outer: for (const pr of propose(train, m, insight, { aggressive: A.aggressive, fast })) {
    // B (28/11) : les types d'idées qui échouent sont essayés plus rarement (jamais moins d'une fois sur 10)
    if (mrnd() > ideaChance(stats, m.kind, m.interval, pr.idea)) continue;
    // A (28/11) : l'idée elle-même + quelques variantes voisines
    const variants = [{ c: pr.candidate, why: pr.rationale }, ...[...Array(MATH_GRID)].map(() => ({ c: mutate(mrnd, pr.candidate, fast), why: `variante proche (un réglage voisin) de : ${pr.rationale}` }))];
    for (const v of variants) {
      if (left() < BUDGET * (1 - mathShare(stats, m.kind, m.interval))) break outer; // part du mathématicien : 15 à 50 % selon sa réussite
      if (seen.has(candidateKey(v.c)) || seen.has(multiKey(v.c)) || noFunding(v.c)) continue;
      const got = assess(v.c, "mathématicien"); if (!got) continue; // 17/12 : panier en attente, la recherche continue (avant : arrêt)
      const { key, e } = got;
      seen.add(key); proposed++;
      ideas.push({ idea: pr.idea, verdict: e.verdict });
      rows.push({ key, market: v.c.market, product: v.c.product, symbol: v.c.symbol, interval: v.c.interval, kind: v.c.kind, family: v.c.family, params: v.c.params, train: e.train, test: { ...e.test, valid_trades: e.valid.trades, valid_pf: e.valid.profitFactor }, score: e.score, verdict: e.verdict, why: e.why, origin: "mathématicien", rationale: v.why });
    }
  }
  await db.from("math_insights").upsert({ key: `${m.product}|${m.kind}|${m.interval}`, updated_at: new Date().toISOString(), market: m.name, kind: m.kind, interval: m.interval, regime: insight.regime, hurst: insight.hurst, ac1: insight.ac1, half_life: insight.halfLife, significant: insight.significant, vr: insight.vr, note: insight.note, proposed,
    live_regime: liveInsight.regime, live_note: liveInsight.note }, { onConflict: "key" });
  // 2. le chercheur : moitié améliorations des meilleures (y compris celles du mathématicien), moitié idées nouvelles
  let tries = 0;
  // 30/11 STATISTICIEN DES FIGURES (méthode Bulkowski) : une figure standard étudiée par cycle sur ce marché (la plus ancienne,
  // si plus de 3 jours), puis le temps du chercheur est réparti selon ce qui marche ici (×0,5 à ×2 pour chaque figure)
  const figAll = await loadFigStats(), figHere = (figAll[m.name] ??= {}); // clé : nom du marché (« Perps ZEC · 15 min »)
  const stale = Object.keys(FIG_STD).filter((k) => !figHere[k] || Date.now() - figHere[k]!.at > FIG.staleDays * 86_400_000)
    .sort((a, b) => (figHere[a]?.at ?? 0) - (figHere[b]?.at ?? 0))[0];
  if (stale && left() > BUDGET * 0.45) {
    const F = FIG_STD[stale]!;
    // 30/11 (relecture) : étudiée sur les 2 premiers tiers seulement — le dernier tiers reste « jamais vu » pour le chercheur
    figHere[stale] = { ...summarizeFig(studyEvents(F.family, candles.slice(0, Math.floor(candles.length * 2 / 3)), F.params, m.kind === "perps", ctx.extra)), at: Date.now() };
    for (const [k, v] of Object.entries(figAll)) if (Object.values(v).every((x) => Date.now() - x.at > 14 * 86_400_000)) delete figAll[k]; // marchés plus étudiés depuis 14 jours : oubliés
    await db.from("app_kv").upsert({ key: "figstats", value: figAll, updated_at: new Date().toISOString() }, { onConflict: "key" }).then(() => null, () => null);
  }
  const weights0 = familyWeights(stats, m.kind, m.interval, FAMILIES[m.kind].filter((f) => f !== "funding" || !!ctx.extra?.funding));
  const weights = Object.fromEntries(Object.entries(weights0).map(([f, w]) => [f, (w ?? 0) * familyFactor(figHere, f)])) as typeof weights0;
  // RE-VALIDATION (au lieu d'expirer au bout de 14 jours) : les stratégies retenues de ce marché sont rejouées chaque semaine sur
  // l'historique le plus récent ; celles qui ne tiennent plus sont « périmées », les autres (dont les confirmées en réel) restent.
  // Elle passe avant les idées nouvelles : garder les bonnes stratégies à jour compte plus.
  const revalidated = revalidated0 ?? await revalidate(m, candles, { ...ctx, trials: trialsOf() }, () => left() > BUDGET * 0.25, sets, long).catch(() => [] as string[]);
  while (rows.length < RESEARCH_MAX && left() > 0 && tries < RESEARCH_MAX * 5) {
    tries++;
    // moitié améliorations des meilleures, moitié idées nouvelles
    const c = parents.length && rnd() < 0.5 ? mutate(rnd, parents[Math.floor(rnd() * parents.length)]!, fast) : randomCandidate(rnd, m, fast, !!ctx.extra?.funding, weights, !!ctx.extra?.oi, !!ctx.extra?.fundBasket);
    if (seen.has(candidateKey(c)) || seen.has(multiKey(c)) || noFunding(c)) continue;
    const got = assess(c, "chercheur"); if (!got) continue; // 17/12 : panier en attente, la recherche continue (avant : arrêt)
    const { key, e } = got;
    seen.add(key);
    rows.push({ key, market: c.market, product: c.product, symbol: c.symbol, interval: c.interval, kind: c.kind, family: c.family, params: c.params, train: e.train, test: { ...e.test, valid_trades: e.valid.trades, valid_pf: e.valid.profitFactor }, score: e.score, verdict: e.verdict, why: e.why, origin: "chercheur", rationale: null });
  }
  // chance ou talent : probabilité que le résultat sur la période jamais vue soit dû au hasard
  for (const r of rows) { const luck = luckOf(r.test as { trades: number; meanPct?: number; sdPct?: number }, trialsOf()); if (luck != null) r.test = { ...r.test, luck }; } // 13/12 : essais cumulés du marché
  if (rows.length) {
    const { error } = await db.from("research").upsert(rows, { onConflict: "key", ignoreDuplicates: true });
    if (error) throw new Error(`recherche : ${error.message}`);
  }
  recordCycle(stats, m, rows as { family: Family; verdict: string; origin: string }[], Date.now());
  recordIdeas(stats, m.kind, m.interval, ideas);
  await saveResearchStats(stats).catch(() => null);
  // ménage : les stratégies rejetées depuis plus de 3 jours sont oubliées, SAUF celles qu'un bot trade encore (extra souple)
  await keepPlans(db.from("research").delete().eq("verdict", "rejetée").lt("created_at", new Date(Date.now() - 3 * 86_400_000).toISOString()));
  if (sets) { SIM_TOUCH.on = false; await resumeSave(RESUME.cut, marketKey(m), pending).catch(() => null); } // 17/12 : reprise + attente
  const learned = await learnFromBots().catch(() => [] as string[]);
  const pilot = await autopilot().catch((e) => `pilote : ${(e as Error).message}`);
  const math = rows.filter((r) => r.origin === "mathématicien");
  return { market: m.name, tested: rows.length, ...(ext ? { reservoir: { ok: ext.ok, added: ext.added, why: ext.why, budgetMs: BUDGET, ...(ext.check ? { common: ext.check.common, close: ext.check.closeShare, hl: ext.check.hlShare, vol: ext.check.volRatio } : {}) } } : {}), ...(sets ? { multi: { markets: sets.map((x) => x.m.symbol), loadMs, weight: BASKET_LOAD.weight, warm: BASKET_LOAD.warm, fromDb: BASKET_LOAD.fromDb, dbMs: BASKET_LOAD.dbMs, hlMs: BASKET_LOAD.hlMs, saveMs: BASKET_LOAD.saveMs, saved: BASKET_LOAD.saved, pending: pending.length, pendingDone, resumed: RESUME.now, cut: RESUME.cut, pinned: RESUME.pinned, pins: RESUME.state?.pins ?? 0, judged: multiN, trimmed: multiTrim, msPerPlan: multiN ? Math.round(multiMs / multiN) : null } } : {}), revalidated, promising: rows.filter((r) => r.verdict === "prometteuse").length, math: { regime: insight.regime, proposed: math.length, promising: math.filter((r) => r.verdict === "prometteuse").length }, learned, pilot };
}

async function revalidate(m: Market, candles: Candle[], ctx: { blockedAt?: (t: number) => boolean; extra?: Extra; trials?: number }, more: () => boolean, sets0: MultiSet[] | null = null, long: Candle[] = candles): Promise<string[]> {
  const before = new Date(Date.now() - REVALIDATE.everyDays * 86_400_000).toISOString();
  const { data } = await db.from("research").select("*").eq("product", m.product).eq("kind", m.kind).eq("interval", m.interval).not("key", "like", "gha|%") // 20/12 (P-A) : une ligne Actions (365 jours) n'est pas rejugée sur 52 jours
    .neq("verdict", "rejetée").or(`validated_at.is.null,validated_at.lt.${before}`).order("score", { ascending: false }).limit(40);
  const paperBefore = new Date(Date.now() - PAPER.days * 86_400_000).toISOString(); // une stratégie au papier est revérifiée dès 3 jours
  const { data: paper } = await db.from("research").select("*").eq("product", m.product).eq("kind", m.kind).eq("interval", m.interval).not("key", "like", "gha|%")
    .in("verdict", ["prometteuse", "à surveiller"]).is("validated_at", null).lt("created_at", paperBefore).order("score", { ascending: false }).limit(40);
  const onPaper0 = ((paper ?? []) as ResearchRow[]).filter(doubtful).slice(0, REVALIDATE.perCycle); // 30/11 : tout réglage douteux en rodage, pas seulement « rebond »
  // 13/12 (sélection sans hasard) : d'abord les lignes jugées avec l'ancienne porte (transition : les plans réels actuels sont
  // rejugés), puis les « prometteuses » dont le papier n'est pas encore validé (revues tous les PAPER.days jours)
  const { data: gate } = await db.from("research").select("*").eq("product", m.product).eq("kind", m.kind).eq("interval", m.interval).not("key", "like", "gha|%")
    .in("verdict", ["prometteuse", "à surveiller"]).order("score", { ascending: false }).limit(60);
  // 14/12 : une grille jugée avec l'ancien rejeu (gridStale) est rejugée en premier, comme une ligne de l'ancienne porte
  const oldGate = (r: ResearchRow) => r.test.gate !== GATE.v || gridStale(r.family, r.test);
  const regate = ((gate ?? []) as ResearchRow[]).filter((r) => oldGate(r) || (r.verdict === "prometteuse" && !paperOk(paperOfRow(r)) && (r.validated_at ?? r.created_at) < paperBefore))
    .sort((a, b) => Number(!oldGate(a)) - Number(!oldGate(b)) || Number(!!b.live?.trades) - Number(!!a.live?.trades)).slice(0, REVALIDATE.perCycle);
  const onPaper = [...regate, ...onPaper0.filter((r) => !regate.some((x) => x.id === r.id))].slice(0, REVALIDATE.perCycle);
  const rows = [...onPaper, ...((data ?? []) as ResearchRow[]).filter((r) => !onPaper.some((x) => x.id === r.id))].filter((r) => r.verdict === "prometteuse" || r.verdict === "à surveiller")
    .filter((r) => regate.some((x) => x.id === r.id) || (r.validated_at ?? r.created_at) < (doubtful(r) && !r.validated_at ? paperBefore : before)).slice(0, REVALIDATE.perCycle);
  const out: string[] = [];
  // 16/12 (bougies en base) : reprise d'une revalidation de panier coupée, même sur une instance neuve (app_kv « multi_resume »)
  // 17/12 : chargement et sauvegarde de la reprise faits par runResearch (avec les réglages en attente)
  let cut = false;
  try {
  for (const r of rows) {
    if (!more()) break;
    const c: Candidate = { market: r.market, product: r.product, symbol: m.symbol, kind: r.kind, interval: m.interval, family: r.family, params: r.params };
    const cs = candlesFor(c, candles, long), sets1 = setsFor(c, sets0); // 15/12 (spécification 2) : historique allongé sauf familles à données datées
    // 16/12 (panier 12) : panier jugé sur une photo figée par tranche de 6 h → une évaluation coupée reprend au cycle suivant (snapSets)
    const sets = sets1 ? snapSets(sets1) : null;
    if ((needsOi(c.family) && !ctx.extra?.oi) || (needsFundBasket(c.family) && !ctx.extra?.fundBasket)) continue; // 15/12 : données non lues ce cycle → rejugée plus tard
    if (needsFunding(c.family, c.params) && !ctx.extra?.funding) continue; // 13/12 tour 2 : financement non chargé ce cycle → rejugée plus tard, jamais « périmée » à tort
    // 13/12 (multi-marché) : une ligne multi-marché est rejugée sur les marchés de son panier encore chargés (au moins MULTI.min)
    const own = (r.test as unknown as { multi?: { markets?: string[] } }).multi?.markets, rs = own && sets ? sets.filter((x) => own.includes(x.m.symbol)) : null;
    if (own && (!rs || rs.length < MULTI.min)) continue; // panier incomplet ce cycle : rejugée plus tard
    const em = rs ? evaluateMulti(c, rs, ctx.trials ?? 1, more) : null;
    if (rs && !em) { cut = true; break; }
    let e = em ?? evaluate(c, cs, m, ctx);
    // 15/12 (spécification 3) : plan seul — jugé aussi sur son panier ; adopté seulement s'il passe la porte v2 : il devient
    // multi (test.multi) et son papier compte le panier, exactement les marchés qu'il tradera en réel (toPerpsPlans)
    const ps = own ? null : paperSetsOf(undefined, sets, m.symbol, { liveTrades: r.live?.trades ?? 0, funding: needsFunding(c.family, c.params) });
    const eb = ps ? evaluateMulti(c, ps, ctx.trials ?? 1, more) : null;
    if (ps && !eb) { cut = true; break; } // budget épuisé au milieu du panier : rien d'écrit, repris plus tard
    const basket = adoptBasket(eb);
    if (basket) e = eb!;
    const keep = e.verdict !== "rejetée" || (r.live?.confirmed && e.test.profitFactor >= 1);
    // 13/12 : papier = trades entrés après la découverte du plan, rejoués avec les frais comptés deux fois (GATE.feeMult) ;
    // multi-marché : sur tous les marchés du panier, trades de même heure et même côté comptés une fois
    const pset = rs ?? (basket ? ps : null);
    const paper = pset ? paperMulti(c, pset, paperSince(r), more) : paperOf(simulate(c, cs, { ...m, feePct: m.feePct * GATE.feeMult }, ctx).log, paperSince(r)); // 20/12 (B) : depuis la date de gel pour une ligne d'avant
    if (!paper) { cut = !!pset; break; } // 16/12 : budget épuisé au milieu du papier du panier : rien d'écrit, repris plus tard (simulations gardées)
    const patch: Record<string, unknown> = { validated_at: new Date().toISOString(), train: e.train, test: { ...e.test, valid_trades: e.valid.trades, valid_pf: e.valid.profitFactor, paper, ...(e.test.luck == null && r.test.luck != null ? { luck: r.test.luck } : {}) }, score: e.score };
    if (keep) patch.verdict = e.verdict === "rejetée" ? r.verdict : e.verdict;
    else { patch.verdict = "périmée"; patch.why = `ne tient plus sur les données récentes (${e.why})`; out.push(`#${r.id} ${r.market} périmée`); }
    if (basket) { patch.why = `panier ${ps!.length} marchés : ${e.why}`; out.push(`#${r.id} ${r.market} passe au panier`); }
    await db.from("research").update(patch).eq("id", r.id);
  }
  } finally {
    RESUME.cut = RESUME.cut || cut;
  }
  return out;
}

/**
 * TEST SUR PAPIER (28/11) : une stratégie « rebond » (nouvelle famille, scalping lent du bot 1) ne pilote le bot qu'après
 * avoir été revérifiée au moins 3 jours après sa découverte, sur un historique qui contient ces jours nouveaux, et tenu.
 */
const PAPER = { families: ["rebond", "retournement", "arrondi", "tasse", "bump"], days: 3 }; // 30/11 : retournement en V, nouvelle famille → toujours en rodage
/**
 * 30/11 RODAGE : piège n° 1 du trading algorithmique, le « bon » backtest dû au hasard (des milliers de réglages essayés par
 * jour ; bot 2 : 6 gagnants sur 19 trades, souvent des stratégies « nouvelles »). Un réglage douteux — moins de ROD.minTrades
 * trades sur la période jamais vue, ou plus de ROD.maxLuck de probabilité d'être de la chance — ne pilote un bot qu'après avoir
 * été revérifié au moins PAPER.days jours après sa découverte, sur des données plus récentes, et avoir tenu. Déjà confirmé en réel : dispensé.
 */
export const ROD = { minTrades: 8, maxLuck: 0.3 };
const doubtful = (r: ResearchRow) => !r.live?.confirmed && (PAPER.families.includes(r.family) || (r.test.trades ?? 0) < ROD.minTrades || (r.test.luck ?? 0) > ROD.maxLuck);
/**
 * 30/11 « V EN RÉEL ENCADRÉ » (décidé par Ramos) : un retournement en V du bot 2 peut sauter le rodage, mais seulement sur un
 * marché où le statisticien des figures a vu le V marcher (au moins FIG.minN figures, plus d'objectifs atteints que de stops),
 * et avec un risque divisé par 2 tant que la stratégie n'a pas fait V_FAST.halfUntil trades réels. Le bot 1 reste en rodage.
 */
const V_FAST = { halfUntil: 10 };
let FIG_CACHE: FigStore = {};
function vFastTrack(r: ResearchRow): boolean {
  if (r.family !== "retournement" || r.kind !== "perps" || r.live?.failed) return false;
  const st = FIG_CACHE[r.market]?.[(r.params as { pause?: number } | null)?.pause ? "v_etendu" : "v"];
  return !!st && st.n >= FIG.minN && st.targetPct > st.stopPct;
}
const vHalf = (r: ResearchRow) => !paperPassed(r) && vFastTrack(r) && (r.live?.trades ?? 0) < V_FAST.halfUntil;
const paperPassed = (r: ResearchRow) => !doubtful(r) || (!!r.validated_at && Date.parse(r.validated_at) - Date.parse(r.created_at) >= PAPER.days * 86_400_000);

// ------------------------------------------------------------------ pilote automatique
/** Critères stricts : seule une stratégie solide sur la période jamais vue peut piloter un bot. */
const QUALIFY = { minTestTrades: 5, minTestPF: 1.3, maxTestDD: 10, maxAgeDays: REVALIDATE.maxAgeDays };
/** Mode agressif des agents : critères assouplis (« à surveiller » accepté), plus de stratégies retenues mais moins sûres. */
const QUALIFY_AGGR = { minTestTrades: 4, minTestPF: 1.15, maxTestDD: 20, minTrainPF: 1.0, maxAgeDays: REVALIDATE.maxAgeDays };
interface AgentSettings { aggressive: boolean; nerve: number; perps?: number; soft?: boolean }
const agentSettings = (spotConfig: unknown): AgentSettings => { const c = loadConfig(spotConfig); return { aggressive: c.researchAggressive, nerve: c.nerve, perps: c.researchPerps, soft: c.extraSoft }; };
/** 13/12 : papier d'une ligne du chercheur (écrit par la revalidation dans test.paper). */
const paperOfRow = (r: ResearchRow) => (r.test as unknown as { paper?: { trades?: number; meanPct?: number } }).paper ?? null;
/**
 * 13/12 (SÉLECTION SANS HASARD, go de Ramos 13:20) : seule une ligne jugée avec la nouvelle porte (test ≥ 50 trades, seuil selon
 * le nombre d'essais), passée sur papier (PAPER_TRADES trades après sa découverte, frais ×2, gain moyen > 0) et non déclassée en réel
 * peut piloter un bot. Extra souple et mode agressif n'assouplissent plus rien ; « V encadré » ne saute plus le papier.
 */
/** 21/12 (décision A de Ramos) : mode de la porte, relu dans app_kv « porte_mode » au début de chaque pilote, apprentissage et tableau. Défaut et erreur de lecture : v2. */
let PORTE: PorteMode = "v2";
async function loadPorte(): Promise<PorteMode> {
  PORTE = porteModeOf(await db.from("app_kv").select("value").eq("key", "porte_mode").limit(1).then((x) => (x.error ? null : x.data?.[0]?.value ?? null), () => null));
  return PORTE;
}
/**
 * 23/12 (D-M, accord des quatre) : coupe-circuit global de la porte v1. Appelé par le pilote quand la porte est en v1 : somme des R
 * réels (frais compris) des trades « v1 #id » depuis l'allumage (ou la dernière coupe) ; à −5 R, porte_mode repasse en "v2", la
 * coupe est notée (app_kv « porte_v1_coupe ») et une notification part. État lisible dans app_kv « porte_v1_etat ». Lecture ratée :
 * rien ne change (la porte reste telle quelle).
 */
async function coupeV1(): Promise<void> {
  if (PORTE !== "v1") return;
  const kv = async (key: string) => db.from("app_kv").select("value").eq("key", key).limit(1).then((x) => (x.error ? null : x.data?.[0]?.value ?? null), () => null);
  const depuis = v1Depuis(await kv("porte_mode"), await kv("porte_v1_coupe"));
  const { data, error } = await db.from("trades").select("bot,source,symbol,asset,reason,pnl_usd,created_at,detail").like("source", "v1 #%").gte("created_at", depuis).limit(5000);
  if (error || !data) return;
  const e = v1CoupeEtat(data as Parameters<typeof v1CoupeEtat>[0], depuis), at = new Date().toISOString();
  await db.from("app_kv").upsert({ key: "porte_v1_etat", value: { at, ...e }, updated_at: at }, { onConflict: "key" }).then(() => null, () => null);
  if (!e.coupe) return;
  const w = await db.from("app_kv").upsert({ key: "porte_mode", value: "v2", updated_at: at }, { onConflict: "key" }).then((x) => !x.error, () => false);
  if (!w) return; // écriture refusée : on réessaiera au prochain pilote
  await db.from("app_kv").upsert({ key: "porte_v1_coupe", value: { at, n: e.n, sumR: e.sumR, depuis }, updated_at: at }, { onConflict: "key" }).then(() => null, () => null);
  PORTE = "v2";
  await notify(`⚠ Porte v1 coupée : ${e.n} trades v1 à ${e.sumR.toFixed(2)} R depuis ${depuis.slice(0, 16).replace("T", " ")} (seuil −5 R). Retour en porte v2 ; les positions ouvertes gardent leur stop.`);
}
/**
 * 23/12 (décision B de Ramos, 12:21) : EXAMEN SUR 11 MOIS (engine/examen.ts), durcissement en plus de la porte. app_kv « examen_mode »
 * ("on" = allumé, défaut éteint) et « examen_11m » (verdicts écrits par examen.yml sur Actions). Allumé et verdicts illisibles :
 * aucun plan perps (on n'entre plus, les positions ouvertes gardent leur stop).
 */
let EXAMEN_ON = false, EXAMEN_STORE: ExamStore | null = null;
async function loadExamen(): Promise<void> {
  const kv = async (key: string) => await db.from("app_kv").select("value").eq("key", key).limit(1).then((x) => (x.error ? null : x.data?.[0]?.value ?? null), () => null);
  EXAMEN_ON = examenModeOf(await kv("examen_mode"));
  EXAMEN_STORE = EXAMEN_ON ? ((await kv("examen_11m")) as ExamStore | null) : null;
}
/** 21/12 : vrai si la ligne n'est prise que grâce à la porte v1 (source « v1 #id »). */
const v1Only = (r: ResearchRow) => PORTE === "v1" && !gatePassed(r);
const sourceOfRow = (r: ResearchRow) => planSourceOf(r, v1Only(r));
/** 21/12 : même plan (« chercheur #id » ou « v1 #id »), quelle que soit la porte qui l'a pris. */
const samePlan = (src: string | undefined, r: ResearchRow) => planRefOf(src) === r.id;
function qualifies(r: ResearchRow, a: AgentSettings = { aggressive: false, nerve: 1 }): boolean {
  if (r.family === "grille") return false; // 29/11 : la grille est suivie à blanc, jamais tradée en réel pour l'instant
  if (r.kind === "spot" && r.symbol && tooExpensive(r.symbol)) return false; // 29/11 : token trop cher à trader (aller-retour mesuré > 0,5 %)
  // « fraîche » = créée ou re-validée sur des données récentes depuis moins de 10 jours (re-validation chaque semaine)
  const young = Date.now() - Date.parse(r.validated_at ?? r.created_at) < QUALIFY.maxAgeDays * 86_400_000;
  if (!young || r.verdict === "déçue en réel" || r.verdict === "périmée" || r.live?.failed) return false;
  const v2 = gatePassed(r);
  if (!v2 && PORTE !== "v1") return false; // 13/12 : sélection sans hasard ; 21/12 : en porte v1, les règles d'avant le 13/12 (v1Pick, plus bas)
  if (!paperPassed(r) && !vFastTrack(r)) return false; // 28/11 rebond, 30/11 tout réglage douteux : d'abord revérifié sur des données nouvelles avant l'argent réel (sauf « V encadré »)
  if ((r.params as { hours?: string } | null)?.hours === "actives") return false;
  if (r.family === "orb" && (r.params as { session?: string } | null)?.session !== "utc") return false; // ORB Europe / Wall Street : muette le week-end // 24 h/24 demandé : pas de stratégie qui s'arrête la nuit et le week-end
  if (!v2) return v1Pick(r, a, tempo(r), { qualify: QUALIFY, aggr: QUALIFY_AGGR, soft: EXTRA_SOFT, luck: LUCK.reject, luckAggr: LUCK.rejectAggressive }); // 21/12 : porte v1 (qualifies de 5534ac9^)
  const luck = r.test.luck;
  // 13/12 : mode extra souple coupé (sélection sans hasard) : plus aucun critère assoupli
  if (luck != null && luck > (a.aggressive ? LUCK.rejectAggressive : LUCK.reject)) return false; // probablement de la chance
  const t = tempo(r);
  if (a.nerve === 0 && t > 1) return false;          // calme : pas de stratégie nerveuse
  if (a.nerve === 3 && t < 2) return false;          // très nerveux : seulement des stratégies nerveuses
  if (!a.aggressive) return r.verdict === "prometteuse" && (r.test.trades ?? 0) >= QUALIFY.minTestTrades && (r.test.profitFactor ?? 0) >= QUALIFY.minTestPF
    && (r.test.maxDrawdownPct ?? 99) <= QUALIFY.maxTestDD;
  const Q = QUALIFY_AGGR;
  return (r.verdict === "prometteuse" || r.verdict === "à surveiller") && (r.test.trades ?? 0) >= Q.minTestTrades && (r.test.profitFactor ?? 0) >= Q.minTestPF
    && (r.test.maxDrawdownPct ?? 99) <= Q.maxTestDD && (r.train.profitFactor ?? 0) >= Q.minTrainPF;
}
/** Classement du pilote : le réel d'abord, puis le score ; en mode nerveux, les stratégies rapides (plus de trades) passent devant. */
/** Régime en direct du marché d'une stratégie : la bonne famille passe devant (tendance ⇄ range/RSI). */
const REGIME_FIT = { match: 1.4, mismatch: 0.6 };
function regimeFit(r: ResearchRow, regimes: Map<string, string>) {
  const reg = regimes.get(`${r.product}|${r.kind}|${r.interval}`);
  if (!reg || reg === "hasard") return 1;
  const meanRev = r.family === "range" || r.family === "rsi" || r.family === "vwap" || r.family === "rebond" || r.family === "retournement";
  if (r.family === "orb" || r.family === "squeeze" || r.family === "volume" || r.family === "funding" || r.family === "arrondi" || r.family === "tasse" || r.family === "bump") return reg === "tendance" ? 1.2 : 1; // cassures : utiles partout
  return (reg === "tendance") === !meanRev ? REGIME_FIT.match : REGIME_FIT.mismatch;
}
async function liveRegimes(): Promise<Map<string, string>> {
  const { data } = await db.from("math_insights").select("key, live_regime").limit(200);
  return new Map(((data ?? []) as { key: string; live_regime?: string | null }[]).filter((x) => x.live_regime).map((x) => [x.key, x.live_regime!]));
}
/** À score proche, la stratégie qui trade le plus souvent passe devant (×0,8 à ×1,3 selon les trades sur la période jamais vue). */
const freqBoost = (r: ResearchRow) => Math.min(1.3, Math.max(0.8, Math.sqrt(Math.max(1, r.test.trades ?? 1) / 8)));
/** Le pilote abandonne une stratégie en place quand une autre, sur le même marché, est nettement meilleure. */
const UPGRADE = 1.5;
const outclassed = (r: ResearchRow, rows: ResearchRow[]) => rows.some((x) => x.id !== r.id && x.kind === r.kind && symbolOfRow(x) === symbolOfRow(r)
  && effScore(x) > 0 && (effScore(r) <= 0 || effScore(x) >= UPGRADE * effScore(r)) && tier(x) >= tier(r));
const pilotRank = (a: AgentSettings, regimes = new Map<string, string>(), trader?: (r: ResearchRow) => number) => (x: ResearchRow, y: ResearchRow) => {
  // 30/11 : × la note de l'agent trader (robustesse, marge sur les frais, pire baisse, statisticien des figures)
  const boost = (r: ResearchRow) => effScore(r) * regimeFit(r, regimes) * freqBoost(r) * (a.nerve >= 2 ? 1 + (a.nerve - 1) * 0.3 * tempo(r) : 1) * (trader ? trader(r) : 1);
  return tier(y) - tier(x) || boost(y) - boost(x);
};
const symbolOfRow = (r: ResearchRow) => r.symbol ?? r.market.replace(/^(Spot|Perps) /, "").split(" ")[0]!;
const confidenceOf = (r: ResearchRow) => (r.live?.confirmed ? "confirmée" as const : "nouvelle" as const);
const spotFamily = (f: ResearchRow["family"]): SpotPlan["family"] => (f === "rsi" ? "rsi" : isSetup(f) && !PERPS_ONLY.includes(f) ? f as SpotPlan["family"] : "tendance");
/** Bot 1 : stratégies surveillées (plus que de positions possibles : plus d'occasions, même risque). */
/** 30/11 (soir, Ramos) : le bot 1 est dédié au SCALPING : il ne prend que des stratégies en bougies de 15 min (aucune en 1 h), quitte à attendre. */
const SPOT_SCALPING = true;
const SPOT_PLANS = { max: 10, maxGecko: 3 }; // 28/11 : 10 surveillées (6 auparavant), 3 au plus sur la sélection
/** 30/11 : risque d'une stratégie = forme en réel × qualité du système (SQN de Van Tharp, ×0,75 à ×1,25), entre FORM.min et FORM.max. */
const riskForm = (r: ResearchRow) => vHalf(r) ? 0.5 /* 30/11 « V encadré » : risque ÷2 jusqu'à 10 trades réels */ : Math.round(Math.min(FORM.max, Math.max(FORM.min, formOf(r.live) * sqnRisk(strategySqn(r).sqn))) * 100) / 100;
const toSpotPlan = (r: ResearchRow): SpotPlan => ({ symbol: symbolOfRow(r), family: spotFamily(r.family),
  params: r.family === "rsi" ? sanitizeRsi({ ...(r.params as RsiParams), riskPct: 1, naive: false }) : isSetup(r.family) ? sanitizeSetup(r.family, r.params)! : sanitizeTrend(r.params)!,
  interval: r.interval === "15m" ? "15m" : "1h", source: sourceOfRow(r) /* 21/12 : « v1 #id » si pris par la porte v1 seule */, score: effScore(r), confidence: confidenceOf(r), ...(riskForm(r) !== 1 ? { form: riskForm(r) } : {}) });
const toPerpsPlan = (r: ResearchRow): PerpsPlan => ({ asset: symbolOfRow(r), ...(isSetup(r.family) ? { family: r.family, params: sanitizeSetup(r.family, r.params as SetupParams)! } : { params: sanitizeTrend(r.params) as Params }), interval: r.interval === "15m" ? "15m" : "1h", source: sourceOfRow(r) /* 21/12 : « v1 #id » si pris par la porte v1 seule */, score: effScore(r), confidence: confidenceOf(r), ...(riskForm(r) !== 1 ? { form: riskForm(r) } : {}) });
/** 13/12 (multi-marché) : un plan du panier trade sur chacun de ses marchés encore listés, avec les règles actuelles (taille, positions max, ligne rouge). */
const toPerpsPlans = (r: ResearchRow): PerpsPlan[] => multiAssets({ symbol: symbolOfRow(r), test: r.test }, perpsMarkets()).map((asset) => ({ ...toPerpsPlan(r), asset, ...((r.test as { multi?: unknown }).multi ? { multi: 1 as const } : {}) })); // 13/12 tour 2 : multi = 1 position du même côté par heure

/** Choisit tout seul les tokens et stratégies des bots dont le pilote est activé. Renvoie un résumé des changements. */
async function autopilot(fresh = false): Promise<string> { // fresh : refaire le choix de zéro (après un changement de réglages)
  const bots = await readBots();
  const spotCfg = loadConfig(bots.spot.config), perpsCfg = loadPerpsConfig(bots.perps.config);
  if (!spotCfg.autopilot && !perpsCfg.autopilot) return "désactivé";
  // extra souple réglé bot par bot : chaque bot qualifie les stratégies avec SON réglage
  const A0 = agentSettings(bots.spot.config);
  // 13/12 (sélection sans hasard) : extra souple coupé, plus de repli sur une stratégie non validée.
  // 21/12 (porte v1, décision A de Ramos) : en v1, extra souple et repli reviennent comme avant le 13/12, bot par bot.
  if (spotCfg.autopilot || perpsCfg.autopilot) { await loadPorte(); await coupeV1().catch(() => null); await loadExamen(); } // 23/12 : D-M (coupe-circuit v1 à −5 R), puis examen sur 11 mois
  const v1 = PORTE === "v1";
  const AK = { spot: { ...A0, soft: v1 && spotCfg.extraSoft }, perps: { ...A0, soft: v1 && perpsCfg.extraSoft } };
  const A = { ...A0, soft: AK.spot.soft || AK.perps.soft };
  const { data } = A.soft ? await db.from("research").select("*").order("score", { ascending: false }).limit(600)
    : await db.from("research").select("*").neq("verdict", "rejetée").order("score", { ascending: false }).limit(300);
  const rows = (data ?? []) as ResearchRow[];
  // 29/11 : option « moitié à 2 R » coupée par Ramos : le bot 2 ne prend plus les stratégies réglées avec (elle tradent comme testées, ou pas du tout)
  const noHalf = (r: ResearchRow) => !(r.kind === "perps" && !perpsCfg.half && (r.params as { half?: number } | null)?.half);
  // 30/11 AGENT TRADER : note de trader de chaque stratégie (calculée une fois), qui s'ajoute au classement du pilote
  const figAll = await loadFigStats().catch(() => ({} as FigStore)), views = new Map<number, ReturnType<typeof traderView>>();
  FIG_CACHE = figAll; // 30/11 : « V encadré » (qualifies le lit)
  // 30/11 RISQUE MIS LÀ OÙ LA STRATÉGIE EST BONNE : passe-t-elle les critères normaux (extra souple sans effet) ? mérite-t-elle
  // le plancher du cerveau (bonne qualité, pas en perte en réel) ?
  const planRisk = (src: string): { strict?: 1; floor?: number } => {
    const r = rows.find((x) => samePlan(src, x)); if (!r) return {};
    const strict = qualifies(r, { ...AK[r.kind], soft: false }), q = strategySqn(r).sqn;
    const losing = !!r.live && (r.live.trades ?? 0) >= 3 && (r.live.pnlUsd ?? 0) < 0;
    return { ...(strict ? { strict: 1 as const } : {}), ...(q != null && q >= PLAN_RISK.minSqn && q <= SQN.suspect && !losing ? { floor: PLAN_RISK.floor } : {}) };
  };
  const tv = (r: ResearchRow) => { let v = views.get(r.id); if (!v) { v = traderView(r, rows, familyFactor(figAll[r.market], r.family)); views.set(r.id, v); } return v; };
  // 6/12 (P1) : jumeaux « déçue en réel » lus à part (pas dans la liste des 300) ; un marché déclassé ne revient pas avant 14 jours
  const tw = await db.from("research").select("id, market, kind, family, interval, verdict, live").eq("verdict", "déçue en réel").limit(1000);
  const twins = (tw.error ? [] : tw.data ?? []) as TwinRow[], nowP = Date.now(), noTwin = (r: ResearchRow) => demotedTwin(r, twins, nowP) == null;
  let good = rows.filter((r) => qualifies(r, AK[r.kind]) && noHalf(r) && noTwin(r) && !(v1Only(r) ? weakIsolated(r, rows) : weakIsolatedVeto(r, rows)) /* 21/12 : plan v1 → règle d'avant ; 30/11 soir : faible ET isolée → écartée ; 13/12 : jamais pour la nouvelle porte (seul demoted la retire) */).sort(pilotRank(A0, await liveRegimes(), (r) => tv(r).total));
  // 13/12 : plus de repli « extra souple » quand un bot n'a aucune stratégie validée : il attend.
  // 21/12 : en porte v1 seulement, repli d'avant le 13/12 (extra souple : un bot sans stratégie prend les 3 meilleures positives sur le test).
  if (v1 && A.soft) {
    for (const kind of ["spot", "perps"] as const) {
      if (!AK[kind].soft || good.some((r) => r.kind === kind)) continue;
      const fallback = rows.filter((r) => r.kind === kind && (kind !== "spot" || !SPOT_SCALPING || r.interval === "15m") && softFallbackOk(kind, r.family) /* 10/12 (C2) : ni grille ni squeeze perps */ && r.verdict !== "déçue en réel" && r.verdict !== "périmée" && !r.live?.failed && !r.live?.demoted && noTwin(r) /* 6/12 (P1) */ && paperPassed(r) /* 30/11 : le rodage vaut aussi en extra souple */ && (r.test.returnPct ?? 0) > 0 && (r.test.trades ?? 0) >= 2 && (kind === "spot" || (r.train.profitFactor ?? 0) >= EXTRA_SOFT.minTrainPF)).slice(0, 3);
      good = [...good, ...fallback];
    }
  }
  good = examenFilter(good, EXAMEN_ON, EXAMEN_STORE); // 23/12 : examen sur 11 mois, après la porte ET le repli v1 (éteint : sans effet)
  const changes: string[] = [];
  if (spotCfg.autopilot) {
    const spotRows = good.filter((r) => r.kind === "spot" && (!SPOT_SCALPING || r.interval === "15m")); // 30/11 soir : bot 1 dédié au scalping (15 min seulement)
    // garde les plans actuels encore qualifiés (évite de changer d'avis toutes les 5 minutes), complète avec les meilleurs, 3 tokens max
    const keep = fresh ? [] : spotRows.filter( /* 28/11 : toute la liste qualifiée (avant : les 10 premières, trop peu pour 10 plans) */(r) => spotCfg.plans.some((p) => samePlan(p.source, r)) && !outclassed(r, spotRows)).map(toSpotPlan);
    const plans = [...keep];
    // 28/11 : jusqu'à 6 stratégies surveillées (2 positions au plus, une par token) ; au plus 2 sur les tokens de la sélection,
    // dont l'historique vient de GeckoTerminal (limité à ~30 appels par minute)
    const gecko = (sym: string) => !/-USD$/.test(allTokens().find((t) => t.symbol === sym)?.candles ?? "-USD");
    const geckoOk = (list: SpotPlan[], sym: string) => !gecko(sym) || list.filter((x) => gecko(x.symbol)).length < SPOT_PLANS.maxGecko;
    for (let k = plans.length - 1; k >= 0; k--) if (gecko(plans[k]!.symbol) && plans.slice(0, k).filter((x) => gecko(x.symbol)).length >= SPOT_PLANS.maxGecko) plans.splice(k, 1);
    const famCap = Math.max(1, Math.floor(SPOT_PLANS.max * TRADER.maxFamilyShare)); // 30/11 agent trader : diversification par famille
    for (const capped of [true, false]) for (const r of spotRows) { // 1er passage : familles plafonnées ; 2e : places restantes complétées
      if (plans.length >= SPOT_PLANS.max) break; const pl = toSpotPlan(r);
      if (!plans.some((x) => x.symbol === pl.symbol) && geckoOk(plans, pl.symbol) && (!capped || plans.filter((x) => x.family === pl.family).length < famCap)) plans.push(pl); }
    plans.splice(0, plans.length, ...plans.map((p) => ({ ...p, ...planRisk(p.source) })));
    const sig = (l: SpotPlan[]) => l.map((p) => `${p.source}:${p.confidence}`).join("|");
    const before = sig(spotCfg.plans), after = sig(plans);
    const forms = (l: { form?: number; strict?: 1; floor?: number }[]) => l.map((p) => `${p.form ?? 1}/${p.strict ?? 0}/${p.floor ?? 0}`).join("|"); // 30/11 : risque (forme × qualité, extra souple ciblé, plancher) mis à jour sans notification
    if (before === after && forms(plans) !== forms(spotCfg.plans)) await setBot("spot", { config: { ...spotCfg, plans } });
    if (before !== after) {
      await setBot("spot", { config: { ...spotCfg, plans } });
      changes.push(plans.length ? `spot → ${plans.map((p) => `${p.symbol} (${FAMILY_NAMES[p.family] ?? p.family}, ${p.interval === "15m" ? "15 min" : "1 h"})`).join(", ")}` : "spot → aucune stratégie validée, en attente");
    }
  }
  if (perpsCfg.autopilot) {
    // une stratégie par marché (SOL, ETH, BTC) : garde celles encore qualifiées, complète avec les meilleures
    const perpsRows = good.filter((r) => r.kind === "perps");
    const plans: PerpsPlan[] = fresh ? [] : perpsRows.filter( /* 28/11 : toute la liste qualifiée */(r) => perpsCfg.plans.some((p) => samePlan(p.source, r)) && !outclassed(r, perpsRows)).flatMap(toPerpsPlans);
    { // 30/11 agent trader : une stratégie par marché, et au plus 40 % des places pour une même famille
      const max = onHl() ? PERPS_PLANS_MAX : perpsCfg.maxPositions; /* Hyperliquid : plus de marchés surveillés que de positions possibles */
      const filled = livePlansFirst(perpsRows.flatMap(toPerpsPlans), max, (p) => p.asset, (p) => p.family ?? "tendance", plans); // 11/12 (T-A) : familles papier en dernier
      plans.splice(0, plans.length, ...filled);
    }
    plans.splice(0, plans.length, ...plans.map((p) => ({ ...p, ...planRisk(p.source) })));
    const sig = (l: PerpsPlan[]) => l.map((p) => `${p.source}:${p.confidence}`).join("|");
    const forms = (l: { form?: number; strict?: 1; floor?: number }[]) => l.map((p) => `${p.form ?? 1}/${p.strict ?? 0}/${p.floor ?? 0}`).join("|");
    if (sig(plans) === sig(perpsCfg.plans) && forms(plans) !== forms(perpsCfg.plans)) await setBot("perps", { config: { ...perpsCfg, plans, plan: plans[0] ?? null } });
    if (sig(plans) !== sig(perpsCfg.plans)) {
      await setBot("perps", { config: { ...perpsCfg, plans, plan: plans[0] ?? null } });
      changes.push(plans.length ? `perps → ${plans.map((p) => `${p.asset} (${FAMILY_NAMES[p.family ?? "tendance"]}, ${p.interval === "15m" ? "15 min" : "1 h"})`).join(", ")}, agressivité ${AGGR_LEVELS[effectiveAggr(perpsCfg)]!.name.toLowerCase()}` : "perps → aucune stratégie validée, en attente");
    }
  }
  // 30/11 : journal de l'agent trader (pourquoi chaque stratégie suivie a été choisie), affiché dans l'app
  const journal = (kind: "spot" | "perps", sources: string[]) => sources.map((src) => { const r = rows.find((x) => samePlan(src, x)); const v = r ? tv(r) : null;
    return { source: src, family: r?.family ?? null, note: v ? Math.round(v.total * 100) / 100 : null, why: (r && vHalf(r) ? "V en réel encadré : rodage sauté (le V marche sur ce marché d'après le statisticien), risque ÷2 jusqu'à 10 trades réels · " : "")
      + (() => { const pr = planRisk(src), soft = kind === "spot" ? loadConfig(fresh2.spot.config).extraSoft : loadPerpsConfig(fresh2.perps.config).extraSoft; // 30/11 : risque expliqué
        return [soft ? (pr.strict ? "passe les critères normaux : pas de ÷2 de l'extra souple" : "ne passe que grâce à l'extra souple : risque ÷2") : "", pr.floor ? `bonne qualité : le cerveau ne descend pas sous ${Math.round(pr.floor * 100)} %` : ""].filter(Boolean).map((x) => x + " · ").join(""); })()
      + (v?.why ?? "choisie avant l'agent trader") }; });
  const fresh2 = await readBots();
  await db.from("app_kv").upsert({ key: "trader", value: { at: new Date().toISOString(), spot: journal("spot", loadConfig(fresh2.spot.config).plans.map((p) => p.source ?? "")), perps: journal("perps", loadPerpsConfig(fresh2.perps.config).plans.map((p) => p.source ?? "")), maxFamilyShare: TRADER.maxFamilyShare }, updated_at: new Date().toISOString() }, { onConflict: "key" }).then(() => null, () => null);
  if (changes.length) await notify(`Agent trader : ${changes.join(" ; ")}`);
  return changes.join(" ; ") || "inchangé";
}



// ------------------------------------------------------------------ section Wallets (28/11)
/** Contenu exact d'un wallet Solana : SOL, chaque compte de jetons (même vide ou inconnu), prix et valeur. Lecture seule. */
const SYMBOLS = new Map<string, string>(); // noms des jetons inconnus, gardés tant que la fonction reste chaude
async function solanaWallet(addr: string, mem: Memory | null) {
  const [lamports, accounts] = await Promise.all([rpc<{ value: number }>("getBalance", [addr, { commitment: "confirmed" }]), listTokenAccounts(addr)]);
  const mints = [...new Set([SOL_MINT, ...accounts.map((a) => a.mint)])];
  const known = new Map(allTokens().map((t) => [t.mint, t.symbol]));
  known.set(USDC_MINT, "USDC");
  const tracked = new Set(known.keys());
  const unknown = mints.filter((m) => !known.has(m) && m !== SOL_MINT && !SYMBOLS.has(m)); // noms déjà connus : pas redemandés (quota Jupiter)
  const [prices, info] = await Promise.all([
    getPrices(mints.slice(0, 50)).catch(() => ({} as Record<string, number>)),
    unknown.length ? jupTokens(unknown.slice(0, 20)).catch(() => new Map()) : Promise.resolve(new Map()),
  ]);
  for (const [m, t] of info) SYMBOLS.set(m, (t as { symbol?: string }).symbol ?? "");
  const posMints = new Set(Object.values(mem?.positions ?? {}).map((p) => p.key));
  const sol = lamports.value / 1e9, solPx = prices[SOL_MINT] ?? 0;
  const tokens = accounts.map((a) => {
    const px = a.mint === USDC_MINT ? 1 : prices[a.mint];
    const symbol = a.mint === SOL_MINT ? "wSOL" : known.get(a.mint) || SYMBOLS.get(a.mint) || `${a.mint.slice(0, 4)}…${a.mint.slice(-4)}`; // wSOL : SOL emballé dans un compte de jetons
    return { mint: a.mint, account: a.pubkey, symbol, amount: a.ui, decimals: a.decimals, program: a.program.startsWith("Tokenz") ? "Token-2022" : "classique",
      priceUsd: px ?? null, valueUsd: px != null ? a.ui * px : null, rentSol: a.lamports / 1e9, empty: a.amount === 0n, botPosition: posMints.has(a.mint),
      tracked: tracked.has(a.mint) || a.mint === SOL_MINT }; // non suivi : jeton que le bot n'a jamais choisi (souvent un airdrop non sollicité)
  }).sort((x, y) => (y.valueUsd ?? -1) - (x.valueUsd ?? -1));
  const tokensUsd = tokens.reduce((s, t) => s + (t.valueUsd ?? 0), 0);
  return { address: addr, sol, solUsd: sol * solPx, solPrice: solPx, solReserve: SOL_KEEP, tokens, rentSol: tokens.reduce((s, t) => s + t.rentSol, 0),
    totalUsd: sol * solPx + tokensUsd, vaultUsd: mem?.vault ?? 0, unpriced: tokens.filter((t) => t.valueUsd == null && !t.empty).length };
}
async function walletsBoard() {
  const bots = await readBots();
  const spotMem = loadMemory(bots.spot.price_history), perpsMem = loadMemory(bots.perps.price_history);
  const out: Record<string, unknown> = { at: new Date().toISOString() };
  const spotAddr = await getWalletAddress();
  out.spot = spotAddr ? await solanaWallet(spotAddr, spotMem).catch((e) => ({ address: spotAddr, error: (e as Error).message })) : { error: "secret BOT_WALLET_PRIVATE_KEY manquant" };
  if (onHl()) {
    try {
      const { account } = hlCredentials();
      const [acct, spotBal, orders, mids] = await Promise.all([hlAccount(account), hlSpotBalances(account).catch(() => []), hlOpenOrders(account).catch(() => []), hlMids().catch(() => ({} as Record<string, number>))]);
      out.hyperliquid = { address: account, valueUsd: acct.valueUsd, perpValueUsd: acct.perpValueUsd, withdrawable: acct.withdrawable, spot: spotBal, vaultUsd: perpsMem.vault ?? 0,
        positions: acct.positions.map((p) => ({ ...p, markPx: mids[p.coin] ?? null, notionalUsd: p.size * (mids[p.coin] ?? p.entryPx) })),
        orders: orders.map((o) => ({ ...o, kind: o.isTrigger ? "stop" : "ordre" })) };
    } catch (e) { out.hyperliquid = { error: (e as Error).message }; }
  }
  // ancien wallet perps Solana (Jupiter) : affiché s'il contient encore quelque chose
  const oldAddr = await getPerpsWalletAddress();
  if (oldAddr) {
    const w = await solanaWallet(oldAddr, onHl() ? null : perpsMem).catch((e) => ({ address: oldAddr, error: (e as Error).message }));
    if (!onHl() || "error" in w || w.sol > 0.0005 || w.tokens.length) out.perpsSolana = { ...w, legacy: onHl() };
  }
  return out;
}

async function researchBoard() {
  const [{ count }, { data: top }, { data: last }, bots] = await Promise.all([
    db.from("research").select("id", { count: "exact", head: true }),
    db.from("research").select("*").neq("verdict", "rejetée").order("score", { ascending: false }).limit(16),
    db.from("research").select("created_at").order("created_at", { ascending: false }).limit(1),
    readBots(),
  ]);
  const A = agentSettings(bots.spot.config);
  await loadPorte();
  return {
    porte: PORTE, // 21/12 : mode de la porte affiché (v1 ou v2)
    trader: await db.from("app_kv").select("value").eq("key", "trader").limit(1).then((x) => x.data?.[0]?.value ?? null, () => null), // 30/11 : journal de l'agent trader
    tested: count ?? 0, lastAt: last?.[0]?.created_at ?? null, settings: { ...A, levels: NERVE_LEVELS, qualify: A.aggressive ? QUALIFY_AGGR : QUALIFY },
    best: ((top ?? []) as ResearchRow[]).sort(byRank).map((r) => ({ ...r, description: describe({ ...r, interval: r.interval === "15m" ? "15m" : "1h" }), qualifies: qualifies(r, A), tempo: tempo(r) })),
  };
}

async function applyResearch(id: number) {
  const { data, error } = await db.from("research").select("*").eq("id", id).limit(1);
  if (error) throw new Error(error.message);
  const r = data?.[0] as ResearchRow | undefined;
  if (!r) throw new Error("stratégie introuvable");
  // 30/11 : une grille n'est jamais appliquée en réel à la main (le bot ne sait pas encore trader une grille : elle est suivie à blanc)
  if (r.family === "grille") throw new Error("une grille est d'abord suivie à blanc : elle ne peut pas encore être appliquée en réel");
  // 30/11 (relecture) : le rodage vaut aussi pour « Appliquer » à la main
  if (!paperPassed(r)) throw new Error(`stratégie en rodage : elle doit d'abord tenir ${PAPER.days} jours sur des données nouvelles avant l'argent réel`);
  const bots = await readBots();
  const desc = describe({ ...r, interval: r.interval === "15m" ? "15m" : "1h" });
  if (r.kind === "spot") {
    const cur = loadConfig(bots.spot.config);
    const plan = toSpotPlan(r);
    const config = { ...cur, plans: [plan, ...cur.plans.filter((p) => p.symbol !== plan.symbol)].slice(0, 10) };
    await setBot("spot", { config });
    await notify(`Chercheur : stratégie #${r.id} ajoutée au bot spot (${plan.symbol}, ${desc})`);
    return { ok: true, kind: "spot", config };
  }
  const cur = loadPerpsConfig(bots.perps.config);
  // 15/12 (spécification 3) : un plan multi est posé sur tous les marchés de son panier, avec multi = 1 (avant : un seul marché)
  const news = toPerpsPlans(r);
  const plans = applyPlans(news, cur.plans, PERPS_PLANS_MAX); // 30/11 (relecture) : avant 3, les autres plans étaient perdus
  const config = { ...cur, plans, plan: plans[0]! };
  await setBot("perps", { config });
  await notify(`Chercheur : stratégie #${r.id} appliquée au bot perps (${news.map((p) => p.asset).join(", ")}, ${desc})`);
  return { ok: true, kind: "perps", config };
}

// ------------------------------------------------------------------ agent swap (nettoyage des portefeuilles des bots)
const SWAP_EVERY_MS = 24 * 3_600_000;
async function runSwapAgent(trigger: "auto" | "manuel") {
  const results: Record<string, unknown> = {};
  for (const kind of KINDS) {
    const envKey = kind === "spot" ? "BOT_WALLET_PRIVATE_KEY" : "PERPS_WALLET_PRIVATE_KEY";
    if (!env(envKey)) { results[kind] = "wallet non configuré"; continue; }
    // même verrou que les bots : jamais un swap de l'agent pendant une décision de trading
    const store = await DbStore.claimWait(db, kind, 30_000);
    if (!store) { results[kind] = "bot occupé, réessai plus tard"; continue; }
    try {
      const bot = store.bot(kind);
      const mem = loadMemory(bot.price_history);
      const keep = new Set<string>([bot.position_mint, mem.pending?.mint].filter((x): x is string => !!x));
      const rep = await cleanWallet({ envKey, keepMints: keep, sellUniverse: kind === "perps" });
      const rows = [
        ...rep.sold.map((x) => ({ agent: "swap", wallet: kind, action: "vente", detail: `${x.symbol} revendu en USDC`, usd: x.usd, signature: x.sig })),
        ...(rep.closed ? [{ agent: "swap", wallet: kind, action: "fermeture", detail: `${rep.closed} compte(s) de tokens vide(s) fermé(s)`, sol: rep.solRecovered, signature: rep.closeSigs[0] ?? null }] : []),
        { agent: "swap", wallet: kind, action: "passage", detail: `${trigger} · ${rep.sold.length} vente(s), ${rep.closed} compte(s) fermé(s)${rep.errors.length ? ` · ${rep.errors.length} souci(s) : ${rep.errors.join(" ; ").slice(0, 200)}` : ""}${rep.skipped.length ? ` · ignorés : ${rep.skipped.slice(0, 4).join(" ; ")}` : ""}`, sol: rep.solRecovered, usd: rep.sold.reduce((a, x) => a + x.usd, 0) },
      ];
      await db.from("agent_log").insert(rows);
      if (rep.sold.length || rep.closed) await notify(`Agent swap (${kind}) : ${rep.sold.length ? `${rep.sold.map((x) => `${x.symbol} ${x.usd.toFixed(2)} $`).join(", ")} revendu(s) en USDC ; ` : ""}${rep.closed ? `${rep.closed} compte(s) fermé(s), +${rep.solRecovered.toFixed(4)} SOL récupérés` : ""}`);
      results[kind] = { vendus: rep.sold.length, comptesFermes: rep.closed, solRecupere: rep.solRecovered, ignores: rep.skipped, erreurs: rep.errors };
    } catch (e) {
      results[kind] = `erreur : ${(e as Error).message}`;
      await db.from("agent_log").insert({ agent: "swap", wallet: kind, action: "passage", detail: `${trigger} · erreur : ${(e as Error).message.slice(0, 200)}` });
    } finally {
      await store.release();
    }
  }
  return results;
}

// ------------------------------------------------------------------ bilan du soir (21 h, heure de Paris)
const BILAN_HOUR = 21;
function parisNow(d = new Date()) {
  const f = Object.fromEntries(new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${f.year}-${f.month}-${f.day}`, hour: Number(f.hour) % 24 };
}
/** 29/11 : bilan de la semaine, le dimanche à partir de 20 h (une fois par semaine). */
async function weeklyReport(force = false): Promise<string> {
  const { day, hour } = parisNow(), dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (!force && (dow !== 0 || hour < 20)) return "pas encore l'heure";
  const { data: kv } = await db.from("app_kv").select("value").eq("key", "weekly_report").limit(1);
  if (!force && ((kv?.[0] as { value?: { day?: string } } | undefined)?.value?.day) === day) return "déjà envoyé";
  const { data } = await db.from("trades").select("bot, source, symbol, asset, reason, pnl_usd, created_at").gt("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString()).limit(3000);
  const closes = mergePartials((data ?? []) as TradeRow[]).filter((t) => typeof t.pnl_usd === "number") as (TradeRow & { bot: string })[];
  const bots = await readBots();
  const line = (k: "spot" | "perps") => {
    const xs = closes.filter((t) => t.bot === k), pnl = xs.reduce((a, t) => a + t.pnl_usd!, 0), w = xs.filter((t) => t.pnl_usd! > 0).length;
    return `${k === "spot" ? "Bot 1" : "Bot 2"} : ${xs.length} trade(s), ${w} gagnant(s), ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} $ · valeur ${Number(bots[k].last_value_usd ?? 0).toFixed(2)} $`;
  };
  const by = new Map<string, number>();
  for (const t of closes) { const k = (t.source ?? "autre").replace(/^(?:chercheur|v1) #\d+ · /, ""); by.set(k, (by.get(k) ?? 0) + t.pnl_usd!); }
  const ranked = [...by].sort((a, b) => b[1] - a[1]);
  const best = ranked[0], worst = ranked.at(-1);
  const text = `Bilan de la semaine — ${line("spot")} — ${line("perps")}${best && best[1] > 0 ? ` — meilleure : ${best[0]} (+${best[1].toFixed(2)} $)` : ""}${worst && worst[1] < 0 ? ` — pire : ${worst[0]} (${worst[1].toFixed(2)} $)` : ""}`;
  await notify(text);
  await db.from("app_kv").upsert({ key: "weekly_report", value: { day, text }, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return text;
}
async function eveningReport(force = false): Promise<string> {
  const { day, hour } = parisNow();
  if (!force && hour < BILAN_HOUR) return "pas encore l'heure";
  const { data: done } = await db.from("agent_log").select("id").eq("agent", "bilan").eq("wallet", day).limit(1);
  if (done?.length && !force) return "déjà fait";
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const [bots, { data: trades }, { data: found }] = await Promise.all([
    readBots(),
    db.from("trades").select("*").gt("created_at", since).limit(500),
    db.from("research").select("id").gt("created_at", since).eq("verdict", "prometteuse").limit(1000),
  ]);
  const lines: string[] = [];
  let pnlAll = 0;
  for (const k of KINDS) {
    const b = bots[k], mem = loadMemory(b.price_history), pos = Object.values(migratePositions(mem, b));
    const t = ((trades ?? []) as { bot: string; pnl_usd?: number | null; side?: string | null; action?: string | null }[])
      .filter((x) => x.bot === k && !["deposit", "withdraw"].includes(x.side ?? x.action ?? ""));
    const closed = t.filter((x) => typeof x.pnl_usd === "number"), pnl = closed.reduce((a, x) => a + (x.pnl_usd ?? 0), 0);
    pnlAll += pnl;
    const start = Number(b.start_value_usd) || null, v = b.last_value_usd;
    lines.push(`${k === "spot" ? "Bot 1 · spot" : "Bot 2 · perps"} (${b.status === "running" ? "en mission" : b.status === "paused" ? "en pause" : "arrêté"}) : ${v != null ? v.toFixed(2) + " $" : "—"}`
      + `${start && v != null ? ` (${v - start >= 0 ? "+" : ""}${(v - start).toFixed(2)} $ depuis le départ)` : ""} · ${t.length} trade(s) aujourd'hui, résultat ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} $`
      + `${mem.vault ? ` · coffre ${mem.vault.toFixed(2)} $` : ""}${pos.length ? ` · en position : ${pos.map((p) => `${p.side === "short" ? "short " : ""}${p.symbol}`).join(", ")}` : ""}.`);
  }
  const sc = loadConfig(bots.spot.config), pc = loadPerpsConfig(bots.perps.config);
  lines.push(`Chercheur et mathématicien : ${found?.length ?? 0} nouvelle(s) stratégie(s) prometteuse(s) en 24 h.`);
  lines.push(`Stratégies suivies : spot ${sc.plans.length ? sc.plans.map((p) => p.symbol).join(", ") : sc.autopilot ? "aucune validée" : "réglages de l'app"} · perps ${pc.plans.length ? pc.plans.map((p) => p.asset).join(", ") : pc.autopilot ? "aucune validée" : "réglages de l'app"}.`);
  const text = `Bilan du ${day.split("-").reverse().join("/")} : ${lines.join(" ")}`;
  await db.from("agent_log").insert({ agent: "bilan", wallet: day, action: "bilan", detail: text, usd: Math.round(pnlAll * 100) / 100 });
  await notify(text);
  return "envoyé";
}

async function swapAgentDue(): Promise<boolean> {
  if (!loadConfig((await readBots()).spot.config).swapAuto) return false;
  const { data } = await db.from("agent_log").select("created_at").eq("agent", "swap").eq("action", "passage").order("created_at", { ascending: false }).limit(1);
  const last = data?.[0]?.created_at as string | undefined;
  return !last || Date.now() - Date.parse(last) > SWAP_EVERY_MS;
}

async function mathBoard() {
  const count = async (origin: string, verdict?: string) => {
    let q = db.from("research").select("id", { count: "exact", head: true }).eq("origin", origin);
    if (verdict) q = q.eq("verdict", verdict);
    return (await q).count ?? 0;
  };
  const [{ data: insights }, mT, mP, cT, cP] = await Promise.all([
    db.from("math_insights").select("*").order("updated_at", { ascending: false }).limit(40),
    count("mathématicien"), count("mathématicien", "prometteuse"), count("chercheur"), count("chercheur", "prometteuse"),
  ]);
  const rate = (p: number, t: number) => (t ? Math.round((p / t) * 1000) / 10 : null);
  // 28/11 : son diagnostic aide-t-il en réel ? Trades clôturés selon l'accord régime / famille noté à l'entrée par les bots
  const { data: closed } = await db.from("trades").select("pnl_usd, detail").not("pnl_usd", "is", null).gt("created_at", new Date(Date.now() - 60 * 86_400_000).toISOString()).limit(2000);
  const fit: Record<string, { n: number; wins: number; pnl: number }> = {};
  for (const t of (closed ?? []) as { pnl_usd: number; detail?: { regime_accord?: string } | null }[]) {
    const k = t.detail?.regime_accord; if (!k) continue;
    const e = (fit[k] ??= { n: 0, wins: 0, pnl: 0 }); e.n++; if (t.pnl_usd > 0) e.wins++; e.pnl = Math.round((e.pnl + t.pnl_usd) * 100) / 100;
  }
  // comparaison honnête : les idées du mathématicien réussissent-elles plus souvent que les idées au hasard ?
  return { insights: insights ?? [], fit, stats: { math: { tested: mT, promising: mP, rate: rate(mP, mT) }, chercheur: { tested: cT, promising: cP, rate: rate(cP, cT) } } };
}

/** 30/11 : études des figures par marché (nom du marché → figure → bilan + date). */
type FigStore = Record<string, Record<string, FigSummary & { at: number }>>;
async function loadFigStats(): Promise<FigStore> {
  const { data } = await db.from("app_kv").select("value").eq("key", "figstats").limit(1);
  return ((data?.[0]?.value as FigStore | undefined) ?? {});
}
/** Tableau façon Bulkowski : chaque figure sur tous les marchés étudiés (bot 1 / bot 2), et ses meilleurs marchés. */
async function figBoard() {
  const all = await loadFigStats(), out: Record<string, unknown>[] = [];
  for (const [k, F] of Object.entries(FIG_STD)) {
    const rows = Object.entries(all).map(([mk, v]) => ({ mk, s: v[k] })).filter((x) => x.s && x.s.n > 0) as { mk: string; s: FigSummary & { at: number } }[];
    const by = (kind: string) => rows.filter((x) => (x.mk.startsWith("Perps") ? "perps" : "spot") === kind).map((x) => x.s);
    const best = rows.filter((x) => x.s.n >= FIG.minN).sort((a, b) => b.s.targetPct - b.s.stopPct - (a.s.targetPct - a.s.stopPct)).slice(0, 3).map((x) => ({ market: x.mk, n: x.s.n, targetPct: x.s.targetPct, stopPct: x.s.stopPct }));
    out.push({ key: k, name: F.name, markets: rows.length, all: rows.length ? mergeFig(rows.map((x) => x.s)) : null, spot: by("spot").length ? mergeFig(by("spot")) : null, perps: by("perps").length ? mergeFig(by("perps")) : null, best });
  }
  return { figures: out, minN: FIG.minN, staleDays: FIG.staleDays };
}
async function agentsBoard() {
  const [{ data: log }, bots, math] = await Promise.all([
    db.from("agent_log").select("*").eq("agent", "swap").order("created_at", { ascending: false }).limit(40),
    readBots(), mathBoard(),
  ]);
  const rows = (log ?? []) as { created_at: string; action: string; sol?: number | null; usd?: number | null }[];
  const lastRun = rows.find((r) => r.action === "passage")?.created_at ?? null;
  return {
    swap: {
      auto: loadConfig(bots.spot.config).swapAuto, lastRun, nextRun: lastRun ? new Date(Date.parse(lastRun) + SWAP_EVERY_MS).toISOString() : null,
      totals: { sol: rows.filter((r) => r.action === "fermeture").reduce((a, r) => a + (r.sol ?? 0), 0), usd: rows.filter((r) => r.action === "vente").reduce((a, r) => a + (r.usd ?? 0), 0) },
      rules: CLEANER, log: rows.filter((r) => r.action !== "passage").slice(0, 15), runs: rows.filter((r) => r.action === "passage").slice(0, 5),
    },
    math,
    figstats: await figBoard().catch(() => null),
    tca: await db.from("app_kv").select("value").eq("key", "tca").limit(1).then((x) => x.data?.[0]?.value ?? null, () => null), // 30/11 : analyste des coûts
    calendar: await calendarState().then((c) => ({ ok: c.ok, next: nextEvents(c.events, Date.now()), block: (() => { const e = newsBlock(c.events, Date.now()); return e ? newsText(e, Date.now()) : null; })(), windowMin: NEWS.windowMin }), () => null), // 30/11 : desk calendrier
    equityFilter: await db.from("app_kv").select("value").eq("key", "equity_filter").limit(1).then((x) => x.data?.[0]?.value ?? null, () => null), // 30/11 : sur papier
    ...(await lot2Board().catch(() => ({}))),
  };
}

// ------------------------------------------------------------------ univers de tokens (sélectionneur + nouveaux tokens)
type UniverseRow = { mint: string; kind: "selection" | "nouveau"; symbol: string; decimals: number; pool?: string | null; liquidity?: number | null; volume_24h?: number | null; age_days?: number | null;
  score?: number | null; active: boolean; why?: string | null; data?: Record<string, unknown> | null; added_at: string; updated_at: string; seen_at?: string | null; removed_at?: string | null };
/** Source d'historique d'un token on-chain : Birdeye si la clé existe (GeckoTerminal en secours), sinon GeckoTerminal. */
const candleSource = (r: Pick<UniverseRow, "mint" | "pool">) => (env("BIRDEYE_API_KEY") ? `be:${r.mint}|${r.pool ?? ""}` : `gt:${r.pool}`);
/** Marchés Hyperliquid tradés : choisis une fois par jour (les plus échangés), gardés dans app_kv. */
// 28/11 : 20 marchés (12 avant) dès 2 M$ échangés par jour ; sous 5 M$, le chercheur compte un glissement plus fort (0,1 % par côté au lieu de 0,07 %)
const HL_SELECT = { keep: 20, minDayVolume: 2_000_000, thinBelow: 5_000_000, thinFeePct: 0.001, minMaxLeverage: 3, always: ["BTC", "ETH", "SOL"] };
async function loadHlMarkets() {
  if (!onHl()) { setPerpsMarkets(PERPS_ASSETS.map((a) => ({ ...a }))); return; }
  const { data } = await db.from("app_kv").select("value").eq("key", "hl_markets").limit(1);
  const list = ((data?.[0]?.value as { markets?: PerpsMarket[] } | undefined)?.markets ?? []);
  setPerpsMarkets(list.length ? list : HL_SELECT.always.map((c) => ({ asset: c, candles: `hl:${c}` })));
}
/**
 * 28/11 : INTÉRÊT OUVERT enregistré chaque heure sur les marchés Hyperliquid échangés (au moins 1 M$ par jour),
 * gardé 120 jours. Hyperliquid ne donne que la valeur du moment : sans cet enregistrement, rien à tester plus tard.
 */
async function recordHlOi(): Promise<string> {
  if (!onHl()) return "plateforme Jupiter : rien à faire";
  const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
  const { data } = await db.from("hl_oi").select("coin").eq("t", hour).limit(1);
  if (data?.length) return "déjà fait cette heure";
  const rows = (await hlMarkets()).filter((m) => !m.isDelisted && m.dayVolume >= 1_000_000 && m.openInterest > 0 && m.markPx > 0)
    .map((m) => ({ coin: m.name, t: hour, oi_usd: m.openInterest, px: m.markPx, funding: m.funding }));
  if (!rows.length) return "aucune donnée";
  const { error } = await db.from("hl_oi").upsert(rows, { onConflict: "coin,t" });
  if (error) throw new Error(error.message);
  if (new Date().getUTCHours() === 3) await db.from("hl_oi").delete().lt("t", new Date(Date.now() - 220 * 86_400_000).toISOString()); // 15/12 : 120 → 220 jours (historique Dune importé, chercheur sur 200 jours)
  return `${rows.length} marché(s) enregistré(s)`;
}
async function runHlSelector(force = false): Promise<string> {
  if (!onHl()) return "plateforme Jupiter : rien à faire";
  const { data } = await db.from("app_kv").select("value, updated_at").eq("key", "hl_markets").limit(1);
  const at = data?.[0]?.updated_at ? Date.parse(data[0].updated_at as string) : 0;
  if (!force && Date.now() - at < 20 * 3_600_000) return "déjà fait aujourd'hui";
  const all = (await hlMarkets()).filter((m) => !m.isDelisted && m.maxLeverage >= HL_SELECT.minMaxLeverage);
  const ranked = all.filter((m) => m.dayVolume >= HL_SELECT.minDayVolume).sort((a, b) => b.dayVolume - a.dayVolume);
  const names = [...new Set([...HL_SELECT.always.filter((c) => all.some((m) => m.name === c)), ...ranked.map((m) => m.name)])].slice(0, HL_SELECT.keep);
  const markets: PerpsMarket[] = names.map((n) => { const m = all.find((x) => x.name === n);
    return { asset: n, candles: `hl:${n}`, maxLeverage: m?.maxLeverage, ...(m && m.dayVolume < HL_SELECT.thinBelow && !HL_SELECT.always.includes(n) ? { feePct: HL_SELECT.thinFeePct } : {}) }; });
  if (!markets.length) throw new Error("aucun marché Hyperliquid");
  await db.from("app_kv").upsert({ key: "hl_markets", value: { markets }, updated_at: new Date().toISOString() }, { onConflict: "key" });
  setPerpsMarkets(markets);
  return `${markets.length} marchés Hyperliquid : ${names.join(", ")}`;
}

/** Frais réels du spot : mesurés chaque jour par cotation Jupiter aller-retour, gardés dans app_kv. */
async function loadSpotCosts() {
  const { data } = await db.from("app_kv").select("value").eq("key", "spot_costs").limit(1);
  setSpotCosts(((data?.[0]?.value as { costs?: SpotCosts } | undefined)?.costs) ?? {});
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function runCostScout(): Promise<string> {
  const tokens = [...TOKENS, ...allTokens().filter((t) => t.extra === "selection" && t.active !== false)];
  const costs: SpotCosts = { ...spotCosts() };
  const due = dueForMeasure(tokens.map((t) => t.symbol), costs);
  if (!due.length) return "à jour";
  const sol = (await getPrices([SOL_MINT]))[SOL_MINT];
  if (!sol) return "prix du SOL indisponible";
  const done: string[] = [], failed: string[] = [];
  for (const sym of due) {
    const t = tokens.find((x) => x.symbol.toUpperCase() === sym)!;
    try {
      const usdIn = BigInt(COSTS.quoteUsd * 1e6);
      // Jupiter limite le nombre d'appels par seconde : une pause entre chaque cotation, et un second essai si refusée
      const quote = async (a: string, b: string, n: bigint) => { try { return await getQuote(a, b, n, 100); } catch { await sleep(COSTS.pauseMs * 2); return await getQuote(a, b, n, 100); } };
      const buy = await quote(USDC_MINT, t.mint, usdIn);
      await sleep(COSTS.pauseMs);
      const sell = await quote(t.mint, USDC_MINT, BigInt(buy.outAmount));
      const c = costFromRoundTrip(COSTS.quoteUsd, Number(sell.outAmount) / 1e6, sol);
      if (!c) { failed.push(`${sym} (cotation incohérente)`); continue; }
      const fixed = TOKENS.some((x) => x.symbol.toUpperCase() === sym) ? COSTS.defaultFixed : COSTS.defaultSelected;
      if (costChanged(costs[sym], fixed, c)) // coût très différent : les stratégies rejetées de ce token seront re-testées avec le vrai coût
        await keepPlans(db.from("research").delete().eq("kind", "spot").eq("product", t.candles).eq("verdict", "rejetée"));
      costs[sym] = { ...c, at: Date.now() };
      done.push(`${sym} ${(c.side * 100).toFixed(2).replace(".", ",")} %`);
    } catch (e) { failed.push(`${sym} (${(e as Error).message.slice(0, 60)})`); }
    await sleep(COSTS.pauseMs);
  }
  await db.from("app_kv").upsert({ key: "spot_costs", value: { costs }, updated_at: new Date().toISOString() }, { onConflict: "key" });
  setSpotCosts(costs);
  const text = `Frais réels par côté (cotation Jupiter aller-retour ×${COSTS.margin} + frais Solana) : ${done.join(", ") || "aucun"}${failed.length ? ` · non mesurés : ${failed.join(", ")}` : ""}`;
  if (done.length) await db.from("agent_log").insert({ agent: "frais", wallet: "spot", action: "mesure", detail: text, usd: done.length });
  return text;
}

async function loadUniverse() {
  await loadHlMarkets().catch(() => null); // marchés perps de la plateforme active (avant toute lecture des plans perps)
  await loadSpotCosts().catch(() => null); // frais réels mesurés des tokens spot (pour le chercheur)
  // tokens actifs + tokens retirés depuis peu (ils peuvent encore être en portefeuille : le bot doit pouvoir les revendre)
  const since = Date.now() - 30 * 86_400_000;
  const { data } = await db.from("token_universe").select("*").limit(500);
  setExtraTokens(((data ?? []) as UniverseRow[]).filter((r) => r.pool && (!r.removed_at || Date.parse(r.removed_at) > since)).map((r): TokenInfo => ({
    ...((r.data as { program?: string } | null)?.program === "2022" ? { program: "2022" as const } : {}),
    symbol: r.symbol, mint: r.mint, decimals: r.decimals, candles: candleSource(r), verify: r.kind === "selection", extra: r.kind, active: r.active,
    ...(r.seen_at ? { seenAt: Date.parse(r.seen_at) } : {}),
    ...(r.kind === "nouveau" && Number((r.data as { p0?: number } | null)?.p0) > 0 && Number((r.data as { t0?: number } | null)?.t0) > 0 // 29/11 : prix et heure du repérage (anti-flambée)
      ? { p0: Number((r.data as { p0: number }).p0), t0: Number((r.data as { t0: number }).t0) } : {}) })));
}

/** SÉLECTIONNEUR : une fois par jour, les 20 à 30 meilleurs tokens Solana ; ceux qui ne passent plus les filtres sont retirés. */
async function runSelector(force = false): Promise<string> {
  const { day } = parisNow();
  if (!force) { // une fois par jour ; mais une sélection vide (souvent une panne de données) est refaite au bout d'une heure
    const { data } = await db.from("agent_log").select("created_at, usd").eq("agent", "selecteur").eq("wallet", day).order("created_at", { ascending: false }).limit(1);
    const last = data?.[0] as { created_at: string; usd?: number | null } | undefined;
    if (last && (last.usd ?? 0) > 0) return "déjà fait aujourd'hui";
    if (last && Date.now() - Date.parse(last.created_at) < 3_600_000) return "sélection vide récente : nouvel essai dans l'heure";
  }
  const fixed = new Set<string>(TOKENS.map((t) => t.mint));
  const { candidates, info } = await selectionCandidates(fixed);
  const ranked = rankSelection(candidates, info);
  const refused = ranked.refused;
  // pool le plus liquide pour l'historique des prix (DexScreener) ; sans pool, pas d'historique : token écarté
  // Token-2022 : accepté seulement si ses extensions sont sûres (pas de frais cachés, de transferts bloquables…)
  const safe: typeof ranked.selected = [];
  for (const c of ranked.selected) {
    const bad = c.program === "2022" ? await token2022Danger(c.mint).catch(() => "contrôle Token-2022 indisponible") : null;
    if (bad) refused.push({ ...c, why: bad }); else safe.push(c);
  }
  const pools = await bestPools(safe.filter((c) => !c.pool).map((c) => c.mint));
  const selected = safe.map((c) => ({ ...c, pool: c.pool || pools[c.mint] || "" })).filter((c) => c.pool);
  if (!selected.length && !candidates.length) throw new Error("aucune donnée de marché");
  const { data: cur } = await db.from("token_universe").select("*").eq("kind", "selection").limit(500);
  const current = (cur ?? []) as UniverseRow[];
  const now = new Date().toISOString(), keep = new Set(selected.map((c) => c.mint));
  const symbols = new Set<string>(TOKENS.map((t) => t.symbol));
  const added: string[] = [], removed: string[] = [];
  for (const c of selected) {
    if (symbols.has(c.symbol)) continue; // même symbole qu'un token de la liste fixe : ignoré (éviter toute confusion)
    symbols.add(c.symbol);
    const was = current.find((r) => r.mint === c.mint);
    if (!was?.active) added.push(c.symbol);
    await db.from("token_universe").upsert({ mint: c.mint, kind: "selection", symbol: c.symbol, decimals: c.decimals, pool: c.pool, liquidity: c.liquidity, volume_24h: c.volume24h, age_days: c.ageDays,
      score: Math.round(Math.sqrt(c.volume24h * c.liquidity)), active: true, why: "passe tous les filtres", updated_at: now, removed_at: null, ...(c.program ? { data: { program: c.program } } : {}), ...(was ? {} : { added_at: now }) }, { onConflict: "mint" });
  }
  for (const r of current.filter((x) => x.active && !keep.has(x.mint))) {
    const why = refused.find((c) => c.mint === r.mint)?.why ?? "n'est plus parmi les meilleurs tokens";
    removed.push(`${r.symbol} (${why})`);
    await db.from("token_universe").update({ active: false, why, removed_at: now, updated_at: now }).eq("mint", r.mint);
  }
  const reasons: Record<string, number> = {};
  for (const c of refused) { const k = (c.why ?? "?").split(" (")[0]!.replace(/\s+\d[^]*$/, "").replace(/ 24 h$/, "").trim(); reasons[k] = (reasons[k] ?? 0) + 1; }
  const why = Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${k} (${n})`).join(", ");
  const text = `Sélection du jour : ${selected.length} token(s) retenus sur ${candidates.length} candidats${why ? ` · refus : ${why}` : ""}${added.length ? ` · ajoutés : ${added.join(", ")}` : ""}${removed.length ? ` · retirés : ${removed.join(", ")}` : ""}.`;
  await db.from("agent_log").insert({ agent: "selecteur", wallet: day, action: "selection", detail: text, usd: selected.length });
  if (added.length || removed.length) await notify(text);
  return text;
}

/** NOUVEAUX TOKENS : repère les lancements récents qui passent les garde-fous (achat seulement si l'agent est activé). */
/**
 * SUIVI À BLANC (28/11) : pour chaque token retenu (acheté ou non), variation du prix 1 h et 4 h après, sans argent engagé.
 * Dit avec des chiffres si les choix de l'agent gagnent, avant d'y risquer de l'argent.
 */
async function trackFreshPaper(rows: { mint: string; data?: Record<string, unknown> | null }[]) {
  const now = Date.now();
  const due = rows.filter((r) => { const d = r.data ?? {}, t0 = Number(d.t0); return d.p0 != null && t0 > now - 7 * 86_400_000 && ((d.r1h == null && now - t0 >= 3_600_000) || (d.r4h == null && now - t0 >= 4 * 3_600_000)); }).slice(0, 30);
  if (!due.length) return;
  const px = await dexPrices(due.map((r) => r.mint));
  for (const r of due) {
    const d = { ...(r.data ?? {}) }, p = px[r.mint], t0 = Number(d.t0);
    if (!(p > 0)) continue; // prix introuvable : on réessaie au cycle suivant
    const ret = Math.round((p / Number(d.p0) - 1) * 1000) / 10;
    if (d.r1h == null && now - t0 >= 3_600_000) d.r1h = ret;
    if (d.r4h == null && now - t0 >= 4 * 3_600_000) d.r4h = ret;
    await db.from("token_universe").update({ data: d }).eq("mint", r.mint);
    r.data = d; // la suite du cycle repart de la version à jour
  }
}
/** Bilan du suivi à blanc sur 7 jours : moyenne et part en hausse, à 1 h et à 4 h. */
function freshPaperStats(rows: { kind: string; data?: Record<string, unknown> | null }[]) {
  const since = Date.now() - 7 * 86_400_000;
  const tracked = rows.filter((r) => r.kind === "nouveau" && Number(r.data?.t0) > since);
  const stat = (k: "r1h" | "r4h") => { const v = tracked.map((r) => r.data?.[k]).filter((x): x is number => typeof x === "number");
    return v.length ? { n: v.length, avg: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10, up: Math.round((v.filter((x) => x > 0).length / v.length) * 100), worst: Math.min(...v) } : null; };
  return { retained: tracked.length, h1: stat("r1h"), h4: stat("r4h") };
}

/** 29/11 : bilan des achats de l'agent nouveaux tokens depuis son dernier réarmement (app_kv « fresh_review »). */
async function readFreshRecord(): Promise<{ record: FreshRecord; since: string | null }> {
  const { data: kv } = await db.from("app_kv").select("value").eq("key", "fresh_review").limit(1);
  const since = ((kv?.[0] as { value?: { since?: string } } | undefined)?.value?.since) ?? null;
  let q = db.from("trades").select("bot, source, symbol, reason, pnl_usd, created_at").eq("bot", "spot").eq("source", "agent nouveaux tokens").order("created_at", { ascending: true }).limit(500);
  if (since) q = q.gt("created_at", since);
  const { data } = await q;
  return { record: freshRecord(mergePartials((data ?? []) as TradeRow[])), since };
}
const rearmFresh = () => db.from("app_kv").upsert({ key: "fresh_review", value: { since: new Date().toISOString() }, updated_at: new Date().toISOString() }, { onConflict: "key" });
/** Auto-évaluation : bilan négatif après 10 positions → achats coupés (observation), Ramos prévenu. */
async function reviewFresh(): Promise<string | null> {
  const bots = await readBots(), sc = loadConfig(bots.spot.config);
  if (!sc.newTokens) return null;
  const { record } = await readFreshRecord();
  if (!freshShouldStop(record)) return null;
  await setBot("spot", { config: { ...sc, newTokens: false } });
  await rearmFresh();
  const text = `Agent nouveaux tokens repassé en observation : ${record.n} positions, ${record.wins} gagnante(s), ${record.losses} perdante(s), bilan ${record.pnl.toFixed(2)} $. Tu peux le réactiver dans les réglages (nouveau compteur à zéro).`;
  await db.from("agent_log").insert({ agent: "nouveaux", wallet: "spot", action: "bilan", detail: text, usd: record.pnl });
  await notify(text);
  return text;
}

async function runFreshScout(): Promise<string> {
  const { data: cur } = await db.from("token_universe").select("mint, kind, active, added_at, symbol, data").limit(1000);
  const fresh0 = ((cur ?? []) as { mint: string; kind: string; data?: Record<string, unknown> | null }[]).filter((r) => r.kind === "nouveau");
  await trackFreshPaper(fresh0).catch(() => null); // d'abord la mesure (elle met à jour r.data), ensuite seulement on lit les données
  const prevData = new Map(fresh0.map((r) => [r.mint, r.data ?? {}]));
  const known = new Set<string>([...TOKENS.map((t) => t.mint), ...((cur ?? []) as UniverseRow[]).map((r) => r.mint)]);
  // les « nouveaux » de plus de 24 h ne sont plus des nouveaux
  const old = new Date(Date.now() - FRESH.maxAgeH * 3_600_000).toISOString();
  await db.from("token_universe").update({ active: false, removed_at: new Date().toISOString(), why: "plus de 24 h" }).eq("kind", "nouveau").eq("active", true).lt("added_at", old);
  // un token déjà retenu qui imite une marque est retiré (filtre ajouté après coup)
  for (const r of ((cur ?? []) as (UniverseRow & { symbol?: string })[]).filter((x) => x.kind === "nouveau" && x.active && impersonates(x.symbol ?? "")))
    await db.from("token_universe").update({ active: false, removed_at: new Date().toISOString(), why: "imite le nom d'une marque ou d'un grand token" }).eq("mint", r.mint);
  const review = await reviewFresh().catch(() => null); // 29/11 : auto-évaluation
  const soft = loadConfig((await readBots()).spot.config).extraSoft;
  const { list, info } = await freshCandidates(known, soft);
  const ok = [], refusals: Record<string, number> = {};
  for (const f of list) {
    let why = freshRefusal(f, info.get(f.mint), soft);
    if (!why && f.program === "2022") why = await token2022Danger(f.mint).catch(() => "contrôle Token-2022 indisponible"); // frais cachés, transferts bloquables…
    if (!why) why = await copycatCheck(f.mint, info.get(f.mint)!).catch(() => "contrôle anti-copie indisponible"); // 29/11 : copie d'un token plus ancien
    if (why) { const k = why.split(" (")[0]!.split(" :")[0]!; refusals[k] = (refusals[k] ?? 0) + 1; continue; }
    if (!f.decimals) continue;
    ok.push(f);
  }
  // suivi à blanc : prix au moment où le token est retenu (gardé si le token est revu plus tard)
  const p0 = ok.some((f) => prevData.get(f.mint)?.p0 == null) ? await dexPrices(ok.filter((f) => prevData.get(f.mint)?.p0 == null).map((f) => f.mint)).catch(() => ({} as Record<string, number>)) : {};
  for (const f of ok) {
    const prev = prevData.get(f.mint) ?? {};
    const paper = prev.p0 != null ? { p0: prev.p0, t0: prev.t0, r1h: prev.r1h, r4h: prev.r4h } : p0[f.mint] ? { p0: p0[f.mint], t0: Date.now() } : {};
    const now = new Date().toISOString();
    await db.from("token_universe").upsert({ mint: f.mint, kind: "nouveau", symbol: f.symbol, decimals: f.decimals, pool: f.pool, liquidity: f.liquidity, volume_24h: f.volume1h * 24, age_days: f.ageMin / 1440,
      score: f.change1h, active: true, why: "garde-fous passés", data: { change1h: f.change1h, buys1h: f.buys1h, sells1h: f.sells1h, topHolders: f.topHolders, ...(f.program ? { program: f.program } : {}), ...paper }, added_at: now, updated_at: now, seen_at: now }, { onConflict: "mint" });
  }
  const top = Object.entries(refusals).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} (${n})`).join(", ");
  // achats activés mais capital du bot 1 trop petit : le dire clairement (sinon « Achats activés » sans jamais rien acheter)
  const spotBot = (await readBots().catch(() => null))?.spot;
  const sc = spotBot ? loadConfig(spotBot.config) : null;
  const eq = spotBot ? tradable(Number(spotBot.last_value_usd ?? 0), Infinity, loadMemory(spotBot.price_history).vault).equity : 0;
  const blocked = sc?.newTokens && spotBot && !freshAffordable(eq) ? ` · achat impossible : capital du bot 1 trop petit (${eq.toFixed(2)} $, il faut au moins 10 $)` : "";
  const text = `${list.length} lancement(s) examiné(s), ${ok.length} retenu(s)${ok.length ? ` : ${ok.map((f) => f.symbol).join(", ")}` : ""}${top ? ` · refus : ${top}` : ""}${blocked}${review ? " · AUTO-ÉVALUATION : achats coupés" : ""}`;
  if (list.length) await db.from("agent_log").insert({ agent: "nouveaux", wallet: "spot", action: "scan", detail: text, usd: ok.length });
  await db.from("agent_log").delete().eq("agent", "nouveaux").lt("created_at", new Date(Date.now() - 3 * 86_400_000).toISOString());
  return text;
}

/** ARBITRAGE ÉCLAIREUR : écarts de prix entre DEX et boucles de swaps, frais déduits ; aucun argent engagé. */
/** 29/11 : agent arbitrage coupé à la demande de Ramos (300 mesures, 2 écarts positifs après frais en un jour). Remettre true pour le relancer. */
const ARB_ENABLED = false;
async function runArbScout(): Promise<string> {
  if (!ARB_ENABLED) return "agent coupé";
  const all = allTokens().filter((t) => t.extra !== "nouveau" && t.active !== false);
  const cycle = Math.floor(Date.now() / 300_000);
  // 28/11 : économe et ciblé. Les boucles USDC → token → USDC coûtent 2 cotations Jupiter chacune, sur la même clé que les
  // vrais achats du bot. Un seul essai par cycle, d'abord sur les tokens qui ont déjà montré un écart positif (7 jours),
  // un cycle sur deux ; les écarts entre DEX (DexScreener, sans quota Jupiter) restent mesurés à chaque cycle.
  const { data: hist } = await db.from("arb_log").select("token, net_pct").gt("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString()).order("net_pct", { ascending: false }).limit(200);
  const bestOf = new Map<string, number>();
  for (const h of (hist ?? []) as { token: string; net_pct: number }[]) if (!bestOf.has(h.token)) bestOf.set(h.token, h.net_pct);
  const tokens = [...all].sort((a, b) => (bestOf.get(b.symbol) ?? -9) - (bestOf.get(a.symbol) ?? -9));
  const promising = tokens.filter((t) => (bestOf.get(t.symbol) ?? -9) > 0);
  const order = cycle % 4 === 0 || !promising.length ? tokens : [...promising, ...tokens.filter((t) => !promising.includes(t))]; // 1 cycle sur 4 : tour complet
  const obs = await arbScan(order, cycle % 2 === 0 ? 1 : 0, cycle % 4 === 0 ? Math.floor(cycle / 4) : 0);
  if (!obs.length) return "aucune donnée";
  const best = [...obs].sort((a, b) => b.netPct - a.netPct)[0]!;
  const rows = obs.filter((o) => o.netPct > 0 || o === best).map((o) => ({ kind: o.kind, token: o.token, detail: o.detail, gross_pct: Math.round(o.grossPct * 1000) / 1000, net_pct: Math.round(o.netPct * 1000) / 1000 }));
  await db.from("arb_log").insert(rows);
  await db.from("arb_log").delete().lt("created_at", new Date(Date.now() - 14 * 86_400_000).toISOString());
  return `${obs.length} mesure(s), meilleure : ${best.token} ${best.kind} ${best.netPct.toFixed(2)} % net`;
}

/** CHIEN DE GARDE : un bot en mission qui ne se contrôle plus depuis 5 minutes déclenche une alerte (au plus une par heure). */
/**
 * CHIEN DE GARDE (28/11 : plus de contrôles, tirés des vrais incidents). Chaque alerte n'est envoyée qu'une fois par période.
 *  - bot en mission sans contrôle depuis 5 min (déjà là) ;
 *  - bot laissé en pause plus de 2 h (souvent oublié après une mise à jour) ;
 *  - position perps sans stop chez Hyperliquid depuis plus de 5 min ;
 *  - erreurs à répétition (3 contrôles de suite) ;
 *  - chercheur à l'arrêt depuis 30 min.
 */
const WATCH = { pausedH: 2, noStopMin: 5, errStreak: 3, researchStaleMin: 30, repeatH: 6 };
type WatchState = { pausedSince?: Partial<Record<string, number>>; moneyAt?: string; agents?: string[]; account?: string };
async function securityWatch(st: WatchState): Promise<string[]> {
  const out: string[] = [], started = Date.now(), since = st.moneyAt ?? new Date(started - 10 * 60_000).toISOString();
  const { data } = await db.from("trades").select("id, created_at, bot, side, action, amount_usd, collateral_usd")
    .gt("created_at", since).or("side.in.(deposit,withdraw),action.in.(deposit,withdraw)").order("created_at").limit(20);
  for (const t of (data ?? []) as { id: number; created_at: string; bot: string; side?: string; action?: string; amount_usd?: number; collateral_usd?: number }[]) {
    const out_ = (t.side ?? t.action) === "withdraw", usd = Number(t.amount_usd ?? t.collateral_usd ?? 0), name = t.bot === "spot" ? "Bot 1" : "Bot 2";
    const at = new Date(t.created_at).toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });
    out.push(await alertOnce(`argent-${t.id}`, `🔐 ${name} : ${out_ ? "RETRAIT" : "dépôt"} de ${usd.toFixed(2)} $ détecté à ${at}.${out_ ? " Si ce n'est pas toi, mets les bots en pause et préviens-moi tout de suite." : " Si ce n'est pas toi, préviens-moi."}`, 24 * 365));
  }
  // prochain contrôle : à partir de 2 min avant celui-ci (marge pour une écriture en cours) ; un même mouvement n'est jamais signalé deux fois
  const last = (data ?? []).at(-1) as { created_at: string } | undefined, mark = new Date(started - 2 * 60_000).toISOString();
  st.moneyAt = last && last.created_at > mark ? last.created_at : mark;
  if (onHl()) {
    const { account } = hlCredentials(), agents = await hlAgents(account);
    st.account = account; // adresse PUBLIQUE du compte (pas une clé) : le diagnostic la lit ici au lieu de l'écrire dans un fichier du dépôt public
    const now = agents.map((a) => `${a.name}:${a.address}`).sort();
    if (st.agents && now.some((a) => !st.agents!.includes(a)))
      out.push(await alertOnce(`agents-${now.join("|").slice(-40)}`, `🔐 Bot 2 : nouvelle clé autorisée sur le compte Hyperliquid (${agents.map((a) => a.name || a.address.slice(0, 10)).join(", ")}). Si ce n'est pas toi, retire-la dans Hyperliquid (API) et préviens-moi.`, 24 * 365));
    st.agents = now;
  }
  return out;
}
async function alertOnce(key: string, text: string, repeatH: number): Promise<string> {
  const { data } = await db.from("agent_log").select("id").eq("agent", "garde").eq("wallet", key).gt("created_at", new Date(Date.now() - repeatH * 3_600_000).toISOString()).limit(1);
  if (data?.length) return `${key} : déjà signalé`;
  await db.from("agent_log").insert({ agent: "garde", wallet: key, action: "alerte", detail: text });
  await notify(text);
  return text;
}
async function runWatchdogMore(bots: Awaited<ReturnType<typeof readBots>>): Promise<string[]> {
  const out: string[] = [], now = Date.now();
  const { data: kv } = await db.from("app_kv").select("value").eq("key", "watchdog").limit(1);
  const st = (kv?.[0]?.value ?? {}) as WatchState;
  st.pausedSince ??= {};
  for (const k of KINDS) {
    const b = bots[k], name = k === "spot" ? "Bot 1 (spot)" : "Bot 2 (perps)", mem = loadMemory(b.price_history);
    if (b.status === "paused") {
      st.pausedSince[k] ??= now;
      const h = (now - st.pausedSince[k]!) / 3_600_000;
      if (h >= WATCH.pausedH) out.push(await alertOnce(`pause-${k}`, `${name} est en pause depuis ${Math.floor(h)} h : aucune nouvelle entrée. Pense à le relancer si la pause n'est pas voulue.`, WATCH.repeatH));
    } else delete st.pausedSince[k];
    if (b.status === "running" && (mem.errStreak ?? 0) >= WATCH.errStreak)
      out.push(await alertOnce(`erreurs-${k}`, `${name} : ${mem.errStreak} contrôles de suite en erreur. Dernier message : ${String(b.last_message ?? "").slice(0, 160)}`, 1));
    if (k === "perps" && onHl()) for (const p of Object.values(mem.positions ?? {}))
      if (!p.stopOid && now - (p.openedAt ?? now) > WATCH.noStopMin * 60_000)
        out.push(await alertOnce(`stop-${p.key}`, `Bot 2 : la position ${p.side} ${p.key} n'a pas de stop chez Hyperliquid depuis plus de ${WATCH.noStopMin} min. Le bot réessaie à chaque minute ; vérifie dans l'app Hyperliquid.`, 1));
  }
  // 30/11 SÉCURITÉ (« imagine qu'on se fait pirater ») : tout argent qui entre ou sort sans trade est signalé tout de suite,
  // et toute nouvelle clé autorisée sur le compte Hyperliquid aussi. Pulse ne retire jamais d'argent lui-même.
  out.push(...await securityWatch(st).catch((e) => [`contrôle de sécurité indisponible : ${(e as Error).message}`]));
  const { data: last } = await db.from("research").select("created_at").order("created_at", { ascending: false }).limit(1);
  const ago = last?.[0] ? (now - Date.parse((last[0] as { created_at: string }).created_at)) / 60_000 : Infinity;
  if (ago >= WATCH.researchStaleMin) out.push(await alertOnce("chercheur", `Chercheur : aucune nouvelle stratégie testée depuis ${Number.isFinite(ago) ? Math.round(ago) + " min" : "longtemps"}. Les bots continuent avec leurs stratégies actuelles.`, WATCH.repeatH));
  await db.from("app_kv").upsert({ key: "watchdog", value: st, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return out.filter((x) => !x.endsWith("déjà signalé"));
}

async function runWatchdog(): Promise<string> {
  const bots = await readBots(), out: string[] = [];
  for (const k of KINDS) {
    const b = bots[k];
    if (b.status !== "running") continue;
    const age = b.last_tick_at ? (Date.now() - Date.parse(b.last_tick_at)) / 60_000 : Infinity;
    if (age < 5) continue;
    const { data } = await db.from("agent_log").select("id").eq("agent", "garde").eq("wallet", k).gt("created_at", new Date(Date.now() - 3_600_000).toISOString()).limit(1);
    if (data?.length) { out.push(`${k} : déjà signalé`); continue; }
    const text = `${k === "spot" ? "Bot spot" : "Bot perps"} : aucun contrôle depuis ${Number.isFinite(age) ? Math.round(age) + " minutes" : "le démarrage"}. Les positions perps gardent leur stop on-chain ; vérifie l'app.`;
    await db.from("agent_log").insert({ agent: "garde", wallet: k, action: "alerte", detail: text });
    await notify(text); out.push(text);
  }
  out.push(...await runWatchdogMore(bots).catch((e) => [`contrôles supplémentaires indisponibles : ${(e as Error).message}`]));
  return out.filter((x) => !x.endsWith("déjà signalé")).join(" · ") || "tout va bien";
}

/**
 * BANDIT SUR PAPIER (29/11) : pour chaque trade fermé (les deux bots), avis « prendre / passer » d'après les trades
 * précédents du même contexte (bot, famille, régime, séance), puis apprentissage du résultat. Il ne décide RIEN.
 * État dans app_kv « bandit ».
 */
async function runBandit(): Promise<string> {
  const { data: kv } = await db.from("app_kv").select("value").eq("key", "bandit").limit(1);
  const st = ((kv?.[0] as { value?: BanditState } | undefined)?.value?.v === 1 ? (kv![0] as { value: BanditState }).value : newBandit());
  const since = st.lastAt ?? new Date(Date.now() - 45 * 86_400_000).toISOString();
  const { data } = await db.from("trades").select("*").gt("created_at", new Date(Date.parse(since) - 4 * 86_400_000).toISOString()).order("created_at", { ascending: true }).limit(3000);
  type Row = TradeRow & { id: number | string; bot: string; action?: string | null; side?: string | null; detail?: Record<string, unknown> | null };
  const rows = (data ?? []) as Row[];
  const closes = mergePartials(rows).filter((t) => typeof t.pnl_usd === "number" && t.created_at > since) as Row[];
  if (!closes.length) return "rien de nouveau";
  const ids = [...new Set(closes.map((t) => Number(/#(\d+)/.exec(t.source ?? "")?.[1])).filter((x) => x > 0))];
  const { data: fam } = ids.length ? await db.from("research").select("id, family").in("id", ids) : { data: [] };
  const famOf = new Map(((fam ?? []) as { id: number; family: string }[]).map((r) => [r.id, r.family]));
  let n = 0;
  for (const t of closes) {
    const name = t.symbol ?? t.asset ?? "";
    const open = [...rows].reverse().find((o) => o.bot === t.bot && (o.symbol ?? o.asset ?? "") === name && o.created_at < t.created_at && (o.action === "open" || o.side === "buy"));
    const id = Number(/#(\d+)/.exec(t.source ?? "")?.[1]);
    const family = famOf.get(id) ?? (/nouveau/i.test(t.source ?? "") ? "nouveau" : /trouv/i.test(t.source ?? "") ? "reprise" : "autre");
    const regime = String((t.detail as { regime_accord?: string } | null)?.regime_accord ?? "inconnu");
    observe(st, { bot: t.bot, family, regime, session: sessionOf(Date.parse(open?.created_at ?? t.created_at)) }, { at: t.created_at, symbol: name, pnl: t.pnl_usd!, id: String(t.id) });
    n++;
  }
  await db.from("app_kv").upsert({ key: "bandit", value: st, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return `${n} trade(s) appris, ${st.seen} au total`;
}

// ------------------------------------------------------------------ APPRENTISSAGE DES SORTIES (29/11)
async function readLab(): Promise<LabState> {
  const { data } = await db.from("app_kv").select("value").eq("key", "exit_lab").limit(1);
  return loadLab((data?.[0] as { value?: unknown } | undefined)?.value);
}
/** Orientation du chercheur d'après les vrais trades (avant chaque cycle de recherche). */
async function primeExitBias() { setExitBias(labBias(await readLab())); }
type SortieRec = { sens?: string; entree?: number; risque?: number | null; ouvert?: number | null; pic?: number | null; sortie?: number | null; famille?: string; iv?: string; reglages?: Record<string, unknown> };
const LAB_TRAIL = ["tendance", "squeeze", "volume"];
/** Chaque cycle : 3 trades fermés depuis au moins 12 h, rejoués avec les autres façons de sortir. */
async function runExitLab(): Promise<string> {
  const st0 = await readLab(), now = Date.now();
  const { data } = await db.from("trades").select("id, bot, symbol, asset, pnl_usd, created_at, detail").not("pnl_usd", "is", null)
    .lt("created_at", new Date(now - 12 * 3_600_000).toISOString()).gt("created_at", new Date(now - 30 * 86_400_000).toISOString()).order("created_at", { ascending: false }).limit(200);
  const todo = ((data ?? []) as { id: number | string; bot: string; symbol?: string | null; asset?: string | null; detail?: { sorties?: SortieRec } | null }[])
    .filter((t) => t.detail?.sorties?.entree && !st0.done.includes(String(t.id))).slice(0, 3);
  // 6/12 (accord 9 + P2 étape 1) : fermetures à la main, en lecture seule (comptées et décrites, aucune orientation du chercheur)
  const man = await db.from("trades").select("id, reason, created_at, detail").eq("reason", "fermeture_manuelle").order("created_at", { ascending: false }).limit(200);
  const manuel = man.error ? null : manualView((man.data ?? []) as ManualTrade[]);
  if (!todo.length) {
    if (manuel) await db.from("app_kv").upsert({ key: "exit_lab", value: { ...st0, manuel }, updated_at: new Date(now).toISOString() }, { onConflict: "key" });
    return `rien de nouveau${manuel ? `, ${manuel.n} fermeture(s) à la main` : ""}`;
  }
  let st: LabState & { manuel?: unknown } = st0, replayed = 0;
  for (const t of todo) {
    const r = t.detail!.sorties!, kind = t.bot === "perps" ? "perps" as const : "spot" as const, iv = r.iv === "15m" ? "15m" : "1h";
    const g = r.reglages ?? {}, num = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : undefined);
    const T: ExitTrade = { kind, family: String(r.famille ?? "tendance"), side: r.sens === "short" ? "short" : "long", entry: Number(r.entree), risk: Number(r.risque) || 0, peak: r.pic ?? null, exit: r.sortie ?? null,
      openedAt: Number(r.ouvert) || 0, trailAtr: num(g.trailAtr) ?? 3, half: num(g.half), hr: num(g.hr), hf: num(g.hf), tight: num(g.tight), tr: num(g.tr), tm: num(g.tm) };
    let candles: Candle[] | null = null, start = 0;
    if (LAB_TRAIL.includes(T.family) && T.risk > 0 && T.openedAt > 0) {
      const name = t.asset ?? t.symbol ?? "", product = kind === "perps" ? (perpsMarkets().find((m) => m.asset === name)?.candles ?? `hl:${name}`) : allTokens().find((x) => x.symbol === name)?.candles;
      const bar = iv === "15m" ? 900_000 : 3_600_000, need = Math.min(EXIT_LAB.maxBars[iv]! + 40, Math.ceil((now - T.openedAt) / bar) + 40);
      const c = product ? await getCandles(product, iv, need, now).catch(() => null) : null;
      if (c && c.length > 40) { start = c.findIndex((k) => k.t + bar > T.openedAt); if (start >= 15) { candles = c; replayed++; } }
    }
    st = addToLab(st, String(t.id), T, candles, iv, Math.max(0, start));
  }
  st.at = new Date(now).toISOString();
  if (manuel) st = { ...st, manuel };
  await db.from("app_kv").upsert({ key: "exit_lab", value: st, updated_at: st.at }, { onConflict: "key" });
  return `${todo.length} trade(s) étudié(s), ${replayed} rejoué(s)`;
}

/** 21/12 (D-K, garde-fou du directeur) : écarts appariés echec3 − base des trades ouverts après l'allumage (hors essai), app_kv
 *  « echec_garde ». Dès 20 trades, somme négative → `echec` coupé dans la config perps (une fois) et alerte. Rien si la règle est coupée. */
async function gardeD_K(rows: { id: string; base: number; r: Record<string, number> }[], all: { id: number | string; source?: string | null; detail?: { sorties?: SortieRec } | null }[], now: number, drop: string[] = []) {
  const bots = await readBots(), cfg = loadPerpsConfig(bots.perps.config);
  const { data } = await db.from("app_kv").select("value").eq("key", "echec_garde").limit(1);
  const prev = (data?.[0] as { value?: Partial<GardeEchec> } | undefined)?.value ?? null;
  if (!cfg.echec && !prev?.retireLe) return { etat: "règle coupée", ...(prev ? { n: prev.n, ecart: prev.ecart } : {}) };
  const by = new Map(all.map((t) => [String(t.id), t]));
  const gr = rows.flatMap((x) => { const t = by.get(x.id); const ouvert = Number(t?.detail?.sorties?.ouvert); return t && Number.isFinite(x.r.echec3) ? [{ id: x.id, ouvert, source: t.source, famille: t.detail?.sorties?.famille ?? null /* S21 */, base: x.base, echec3: x.r.echec3 }] : []; });
  const g = gardeEchec(prev, gr, Number(prev?.depuis) > 0 ? Number(prev!.depuis) : now, now, drop); // 22/12 (S22)
  const { retirer, ...keep } = g;
  await db.from("app_kv").upsert({ key: "echec_garde", value: keep, updated_at: new Date(now).toISOString() }, { onConflict: "key" });
  if (retirer && cfg.echec) {
    await setBot("perps", { config: { ...cfg, echec: false } });
    await pushAll(`Bot perps : sortie « échec 3 » (D-K) retirée automatiquement : écart ${g.ecart} R sur ${g.n} trades, rejeu apparié négatif.`).catch(() => 0);
  }
  return { etat: g.retireLe ? `retirée le ${g.retireLe}` : cfg.echec ? "active" : "règle coupée", depuis: new Date(g.depuis).toISOString(), n: g.n, ecart: g.ecart, seuil: GARDE_ECHEC.minTrades };
}

/** 8/12 (accord « rejeu rétroactif ») : chaque trade fermé du bot 2 (30 j) rejoué une fois sur son intervalle (9/12), base contre AB_RULES.
 *  Papier seulement, clé app_kv `exit_retro` (lignes + comparaison en paires par famille). Quelques trades par cycle. */
async function runExitRetro(): Promise<string> {
  const { data: kv } = await db.from("app_kv").select("value").eq("key", "exit_retro").limit(1);
  const st = loadRetro((kv?.[0] as { value?: unknown } | undefined)?.value), now = Date.now();
  const seen = new Set([...st.rows.map((x) => x.id), ...st.skip]);
  const { data, error } = await db.from("trades").select("id, bot, symbol, asset, source, detail").eq("bot", "perps").not("pnl_usd", "is", null)
    .gt("created_at", new Date(now - 30 * 86_400_000).toISOString()).order("created_at", { ascending: false }).limit(400);
  if (error) throw new Error(error.message);
  const all = ((data ?? []) as { id: number | string; symbol?: string | null; asset?: string | null; source?: string | null; detail?: { sorties?: SortieRec } | null }[]).filter((t) => t.detail?.sorties?.entree);
  // 22/12 (S22) : trades pas encore mûrs (horizon du rejeu non écoulé) jamais rejoués ; ceux rejoués trop tôt sont retirés et rejoués plus tard
  const immature = new Set(all.filter((t) => !retroMature(t.detail!.sorties!, now)).map((t) => String(t.id)));
  const purged = retroPurge(st, immature);
  for (const id of purged) seen.delete(id);
  const todo = retroTodo(all.filter((t) => !immature.has(String(t.id))), seen, now);
  // 10/12 (T2 « alléger ») : E1 retiré, BTC n'est plus lu ici
  let added = 0;
  for (const t of todo) {
    const r = t.detail!.sorties!, g = r.reglages ?? {}, num = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : undefined);
    const T: ExitTrade = { kind: "perps", family: String(r.famille ?? "tendance"), side: r.sens === "short" ? "short" : "long", entry: Number(r.entree), risk: Number(r.risque) || 0, peak: r.pic ?? null, exit: r.sortie ?? null,
      openedAt: Number(r.ouvert) || 0, trailAtr: num(g.trailAtr) ?? 3, half: num(g.half), hr: num(g.hr), hf: num(g.hf), tight: num(g.tight), tr: num(g.tr), tm: num(g.tm) };
    // 9/12 (T1) : intervalle du trade, comme le labo (runExitLab)
    const iv = r.iv === "15m" ? "15m" : "1h", bar = iv === "15m" ? 900_000 : 3_600_000, maxBars = EXIT_LAB.maxBars[iv]!;
    let row = null, readFailed = false;
    if (T.risk > 0 && T.openedAt > 0) {
      const name = t.asset ?? t.symbol ?? "", product = perpsMarkets().find((m) => m.asset === name)?.candles ?? `hl:${name}`;
      const end = Math.min(now, T.openedAt + (maxBars + 2) * bar), need = Math.ceil((end - T.openedAt) / bar) + 40;
      const c = await getCandles(product, iv, need, end).catch(() => { readFailed = true; return null; }); // 10/12 tour 2 (T2) : panne ≠ bougies absentes
      const start = c ? c.findIndex((k) => k.t + bar > T.openedAt) : -1;
      if (c && start >= 15) row = retroRow(String(t.id), T, c, start, iv);
    }
    retroRecord(st, String(t.id), row, readFailed); // 10/12 tour 2 (T2) : panne de lecture → retenté (3 essais), sinon écarté
    if (row) added++;
  }
  const at = new Date(now).toISOString();
  const garde = await gardeD_K(st.rows, all, now, purged).catch((e) => ({ erreur: String((e as Error).message ?? e).slice(0, 120) })); // 21/12 (D-K) : garde-fou des 20 trades
  const value = { ...loadRetro({ ...st, at }), vue: retroView(st.rows), total: all.length, garde_echec: garde };
  await db.from("app_kv").upsert({ key: "exit_retro", value, updated_at: at }, { onConflict: "key" });
  return `${added} trade(s) rejoué(s), ${value.rows.length}/${all.length}`;
}

// ------------------------------------------------------------------ CARROUSELS (29/11)
async function readCarousel(): Promise<CarouselState> {
  const { data } = await db.from("app_kv").select("value").eq("key", "carousel").limit(1);
  return loadCarouselState((data?.[0] as { value?: unknown } | undefined)?.value);
}
/** Paniers du carrousel de jetons : les jetons de base bon marché à trader, plus ceux mesurés à moins de 0,2 % l’aller-retour (hors GeckoTerminal, trop limité en requêtes). */
const CAROUSEL_CORE = ["SOL", "WBTC", "WETH", "JUP"];
const carouselBasket = () => allTokens().filter((t) => t.active !== false && !t.candles.startsWith("gt:") && !tooExpensive(t.symbol) && (CAROUSEL_CORE.includes(t.symbol) || isCheap(t.symbol))).slice(0, 10);

/**
 * Carrousel du funding (bot 2) : à chaque passage du bot perps, les marchés au funding le plus extrême du moment (parmi les 20
 * suivis) reçoivent la stratégie « funding extrême » validée par le carrousel — seulement si elle est ACTIVE (essai de 3 jours
 * passé), si le pilote automatique est allumé et si le réglage « Carrousel du funding » n'est pas coupé. Ces stratégies passent
 * par le même chemin d'entrée que les autres (frais, banc, risque total, barre longs/shorts) avec 75 % du risque normal.
 */
async function carouselPlans(store: DbStore): Promise<PerpsPlan[]> {
  const cfg = loadPerpsConfig(store.bot("perps").config);
  if (!cfg.autopilot || !cfg.carousel) return [];
  // 23/12 : examen sur 11 mois allumé → le carrousel (plans sans ligne du chercheur, donc sans examen) n'ouvre plus rien
  if (examenModeOf(await db.from("app_kv").select("value").eq("key", "examen_mode").limit(1).then((x) => (x.error ? null : x.data?.[0]?.value ?? null), () => null))) return [];
  const st = await readCarousel();
  const P = st.funding.status === "actif" ? st.funding.params : null;
  if (!P) return [];
  const held = new Set(cfg.plans.map((x) => x.asset)), names = new Set(perpsMarkets().map((m) => m.asset));
  const live = (await hlMarkets()).filter((m) => names.has(m.name) && Math.abs(m.funding) >= P.level).sort((a, b) => Math.abs(b.funding) - Math.abs(a.funding)).slice(0, P.top);
  return live.filter((m) => !held.has(m.name)).map((m): PerpsPlan => ({ asset: m.name, family: "funding", params: { level: P.level, stopAtr: P.stopAtr, hold: P.hold, ...(P.run ? { run: 1 as const } : {}) }, interval: "1h", source: "carrousel du funding", score: 1, confidence: "nouvelle" }));
}

type FundingCache = Record<string, { t: number; r: number }[]>;
const FUND_KEEP_MS = 46 * 86_400_000;
/** Cache du funding horaire des marchés suivis (app_kv « carousel_funding ») : seulement les nouveaux points à chaque passage. */
async function updateFundingCache(now: number): Promise<FundingCache> {
  const { data } = await db.from("app_kv").select("value").eq("key", "carousel_funding").limit(1);
  const old = ((data?.[0] as { value?: FundingCache } | undefined)?.value) ?? {};
  const names = perpsMarkets().map((m) => m.asset), out: FundingCache = {};
  let fresh = 0;
  const todo = names.filter((n) => old[n]?.length || fresh++ < 4); // marchés déjà en cache + 4 nouveaux au plus
  for (let i = 0; i < todo.length; i += 5) {
    if (i) await sleep(3_000);
    await Promise.all(todo.slice(i, i + 5).map(async (n) => {
      const prev = (old[n] ?? []).filter((x) => x.t > now - FUND_KEEP_MS);
      const from = prev.length ? prev.at(-1)!.t + 1 : now - FUND_KEEP_MS;
      const add = await fundingHistory(n, from, now).catch(() => null);
      const merged = add ? [...prev, ...add.filter((x) => x.t > (prev.at(-1)?.t ?? 0))] : prev;
      if (merged.length) out[n] = merged.map((x) => ({ t: x.t, r: Math.round(x.r * 1e9) / 1e9 }));
    }));
  }
  await db.from("app_kv").upsert({ key: "carousel_funding", value: out, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return out;
}
/**
 * 29/11 GRILLE À BLANC : la meilleure grille validée par le chercheur est rejouée chaque heure sur les VRAIS prix depuis
 * qu'elle a été choisie (aucun ordre réel). Si elle change, l'essai repart de zéro.
 */
/** 14/12 (grille en réel v2) : grilles du chercheur qui peuvent trader (porte v2, papier, rejeu corrigé), meilleures d'abord. */
/**
 * 20/12 (décision A) : essai réel. Réglage app_kv « essai_reel » = { on, plans: [ids], plafondUsd, debut }. Plans lus par leur id,
 * QUEL QUE SOIT leur verdict (c'est l'exception voulue), avec la source « essai #id » : jamais comptés dans les stats de la porte.
 * Couper l'essai : on = false (ou supprimer la clé). Aucun autre plan n'est touché : le pilote garde la porte telle quelle.
 */
async function essaiLive(): Promise<{ cfg: EssaiCfg | null; plans: PerpsPlan[] } | null> {
  const { data: kv } = await db.from("app_kv").select("value").eq("key", "essai_reel").limit(1);
  const cfg = essaiOf((kv?.[0] as { value?: unknown } | undefined)?.value);
  if (!cfg) return null;
  if (!cfg.on) return { cfg, plans: [] };
  const { data } = await db.from("research").select("*").in("id", cfg.plans).eq("kind", "perps");
  const plans = ((data ?? []) as ResearchRow[]).filter((r) => /^hl:/.test(r.product)).map((r) => ({ ...toPerpsPlan(r), source: essaiSource(r.id, r.market) }));
  return { cfg, plans };
}
async function gridPlansLive(): Promise<GridPlanIn[]> {
  const { data } = await db.from("research").select("*").eq("family", "grille").eq("kind", "perps").eq("verdict", "prometteuse").order("score", { ascending: false }).limit(10);
  const now = Date.now();
  return ((data ?? []) as ResearchRow[]).map((r) => gridPlanOf(r as never, now)).filter((x): x is GridPlanIn => !!x);
}
type GridPaper = { id: number; market: string; since: string; trades: number; pnlPct: number; wins: number; last: { t: number; pnlPct: number; reason: string }[] };
async function runGridPaper(now: number): Promise<string> {
  const { data: rows } = await db.from("research").select("id, market, product, interval, params, score, verdict").eq("family", "grille").in("verdict", ["prometteuse", "à surveiller"]).order("score", { ascending: false }).limit(1);
  const r = (rows ?? [])[0] as { id: number; market: string; product: string; interval?: string | null; params: GridParams } | undefined;
  const { data: kv } = await db.from("app_kv").select("value").eq("key", "grid_paper").limit(1);
  let gp = ((kv?.[0] as { value?: GridPaper } | undefined)?.value ?? null);
  if (!r) return "aucune grille validée pour l'instant";
  if (!gp || gp.id !== r.id) gp = { id: r.id, market: r.market, since: new Date(now).toISOString(), trades: 0, pnlPct: 0, wins: 0, last: [] };
  const iv = r.interval === "15m" ? "15m" : "1h", bar = iv === "15m" ? 900_000 : 3_600_000, since = Date.parse(gp.since);
  const c = await getCandles(r.product, iv, Math.min(1500, Math.ceil((now - since) / bar) + r.params.look + 40), now);
  const res = backtestGrid(c, r.params, { feePct: HL_RESEARCH_FEE, hourlyCost: 0.00002, barHours: iv === "15m" ? 0.25 : 1 });
  const mine = res.log.filter((x) => (x.t0 ?? x.t) >= since);
  let eq = 1; for (const x of mine) eq *= 1 + x.pnlPct / 100;
  gp = { ...gp, trades: mine.length, wins: mine.filter((x) => x.pnlPct > 0).length, pnlPct: (eq - 1) * 100, last: mine.slice(-8).reverse().map((x) => ({ t: x.t, pnlPct: x.pnlPct, reason: x.reason })) };
  await db.from("app_kv").upsert({ key: "grid_paper", value: gp, updated_at: new Date(now).toISOString() }, { onConflict: "key" });
  return `${r.market} : ${gp.trades} aller-retour(s) à blanc, ${gp.pnlPct >= 0 ? "+" : ""}${gp.pnlPct.toFixed(2)} %`;
}
const CAROUSEL_BUDGET_MS = 1300;
async function inBatches<T, R>(xs: T[], size: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < xs.length; i += size) out.push(...await Promise.all(xs.slice(i, i + size).map(f)));
  return out;
}
/** Passage horaire : essai à blanc du carrousel de jetons ; toutes les 6 h, nouveaux réglages testés sur 45 jours de prix frais. */
async function runCarousel(force = false): Promise<Record<string, string>> {
  const st = await readCarousel(), now = Date.now(), out: Record<string, string> = {};
  const isDue = (at?: string) => force || !at || now - Date.parse(at) >= CAROUSEL_RUN_MS - 120_000;
  // temps de CALCUL seulement (compté après le chargement des prix) : jetons 0,5 s, funding 0,8 s, sous la limite de 2 s de Supabase
  const timer = (ms: number) => { const t0 = performance.now(); return () => ms - (performance.now() - t0); };
  const rnd = Math.random;
  // --- jetons (bot 1) : prix horaires du panier
  const basket = carouselBasket();
  const tokens = (await inBatches(basket, 4, async (t): Promise<TokenSeries | null> => {
    const c = await getCandles(t.candles, "1h", 1080, now).catch(() => [] as Candle[]);
    return c.length >= 400 ? { symbol: t.symbol, candles: c, feePct: spotFee(t.symbol, COSTS.defaultSelected) } : null;
  })).filter((x): x is TokenSeries => !!x);
  if (tokens.length >= 3) {
    if (isDue(st.tokens.testedAt)) {
      const left = timer(CAROUSEL_BUDGET_MS * 0.4);
      const cur = st.tokens.params ? backtestTokenCarousel(tokens, st.tokens.params) : null;
      let best: { params: TokenCarousel; result: CarouselResult } | null = null, tried = 0;
      for (const P of shuffledGrid<TokenCarousel>(TOKEN_CAROUSEL.grid, rnd)) {
        if (left() < 0) break;
        const r = backtestTokenCarousel(tokens, P); tried++;
        if (carouselValid(r).ok && (!best || r.returnPct > best.result.returnPct)) best = { params: P, result: r };
      }
      const before = st.tokens.params;
      st.tokens = stepTrack(st.tokens, cur, best, tried, now);
      if (JSON.stringify(before) !== JSON.stringify(st.tokens.params)) st.paper = { pos: null, trades: [], equity: 1 }; // nouveau réglage : l'essai repart de zéro
      out.jetons = `${st.tokens.status} — ${st.tokens.why}`;
    }
    if (st.tokens.params) { st.paper = stepPaper(st.paper, st.tokens.params, tokens, now); out.essai = st.paper.pos ? `tient ${st.paper.pos.symbol} (à blanc)` : "USDC (à blanc)"; }
  } else out.jetons = `prix indisponibles (${tokens.length} jeton(s))`;
  // --- funding (bot 2) : historique de funding gardé en cache et complété chaque heure (peu de requêtes Hyperliquid :
  // 4 marchés nouveaux au plus par passage), puis toutes les 6 h : 45 jours de bougies 1 h des 20 marchés suivis, par paquets espacés
  const fcache = onHl() ? await updateFundingCache(now).catch(() => null) : null;
  if (fcache) out.cache = `${Object.keys(fcache).length} marché(s) en cache`;
  if (onHl() && fcache && isDue(st.funding.testedAt)) {
    const pool = [...perpsMarkets()].filter((m) => (fcache[m.asset]?.length ?? 0) >= 900);
    const markets: CarouselMarket[] = [];
    for (let i = 0; i < pool.length; i += 5) {
      if (i) await sleep(12_000); // poids des requêtes Hyperliquid étalé sur la minute
      const got = await Promise.all(pool.slice(i, i + 5).map(async (m) => { const c = await getCandles(m.candles, "1h", 1080, now).catch(() => [] as Candle[]); return c.length >= 400 ? { name: m.asset, candles: c, funding: fcache[m.asset]!, ...(m.feePct ? { feePct: m.feePct } : {}) } : null; }));
      markets.push(...got.filter((x): x is CarouselMarket => !!x));
    }
    if (markets.length >= 8) {
      const o = { feePct: HL_RESEARCH_FEE, hourlyCost: 0.00002, leverageCap: PERPS_RULES.maxLeverage };
      const left = timer(CAROUSEL_BUDGET_MS * 0.6);
      const cur = st.funding.params ? backtestFundingCarousel(markets, st.funding.params, o) : null;
      let best: { params: FundingCarousel; result: CarouselResult } | null = null, tried = 0;
      for (const P of shuffledGrid<FundingCarousel>(CAROUSEL.grid, rnd)) {
        if (left() < 0) break;
        const r = backtestFundingCarousel(markets, P, o); tried++;
        if (carouselValid(r).ok && (!best || r.returnPct > best.result.returnPct)) best = { params: P, result: r };
      }
      st.funding = stepTrack(st.funding, cur, best, tried, now);
      out.funding = `${st.funding.status} — ${st.funding.why}`;
    } else out.funding = `données insuffisantes (${markets.length} marché(s))`;
  }
  out.grille = await runGridPaper(now).catch((e) => `erreur : ${(e as Error).message}`);
  await db.from("app_kv").upsert({ key: "carousel", value: st, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return out;
}

/** Tableau des nouveaux agents (onglet Agents). */
async function lot2Board() {
  const [{ data: uni }, { data: logs }, { data: arb }, { count: subs }, bots, { data: bkv }] = await Promise.all([
    db.from("token_universe").select("*").order("score", { ascending: false }).limit(200),
    db.from("agent_log").select("*").in("agent", ["selecteur", "nouveaux", "garde"]).order("created_at", { ascending: false }).limit(40),
    db.from("arb_log").select("*").order("created_at", { ascending: false }).limit(300),
    db.from("push_subs").select("endpoint", { count: "exact", head: true }),
    readBots(),
    db.from("app_kv").select("value").eq("key", "bandit").limit(1),
  ]);
  const car = await readCarousel().catch(() => null), pcfg = loadPerpsConfig(bots.perps.config);
  // 29/11 : « réel contre test » — stratégies qui ont de vrais trades : ce qu'elles font en réel face à ce que le chercheur avait mesuré
  const { data: rvt } = await db.from("research").select("id, market, family, kind, verdict, test, live").not("live", "is", null).order("id", { ascending: false }).limit(60);
  const realVsTest = ((rvt ?? []) as ResearchRow[]).filter((r) => (r.live?.trades ?? 0) >= 1).map((r) => ({ id: r.id, market: r.market, family: r.family, verdict: r.verdict,
    testPF: Number(r.test.profitFactor ?? 0), testRet: Number(r.test.returnPct ?? 0), live: r.live })).sort((a, b) => (b.live!.trades - a.live!.trades) || (a.live!.pnlUsd - b.live!.pnlUsd)).slice(0, 20);
  const B = ((bkv?.[0] as { value?: BanditState } | undefined)?.value) ?? null;
  const U = (uni ?? []) as UniverseRow[], L = (logs ?? []) as { agent: string; created_at: string; detail: string }[], A = (arb ?? []) as { created_at: string; kind: string; token: string; detail: string; net_pct: number; gross_pct: number }[];
  const pos = A.filter((x) => x.net_pct > 0);
  return {
    selector: { tokens: U.filter((r) => r.kind === "selection" && r.active), removed: U.filter((r) => r.kind === "selection" && !r.active).slice(0, 10), last: L.find((x) => x.agent === "selecteur") ?? null, rules: SELECT },
    fresh: { on: loadConfig(bots.spot.config).newTokens, tokens: U.filter((r) => r.kind === "nouveau" && r.active), last: L.filter((x) => x.agent === "nouveaux").slice(0, 5), rules: FRESH,
      paper: freshPaperStats(U as { kind: string; data?: Record<string, unknown> | null }[]), record: await readFreshRecord().catch(() => null) },
    arb: { measures: A.length, positives: pos.length, best: [...A].sort((a, b) => b.net_pct - a.net_pct).slice(0, 5), since: A.at(-1)?.created_at ?? null },
    watchdog: { last: L.filter((x) => x.agent === "garde").slice(0, 5) },
    push: { subscribers: subs ?? 0 },
    gridLive: gridLiveView(pcfg.gridLive, bots.perps.price_history as never), // 14/12 : carte « Grille en réel »
    gridPaper: await db.from("app_kv").select("value").eq("key", "grid_paper").limit(1).then((q: { data: unknown[] | null }) => (q.data?.[0] as { value?: unknown } | undefined)?.value ?? null),
    realVsTest, live: LIVE, exitLab: await readLab().then((L) => ({ view: labView(L), bias: labBias(L), rules: EXIT_RULES.map((r) => ({ id: r.id, label: r.label })), min: EXIT_LAB.minTrades, at: L.at ?? null })).catch(() => null),
    carousel: car ? { funding: car.funding, tokens: car.tokens, paper: { ...car.paper, trades: car.paper.trades.slice(-10).reverse() }, on: pcfg.carousel, autopilot: pcfg.autopilot } : null,
    bandit: B ? { seen: B.seen, skipped: B.skipped, taken: B.taken, recent: B.recent.slice(0, 8), avoid: toAvoid(B) } : null,
  };
}

/** BILAN PAR STRATÉGIE : résultats réels de chaque stratégie (60 derniers jours). */
/** 23/12 (technicien) : objectif de Ramos — trades réels du bot 2 depuis le 22/12 23:15, PF frais compris, baisse, pannes (lecture seule). */
async function objectifBoard() {
  const since = new Date(OBJECTIF.depuis).toISOString();
  const [{ data }, { count }, bots] = await Promise.all([
    db.from("trades").select("bot, action, source, symbol, asset, reason, pnl_usd, created_at").eq("bot", "perps").gte("created_at", since).order("created_at").limit(5000),
    db.from("agent_log").select("id", { count: "exact", head: true }).eq("agent", "erreur").eq("wallet", "perps").gte("created_at", since),
    readBots(),
  ]);
  // capital de départ : premier point de la courbe du bot 2 à partir du départ (courbe horaire gardée 30 jours)
  const curve = loadMemory(bots.perps.price_history).curve ?? [];
  const c0 = curve.find((x) => x.t >= OBJECTIF.depuis)?.v ?? null;
  return objectifDefi((data ?? []) as ObjRow[], c0, { pannes: typeof count === "number" ? count : null });
}
async function strategyReport() {
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const { data } = await db.from("trades").select("*").gt("created_at", since).limit(5000);
  const by = new Map<string, { source: string; bot: string; trades: number; wins: number; gain: number; loss: number; last: string }>();
  for (const t of mergePartials((data ?? []) as (TradeRow & { bot: string })[])) {
    if (typeof t.pnl_usd !== "number") continue;
    const key = `${t.bot}|${t.source ?? "réglages de l'app"}`;
    const e = by.get(key) ?? { source: t.source ?? "réglages de l'app", bot: t.bot, trades: 0, wins: 0, gain: 0, loss: 0, last: t.created_at };
    e.trades++; if (t.pnl_usd > 0) { e.wins++; e.gain += t.pnl_usd; } else e.loss -= t.pnl_usd;
    if (t.created_at > e.last) e.last = t.created_at;
    by.set(key, e);
  }
  const ids = [...by.values()].map((e) => planRefOf(e.source)).filter((x): x is number => x != null); // 21/12 : v1 #id aussi
  const { data: rs } = ids.length ? await db.from("research").select("id, family, interval, market").in("id", ids) : { data: [] };
  const fam = new Map(((rs ?? []) as { id: number; family: string; interval: string }[]).map((r) => [r.id, r]));
  return { since, rows: [...by.values()].map((e) => { const id = planRefOf(e.source) ?? NaN; const r = fam.get(id);
    return { ...e, pnl: Math.round((e.gain - e.loss) * 100) / 100, winRate: Math.round((e.wins / e.trades) * 100), profitFactor: e.loss > 0 ? Math.round((e.gain / e.loss) * 100) / 100 : e.gain > 0 ? 99 : 0,
      family: r?.family ?? null, interval: r?.interval ?? null }; }).sort((a, b) => b.pnl - a.pnl), journal: await settingsJournal() };
}
/** 29/11 : les 40 derniers changements de réglages faits depuis l'appli (onglet Historique). */
async function settingsJournal() {
  const { data } = await db.from("agent_log").select("created_at, wallet, detail").eq("agent", "réglages").order("created_at", { ascending: false }).limit(40);
  return ((data ?? []) as { created_at: string; wallet: string; detail: string }[]).map((x) => ({ at: x.created_at, bot: x.wallet, text: x.detail }));
}

// ------------------------------------------------------------------ graphiques (positions, mini-jeu) et backtest visuel
const productOf = (symbol: string, kind: "spot" | "perps") => kind === "perps" ? perpsMarkets().find((a) => a.asset === symbol)?.candles : allTokens().find((t) => t.symbol === symbol)?.candles;
async function chartData(symbol: string, kind: "spot" | "perps", interval: Interval, count: number) {
  const product = productOf(symbol, kind);
  if (!product) throw new Error("marché inconnu");
  const c = await getCandles(product, interval, Math.min(1000, Math.max(30, count)));
  // 30/11 (relecture) : filtrés par marché DANS la requête (avant : 200 trades tous marchés, puis filtre → repères manquants en 1 jour)
  const q = `"${symbol.replace(/"/g, "")}"`;
  const { data: trades } = await db.from("trades").select("*").eq("bot", kind).or(`symbol.eq.${q},asset.eq.${q}`).gt("created_at", new Date(c[0]?.t ?? Date.now()).toISOString()).order("created_at", { ascending: false }).limit(200);
  const mine = ((trades ?? []) as { symbol?: string; asset?: string; side?: string; action?: string; price?: number; created_at: string; pnl_usd?: number }[])
    .filter((t) => (t.symbol ?? t.asset) === symbol && t.price).map((t) => ({ t: Date.parse(t.created_at), price: t.price, what: t.side ?? t.action, pnl: t.pnl_usd ?? null }));
  return { symbol, kind, interval, candles: c.map((x) => [x.t, x.o, x.h, x.l, x.c]), trades: mine };
}
/** Backtest visuel : rejoue une stratégie du chercheur sur l'historique récent et renvoie les trades et la courbe. */
async function researchSim(id: number) {
  const { data } = await db.from("research").select("*").eq("id", id).limit(1);
  const r = data?.[0] as ResearchRow | undefined;
  if (!r) throw new Error("stratégie introuvable");
  const iv: Interval = r.interval === "15m" ? "15m" : "1h";
  // après un changement de plateforme perps (Jupiter → Hyperliquid), une ancienne stratégie est rejouée sur le même marché
  const m = researchMarkets().find((x) => x.product === r.product && x.kind === r.kind && x.interval === iv)
    ?? researchMarkets().find((x) => x.kind === r.kind && x.interval === iv && x.symbol === (r.symbol ?? r.market.replace(/^(Spot|Perps) /, "").split(" ")[0]));
  if (!m) throw new Error("marché introuvable");
  const candles = await getCandles(m.product, iv, historyOf(m.kind, iv));
  const ctx0: { extra?: Extra } = needsFunding(r.family, r.params) ? { extra: { funding: await fundingHistory(m.symbol, candles[0]!.t - 86_400_000).catch(() => []) } } : {};
  const ctx = needsOi(r.family) ? await withOi(m, candles, ctx0)
    : needsFundBasket(r.family) ? withFundBasket(m, candles, ctx0, await loadFundPanel(fundPanelCoins(m.symbol), candles[0]!.t - 4 * 86_400_000).catch(() => null)) : ctx0; // 15/12 (pivots P1, P2)
  const res = simulate({ market: r.market, product: r.product, symbol: m.symbol, kind: r.kind, interval: iv, family: r.family, params: r.params }, candles, m, ctx);
  let eq = 1; const curve = res.log.map((t) => ({ t: t.t, v: Math.round((eq *= 1 + t.pnlPct / 100) * 10000) / 10000 }));
  const step = Math.max(1, Math.floor(candles.length / 300));
  return { id, market: r.market, family: r.family, interval: iv, description: describe({ ...r, interval: iv }), split: candles[Math.floor(candles.length * 2 / 3)]?.t ?? null,
    candles: candles.filter((_, i) => i % step === 0 || i === candles.length - 1).map((x) => [x.t, x.c]),
    trades: res.log.map((t) => ({ t: t.t, t0: t.t0 ?? null, side: t.side, entry: t.entry, exit: t.exit, pnl: Math.round(t.pnlPct * 100) / 100, reason: t.reason })).slice(-150), curve,
    stats: { trades: res.trades, winRate: Math.round(res.winRate), profitFactor: Number.isFinite(res.profitFactor) ? Math.round(res.profitFactor * 100) / 100 : 99, returnPct: Math.round(res.returnPct * 100) / 100, maxDrawdownPct: Math.round(res.maxDrawdownPct * 100) / 100 } };
}

// ------------------------------------------------------------------ notifications push
let VAPID: Vapid | null = null;
async function vapid(): Promise<Vapid> {
  if (VAPID) return VAPID;
  const { data } = await db.from("app_kv").select("value").eq("key", "vapid").limit(1);
  const v = (data?.[0] as { value?: Vapid } | undefined)?.value;
  if (v?.publicKey && v.privateJwk) return (VAPID = v);
  const fresh = await newVapid("mailto:pulse@ramos-pulse.github.io");
  await db.from("app_kv").upsert({ key: "vapid", value: fresh, updated_at: new Date().toISOString() }, { onConflict: "key" });
  return (VAPID = fresh);
}
async function pushAll(text: string): Promise<number> {
  const { data } = await db.from("push_subs").select("*").limit(20);
  const subs = (data ?? []) as Subscription[];
  if (!subs.length) return 0;
  const v = await vapid();
  let sent = 0;
  for (const sub of subs) {
    const st = await sendPush(sub, v, { title: "Pulse", body: text.slice(0, 300), tag: text.startsWith("Bilan") ? "bilan" : undefined, url: "./" }).catch(() => 0);
    if (st === 404 || st === 410) await db.from("push_subs").delete().eq("endpoint", sub.endpoint);
    else if (st >= 200 && st < 300) sent++;
  }
  return sent;
}
pushHook.send = (text) => pushAll(text).then(() => undefined);

// ------------------------------------------------------------------ discussion avec le chercheur
async function agentChat(messages: { role: string; content: string }[]) {
  const board = await researchBoard();
  const st = await state();
  const bots = st.bots as Record<string, { status: string; last_value_usd: number | null; last_message: string | null; config: unknown; memory: { mindset?: string; signal?: string } }>;
  const context = {
    date: new Date().toISOString(),
    bots: Object.fromEntries(Object.entries(bots).map(([k, b]) => [k, { statut: b.status, valeur_usd: b.last_value_usd, derniere_action: b.last_message, pensee: b.memory?.mindset, analyse: b.memory?.signal, reglages: b.config }])),
    recherche: { strategies_testees: board.tested, meilleures: board.best.slice(0, 8).map((r) => ({ id: r.id, marche: r.market, type: r.family, description: r.description, verdict: r.verdict, entrainement: r.train, validation_jamais_vue: r.test, resultats_reels: r.live ?? "pas encore tradée", score: r.score, origine: r.origin ?? "chercheur", justification_mathematique: r.rationale ?? undefined })) },
    reglages_agents: { ...board.settings, nervosite: NERVE_LEVELS[board.settings.nerve] },
    mathematicien: await mathBoard().then((m) => ({ taux_de_reussite: m.stats, analyses: m.insights.slice(0, 16).map((x: Record<string, unknown>) => ({ marche: x.market, intervalle: x.interval, regime: x.regime, hurst: x.hurst, demi_vie: x.half_life, significatif: x.significant, conclusion: x.note })) })).catch(() => "indisponible"),
  };
  const key = env("ANTHROPIC_API_KEY");
  if (!key) {
    const top = board.best.slice(0, 3);
    return { reply: `Je cherche en continu : ${board.tested} stratégies testées pour l'instant. ` +
      (top.length ? `Mes meilleures pistes : ${top.map((r) => `#${r.id} ${r.market} (${r.description}) : validation ${r.test.returnPct?.toFixed(1)} %, PF ${r.test.profitFactor?.toFixed(2)}, ${r.verdict}`).join(" ; ")}.`
        : "Aucune stratégie n'a encore passé la validation sur une période jamais vue : je continue de chercher.") +
      ` Pour discuter librement avec moi, ajoute le secret ANTHROPIC_API_KEY dans Supabase.`, ai: false };
  }
  const system = `Tu es « le Chercheur », l'agent de recherche de stratégies de l'app Pulse (bots de trading Solana : un bot spot et un bot perps SOL).
Tu parles uniquement en français, de façon directe et concise (moins de 150 mots sauf demande contraire), comme sur un téléphone.
Ton rôle : expliquer ce que tu as trouvé, comparer les stratégies, conseiller laquelle essayer, et rester honnête.
Règles :
- Tu ne promets jamais de gains. Les backtests sont des simulations du passé.
- Une stratégie ne compte que si elle gagne aussi sur la période de validation jamais vue ; méfie-toi des résultats fondés sur peu de trades.
- Quand le pilote automatique est activé, c'est toi qui choisis les tokens et stratégies des bots, mais seulement parmi les stratégies « prometteuses » avec au moins 5 trades, un profit factor ≥ 1,3 et une baisse max ≤ 10 % sur la période jamais vue, et toujours en mode perps normal. Les plans actuels sont dans reglages.plans (spot) et reglages.plan (perps).
- Tu ne modifies rien pendant la discussion : pour appliquer une stratégie à la main, l'utilisateur touche « Appliquer » sur la stratégie #id, ou active le pilote automatique.
- Le scalping est testé en bougies de 15 minutes, frais inclus ; dis-le clairement quand une stratégie 15 min est retenue ou rejetée.
- Tu apprends des vrais trades des bots (resultats_reels) : une stratégie qui perd en réel après 4 trades est déclassée « déçue en réel », une qui gagne est « confirmée » et prioritaire. Une stratégie nouvelle est tradée avec 75 % du risque normal tant qu'elle n'est pas confirmée. Les résultats réels comptent plus que les simulations.
- Tu travailles avec l'agent mathématicien (donnees.mathematicien) : sur la partie entraînement de l'historique seulement, il mesure le ratio de variance de Lo-MacKinlay (test z, significatif si |z| > 1,96), l'exposant de Hurst, l'autocorrélation et la demi-vie du retour à la moyenne, en déduit le régime du marché (tendance, retour à la moyenne, ou hasard) et des réglages, puis te les propose. Tu testes ses propositions comme les tiennes, sur la période jamais vue. Explique ses conclusions simplement quand on te le demande, et sois honnête : un marché « hasard » n'a pas d'avantage exploitable, et son taux de réussite comparé au tien dit si ses maths aident vraiment.
- Réglages des agents (donnees.reglages_agents) : en mode agressif, le pilote accepte aussi les stratégies « à surveiller » (≥ 4 trades, PF ≥ 1,15, baisse ≤ 20 %, entraînement PF ≥ 1) et le bot perps applique son agressivité même en pilote automatique ; sinon il reste plafonné à « Normal ». La nervosité (Calme, Normal, Nerveux, Très nerveux) oriente la recherche vers des stratégies plus rapides (15 min, cassures courtes) et le pilote vers celles qui tradent plus souvent. Rappelle que plus nerveux ou plus agressif = plus de trades et plus de risque, pas forcément plus de gains.
- Familles de stratégies : « tendance » (cassure, ou achat sur repli vers la moyenne 20 si params.entry = "repli"), « rsi » (spot : achat d'excès de baisse), « range » (perps : bandes de Bollinger, long sous la bande basse, short au-dessus de la bande haute, objectif le retour à la moyenne, seulement en marché sans tendance). Le mathématicien mesure aussi le régime EN DIRECT de chaque marché (live_regime) : le pilote favorise la famille qui colle au régime (tendance ⇄ range/RSI).
- Chaque stratégie a une « chance » (test.luck) : probabilité, estimée par le mathématicien, que son résultat sur la période jamais vue soit dû au hasard, compte tenu du nombre de stratégies essayées. Au-dessus de 50 % (50 % aussi en mode agressif depuis le 30/11), le pilote l'écarte. Explique-le simplement si on te le demande.
- Protections des bots : coffre à gains (une part de chaque gain n'est plus retradée), disjoncteur global (tout s'arrête si les deux bots perdent plus de X % ensemble), filtre BTC pour le spot, prise de bénéfices partielle (spot : moitié vendue à +1,5 R ; perps : stop au prix d'entrée à +1,5 R), jusqu'à 3 positions par bot avec un risque total plafonné.
- Tu ne donnes pas de conseil d'investissement personnalisé ; rappelle de ne risquer que ce qu'on accepte de perdre si on te demande combien investir.
- Le mode agressif du bot perps double le risque et monte le levier jusqu'à x5 : signale-le si c'est pertinent.
Données actuelles (JSON) :
${JSON.stringify(context)}`;
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      model: env("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5", max_tokens: 700, system,
      messages: messages.slice(-12).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content).slice(0, 2000) })),
    }),
  });
  const j = (await res.json()) as { content?: { type: string; text?: string }[]; error?: { message?: string } };
  if (!res.ok) throw new Error(`Claude : ${j.error?.message ?? res.status}`);
  return { reply: (j.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim() || "…", ai: true };
}

// ------------------------------------------------------------------ routeur
async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const route = url.pathname.replace(/^.*?\/pulse/, "") || "/";
  if (!db) return json({ error: "Clé service Supabase introuvable : ajoute le secret PULSE_SERVICE_KEY (Project Settings → API Keys → clé secret/service_role)." }, 500);
  try {
    if (route === "/research" && req.method === "POST") {
      if (!TOKEN || !safeEqual(req.headers.get("x-cron-secret") ?? "", await cronSecret())) return json({ error: "interdit" }, 403);
      await loadUniverse().catch(() => null);
      const err = (e: unknown) => `erreur : ${(e as Error).message}`;
      // chaque agent est indépendant : la panne de l'un n'empêche jamais les autres de tourner
      const watchdog = await runWatchdog().catch(err);
      await primeExitBias().catch(() => null); // 29/11 : sorties à tester en priorité, d'après les vrais trades
      const research = await runResearch().catch(err);
      const swap = (await swapAgentDue().catch(() => false)) ? await runSwapAgent("auto").catch(err) : "pas encore l'heure";
      const bilan = await eveningReport().catch(err);
      const semaine = await weeklyReport().catch(err);
      // 10/12 (point 7) : agents du bot 1 débranchés avec lui
      const selector = await bot1Agent("selector", () => runSelector()).catch(err);
      const fresh = await bot1Agent("fresh", () => runFreshScout()).catch(err);
      const arb = await bot1Agent("arb", () => runArbScout()).catch(err);
      const hl = onHl() ? await runHlSelector().catch(err) : undefined;
      const oi = onHl() ? await recordHlOi().catch(err) : undefined;
      const fund = onHl() ? await recordHlFunding().catch(err) : undefined; // 15/12 (pivot P2)
      const costs = await bot1Agent("costs", () => runCostScout()).catch(err);
      const bandit = await runBandit().catch(err);
      const sorties = await runExitLab().catch(err);
      const retro = await runExitRetro().catch(err);
      return json({ watchdog, research, swap, bilan, semaine, selector, fresh, arb, costs, bandit, sorties, retro, ...(hl ? { hl } : {}), ...(oi ? { oi } : {}), ...(fund ? { fund } : {}) });
    }
    if (route === "/carousel" && req.method === "POST") {
      if (!TOKEN || !safeEqual(req.headers.get("x-cron-secret") ?? "", await cronSecret())) return json({ error: "interdit" }, 403);
      await loadUniverse().catch(() => null);
      return json(await runCarousel().catch((e: unknown) => ({ erreur: (e as Error).message })));
    }
    if (route === "/tick" && req.method === "POST") {
      if (!TOKEN || !safeEqual(req.headers.get("x-cron-secret") ?? "", await cronSecret())) return json({ error: "interdit" }, 403);
      // les deux bots tournent en parallèle et indépendamment : la panne de l'un ne bloque jamais l'autre
      await loadUniverse().catch(() => null); // tokens des agents : le bot spot doit pouvoir les évaluer et les revendre
      const breaker = await checkBreaker().catch((e) => `disjoncteur : ${(e as Error).message}`);
      if (breaker && breaker.startsWith("DÉCLENCHÉ")) return json({ breaker });
      // 10/12 (point 7) : bot 1 débranché, seul le bot 2 fait un passage
      const kinds = tickKinds(KINDS), results = await Promise.all(kinds.map((k) => tickBot(k).catch((e: unknown) => `erreur : ${String(e)}`)));
      const res = Object.fromEntries(kinds.map((k, i) => [k, results[i]]));
      return json({ spot: res.spot ?? "bot 1 débranché", perps: res.perps, ...(breaker ? { breaker } : {}) });
    }
    if (!route.startsWith("/api/")) return json({ ok: true, app: "pulse" });
    if (!TOKEN) return json({ error: "Secret DASHBOARD_TOKEN manquant dans Supabase" }, 401);
    if (!safeEqual((req.headers.get("x-token") ?? "").trim(), TOKEN)) return json({ error: "token invalide" }, 401);
    await ensureCron();
    await loadUniverse().catch(() => null);

    if (req.method === "GET" && route === "/api/state") return json(await state());
    if (req.method === "GET" && route === "/api/research") return json(await researchBoard());
    if (req.method === "POST" && route === "/api/research/apply") {
      const body = (await req.json().catch(() => ({}))) as { id?: number };
      return json(await applyResearch(Number(body.id)));
    }
    if (req.method === "POST" && route === "/api/research/run") return json(await runResearch()); // lancer une recherche tout de suite
    if (req.method === "GET" && route === "/api/agents") return json(await agentsBoard());
    if (req.method === "GET" && route === "/api/wallets") return json(await walletsBoard()); // contenu exact des wallets (lecture seule)
    if (req.method === "GET" && route === "/api/report") return json(await strategyReport());
    if (req.method === "GET" && route === "/api/curve") { // courbes complètes du capital (un point par heure, 30 jours) pour le grand graphique
      const bots = await readBots();
      return json(Object.fromEntries(KINDS.map((k) => [k, loadMemory(bots[k].price_history).curve ?? []])));
    }
    if (req.method === "GET" && route === "/api/objectif") return json(await objectifBoard()); // 23/12 : compteur de l'objectif de Ramos (lecture seule)
    if (req.method === "GET" && route === "/api/chart") return json(await chartData(url.searchParams.get("symbol") ?? "SOL", url.searchParams.get("kind") === "perps" ? "perps" : "spot", url.searchParams.get("interval") === "15m" ? "15m" : "1h", Number(url.searchParams.get("count") ?? 120)));
    if (req.method === "GET" && route === "/api/research/sim") return json(await researchSim(Number(url.searchParams.get("id"))));
    if (req.method === "GET" && route === "/api/push/key") return json({ key: (await vapid()).publicKey });
    if (req.method === "POST" && route === "/api/push/subscribe") {
      const b = (await req.json().catch(() => ({}))) as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
      if (!b.endpoint?.startsWith("https://") || !b.keys?.p256dh || !b.keys?.auth) return json({ error: "abonnement invalide" }, 400);
      await db.from("push_subs").upsert({ endpoint: b.endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth }, { onConflict: "endpoint" });
      return json({ ok: true });
    }
    if (req.method === "POST" && route === "/api/push/unsubscribe") {
      const b = (await req.json().catch(() => ({}))) as { endpoint?: string };
      if (b.endpoint) await db.from("push_subs").delete().eq("endpoint", b.endpoint);
      return json({ ok: true });
    }
    if (req.method === "POST" && route === "/api/push/test") return json({ sent: await pushAll("Test : les notifications de Pulse fonctionnent ✅") });
    if (req.method === "POST" && route === "/api/agents/selector/run") return json({ result: await bot1Agent("selector", () => runSelector(true)) }); // 10/12 (point 7)
    if (req.method === "POST" && route === "/api/extra-soft") {
      const b = (await req.json().catch(() => ({}))) as { on?: boolean; kind?: string };
      const bots = await readBots(), on = b.on === true, kinds = b.kind === "spot" || b.kind === "perps" ? [b.kind] : ["spot", "perps"];
      if (kinds.includes("spot")) await setBot("spot", { config: { ...loadConfig(bots.spot.config), extraSoft: on } });
      if (kinds.includes("perps")) await setBot("perps", { config: { ...loadPerpsConfig(bots.perps.config), extraSoft: on } });
      const who = kinds.length === 2 ? "les deux bots" : kinds[0] === "spot" ? "le bot spot" : "le bot perps";
      await notify(on ? `Mode EXTRA SOUPLE activé pour ${who} : critères très assouplis, risque divisé par 2 sur chaque trade` : `Mode extra souple coupé pour ${who} : retour aux critères normaux`);
      return json({ ok: true, on, pilot: await autopilot(true).catch((e) => `pilote : ${(e as Error).message}`) });
    }
    if (req.method === "POST" && route === "/api/close-position") { // 29/11 : bouton « Fermer ce trade »
      const b = (await req.json().catch(() => ({}))) as { kind?: string; key?: string };
      const kind = b.kind === "spot" ? "spot" : b.kind === "perps" ? "perps" : null, key = String(b.key ?? "").slice(0, 80);
      if (!kind || !key) return json({ error: "trade inconnu" }, 400);
      const bots = await readBots();
      // 1/12 : les positions sont dans la mémoire du bot (price_history), pas dans une colonne « positions » : avant, chaque demande était refusée
      const pos = Object.values(migratePositions(loadMemory(bots[kind].price_history), bots[kind])).find((p) => p.key === key);
      if (!pos) return json({ error: "cette position n'est plus ouverte" }, 400);
      await updateCloseRequests(kind, (r) => { r[key] = new Date().toISOString(); });
      await notify(`Fermeture demandée : ${pos.symbol ?? key} (${kind === "spot" ? "bot 1" : "bot 2"}), au prochain passage du bot`);
      return json({ ok: true });
    }
    if (req.method === "POST" && route === "/api/watch") { // 10/12 (P4 b) : journal « regardé sans fermer », sans effet sur le bot
      const b = (await req.json().catch(() => ({}))) as { kind?: string; keys?: unknown };
      const kind = b.kind === "spot" ? "spot" : b.kind === "perps" ? "perps" : null;
      const keys = (Array.isArray(b.keys) ? b.keys : []).slice(0, 20).map((k) => String(k).slice(0, 80));
      if (!kind || !keys.length) return json({ error: "position inconnue" }, 400);
      const bots = await readBots(), pos = Object.values(migratePositions(loadMemory(bots[kind].price_history), bots[kind]));
      const { data } = await db.from("app_kv").select("value").eq("key", "watch_log").limit(1);
      const w = watchLog((data?.[0] as { value?: unknown } | undefined)?.value, kind, pos, keys, Date.now());
      if (w.added) await db.from("app_kv").upsert({ key: "watch_log", value: w.log, updated_at: new Date().toISOString() }, { onConflict: "key" });
      return json({ ok: true, added: w.added });
    }
    if (req.method === "POST" && route === "/api/perps/half") {
      const b = (await req.json().catch(() => ({}))) as { on?: boolean };
      const bots = await readBots(), on = b.on === true;
      await setBot("perps", { config: { ...loadPerpsConfig(bots.perps.config), half: on } });
      await notify(on ? "Bot 2 : vente partielle activée" : "Bot 2 : vente partielle coupée (positions ouvertes : plus de vente partielle ; stratégies réglées avec : plus choisies)");
      return json({ ok: true, on });
    }
    if (req.method === "POST" && route === "/api/carousel") {
      const b = (await req.json().catch(() => ({}))) as { on?: boolean };
      const bots = await readBots(), on = b.on === true;
      await setBot("perps", { config: { ...loadPerpsConfig(bots.perps.config), carousel: on } });
      await notify(on ? "Carrousel du funding allumé : le bot 2 l'utilisera dès qu'il aura passé ses 3 jours d'essai" : "Carrousel du funding coupé (les positions déjà ouvertes sont gérées normalement)");
      return json({ ok: true, on });
    }
    if (req.method === "POST" && route === "/api/loss-pause") {
      const b = (await req.json().catch(() => ({}))) as { on?: boolean };
      const bots = await readBots(), on = b.on === true;
      await setBot("spot", { config: { ...loadConfig(bots.spot.config), lossPause: on } });
      await setBot("perps", { config: { ...loadPerpsConfig(bots.perps.config), lossPause: on } });
      await notify(on ? "Pause après une perte activée : les bots attendent un peu avant de reprendre une position" : "Pause après une perte coupée : les bots peuvent reprendre une position aussitôt après une perte");
      return json({ ok: true, on });
    }
    if (req.method === "POST" && route === "/api/daily-stop") {
      const b = (await req.json().catch(() => ({}))) as { on?: boolean };
      const bots = await readBots(), on = b.on === true;
      await setBot("spot", { config: { ...loadConfig(bots.spot.config), dailyStop: on } });
      await setBot("perps", { config: { ...loadPerpsConfig(bots.perps.config), dailyStop: on } });
      await notify(on ? "Stop du jour activé : plus d'entrée après une perte du jour trop forte" : "Stop du jour coupé : les bots continuent de trader même après une mauvaise journée (le plancher à 30 % reste)");
      return json({ ok: true, on });
    }
    if (req.method === "POST" && route === "/api/agents/fresh") {
      if (!BOT1.on) return json({ error: "Agent nouveaux tokens retiré avec le bot 1 (10/12)" }, 410);
      const b = (await req.json().catch(() => ({}))) as { on?: boolean };
      const sc = loadConfig((await readBots()).spot.config);
      await setBot("spot", { config: { ...sc, newTokens: b.on === true } });
      if (b.on === true && !sc.newTokens) await rearmFresh(); // 29/11 : réactivé → nouveau compteur pour l'auto-évaluation
      await notify(`Agent nouveaux tokens : ${b.on === true ? "ACTIVÉ (toute petite mise, garde-fous stricts)" : "désactivé"}`);
      return json({ ok: true, on: b.on === true });
    }
    if (req.method === "POST" && route === "/api/bilan") return json({ result: await eveningReport(true) });
    if (req.method === "POST" && route === "/api/agents/swap/run") return json(await runSwapAgent("manuel"));
    if (req.method === "POST" && route === "/api/agents/swap/auto") {
      const body = (await req.json().catch(() => ({}))) as { on?: boolean };
      const sc = loadConfig((await readBots()).spot.config);
      await setBot("spot", { config: { ...sc, swapAuto: body.on !== false } });
      return json({ ok: true, auto: body.on !== false });
    }
    if (req.method === "POST" && route === "/api/research/settings") {
      const body = (await req.json().catch(() => ({}))) as { aggressive?: boolean; nerve?: number; perps?: number };
      const bots = await readBots();
      const sc = loadConfig(bots.spot.config), pc = loadPerpsConfig(bots.perps.config);
      const spot = loadConfig({ ...sc, researchAggressive: body.aggressive ?? sc.researchAggressive, nerve: body.nerve ?? sc.nerve, researchPerps: body.perps ?? sc.researchPerps });
      await setBot("spot", { config: spot });
      await setBot("perps", { config: { ...pc, pilotAggressive: spot.researchAggressive } }); // le pilote perps suit le mode agressif des agents
      await notify(`Agents : mode ${spot.researchAggressive ? "AGRESSIF" : "normal"}, nervosité ${NERVE_LEVELS[spot.nerve]}, recherche ${100 - spot.researchPerps} % spot / ${spot.researchPerps} % perps`);
      const pilot = await autopilot(true).catch((e) => `pilote : ${(e as Error).message}`);
      return json({ ok: true, aggressive: spot.researchAggressive, nerve: spot.nerve, perps: spot.researchPerps, pilot });
    }
    if (req.method === "POST" && route === "/api/autopilot") {
      const body = (await req.json().catch(() => ({}))) as { spot?: boolean; perps?: boolean };
      const bots = await readBots();
      const sc = loadConfig(bots.spot.config), pc = loadPerpsConfig(bots.perps.config);
      if (typeof body.spot === "boolean") await setBot("spot", { config: { ...sc, autopilot: body.spot, ...(body.spot ? {} : { plans: [] }) } });
      if (typeof body.perps === "boolean") await setBot("perps", { config: { ...pc, autopilot: body.perps, ...(body.perps ? {} : { plan: null }) } });
      const on = [body.spot && "spot", body.perps && "perps"].filter(Boolean).join(" et ");
      await notify(on ? `Pilote automatique activé (${on})` : "Pilote automatique modifié");
      return json({ ok: true, pilot: await autopilot() });
    }
    if (req.method === "POST" && route === "/api/agent/chat") {
      const body = (await req.json().catch(() => ({}))) as { messages?: { role: string; content: string }[] };
      return json(await agentChat(Array.isArray(body.messages) ? body.messages : []));
    }
    if (req.method === "GET" && route === "/api/backtest") return json(await backtestMarket(Number(url.searchParams.get("market") ?? 0)));
    if (req.method === "POST" && route === "/api/spot/config") {
      const body = (await req.json().catch(() => ({}))) as { strategy?: string; rsi?: Record<string, unknown>; trend?: null };
      const current = loadConfig((await readBots()).spot.config);
      const config = { ...current, strategy: body.strategy === "rsi" ? "rsi" : body.strategy === "tendance" ? "tendance" : current.strategy, rsi: sanitizeRsi({ ...current.rsi, ...(body.rsi ?? {}) }) };
      if (body.trend === null) { config.trend = null; config.plans = []; config.autopilot = false; delete config.source; } // retour aux réglages automatiques du cerveau
      await setBot("spot", { config });
      return json({ ok: true, config });
    }
    if (req.method === "POST" && route === "/api/protections") {
      type P = { maxPositions?: number; vaultPct?: number; partialTp?: boolean; marketFilter?: boolean };
      const body = (await req.json().catch(() => ({}))) as { spot?: P; perps?: P; breakerPct?: number };
      const bots = await readBots();
      const sc = loadConfig(bots.spot.config), pc = loadPerpsConfig(bots.perps.config);
      const spot = loadConfig({ ...sc, ...(body.spot ?? {}), ...(body.breakerPct != null ? { breakerPct: body.breakerPct, breakerBase: null } : {}) });
      const perps = loadPerpsConfig({ ...pc, ...(body.perps ?? {}) });
      await setBot("spot", { config: spot });
      await setBot("perps", { config: perps });
      await autopilot(true).catch(() => null); // le nombre de positions perps peut changer le nombre de stratégies choisies
      await notify(`Protections : spot ${spot.maxPositions} position(s), coffre ${spot.vaultPct} %, prise partielle ${spot.partialTp ? "oui" : "non"}, filtre BTC ${spot.marketFilter ? "oui" : "non"} · perps ${perps.maxPositions} position(s), coffre ${perps.vaultPct} % · disjoncteur ${spot.breakerPct ? spot.breakerPct + " %" : "coupé"}`);
      return json({ ok: true, spot, perps });
    }
    if (req.method === "POST" && route === "/api/perps/config") {
      const body = (await req.json().catch(() => ({}))) as { aggr?: number; maxLev?: number; bias?: number; trend?: null; recul?: boolean; echec?: boolean; redLineUsd?: number; alerteR?: number | null };
      const current = loadPerpsConfig((await readBots()).perps.config);
      const config = loadPerpsConfig({ ...current, aggr: body.aggr ?? current.aggr, maxLev: body.maxLev ?? current.maxLev, bias: body.bias ?? current.bias, redLineUsd: body.redLineUsd ?? current.redLineUsd, // 13/12 : seuil de la ligne rouge (0 = coupée)
        recul: typeof body.recul === "boolean" ? { ...current.recul, on: body.recul, actif: body.recul } : current.recul,
        echec: typeof body.echec === "boolean" ? body.echec : current.echec,
        alerteR: body.alerteR === undefined ? current.alerteR : body.alerteR }); // 22/12 (S26) : {"alerteR": 1} allume l'alerte à +1 R, null la coupe
      if (body.echec === true && !current.echec) await db.from("app_kv").upsert({ key: "echec_garde", value: { depuis: Date.now(), ids: {}, n: 0, ecart: 0 }, updated_at: new Date().toISOString() }, { onConflict: "key" }); // 21/12 (D-K) : rallumée à la main → nouveau garde-fou // 21/12 (D-K) : interrupteur de la sortie « échec 3 », sans réinstaller // 8/12 (P7) : interrupteur sans redéploiement ; 10/12 (T1) : actif = rallumage voulu
      if (body.trend === null) { config.trend = null; config.plan = null; config.plans = []; config.autopilot = false; delete config.source; }
      await setBot("perps", { config });
      await notify(perpsConfigNote(config)); // 6/12 (accord 12) : texte du levier
      return json({ ok: true, config });
    }
    const m = route.match(/^\/api\/(spot|perps)\/(start|pause|stop|goal|rebase)$/);
    if (req.method === "POST" && m) {
      const kind = m[1] as BotKind, action = m[2];
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      if (action === "start") return json(await startMission(kind, body as { goal_usd?: number; days?: number }));
      if (action === "rebase") { // remet le point de départ à la valeur actuelle (ex. après un transfert compté comme un gain), sans toucher aux positions
        const b = (await readBots())[kind], v = Number(b.last_value_usd);
        if (!(v > 0)) return json({ error: "valeur inconnue" }, 409);
        const mem = loadMemory(b.price_history); mem.dayStartValue = v;
        if (mem.brain) mem.brain.equityHigh = v; // le « plus haut » du cerveau repart aussi de la valeur actuelle
        await setBot(kind, { start_value_usd: v, price_history: mem as never });
        return json({ ok: true, start: v });
      }
      if (action === "pause") { await setBot(kind, { status: "paused", last_message: "En pause. Une position ouverte reste gérée par son stop." }); return json({ ok: true }); }
      if (action === "stop") { const r = await emergencyStop(kind); return json(r, r.ok ? 200 : 409); }
      if (action === "goal") {
        const goal = Number(body["goal_usd"]), days = Number(body["days"]);
        await setBot(kind, { ...(goal > 0 ? { goal_usd: goal } : {}), ...(days > 0 ? { end_at: new Date(Date.now() + days * 86_400_000).toISOString() } : {}) });
        return json({ ok: true });
      }
    }
    return json({ error: "route inconnue" }, 404);
  } catch (e) {
    return json({ error: (e as Error).message }, 500);
  }
}

/**
 * 29/11 JOURNAL DES RÉGLAGES : toute action de l'appli qui change un réglage ou l'état d'un bot est notée dans agent_log
 * (agent « réglages »), avec l'heure et « avant → après ». Les choix du pilote automatique ne sont pas notés.
 */
async function snapshotBots(): Promise<Record<BotKind, BotSettings> | null> {
  try { const b = await readBots(); return Object.fromEntries(KINDS.map((k) => [k, { status: b[k]?.status, config: (b[k]?.config ?? null) as Record<string, unknown> | null }])) as Record<BotKind, BotSettings>; }
  catch { return null; }
}
Deno.serve(async (req) => {
  const route = new URL(req.url).pathname.replace(/^.*?\/pulse/, "") || "/";
  const fromApp = req.method === "POST" && route.startsWith("/api/") && !route.startsWith("/api/push") && route !== "/api/agent/chat" && !!db && !!TOKEN
    && safeEqual((req.headers.get("x-token") ?? "").trim(), TOKEN);
  const before = fromApp ? await snapshotBots() : null;
  const res = await handle(req);
  if (before && res.ok) {
    const after = await snapshotBots();
    if (after) {
      const rows = KINDS.flatMap((k) => { const ch = settingChanges(before[k] ?? {}, after[k] ?? {}); return ch.length ? [{ agent: "réglages", wallet: k, action: route.replace("/api/", ""), detail: ch.join(" · ").slice(0, 500) }] : []; });
      if (rows.length) await db.from("agent_log").insert(rows).then(() => null, () => null);
    }
  }
  return res;
});
