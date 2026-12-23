"""D-S (23/12, technicien, proposition) : prépare jours.csv attendu par scripts/rejeu-ds.ts, depuis Reservoir candles_1m.
  python -I ds_prep.py <dossier de sortie>
- jours.csv : coin,t,o,h,l,c,vusd = bougies journalières UTC (dex hyperliquid), vusd = Σ volume × clôture de chaque minute
              (ou la colonne en $ si Reservoir en donne une). Arrêt au 14/12/2026 : la tranche réservée n'est pas lue.
Le funding horaire (funding.csv : coin,t,rate) est préparé à part par le chasseur (fundingHistory, gratuit).
Données publiques Hydromancer Reservoir (CC BY 4.0). Sans base, sans secret, aucune adresse lue."""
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

J = [p for p in tree("candles_1m") if p[-18:-8] <= FIN]
print(f"candles_1m : {len(J)} jours, {J[0][-18:-8]} → {J[-1][-18:-8]}")
K, USD, VOL = [], None, None
for p in J:
    if not dl(p, "/tmp/c.parquet"): print("jour manquant", p[-18:-8]); continue
    cols = pq.read_schema("/tmp/c.parquet").names
    if USD is None and VOL is None:
        USD = next((c for c in ("quote_volume", "volume_usd", "notional", "ntl") if c in cols), None)
        VOL = next((c for c in ("volume", "vlm", "base_volume", "v") if c in cols), None)
        print("colonnes", cols, "→ volume en $ :", USD or f"{VOL} × close")
        if not USD and not VOL: print("ERREUR : aucune colonne de volume"); sys.exit(1)
    k = pq.read_table("/tmp/c.parquet", columns=["minute", "coin", "dex", "open", "high", "low", "close", USD or VOL]).to_pandas()
    k = k[k.dex.astype(str) == "hyperliquid"]
    k = k.assign(coin=k.coin.astype(str), m=pd.to_datetime(k.minute, utc=True)).sort_values(["coin", "m"])
    for c in ("open", "high", "low", "close"): k[c] = k[c].astype(float)
    k["vusd"] = k[USD].astype(float) if USD else k[VOL].astype(float) * k.close
    k["t"] = k.m.dt.floor("D")
    K.append(k.groupby(["coin", "t"]).agg(o=("open", "first"), h=("high", "max"), l=("low", "min"), c=("close", "last"), vusd=("vusd", "sum"), n=("close", "size")).reset_index())
C = pd.concat(K).groupby(["coin", "t"]).agg(o=("o", "first"), h=("h", "max"), l=("l", "min"), c=("c", "last"), vusd=("vusd", "sum"), n=("n", "sum")).reset_index()
C = C[C.n >= 1200].sort_values(["coin", "t"])  # jour à moins de 1 200 minutes sur 1 440 : écarté (trou de données)
print(f"jours.csv : {len(C)} jours-marché, {C.coin.nunique()} marchés, {C.t.min()} → {C.t.max()}")
C["t"] = C.t.dt.strftime("%Y-%m-%d")
C[["coin", "t", "o", "h", "l", "c", "vusd"]].to_csv(os.path.join(out, "jours.csv"), index=False)
print(C[C.coin == "BTC"].head(3).to_string(index=False))
