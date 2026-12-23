"""C-H ESSAI 2 (23/12, séance ponctuelle voulue par Ramos, « oui » 09:41) — réglages figés AVANT tout calcul.
  python -I ch_signal2.py <AAAA-MM> <sha> <top20.json> <out>
Même classement (top 20 figé sur M−2, M−1) et même signal que l'essai 1 : au moins 3 des 20 ouvrent dans le même sens en
moins d'1 h, un signal par marché et par sens au plus toutes les 60 min.
Changements de l'essai 2 (et rien d'autre) :
- entrée en ordre FAISEUR au prix C = clôture de l'heure civile du signal (clôture de la dernière minute de cette heure) ;
  l'ordre vit l'heure suivante (H+1:00 → H+1:59) ; exécuté seulement si le prix TRAVERSE C (achat : plus bas < C ;
  vente : plus haut > C ; hypothèse prudente, toucher ne suffit pas) ; sinon pas de trade, compté « non exécuté » ;
- tenue 12 h depuis la minute d'exécution, sortie au marché (ouverture de la minute fill + 720 min) ;
- pas d'autre filtre. Les frais (faiseur 0,015 % + preneur 0,045 %, ×2 = 0,12 %) sont appliqués dans ch_verdict2.py."""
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
print(f"{M} : {len(O)} ouvertures, {len(E)} signaux (essai 2)")
if len(E):
    E["H"] = E.ts.dt.floor("h")
    besoin = sorted({str(d.date()) for t in E.H for d in (t, t + pd.Timedelta(hours=15))})
    cj = set(jours(sha, "candles_1m"))
    K = []
    for d in besoin:
        if d not in cj: continue
        f = f"/tmp/c1m_{d}.parquet"
        if not telecharger(sha, f"candles_1m/candles_1m_{d}.parquet", f): continue
        k = pq.read_table(f, columns=["minute", "coin", "dex", "open", "high", "low", "close"], filters=[("coin", "in", sorted(E.coin.unique()))]).to_pandas(); os.remove(f)
        k = k[k.dex.astype(str) == "hyperliquid"]
        K.append(pd.DataFrame(dict(coin=k.coin.astype(str), m=pd.to_datetime(k.minute, utc=True), o=k.open.astype(float),
                                   hi=k.high.astype(float), lo=k.low.astype(float), c=k.close.astype(float))))
    K = pd.concat(K).drop_duplicates(["coin", "m"]).sort_values("m") if K else pd.DataFrame(columns=["coin", "m", "o", "hi", "lo", "c"])
    P = {c: g.set_index("m") for c, g in K.groupby("coin")}
    H1 = pd.Timedelta(hours=1)
    rows = []
    for c, s, H in zip(E.coin, E.s, E.H):
        g = P.get(c)
        px = sortie = np.nan; fill = pd.NaT; ex = False
        if g is not None:
            h = g.loc[H:H + H1 - pd.Timedelta(minutes=1)]
            if len(h) and h.index[-1] >= H + pd.Timedelta(minutes=50):
                px = float(h.c.iloc[-1])
                n = g.loc[H + H1:H + 2 * H1 - pd.Timedelta(minutes=1)]
                hit = n[(n.lo < px)] if s > 0 else n[(n.hi > px)]
                if len(hit):
                    ex = True; fill = hit.index[0]
                    t = fill + pd.Timedelta(minutes=720)
                    z = g.loc[t - pd.Timedelta(minutes=10):t]
                    sortie = float(z.o.iloc[-1]) if len(z) and z.index[-1] == t else (float(z.c.iloc[-1]) if len(z) else np.nan)
        rows.append(dict(px=px, execute=ex, fill=fill, sortie=sortie))
    R_ = pd.DataFrame(rows, index=E.index)
    E = pd.concat([E, R_], axis=1)
    E["fill"] = pd.to_datetime(E.fill, utc=True); E["entree"] = E.fill
    E["r720"] = E.s * (E.sortie / E.px - 1)
    E["attente_min"] = (E.fill - (E.H + H1)).dt.total_seconds() / 60
E["mois"] = M
E.to_parquet(os.path.join(out, f"signal-{M}.parquet"), index=False)
if len(E):
    v = E.px.notna()
    print(f"{M} : prix C connu {int(v.sum())}/{len(E)}, exécutés {int(E.execute.sum())} ({E.execute[v].mean() * 100:.0f} %)")
    print(E.loc[E.execute, ["r720", "attente_min"]].describe().round(4).to_string())
