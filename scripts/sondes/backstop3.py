"""Sonde 3 (21/12, backstop) : l'émetteur de `liquidate` change (3 comptes en déc. 2026 + oct. 2025). Piste indépendante de
l'émetteur : le coffre qui REÇOIT la position (champ action.defaultLiquidator). Ses exécutions publiques (userFillsByTime)
contiennent-elles chaque reprise backstop (même trade_id que Reservoir) et peut-on les distinguer de ses autres ordres ?
Aucune adresse affichée."""
import json, io, time, urllib.request, collections
import pandas as pd
API = "https://api.hyperliquid.xyz/info"; EXP = "https://rpc.hyperliquid.xyz/explorer"
RAW = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/"
NC = collections.Counter()
def post(url, body):
    NC[body["type"]] += 1
    r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=30))
C = ["coin", "price", "size", "side", "timestamp", "direction", "tx_hash", "trade_id", "liquidation_method", "liquidation_mark_px"]
dec = pd.read_parquet(io.BytesIO(urllib.request.urlopen(RAW + "liquidations_2026-12.parquet", timeout=300).read()), columns=C)
print("0. dtype timestamp :", dec.timestamp.dtype, "| exemple :", dec.timestamp.iloc[0], "| size dtype :", dec["size"].dtype)
dec["ms"] = pd.to_datetime(dec.timestamp, utc=True).astype("datetime64[ns, UTC]").astype("int64") // 10**6 if not pd.api.types.is_numeric_dtype(dec.timestamp) else dec.timestamp.astype("int64")
dec = dec[~dec.coin.str.contains(":")]
bs = dec[dec.liquidation_method == "backstop"]
print(f"   backstop : {len(bs)} lignes, {bs.trade_id.nunique()} trade_id, du {pd.to_datetime(bs.ms.min(), unit='ms')} au {pd.to_datetime(bs.ms.max(), unit='ms')} ; lignes par trade_id : {bs.groupby('trade_id').size().value_counts().to_dict()}")
DL, SD = collections.Counter(), collections.Counter(); same = 0
for h in bs.sort_values("ms").tx_hash.drop_duplicates().iloc[::20]:
    tx = post(EXP, {"type": "txDetails", "hash": h}).get("tx", {}); a = tx.get("action") or {}
    DL[a.get("defaultLiquidator")] += 1; SD[tx.get("user")] += 1; same += a.get("defaultLiquidator") == tx.get("user"); time.sleep(1.0)
V = DL.most_common(1)[0][0]
print(f"1. txDetails sur {sum(DL.values())} tx backstop : defaultLiquidator distincts {len(DL)} (principal {DL[V] / sum(DL.values()):.0%}) ; émetteurs distincts {len(SD)} ; émetteur = defaultLiquidator : {same}")
fills, s, e, calls = [], int(bs.ms.min()) - 60_000, int(pd.Timestamp('2026-12-15', tz='UTC').timestamp() * 1000), 0
while s < e and calls < 40:
    f = post(API, {"type": "userFillsByTime", "user": V, "startTime": s, "endTime": e}); calls += 1
    if not f: break
    fills += f
    if len(f) < 2000: break
    s = max(x["time"] for x in f) + 1; time.sleep(1.5)
print(f"2. exécutions du coffre (défaut) : {len(fills)} en {calls} appels" + (f", du {pd.to_datetime(min(x['time'] for x in fills), unit='ms')} au {pd.to_datetime(max(x['time'] for x in fills), unit='ms')}" if fills else ""))
if fills:
    seen = {x["tid"]: x for x in fills}; a0, a1 = min(seen[t]["time"] for t in seen), max(seen[t]["time"] for t in seen)
    tb = bs[(bs.ms >= a0) & (bs.ms <= a1)]
    usd = (tb.price.astype(float) * tb["size"].astype(float).abs())
    hit = tb.trade_id.astype("int64").isin(seen)
    print(f"   rappel backstop par trade_id (période couverte) : {hit.sum()}/{len(tb)} lignes, en $ {usd[hit].sum() / max(usd.sum(), 1e-9):.1%}")
    bt = set(bs.trade_id.astype("int64")); bh = set(bs.tx_hash)
    tab = collections.Counter((x["tid"] in bt, x.get("crossed"), float(x.get("fee", 1)) == 0, x.get("dir"), bool(x.get("liquidation"))) for x in fills)
    print("   (backstop?, crossed, frais nuls, dir, champ liquidation) → n :")
    for k, n in tab.most_common(16): print("     ", k, n)
    R = bs.drop_duplicates("trade_id").set_index(bs.drop_duplicates("trade_id").trade_id.astype("int64"))
    sides = collections.Counter((seen[t]["side"], R.loc[t, "direction"]) for t in R.index if t in seen)
    print("   sens du coffre × direction Reservoir :", dict(sides))
    m = [t for t in R.index if t in seen][:3]
    for t in m: print(f"   tid apparié : coffre px {seen[t]['px']} sz {seen[t]['sz']} | Reservoir price {R.loc[t, 'price']} size {R.loc[t, 'size']} mark {R.loc[t, 'liquidation_mark_px']}")
try:
    rec = post(API, {"type": "userFills", "user": V}); tt = [x["time"] for x in rec] or [0]
    print(f"3. userFills récents du coffre : {len(rec)} sur {(max(tt) - min(tt)) / 3.6e6:.1f} h, le plus récent il y a {(time.time() * 1000 - max(tt)) / 60000:.0f} min ; frais nuls & non crossed : {sum(1 for x in rec if not x.get('crossed') and float(x.get('fee', 1)) == 0)}")
except Exception as ex: print("3. userFills :", str(ex)[:80])
for u, n in SD.most_common():
    try:
        r = post(EXP, {"type": "userDetails", "user": u}); txs = r.get("txs", [])
        print(f"4. émetteur ({n} tx échantillon) : {len(txs)} tx, la plus récente il y a {(time.time() * 1000 - max(x['time'] for x in txs)) / 3.6e6:.1f} h, actions {dict(collections.Counter((x.get('action') or {}).get('type') for x in txs))}")
    except Exception as ex: print("4. userDetails :", str(ex)[:80])
    time.sleep(1.0)
print("coût : appels", dict(NC))
