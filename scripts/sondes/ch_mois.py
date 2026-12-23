"""C-H étape 1 : un mois de Reservoir fills_perp → statistiques quotidiennes par compte (empreinte) + contrôle C-I.
  python -I ch_mois.py <AAAA-MM> <sha> <out>
Sorties : <out>/jours-<mois>.parquet (h, jour, pnl, fee, nf, usd, mk, ntr, best)
          <out>/ci-<mois>.parquet   (coin, heure, achat, vente, px) : flux preneur horaire et dernier prix
Marché principal seulement (dex hyperliquid, pas de « : »). Frais comptés en USDC seulement."""
import os, sys, time
import numpy as np, pandas as pd, pyarrow as pa, pyarrow.compute as pc, pyarrow.parquet as pq
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ch_commun import empreinte, jours, telecharger

mois, sha, out = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(out, exist_ok=True)
J = [d for d in jours(sha, "fills_perp/hyperliquid") if d.startswith(mois)]
print(f"{mois} : {len(J)} jours publiés")
COLS = ["coin", "dex", "price", "size", "side", "timestamp", "realized_pnl", "fee", "fee_token", "address", "crossed", "order_id"]
H = {}
parts, cis, t0 = [], [], time.time()
for i, d in enumerate(J):
    f = f"/tmp/fp_{d}.parquet"
    if not telecharger(sha, f"fills_perp/hyperliquid/fills_perp_hyperliquid_{d}.parquet", f):
        print("jour manquant", d); continue
    t = pq.read_table(f, columns=COLS, read_dictionary=["coin", "dex", "address", "fee_token", "side"]); os.remove(f)
    for c in ("price", "size", "realized_pnl", "fee"):
        t = t.set_column(t.schema.get_field_index(c), c, pc.cast(t[c], pa.float64(), safe=False))
    x = t.to_pandas(); del t
    if i == 0:
        print("   dex :", x.dex.astype(str).value_counts().head(4).to_dict(), "; fee_token :", x.fee_token.astype(str).value_counts().head(4).to_dict(),
              "; side :", x.side.astype(str).value_counts().to_dict())
    n0 = len(x)
    x = x[(x.dex.astype(str) == "hyperliquid") & ~x.coin.astype(str).str.contains(":")]
    cats = x.address.cat.categories if hasattr(x.address, "cat") else pd.Index(x.address.unique())
    for a in cats:
        if a not in H: H[a] = empreinte(a)
    x["h"] = x.address.astype(str).map(H)
    x["usd"] = x.price * x["size"]
    x["fu"] = np.where(x.fee_token.astype(str) == "USDC", x.fee, 0.0)
    x["mk"] = np.where(~x.crossed.astype(bool), x.usd, 0.0)
    g = x.groupby("h").agg(pnl=("realized_pnl", "sum"), fee=("fu", "sum"), nf=("usd", "size"), usd=("usd", "sum"), mk=("mk", "sum"))
    cl = x[x.realized_pnl != 0].groupby(["h", "coin", "order_id"], observed=True).agg(p=("realized_pnl", "sum"), f=("fu", "sum"))
    cl["net"] = cl.p - cl.f
    tr = cl.groupby(level="h").agg(ntr=("net", "size"), best=("net", "max"))
    g = g.join(tr).fillna({"ntr": 0, "best": 0.0}).reset_index()
    g["jour"] = d
    parts.append(g)
    # C-I : flux preneur horaire par marché (une ligne preneur par trade) et dernier prix de l'heure
    x["heure"] = pd.to_datetime(x.timestamp, utc=True).dt.floor("h")
    tk = x[x.crossed.astype(bool)]
    s = tk.side.astype(str).str[0].str.upper()
    tk = tk.assign(achat=np.where(s == "B", tk.usd, 0.0), vente=np.where(s.isin(["A", "S"]), tk.usd, 0.0))
    ci = tk.groupby(["coin", "heure"], observed=True).agg(achat=("achat", "sum"), vente=("vente", "sum"))
    px = x.sort_values("timestamp").groupby(["coin", "heure"], observed=True).price.last().rename("px")
    ci = ci.join(px, how="outer").reset_index(); ci["coin"] = ci.coin.astype(str)
    cis.append(ci)
    print(f"   {d} : {n0} lignes, {len(x)} marché principal, {len(g)} comptes ({time.time() - t0:.0f} s)")
    del x, tk
if parts:
    pd.concat(parts).to_parquet(os.path.join(out, f"jours-{mois}.parquet"), index=False)
    pd.concat(cis).to_parquet(os.path.join(out, f"ci-{mois}.parquet"), index=False)
print(f"{mois} : fini, {len(parts)}/{len(J)} jours, {len(H)} comptes distincts")
