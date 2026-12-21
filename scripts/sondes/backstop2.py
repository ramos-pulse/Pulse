"""Sonde 2 (21/12, backstop) : un seul compte émet toutes les transactions `liquidate` (sonde 1, 10/10). Ses transactions se
lisent par l'explorateur public (userDetails). Ici : rappel et précision contre Reservoir sur la période commune, exécutions
de chaque `liquidate` via userFillsByTime du compte liquidé (champ action.user, gardé en mémoire), accord avec Reservoir
(trade_id, prix, taille, sens), constance de l'émetteur (octobre 2025), charge un jour de krach. Aucune adresse affichée."""
import json, io, time, urllib.request, collections
import pandas as pd
API = "https://api.hyperliquid.xyz/info"; EXP = "https://rpc.hyperliquid.xyz/explorer"
RAW = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/"
NCALL = collections.Counter()
def post(url, body):
    NCALL[body["type"]] += 1
    r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=30))
def rd(f, cols=None): return pd.read_parquet(io.BytesIO(urllib.request.urlopen(RAW + f, timeout=300).read()), columns=cols)
C = ["coin", "price", "size", "side", "timestamp", "direction", "tx_hash", "trade_id", "liquidation_method"]
dec = rd("liquidations_2026-12.parquet", C)
dec = dec[~dec.coin.str.contains(":")]
bs = dec[dec.liquidation_method == "backstop"]
# émetteur (méthode de la sonde 1) puis constance
def sender(h):
    tx = post(EXP, {"type": "txDetails", "hash": h}).get("tx", {}); time.sleep(1.0); return tx
S = collections.Counter(); act0 = None
for h in bs.sort_values("timestamp").tx_hash.drop_duplicates().iloc[::40]:
    tx = sender(h); S[tx.get("user")] += 1; act0 = act0 or tx.get("action")
oct_ = rd("liquidations_2025-10.parquet", C); oct_ = oct_[~oct_.coin.str.contains(":")]
ob = oct_[oct_.liquidation_method == "backstop"]
for h in ob.sort_values("timestamp").tx_hash.drop_duplicates().iloc[::max(1, ob.tx_hash.nunique() // 8)]:
    S[sender(h).get("user")] += 1
SND = S.most_common(1)[0][0]
print(f"1. émetteur de `liquidate` : {len(S)} distinct(s) sur {sum(S.values())} tx (déc. 2026 + oct. 2025) ; le principal couvre {S[SND] / sum(S.values()):.0%}")
print("   clés de request :", sorted((act0 or {}).get("request", {}).keys()) if isinstance((act0 or {}).get("request"), dict) else type((act0 or {}).get("request")).__name__)
t = pd.to_datetime(ob.timestamp, unit="ms", utc=True) if pd.api.types.is_numeric_dtype(ob.timestamp) else pd.to_datetime(ob.timestamp, utc=True)
pt = ob.assign(h=t.dt.floor("h")).groupby("h").tx_hash.nunique()
print(f"   charge oct. 2025 : {ob.tx_hash.nunique()} tx backstop ; heure la plus chargée {pt.max()} tx ({pt.idxmax()}), 10e plus chargée {pt.nlargest(10).iloc[-1]}")
# 2. explorateur
r = post(EXP, {"type": "userDetails", "user": SND}); txs = r.get("txs", r if isinstance(r, list) else [])
liq = [x for x in txs if (x.get("action") or {}).get("type") == "liquidate"]
t0, t1 = min(x["time"] for x in txs), max(x["time"] for x in txs)
print(f"2. userDetails : {len(txs)} tx ({len(liq)} liquidate) du {pd.to_datetime(t0, unit='ms')} au {pd.to_datetime(t1, unit='ms')} ; clés de réponse : {sorted(r.keys()) if isinstance(r, dict) else 'liste'}")
ts_ms = (pd.to_datetime(bs.timestamp, unit="ms", utc=True) if pd.api.types.is_numeric_dtype(bs.timestamp) else pd.to_datetime(bs.timestamp, utc=True)).astype("int64") // 10**6
endR = int(pd.Timestamp("2026-12-15", tz="UTC").timestamp() * 1000)
win = bs[(ts_ms >= t0) & (ts_ms < endR)]
mine = {x["hash"] for x in liq if x["time"] < endR}
print(f"   période commune {pd.to_datetime(t0, unit='ms')} → 14/12 : Reservoir {win.tx_hash.nunique()} tx backstop, explorateur {len(mine)} liquidate ; communes {len(mine & set(win.tx_hash))}")
print(f"   dernière tx backstop Reservoir : {pd.to_datetime(ts_ms.max(), unit='ms')} (fichier jusqu'au 14/12)")
# 3. exécutions de chaque liquidate (compte liquidé = action.user)
agree, nf, meth, ex, lat = collections.Counter(), [], collections.Counter(), None, []
R = dec.set_index(dec.trade_id.astype("int64"))
for x in sorted(liq, key=lambda z: -z["time"])[:25]:
    u = (x.get("action") or {}).get("user")
    if not isinstance(u, str): meth["sans user"] += 1; continue
    try: f = post(API, {"type": "userFillsByTime", "user": u, "startTime": x["time"] - 2000, "endTime": x["time"] + 2000})
    except Exception as e: meth["erreur " + str(e)[:30]] += 1; continue
    time.sleep(1.2)
    g = [y for y in f if y.get("hash") == x["hash"]]; nf.append(len(g))
    for y in g:
        lq = y.get("liquidation") or {}
        meth[lq.get("method", "aucun")] += 1; lat.append(y["time"] - x["time"])
        if ex is None: ex = {k: v for k, v in y.items() if k != "liquidation"} | {"liquidation": {k: v for k, v in lq.items() if k != "liquidatedUser"}}
        if y["tid"] in R.index:
            rr = R.loc[y["tid"]]; rr = rr.iloc[0] if isinstance(rr, pd.DataFrame) else rr
            agree["trade_id trouvé"] += 1
            agree["prix égal"] += abs(float(y["px"]) - float(rr.price)) < 1e-9 * max(1, float(rr.price))
            agree["taille égale"] += abs(float(y["sz"]) - abs(float(rr.size))) < 1e-9 * max(1, abs(float(rr.size)))
            agree["dir égale"] += y.get("dir") == rr.direction
        agree[("côté", y.get("side"), y.get("dir"))] += 1
print(f"3. 25 liquidate les plus récents → exécutions du liquidé au même hash : {sum(nf)} ({collections.Counter(nf)}) ; méthode :", dict(meth))
print("   accord Reservoir / sens :", dict(agree))
print("   écart d'horodatage exécution − tx (ms) :", (min(lat), max(lat)) if lat else None)
print("   exemple (sans adresse) :", ex)
print("coût : appels", dict(NCALL))
