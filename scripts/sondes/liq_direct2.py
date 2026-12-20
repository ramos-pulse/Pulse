"""Sonde 2 (20/12) : liquidations Hyperliquid en direct, gratuit, sans clé. N'affiche aucune adresse.
A. Vérité terrain : liquidations de Reservoir (décembre) → exécutions publiques des comptes liquidés : à quoi ressemble
   une exécution de liquidation (hash nul ? twapId ? crossed ?).
B. Requête officielle `liquidatable` interrogée toutes les 2 s : répond-elle, et voit-on des comptes ?
C. Flux public des trades en même temps : les trades à hash nul dont un compte est peu actif sont contrôlés."""
import asyncio, json, time, sys, urllib.request, collections, io
import websockets, pandas as pd

API = "https://api.hyperliquid.xyz/info"; ZERO = "0x" + "0" * 64
DUREE = int(sys.argv[1]) if len(sys.argv) > 1 else 900
def info(body):
    r = urllib.request.Request(API, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=20))
def fills_of(u, a, b):
    try: return info({"type": "userFillsByTime", "user": u, "startTime": a, "endTime": b})
    except Exception as e: print("  lecture refusée", str(e)[:60]); return []

def partie_a():
    url = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/liquidations_2026-12.parquet"
    df = pd.read_parquet(io.BytesIO(urllib.request.urlopen(url, timeout=300).read()))
    print("A. Reservoir liquidations 2026-12 :", len(df), "lignes ; colonnes :", list(df.columns))
    print(df.drop(columns=[c for c in df.columns if df[c].astype(str).str.startswith("0x").any() and "hash" not in c.lower()]).tail(3).to_string()[:1500])
    ucol = next((c for c in df.columns if "liquidated" in c.lower() or c.lower() in ("user", "address")), None)
    tcol = next((c for c in df.columns if c.lower() in ("time", "timestamp", "block_time", "ts")), None)
    print("colonne compte :", ucol, "; colonne heure :", tcol)
    if not ucol or not tcol: return
    t = pd.to_datetime(df[tcol], utc=True, unit="ms" if pd.api.types.is_numeric_dtype(df[tcol]) else None)
    df = df.assign(_t=t).sort_values("_t").tail(400).drop_duplicates(ucol).tail(40)
    n = z = tw = cr = 0
    for _, r in df.iterrows():
        ms = int(r["_t"].timestamp() * 1000)
        for f in fills_of(r[ucol], ms - 120_000, ms + 120_000):
            if f.get("liquidation"):
                n += 1; z += f.get("hash") == ZERO; tw += f.get("twapId") is not None; cr += bool(f.get("crossed"))
                if n <= 2: print("  exemple :", {k: f.get(k) for k in ("coin", "px", "sz", "dir", "crossed", "twapId", "time")}, "| hash nul :", f.get("hash") == ZERO, "| méthode :", f["liquidation"].get("method"))
        time.sleep(1.2)
    print(f"A. exécutions de liquidation retrouvées : {n} ; hash nul : {z} ; twapId : {tw} ; crossed : {cr}")

async def partie_bc(coins):
    trades, liqable, ok, err = [], collections.Counter(), 0, 0
    champs = set()
    async def sonde_liq():
        nonlocal ok, err
        fin = time.time() + DUREE
        while time.time() < fin:
            try:
                r = await asyncio.to_thread(info, {"type": "liquidatable"}); ok += 1
                for e in (r or []):
                    if isinstance(e, dict): champs.update(e.keys()); liqable[e.get("user")] += 1
                    else: champs.add(type(e).__name__); liqable[str(e)] += 1
            except Exception as e:
                err += 1
                if err <= 2: print("  liquidatable :", str(e)[:120])
            await asyncio.sleep(2)
    async def ecoute():
        async with websockets.connect("wss://api.hyperliquid.xyz/ws", max_size=2**24) as ws:
            for c in coins: await ws.send(json.dumps({"method": "subscribe", "subscription": {"type": "trades", "coin": c}}))
            fin = time.time() + DUREE
            while time.time() < fin:
                try: m = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                except asyncio.TimeoutError: await ws.send(json.dumps({"method": "ping"})); continue
                if m.get("channel") == "trades": trades.extend(m["data"])
    await asyncio.gather(sonde_liq(), ecoute())
    return trades, liqable, ok, err, champs

def main():
    try: partie_a()
    except Exception as e: print("A. échec :", str(e)[:200])
    meta, ctx = info({"type": "metaAndAssetCtxs"})
    coins = [u["name"] for u, c in sorted(zip(meta["universe"], ctx), key=lambda x: -float(x[1]["openInterest"]) * float(x[1]["markPx"] or 0)) if not u.get("isDelisted")][:60]
    t0 = int(time.time() * 1000)
    trades, liqable, ok, err, champs = asyncio.run(partie_bc(coins))
    t1 = int(time.time() * 1000)
    print(f"B. liquidatable : {ok} réponses, {err} erreurs ; comptes vus : {len([u for u in liqable if u])} ; champs : {sorted(champs)}")
    zero = [t for t in trades if t.get("hash") == ZERO]
    cnt = collections.Counter(u for t in trades for u in t.get("users", []))
    print(f"C. trades : {len(trades)} ; hash nul : {len(zero)}")
    # comptes à contrôler : ceux vus par liquidatable, puis les comptes peu actifs des trades à hash nul
    cand = [u for u in liqable if u] + sorted({u for t in zero for u in t["users"] if cnt[u] <= 5}, key=lambda u: cnt[u])
    cand = list(dict.fromkeys(cand))[:150]
    liq_tid, coins_liq, meth = set(), collections.Counter(), collections.Counter()
    vus_liqable = 0
    for u in cand:
        fs = fills_of(u, t0 - 60_000, t1 + 60_000)
        l = [f for f in fs if f.get("liquidation")]
        if l and u in liqable: vus_liqable += 1
        for f in l: liq_tid.add((f["tid"], f.get("hash") == ZERO)); coins_liq[f["coin"]] += 1; meth[f["liquidation"].get("method")] += 1
        time.sleep(1.2)
    tz = {t["tid"] for t in zero}; ta = {t["tid"] for t in trades}
    lt = {x[0] for x in liq_tid}
    print(f"C. comptes contrôlés : {len(cand)} ; liquidations trouvées : {len(lt)} trades ; dont dans le flux public : {len(lt & ta)} ; dont à hash nul : {len(lt & tz)}")
    print(f"   comptes de liquidatable réellement liquidés : {vus_liqable} ; méthodes : {dict(meth)} ; marchés : {dict(coins_liq.most_common(8))}")
main()
