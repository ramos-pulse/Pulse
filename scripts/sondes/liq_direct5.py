"""Sonde 5 (21/12) = sonde 4 + enregistrement des liquidations repérées (sans adresse) pour les comparer à Reservoir
quand la tranche couvrant cette fenêtre sera publiée (~28/12) : rappel réel, backstop compris.
Sonde 4 (20/12) : repérer les liquidations en direct, gratuit et sans clé.
Mécanisme (sonde 3) : une liquidation au marché porte le hash de la mise à jour des oracles (SetGlobalAction).
1. Trouver les comptes qui envoient SetGlobalAction (explorerTxs + txDetails des liquidations Reservoir).
2. Lire leurs transactions récentes (explorateur, userDetails) toutes les 15 s → hash des mises à jour d'oracle.
3. Flux public des trades : trade dont le hash est une mise à jour d'oracle = liquidation présumée ; contrôle par
   les exécutions publiques (champ liquidation) → précision. Couverture = écarts entre mises à jour consécutives.
Aucune adresse affichée."""
import asyncio, json, time, sys, urllib.request, collections, io
import websockets, pandas as pd
API = "https://api.hyperliquid.xyz/info"; EXP = "https://rpc.hyperliquid.xyz/explorer"
DUREE = int(sys.argv[1]) if len(sys.argv) > 1 else 720
def post(url, body):
    r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=20))
senders = set()
df = pd.read_parquet(io.BytesIO(urllib.request.urlopen("https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/liquidations_2026-12.parquet", timeout=300).read()), columns=["tx_hash", "liquidation_method", "timestamp", "coin"])
for h in df[(df.liquidation_method == "market") & ~df.coin.str.contains(":")].sort_values("timestamp").tx_hash.drop_duplicates().tail(12):
    try:
        tx = post(EXP, {"type": "txDetails", "hash": h}).get("tx", {})
        if (tx.get("action") or {}).get("type") == "SetGlobalAction": senders.add(tx["user"])
    except Exception as e: print("txDetails :", str(e)[:80])
    time.sleep(1.5)
print(f"1. comptes d'oracle (Reservoir) : {len(senders)}")

def details(u):
    r = post(EXP, {"type": "userDetails", "user": u}); return r.get("txs", r if isinstance(r, list) else [])
first = True
async def main():
    global first
    meta, ctx = post(API, {"type": "metaAndAssetCtxs"})
    coins = [u["name"] for u, c in sorted(zip(meta["universe"], ctx), key=lambda x: -float(x[1]["openInterest"]) * float(x[1]["markPx"] or 0)) if not u.get("isDelisted")][:60]
    oracle, trades, err = {}, [], collections.Counter()
    async def exp_ws():  # complète la liste des comptes d'oracle
        try:
            async with websockets.connect("wss://rpc.hyperliquid.xyz/ws", max_size=2**25) as ws:
                await ws.send(json.dumps({"method": "subscribe", "subscription": {"type": "explorerTxs"}}))
                fin = time.time() + DUREE
                while time.time() < fin:
                    try: m = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                    except asyncio.TimeoutError: continue
                    for tx in (m if isinstance(m, list) else []):
                        if isinstance(tx, dict) and (tx.get("action") or {}).get("type") == "SetGlobalAction":
                            senders.add(tx["user"]); oracle[tx["hash"]] = tx["time"]
        except Exception as e: print("explorerTxs :", str(e)[:120])
    async def poll():
        global first
        fin = time.time() + DUREE
        while time.time() < fin:
            for u in list(senders):
                try:
                    txs = await asyncio.to_thread(details, u)
                    sg = [t for t in txs if (t.get("action") or {}).get("type") == "SetGlobalAction"]
                    if first and txs:
                        first = False; ts = [t["time"] for t in txs]
                        print(f"2. userDetails : {len(txs)} transactions rendues, dont SetGlobalAction {len(sg)}, sur {(max(ts) - min(ts)) / 1000:.0f} s")
                    for t in sg: oracle[t["hash"]] = t["time"]
                except Exception as e: err[str(e)[:50]] += 1
                await asyncio.sleep(1)
            await asyncio.sleep(10)
    async def trd():
        async with websockets.connect("wss://api.hyperliquid.xyz/ws", max_size=2**24) as ws:
            for c in coins: await ws.send(json.dumps({"method": "subscribe", "subscription": {"type": "trades", "coin": c}}))
            fin = time.time() + DUREE
            while time.time() < fin:
                try: m = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                except asyncio.TimeoutError: await ws.send(json.dumps({"method": "ping"})); continue
                if m.get("channel") == "trades": trades.extend(m["data"])
    t0 = time.time() * 1000
    await asyncio.gather(exp_ws(), poll(), trd())
    print(f"2. comptes d'oracle au total : {len(senders)} ; erreurs userDetails : {dict(err)}")
    ts = sorted(t for t in oracle.values() if t >= t0)
    gaps = [b - a for a, b in zip(ts, ts[1:])]
    if gaps: print(f"   mises à jour d'oracle connues : {len(ts)} ; écart médian {sorted(gaps)[len(gaps)//2]} ms ; max {max(gaps)} ms ; couverture ≈ {len(ts) * 3000 / (DUREE * 1000):.0%} (si une toutes les 3 s)")
    liq = [t for t in trades if t["hash"] in oracle]
    print(f"3. trades : {len(trades)} ; au hash d'une mise à jour d'oracle : {len(liq)} ; marchés : {dict(collections.Counter(t['coin'] for t in liq).most_common(8))}")
    ok = tot = 0; ex = []
    for t in liq[:40]:
        for u in t["users"]:
            try: fs = post(API, {"type": "userFillsByTime", "user": u, "startTime": t["time"] - 5000, "endTime": t["time"] + 5000})
            except Exception: continue
            f = [x for x in fs if x["tid"] == t["tid"]]
            if f:
                tot += 1; ok += bool(f[0].get("liquidation"))
                if len(ex) < 3: ex.append({k: t[k] for k in ("coin", "px", "sz", "side", "time")} | {"liquidation": bool(f[0].get("liquidation")), "method": (f[0].get("liquidation") or {}).get("method")})
                break
        time.sleep(1.2)
    print(f"3. contrôle : {ok} liquidations confirmées sur {tot} trades contrôlés ; exemples : {json.dumps(ex, ensure_ascii=False)}")
    print("unités : px en dollars, sz en pièces, time en ms UTC")
    import csv, os
    os.makedirs("sortie", exist_ok=True)
    with open("sortie/liq_reperees.csv", "w", newline="") as f:
        w = csv.writer(f); w.writerow(["coin", "px", "sz", "side", "time", "tid", "hash"])
        for t in liq: w.writerow([t["coin"], t["px"], t["sz"], t["side"], t["time"], t["tid"], t["hash"]])
    with open("sortie/fenetre.json", "w") as f:
        json.dump({"t0": int(t0), "t1": int(time.time() * 1000), "marches": coins, "maj_oracle": len(ts), "trades": len(trades)}, f)
    print(f"4. enregistré : {len(liq)} liquidations repérées, fenêtre {int(t0)} → {int(time.time()*1000)} (artefact liq-reperees)")
asyncio.run(main())
