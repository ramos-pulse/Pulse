"""Sonde 21/12 : quelle part des liquidations le détecteur « hash d'oracle » (méthode market) peut-il voir ?
Sur Reservoir (liquidations, CC BY 4.0) : part « backstop » (non vue) en nombre et en dollars, par mois,
les jours les plus agités, et corrélation horaire market seul / total (le signal de la stratégie est horaire).
Aussi : date de dernière publication de Reservoir (lastModified). Aucune adresse affichée."""
import json, io, urllib.request, collections
import pandas as pd, numpy as np
HF = "https://huggingface.co/api/datasets/Hydromancer/hyperliquid-reservoir"
RAW = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/main/"
def get(url, t=300): return urllib.request.urlopen(url, timeout=t).read()

info = json.loads(get(HF))
print("0. Reservoir lastModified :", info.get("lastModified"), "| sha :", str(info.get("sha"))[:10])
tree = json.loads(get(HF + "/tree/main/liquidations?expand=true"))
files = sorted(f["path"] for f in tree if f["path"].endswith(".parquet"))
print("   fichiers liquidations :", len(files), files[0] if files else "", "→", files[-1] if files else "")
for f in tree[-3:]:
    print("   ", f["path"], f.get("size"), (f.get("lastCommit") or {}).get("date"))

dfs = []
for p in files:
    d = pd.read_parquet(io.BytesIO(get(RAW + p)))
    if not dfs: print("1. colonnes :", list(d.columns)); print(d.head(2).drop(columns=[c for c in d.columns if "user" in c.lower() or "address" in c.lower()], errors="ignore").to_string()[:900])
    dfs.append(d)
df = pd.concat(dfs, ignore_index=True)
df = df[~df.coin.astype(str).str.contains(":")]  # marchés tiers (xyz:…) hors de Pulse
pxc = next(c for c in df.columns if c.lower() in ("px", "price", "mark_px", "fill_px"))
szc = next(c for c in df.columns if c.lower() in ("sz", "size", "fill_sz"))
df["usd"] = df[pxc].astype(float) * df[szc].astype(float).abs()
ts = df.timestamp
df["t"] = pd.to_datetime(ts, unit="ms", utc=True) if pd.api.types.is_numeric_dtype(ts) else pd.to_datetime(ts, utc=True)
# une liquidation = une ligne par exécution ; on garde les deux côtés éventuels : dédoublonnage par tx_hash+coin+px+sz
key = ["coin", "trade_id"] if "trade_id" in df.columns else [c for c in ("tx_hash", "coin", pxc, szc, "timestamp") if c in df.columns]
n0 = len(df); df = df.drop_duplicates(subset=key)
print(f"   lignes (marchés principaux) : {n0} ; après dédoublonnage : {len(df)} ; du {df.t.min()} au {df.t.max()} ; prix×taille en $ ({pxc}×{szc})")
print("   méthodes :", df.liquidation_method.value_counts().to_dict())

m = df.groupby([df.t.dt.strftime("%Y-%m"), "liquidation_method"]).usd.agg(["count", "sum"]).unstack(fill_value=0)
print("2. part backstop par mois (nombre / dollars) :")
for mois, r in m.iterrows():
    cb, cm = r[("count", "backstop")] if ("count", "backstop") in r else 0, r[("count", "market")] if ("count", "market") in r else 0
    ub, um = r[("sum", "backstop")] if ("sum", "backstop") in r else 0, r[("sum", "market")] if ("sum", "market") in r else 0
    print(f"   {mois} : {cb / max(cb + cm, 1):.1%} / {ub / max(ub + um, 1):.1%}  (total {cb + cm:.0f} liq., {(ub + um) / 1e6:.1f} M$)")
tot = df.groupby("liquidation_method").usd.agg(["count", "sum"])
print("   global :", {k: f"{v['count']:.0f} liq., {v['sum'] / 1e6:.1f} M$" for k, v in tot.iterrows()})

j = df.groupby([df.t.dt.date, "liquidation_method"]).usd.sum().unstack(fill_value=0)
j["tot"] = j.sum(axis=1)
print("3. 8 jours les plus agités (M$ ; part backstop en $) :")
for d, r in j.sort_values("tot", ascending=False).head(8).iterrows():
    print(f"   {d} : {r.tot / 1e6:.0f} M$ ; backstop {r.get('backstop', 0) / r.tot:.1%}")

h = df.groupby([df.t.dt.floor("h"), "coin", "liquidation_method"]).usd.sum().unstack(fill_value=0)
h["tot"] = h.sum(axis=1); h["mkt"] = h.get("market", 0)
sp = h[["mkt", "tot"]].rank().corr().iloc[0, 1]
print(f"4. heures×marché avec liquidation : {len(h)} ; corrélation de rang market seul / total : {sp:.3f}")
q = h.tot.quantile(0.99); big = h[h.tot >= q]
print(f"   1 % des heures les plus fortes (≥ {q / 1e6:.2f} M$) : {len(big)} ; part vue (market) médiane {np.median(big.mkt / big.tot):.1%}, p10 {np.quantile(big.mkt / big.tot, .1):.1%}")
r30 = h.reset_index(); top = r30.groupby("coin").tot.sum().nlargest(30).index
s = r30[r30.coin.isin(top)]
print(f"   30 plus gros marchés : part vue en $ {s.mkt.sum() / s.tot.sum():.1%} ; heures où market = 0 mais total > 0 : {(s.mkt == 0).mean():.1%}")
print("unités : $ = prix × taille ; heures UTC (début de l'heure, comme hl_liq)")
