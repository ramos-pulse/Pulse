"""Sonde 21/12 (bis) : la sonde directe du 21/12 06:58–07:28 UTC n'a repéré AUCUNE liquidation en 30 min.
A. Est-ce plausible ? Reservoir déc. 2026 : liquidations « market » (marchés principaux) par fenêtre de 30 min,
   part des fenêtres à zéro, et lundis 06:30–07:30 UTC.
B. Le mécanisme se généralise-t-il ? txDetails (explorateur public) sur 80 liquidations market tirées au hasard
   en nov.–déc. 2026 : type d'action de la transaction. Aucune adresse affichée."""
import json, io, time, random, collections, urllib.request
import pandas as pd
RAW = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/liquidations/"
EXP = "https://rpc.hyperliquid.xyz/explorer"
def post(url, body):
    r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=20))
cols = ["coin", "timestamp", "tx_hash", "liquidation_method", "price", "size"]
df = pd.concat([pd.read_parquet(io.BytesIO(urllib.request.urlopen(RAW + f"liquidations_2026-{m}.parquet", timeout=300).read()), columns=cols) for m in ("11", "12")])
df = df[(df.liquidation_method == "market") & ~df.coin.astype(str).str.contains(":")]
df["t"] = pd.to_datetime(df.timestamp, utc=True)
d = df[df.t >= "2026-12-01"]
ev = d.drop_duplicates("tx_hash")
w = ev.groupby(ev.t.dt.floor("30min")).size().reindex(pd.date_range("2026-12-01", "2026-12-14 23:30", freq="30min", tz="UTC"), fill_value=0)
print(f"A. déc. (1–14) : transactions de liquidation market par 30 min : médiane {w.median():.0f}, p10 {w.quantile(.1):.0f}, part des fenêtres à 0 : {(w == 0).mean():.1%}")
lu = w[(w.index.dayofweek == 0) & (w.index.hour.isin([6, 7]))]
print(f"   lundis 06:00–08:00 UTC : {lu.to_dict() if len(lu) < 12 else lu.describe().to_dict()}")
print(f"   exécutions (lignes) par 30 min : médiane {d.groupby(d.t.dt.floor('30min')).size().median():.0f}")
hs = ev[ev.t >= "2026-11-01"].tx_hash.tolist() + df[df.t < "2026-12-01"].drop_duplicates("tx_hash").tx_hash.tolist()
random.seed(21); sample = random.sample(sorted(set(hs)), 80)
types = collections.Counter()
for h in sample:
    try:
        r = post(EXP, {"type": "txDetails", "hash": h}); tx = r.get("tx", r)
        types[(tx.get("action") or {}).get("type", "?")] += 1
    except Exception as e: types["erreur " + str(e)[:30]] += 1
    time.sleep(1.5)
print("B. type d'action, 80 liquidations market au hasard (nov.–déc.) :", dict(types))
