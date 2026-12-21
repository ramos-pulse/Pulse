"""Sonde 4 (21/12, backstop) : plusieurs coffres reçoivent les reprises (champ action.defaultLiquidator). Ici : TOUS les tx
backstop de décembre (Reservoir) → ensemble des coffres ; exécutions publiques de chaque coffre sur décembre → rappel (trade_id,
lignes et $) et précision (exécutions marquées « liquidation » absentes de Reservoir) ; coffres visibles en direct par les
émetteurs (userDetails). Aucune adresse affichée."""
import json, io, time, urllib.request, collections
import pandas as pd
API = "https://api.hyperliquid.xyz/info"; EXP = "https://rpc.hyperliquid.xyz/explorer"
RAW = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/"
NC = collections.Counter()
def post(url, body):
    NC[body["type"]] += 1
    for k in range(3):
        try:
            r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
            return json.load(urllib.request.urlopen(r, timeout=30))
        except Exception as e:
            if k == 2: raise
            time.sleep(5)
C = ["coin", "price", "size", "timestamp", "direction", "tx_hash", "trade_id", "liquidation_method"]
d = pd.read_parquet(io.BytesIO(urllib.request.urlopen(RAW + "liquidations_2026-12.parquet", timeout=300).read()), columns=C)
d["ms"] = d.timestamp.astype("datetime64[ns, UTC]").astype("int64") // 10**6
d["usd"] = d.price.astype(float) * d["size"].astype(float).abs()
allp = d.copy()
d = d[~d.coin.str.contains(":")]
bs = d[d.liquidation_method == "backstop"]
DL, SD, err = collections.Counter(), collections.Counter(), 0
vaults = {}  # coffre -> lignes
for h in bs.tx_hash.drop_duplicates():
    try:
        tx = post(EXP, {"type": "txDetails", "hash": h}).get("tx", {}); a = tx.get("action") or {}
        DL[a.get("defaultLiquidator")] += 1; SD[tx.get("user")] += 1
    except Exception: err += 1
    time.sleep(0.8)
print(f"1. {sum(DL.values())} tx backstop lus (erreurs {err}) : coffres distincts {len(DL)} → parts {[f'{n / sum(DL.values()):.0%}' for _, n in DL.most_common()]} ; émetteurs distincts {len(SD)}")
seen, flagged, meth, last = {}, [], collections.Counter(), []
e = int(pd.Timestamp('2026-12-15', tz='UTC').timestamp() * 1000)
for i, (V, _) in enumerate(DL.most_common()):
    if not isinstance(V, str): continue
    s, calls, n = int(bs.ms.min()) - 3_600_000, 0, 0
    while s < e and calls < 25:
        f = post(API, {"type": "userFillsByTime", "user": V, "startTime": s, "endTime": e}); calls += 1
        if not f: break
        for x in f:
            n += 1
            if x.get("liquidation"): seen[x["tid"]] = x; flagged.append(x["tid"]); meth[(x["liquidation"] or {}).get("method")] += 1
        if len(f) < 2000: break
        s = max(x["time"] for x in f) + 1; time.sleep(1.2)
    try:
        r = post(API, {"type": "userFills", "user": V}); last.append(max((x["time"] for x in r), default=0))
    except Exception: last.append(0)
    print(f"2. coffre {i + 1} : {n} exécutions en {calls} appels, dont marquées liquidation {sum(1 for t in flagged if seen[t]['tid'] == t)} cumulées ; dernière exécution il y a {(time.time() * 1000 - last[-1]) / 3.6e6:.1f} h")
    time.sleep(1.0)
hit = bs.trade_id.astype("int64").isin(seen)
print(f"3. rappel backstop (tous coffres, déc.) : {hit.sum()}/{len(bs)} lignes, en $ {bs.usd[hit].sum() / bs.usd.sum():.1%} ; manquées par jour : {bs[~hit].groupby(pd.to_datetime(bs[~hit].ms, unit='ms').dt.date).size().to_dict()}")
inR = allp.set_index(allp.trade_id.astype("int64"))
fl = set(flagged); fl_in = [t for t in fl if t in inR.index]
print(f"   précision : marquées liquidation {len(fl)} ; présentes dans Reservoir {len(fl_in)} ; dont méthode backstop {sum(1 for t in fl_in if (inR.loc[t, 'liquidation_method'] if not isinstance(inR.loc[t, 'liquidation_method'], pd.Series) else inR.loc[t, 'liquidation_method'].iloc[0]) == 'backstop')} ; méthodes côté coffre {dict(meth)}")
out = [t for t in fl if t not in inR.index]
if out: print(f"   marquées mais absentes de Reservoir : {len(out)} ; dates {sorted({str(pd.to_datetime(seen[t]['time'], unit='ms').date()) for t in out})[:6]} ; marchés {collections.Counter(seen[t]['coin'] for t in out).most_common(5)}")
# coffres visibles en direct par les émetteurs
live = collections.Counter()
for u, _ in SD.most_common():
    try:
        r = post(EXP, {"type": "userDetails", "user": u})
        for x in r.get("txs", []):
            a = x.get("action") or {}
            if a.get("type") == "liquidate": live[a.get("defaultLiquidator")] += 1
    except Exception: pass
    time.sleep(1.0)
print(f"4. coffres cités par les émetteurs (300 dernières tx chacun) : {len(live)} ; dans l'ensemble de décembre : {sum(1 for v in live if v in DL)} ; nouveaux : {sum(1 for v in live if v not in DL)}")
print("coût : appels", dict(NC))
