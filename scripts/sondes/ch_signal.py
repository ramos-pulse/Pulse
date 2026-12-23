"""C-H étape 3 : signal « au moins 3 des 20 ouvrent dans le même sens en moins d'1 h » sur le mois M (hors échantillon).
  python -I ch_signal.py <AAAA-MM> <sha> <top20.json> <out>
Top 20 = classement figé sur M−2 et M−1 (étape 2). Ouverture = direction Open Long / Open Short, ou retournement.
Un signal par marché et par sens au plus toutes les 60 min. Entrée à l'ouverture de la minute qui suit l'exécution du
3e compte (candles_1m), sortie à +60, +120, +240 min. Rendement brut signé, sans frais (critère : ≥ 0,30 % à 2 h)."""
import json, os, sys
from collections import deque
import numpy as np, pandas as pd, pyarrow.parquet as pq
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ch_commun import empreinte, jours, telecharger

M, sha, ftop, out = sys.argv[1:5]
os.makedirs(out, exist_ok=True)
top = set(json.load(open(ftop)).get(M, []))
print(f"{M} : top 20 figé = {len(top)} empreintes")
J = [d for d in jours(sha, "fills_perp/hyperliquid") if d.startswith(M)]
SENS = {"Open Long": 1, "Short > Long": 1, "Open Short": -1, "Long > Short": -1}
op = []
for d in J:
    f = f"/tmp/fp_{d}.parquet"
    if not telecharger(sha, f"fills_perp/hyperliquid/fills_perp_hyperliquid_{d}.parquet", f): print("jour manquant", d); continue
    t = pq.read_table(f, columns=["coin", "dex", "timestamp", "direction", "address"], read_dictionary=["coin", "dex", "direction", "address"]); os.remove(f)
    x = t.to_pandas(); del t
    if d == J[0]: print("   directions :", x.direction.astype(str).value_counts().head(8).to_dict())
    cats = x.address.cat.categories
    garde = [a for a in cats if empreinte(a) in top]
    x = x[x.address.isin(garde) & (x.dex.astype(str) == "hyperliquid") & ~x.coin.astype(str).str.contains(":")]
    x = x.assign(direction=x.direction.astype(str).str.strip().str.title()); x = x[x.direction.isin(SENS)]
    if len(x):
        op.append(pd.DataFrame(dict(h=x.address.astype(str).map(empreinte), coin=x.coin.astype(str),
                                    ts=pd.to_datetime(x.timestamp, utc=True), s=x.direction.map(SENS))))
    print(f"   {d} : {len(x)} ouvertures du top 20")
O = pd.concat(op).sort_values("ts") if op else pd.DataFrame(columns=["h", "coin", "ts", "s"])
ev = []
for (c, s), g in O.groupby(["coin", "s"]):
    q, last = deque(), None
    for h, ts in zip(g.h, g.ts):
        q.append((ts, h))
        while q and ts - q[0][0] > pd.Timedelta(minutes=60): q.popleft()
        if len({k for _, k in q}) >= 3 and (last is None or ts - last >= pd.Timedelta(minutes=60)):
            ev.append(dict(coin=c, s=int(s), ts=ts)); last = ts
E = pd.DataFrame(ev)
print(f"{M} : {len(O)} ouvertures, {len(E)} signaux")
if len(E):
    E["entree"] = E.ts.dt.floor("min") + pd.Timedelta(minutes=1)
    besoin = sorted({str(d.date()) for t in E.entree for d in (t, t + pd.Timedelta(minutes=245))})
    cj = set(jours(sha, "candles_1m"))
    K = []
    for d in besoin:
        if d not in cj: continue
        f = f"/tmp/c1m_{d}.parquet"
        if not telecharger(sha, f"candles_1m/candles_1m_{d}.parquet", f): continue
        k = pq.read_table(f, columns=["minute", "coin", "dex", "open", "close"], filters=[("coin", "in", sorted(E.coin.unique()))]).to_pandas(); os.remove(f)
        k = k[k.dex.astype(str) == "hyperliquid"]
        K.append(pd.DataFrame(dict(coin=k.coin.astype(str), m=pd.to_datetime(k.minute, utc=True), o=k.open.astype(float), c=k.close.astype(float))))
    K = pd.concat(K).drop_duplicates(["coin", "m"]).sort_values("m") if K else pd.DataFrame(columns=["coin", "m", "o", "c"])
    P = {c: g.set_index("m") for c, g in K.groupby("coin")}

    def prix_entree(c, t):
        g = P.get(c)
        if g is None: return np.nan
        g = g.loc[t:t + pd.Timedelta(minutes=5)]
        return float(g.o.iloc[0]) if len(g) else np.nan

    def prix_sortie(c, t):
        g = P.get(c)
        if g is None: return np.nan
        g = g.loc[t - pd.Timedelta(minutes=10):t]
        return float(g.o.iloc[-1]) if len(g) and g.index[-1] == t else (float(g.c.iloc[-1]) if len(g) else np.nan)

    E["px"] = [prix_entree(c, t) for c, t in zip(E.coin, E.entree)]
    for mn in (60, 120, 240):
        E[f"r{mn}"] = [s * (prix_sortie(c, t + pd.Timedelta(minutes=mn)) / p - 1) for c, t, s, p in zip(E.coin, E.entree, E.s, E.px)]
    E["retard_min"] = (E.entree - E.ts).dt.total_seconds() / 60
E["mois"] = M
E.to_parquet(os.path.join(out, f"signal-{M}.parquet"), index=False)
if len(E): print(E[["r60", "r120", "r240"]].describe().round(4).to_string())
