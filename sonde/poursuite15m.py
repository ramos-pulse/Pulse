"""Chasseur (23/12, séance ponctuelle, « pas de poursuite ») : bougies 15 min reconstruites depuis Hydromancer Reservoir candles_1m
(CC BY 4.0), sur la période AVANT la fenêtre de 52 jours déjà lue par le rejeu (coupure exclusive CUT). Aucune base, aucun secret,
aucune adresse. Regroupement identique à scripts/reservoir15m.py (premier open, plus haut, plus bas, dernier close, somme des volumes,
dex hyperliquid, perps). Tranche sans échange = close d'avant, volume 0. Sortie : <out>/<COIN>-15m.json = [{t,o,h,l,c,v}] (format
rejeu-entrees --bougies). Marchés : les N plus échangés (volume × close, période lue) + ceux de EXTRA.
  python -I poursuite15m.py <out> <CUT AAAA-MM-JJ> <N> <EXTRA séparés par des virgules>"""
import json, os, subprocess, sys, time, urllib.request
import pandas as pd, pyarrow.parquet as pq

out, CUT, N = sys.argv[1], sys.argv[2], int(sys.argv[3])
EXTRA = [c for c in (sys.argv[4] if len(sys.argv) > 4 else "").split(",") if c]
os.makedirs(out, exist_ok=True)
API = "https://huggingface.co/api/datasets/Hydromancer/hyperliquid-reservoir"
info = json.load(urllib.request.urlopen(API, timeout=120)); SHA = info["sha"]
RES = f"https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/{SHA}/"
print("Reservoir commit", SHA[:10], "lastModified", info.get("lastModified"))
tree = json.load(urllib.request.urlopen(f"{API}/tree/{SHA}/candles_1m", timeout=120))
J = sorted(x["path"] for x in tree if x["type"] == "file" and x["path"].endswith(".parquet") and x["path"][-18:-8] < CUT)
print(f"candles_1m lus : {len(J)} jours, {J[0][-18:-8]} → {J[-1][-18:-8]} (coupure exclusive {CUT})")
EPOCH = pd.Timestamp(0, tz="UTC"); CUTMS = int((pd.Timestamp(CUT, tz="UTC") - EPOCH) // pd.Timedelta(milliseconds=1))
G, miss = [], []
for p in J:
    ok = False
    for k in range(3):
        if subprocess.run(["curl", "-sfL", "--retry", "5", "--retry-delay", "10", "-m", "1500", "-o", "/tmp/c.parquet", RES + p]).returncode == 0: ok = True; break
        time.sleep(15)
    if not ok: miss.append(p[-18:-8]); continue
    t = pq.read_table("/tmp/c.parquet", columns=["minute", "coin", "dex", "asset_class", "open", "high", "low", "close", "volume"]).to_pandas()
    t = t[t.dex.astype(str) == "hyperliquid"]
    if t.asset_class.astype(str).str.contains("perp", case=False).any(): t = t[t.asset_class.astype(str).str.contains("perp", case=False)]
    for c in ("open", "high", "low", "close", "volume"): t[c] = t[c].astype(float)
    ms = (pd.to_datetime(t.minute, utc=True) - EPOCH) // pd.Timedelta(milliseconds=1)
    t = t.assign(coin=t.coin.astype(str), ms=ms.astype("int64"), t=(ms // 900_000 * 900_000).astype("int64"), vusd=t.volume * t.close).sort_values("ms")
    G.append(t.groupby(["coin", "t"]).agg(o=("open", "first"), h=("high", "max"), l=("low", "min"), c=("close", "last"), v=("volume", "sum"), vusd=("vusd", "sum")).reset_index())
print("jours manquants :", len(miss), miss[:10])
A = pd.concat(G).groupby(["coin", "t"]).agg(o=("o", "first"), h=("h", "max"), l=("l", "min"), c=("c", "last"), v=("v", "sum"), vusd=("vusd", "sum")).reset_index()
A = A[A.t < CUTMS]
vol = A.groupby("coin").vusd.sum().sort_values(ascending=False)
coins = [c for c in vol.index if c != "XMR"][:N] + [c for c in EXTRA if c in vol.index and c not in vol.index[:N]]
print("absents de Reservoir :", [c for c in EXTRA if c not in vol.index])
print(f"marchés : {len(coins)} → {','.join(coins)}")
tot = 0
for c in coins:
    x = A[A.coin == c].sort_values("t").set_index("t")[["o", "h", "l", "c", "v"]]
    idx = pd.RangeIndex(int(x.index.min()), CUTMS, 900_000)
    x = x.reindex(idx); gaps = int(x.c.isna().sum())
    x["c"] = x.c.ffill()
    for k in ("o", "h", "l"): x[k] = x[k].fillna(x.c)
    x["v"] = x.v.fillna(0.0)
    x = x.reset_index().rename(columns={"index": "t"})
    rows = [{"t": int(r.t), "o": float(r.o), "h": float(r.h), "l": float(r.l), "c": float(r.c), "v": float(r.v)} for r in x.itertuples()]
    json.dump(rows, open(os.path.join(out, f"{c}-15m.json"), "w"), separators=(",", ":"))
    tot += len(rows)
    print(f"{c} : {len(rows)} bougies, {pd.to_datetime(rows[0]['t'], unit='ms')} → {pd.to_datetime(rows[-1]['t'], unit='ms')}, tranches remplies {gaps} ({100*gaps/len(rows):.1f} %)")
open(os.path.join(out, "LISEZMOI.txt"), "w").write(f"Reservoir {SHA} ; candles_1m < {CUT} ; {len(J)} jours ; manquants {miss}\nFormat : <COIN>-15m.json = [{{t,o,h,l,c,v}}], t = ouverture en ms UTC ; tranche sans échange = close d'avant, v = 0.\nSource : Hydromancer Reservoir, CC BY 4.0.\n")
print("total bougies :", tot); print("exemple BTC :", json.load(open(os.path.join(out, "BTC-15m.json")))[:2] if "BTC" in coins else "-")
