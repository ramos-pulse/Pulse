"""C-J sur Reservoir (23/12, chasseur, « oui » de Ramos) : prépare les deux CSV attendus par scripts/rejeu-cj.ts
(branche proposition/2026-12-23-cj, commit 9963701, réglages figés du technicien, AUCUN changement).
  python -I cj_prep.py <dossier de sortie>
- liq.csv  : coin,t,long_usd,short_usd = exactement la construction de import-reservoir.yml vers hl_liq
             (dex hyperliquid, usd = prix × taille, heure = plancher, « … Long » = longs liquidés).
- c1h.csv  : coin,t,o,h,l,c = bougies 1 h tirées de candles_1m (dex hyperliquid).
Tranche réservée (règle C-G) : rien après le 14/12/2026 n'est lu. Données publiques Hydromancer Reservoir (CC BY 4.0).
Sans base, sans secret, aucune adresse lue."""
import json, os, subprocess, sys, time, urllib.request
import pandas as pd, pyarrow.parquet as pq

out = sys.argv[1]; os.makedirs(out, exist_ok=True)
API = "https://huggingface.co/api/datasets/Hydromancer/hyperliquid-reservoir"
FIN = "2026-12-14"
info = json.load(urllib.request.urlopen(API, timeout=120)); SHA = info["sha"]
RES = f"https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/{SHA}/"
print("Reservoir commit", SHA[:10], "lastModified", info.get("lastModified"))
def tree(p):
    for k in range(4):
        try: return sorted(x["path"] for x in json.load(urllib.request.urlopen(f"{API}/tree/{SHA}/{p}", timeout=120)) if x["type"] == "file" and x["path"].endswith(".parquet"))
        except Exception:
            if k == 3: raise
            time.sleep(10)
def dl(p, f):
    return subprocess.run(["curl", "-sfL", "--retry", "5", "--retry-delay", "10", "-m", "1500", "-o", f, RES + p]).returncode == 0

# Liquidations horaires
Q = []
for p in tree("liquidations"):
    m = p[-15:-8]
    if m > FIN[:7]: continue
    if not dl(p, "/tmp/l.parquet"): print("liquidations manquantes", m); sys.exit(1)
    L = pq.read_table("/tmp/l.parquet", columns=["timestamp", "coin", "dex", "direction", "price", "size"]).to_pandas()
    L = L[L.dex == "hyperliquid"]; L["usd"] = L.price.astype(float) * L["size"].astype(float)
    L["t"] = pd.to_datetime(L.timestamp, utc=True).dt.floor("h"); L = L[L.t < pd.Timestamp(FIN, tz="UTC") + pd.Timedelta(days=1)]
    L["lg"] = L.direction.astype(str).str.endswith("Long")
    L["ul"] = L.usd.where(L.lg, 0.0); L["us"] = L.usd.where(~L.lg, 0.0)
    g = L.groupby(["coin", "t"], observed=True).agg(long_usd=("ul", "sum"), short_usd=("us", "sum")).reset_index()
    Q.append(g); print(f"liquidations {m} : {len(L)} lignes, {len(g)} heures-marché")
Q = pd.concat(Q); Q["coin"] = Q.coin.astype(str)
print(f"liq.csv : {len(Q)} heures-marché, {Q.coin.nunique()} marchés, {Q.t.min()} → {Q.t.max()}")
coins = sorted(Q.coin.unique())

# Bougies 1 h depuis candles_1m
K = []
J = [p for p in tree("candles_1m") if p[-18:-8] <= FIN]
print(f"candles_1m : {len(J)} jours, {J[0][-18:-8]} → {J[-1][-18:-8]}")
for p in J:
    if not dl(p, "/tmp/c.parquet"): print("jour manquant", p[-18:-8]); continue
    k = pq.read_table("/tmp/c.parquet", columns=["minute", "coin", "dex", "open", "high", "low", "close"], filters=[("coin", "in", coins)]).to_pandas()
    k = k[k.dex.astype(str) == "hyperliquid"]
    k = k.assign(coin=k.coin.astype(str), m=pd.to_datetime(k.minute, utc=True)).sort_values(["coin", "m"])
    k["t"] = k.m.dt.floor("h")
    for c in ("open", "high", "low", "close"): k[c] = k[c].astype(float)
    K.append(k.groupby(["coin", "t"]).agg(o=("open", "first"), h=("high", "max"), l=("low", "min"), c=("close", "last")).reset_index())
C = pd.concat(K).drop_duplicates(["coin", "t"]).sort_values(["coin", "t"])
print(f"c1h.csv : {len(C)} bougies, {C.coin.nunique()} marchés, {C.t.min()} → {C.t.max()}")
for d in (Q, C): d["t"] = d.t.dt.strftime("%Y-%m-%d %H:%M:%S+00")
Q[["coin", "t", "long_usd", "short_usd"]].to_csv(os.path.join(out, "liq.csv"), index=False)
C[["coin", "t", "o", "h", "l", "c"]].to_csv(os.path.join(out, "c1h.csv"), index=False)
print(Q.head(3).to_string(index=False)); print(C[C.coin == "BTC"].head(3).to_string(index=False))
