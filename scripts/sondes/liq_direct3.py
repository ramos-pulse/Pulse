"""Sonde 3 (20/12) : les liquidations sont-elles des transactions visibles dans l'explorateur public (sans clé) ?
A. hash de liquidations connues (Reservoir, décembre) → txDetails sur rpc.hyperliquid.xyz/explorer : type d'action.
B. En direct : flux explorerTxs (types d'actions) + flux trades ; les trades dont le hash est d'un type « liquidation »
   sont contrôlés dans les exécutions publiques (champ liquidation). Aucune adresse affichée."""
import asyncio, json, time, sys, urllib.request, collections, io
import websockets, pandas as pd
API = "https://api.hyperliquid.xyz/info"; EXP = "https://rpc.hyperliquid.xyz/explorer"
DUREE = int(sys.argv[1]) if len(sys.argv) > 1 else 600
def post(url, body):
    r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=20))
def atype(tx):
    a = (tx or {}).get("action") or {}
    t = a.get("type", "?")
    if t == "order": t += ":" + ",".join(sorted({json.dumps(o.get("t", {}))[:40] for o in a.get("orders", [])}))[:80]
    return t
def strip(o):
    if isinstance(o, dict): return {k: ("0x…" if isinstance(v, str) and v.startswith("0x") and len(v) == 42 else strip(v)) for k, v in o.items() if k not in ("signature",)}
    if isinstance(o, list): return [strip(x) for x in o[:3]]
    return o

df = pd.read_parquet(io.BytesIO(urllib.request.urlopen("https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/liquidations_2026-12.parquet", timeout=300).read()), columns=["tx_hash", "liquidation_method", "timestamp", "coin"])
types = collections.Counter(); ex = {}
for meth in ("market", "backstop"):
    hs = df[df.liquidation_method == meth].sort_values("timestamp").tx_hash.drop_duplicates().tail(15)
    for h in hs:
        try:
            r = post(EXP, {"type": "txDetails", "hash": h}); tx = r.get("tx", r)
            k = (meth, atype(tx)); types[k] += 1; ex.setdefault(k, strip(tx))
        except Exception as e: types[(meth, "erreur " + str(e)[:40])] += 1
        time.sleep(1.5)
print("A. type d'action des transactions de liquidation (Reservoir) :", dict(types))
for k, v in list(ex.items())[:3]: print("  exemple", k, ":", json.dumps(v, ensure_ascii=False)[:700])

async def live():
    meta, ctx = post(API, {"type": "metaAndAssetCtxs"})
    coins = [u["name"] for u, c in sorted(zip(meta["universe"], ctx), key=lambda x: -float(x[1]["openInterest"]) * float(x[1]["markPx"] or 0)) if not u.get("isDelisted")][:60]
    txs, trades, n_msg = {}, [], collections.Counter()
    async def exp():
        try:
            async with websockets.connect("wss://rpc.hyperliquid.xyz/ws", max_size=2**25) as ws:
                await ws.send(json.dumps({"method": "subscribe", "subscription": {"type": "explorerTxs"}}))
                fin = time.time() + DUREE
                while time.time() < fin:
                    try: m = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                    except asyncio.TimeoutError: continue
                    data = m if isinstance(m, list) else m.get("data", m)
                    n_msg[type(data).__name__] += 1
                    for tx in (data if isinstance(data, list) else []):
                        if isinstance(tx, dict) and tx.get("hash"): txs[tx["hash"]] = atype(tx)
        except Exception as e: print("explorerTxs :", str(e)[:150])
    async def trd():
        async with websockets.connect("wss://api.hyperliquid.xyz/ws", max_size=2**24) as ws:
            for c in coins: await ws.send(json.dumps({"method": "subscribe", "subscription": {"type": "trades", "coin": c}}))
            fin = time.time() + DUREE
            while time.time() < fin:
                try: m = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                except asyncio.TimeoutError: await ws.send(json.dumps({"method": "ping"})); continue
                if m.get("channel") == "trades": trades.extend(m["data"])
    t0 = int(time.time() * 1000)
    await asyncio.gather(exp(), trd())
    return txs, trades, n_msg, t0
txs, trades, n_msg, t0 = asyncio.run(live())
t1 = int(time.time() * 1000)
print(f"B. explorerTxs : {len(txs)} transactions ({dict(n_msg)}) ; types : {dict(collections.Counter(txs.values()).most_common(15))}")
liq_types = {k[1] for k in types if not k[1].startswith("erreur")}
matched = [t for t in trades if txs.get(t["hash"]) in liq_types]
print(f"B. trades : {len(trades)} ; hash retrouvé dans explorerTxs : {sum(t['hash'] in txs for t in trades)} ; d'un type « liquidation » : {len(matched)}")
ok = tot = 0
for t in matched[:30]:
    for u in t["users"]:
        try: fs = post(API, {"type": "userFillsByTime", "user": u, "startTime": t["time"] - 5000, "endTime": t["time"] + 5000})
        except Exception: continue
        f = [x for x in fs if x["tid"] == t["tid"]]
        if f: tot += 1; ok += bool(f[0].get("liquidation")); break
    time.sleep(1.2)
print(f"B. contrôle : {ok} liquidations confirmées sur {tot} trades contrôlés")
