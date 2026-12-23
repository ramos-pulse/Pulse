"""Gestion des meilleurs comptes — étape 2 : un mois de fills_perp → trades (cycles de position) des comptes suivis.
  python -I gt_mois.py <AAAA-MM> <sha> <groupes.json> <out>
Trade = cycle d'une position (compte, marché) de 0 à 0 (un retournement ferme puis rouvre), reconstruit avec
start_position. Cycles ouverts avant le mois ou encore ouverts à la fin : écartés. Marché principal seulement.
Sortie : <out>/trades-<mois>.parquet (empreinte, groupe, marché, sens, dates, net, tailles, morceaux, renforts…) et
<out>/vol-<mois>.parquet (dernier prix horaire par marché, pour la volatilité). Aucune adresse écrite ni imprimée."""
import json, os, sys, time
import numpy as np, pandas as pd, pyarrow as pa, pyarrow.compute as pc, pyarrow.parquet as pq
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ch_commun import empreinte, jours, telecharger

M, sha, fg, out = sys.argv[1:5]
os.makedirs(out, exist_ok=True)
g = json.load(open(fg)).get(M, {})
GRP = {h: "top" for h in g.get("top", [])}
GRP.update({h: "temoin" for h in g.get("temoin", []) if h not in GRP})
print(f"{M} : top {sum(v == 'top' for v in GRP.values())}, témoin {sum(v == 'temoin' for v in GRP.values())}")
J = [d for d in jours(sha, "fills_perp/hyperliquid") if d.startswith(M)]
COLS = ["coin", "dex", "price", "size", "side", "timestamp", "realized_pnl", "fee", "fee_token", "address", "order_id", "start_position", "crossed"]
F, V, t0 = [], [], time.time()
for i, d in enumerate(J):
    f = f"/tmp/fp_{d}.parquet"
    if not telecharger(sha, f"fills_perp/hyperliquid/fills_perp_hyperliquid_{d}.parquet", f): print("jour manquant", d); continue
    t = pq.read_table(f, columns=COLS, read_dictionary=["coin", "dex", "address", "fee_token", "side"]); os.remove(f)
    for c in ("price", "size", "realized_pnl", "fee", "start_position"):
        t = t.set_column(t.schema.get_field_index(c), c, pc.cast(t[c], pa.float64(), safe=False))
    x = t.to_pandas(); del t
    x = x[(x.dex.astype(str) == "hyperliquid") & ~x.coin.astype(str).str.contains(":")]
    # prix horaire de chaque marché (tous comptes), pour la volatilité au moment de l'entrée
    x["heure"] = pd.to_datetime(x.timestamp, utc=True).dt.floor("h")
    V.append(x.sort_values("timestamp").groupby(["coin", "heure"], observed=True).price.last().reset_index().assign(coin=lambda z: z.coin.astype(str)))
    cats = x.address.cat.categories
    garde = {a: empreinte(a) for a in cats if empreinte(a) in GRP}
    y = x[x.address.isin(list(garde))]
    if len(y):
        F.append(pd.DataFrame(dict(h=y.address.astype(str).map(garde), coin=y.coin.astype(str), ts=pd.to_datetime(y.timestamp, utc=True),
                                   px=y.price, sz=y["size"], sg=np.where(y.side.astype(str).str[0].str.upper() == "B", 1.0, -1.0),
                                   s0=y.start_position, pnl=y.realized_pnl, fee=np.where(y.fee_token.astype(str) == "USDC", y.fee, 0.0),
                                   oid=y.order_id.astype("int64"), tk=y.crossed.astype(bool))))
    print(f"   {d} : {len(y)} exécutions suivies ({time.time() - t0:.0f} s)")
    del x
pd.concat(V).groupby(["coin", "heure"]).price.last().reset_index().to_parquet(os.path.join(out, f"vol-{M}.parquet"), index=False)
X = pd.concat(F).sort_values(["h", "coin", "ts", "oid"], kind="stable") if F else pd.DataFrame()
EPS = 1e-9
T = []
for (h, c), z in (X.groupby(["h", "coin"], sort=False) if len(X) else []):
    cur = None
    for px, sz, sg, s0, pnl, fee, oid, ts, tk in zip(z.px, z.sz, z.sg, z.s0, z.pnl, z.fee, z.oid, z.ts, z.tk):
        s1 = s0 + sg * sz
        flip = abs(s0) > EPS and abs(s1) > EPS and np.sign(s0) != np.sign(s1)
        if cur is not None and abs(s0) > EPS:
            red = abs(s1) < abs(s0) or flip
            cur["pnl"] += pnl; cur["fee"] += fee
            if red:
                cur["ored"].add(oid); cur["nred"] += 1
            else:
                avg = cur["cost"] / cur["q"]
                gagnant = (px - avg) * cur["s"] > 0
                if oid not in cur["oinc"]:
                    cur["renf"] += 1; cur["renf_g"] += int(gagnant); cur["oinc"].add(oid)
                cur["cost"] += px * sz; cur["q"] += sz
            cur["maxn"] = max(cur["maxn"], abs(s1 if not flip else s0) * px)
            if abs(s1) < EPS or flip:
                cur.update(t1=ts, ferme=True)
                T.append(cur); cur = None
                if flip:
                    q = abs(s1)
                    cur = dict(h=h, coin=c, s=float(np.sign(s1)), t0=ts, n0=q * px, cost=q * px, q=q, pnl=0.0, fee=0.0, oinc={oid},
                               ored=set(), nred=0, renf=0, renf_g=0, maxn=q * px, tk0=bool(tk))
        elif abs(s0) < EPS and abs(s1) > EPS:
            cur = dict(h=h, coin=c, s=float(np.sign(s1)), t0=ts, n0=sz * px, cost=sz * px, q=sz, pnl=pnl, fee=fee, oinc={oid},
                       ored=set(), nred=0, renf=0, renf_g=0, maxn=sz * px, tk0=bool(tk))
R = pd.DataFrame([dict(h=k["h"], groupe=GRP[k["h"]], coin=k["coin"], s=k["s"], t0=k["t0"], t1=k["t1"], n0=k["n0"], maxn=k["maxn"],
                       net=k["pnl"] - k["fee"], fee=k["fee"], morceaux=len(k["ored"]), renforts=k["renf"], renforts_gagnant=k["renf_g"],
                       preneur_entree=k["tk0"]) for k in T])
R["mois"] = M
R.to_parquet(os.path.join(out, f"trades-{M}.parquet"), index=False)
if len(R):
    print(f"{M} : {len(R)} trades fermés ; par groupe :", R.groupby("groupe").size().to_dict())
    print(R.groupby("groupe")[["net", "n0", "morceaux", "renforts"]].median().round(2).to_string())
