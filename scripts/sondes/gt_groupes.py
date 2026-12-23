"""Gestion des meilleurs comptes (23/12, séance ponctuelle voulue par Ramos) — étape 1 : groupes figés par mois.
  python -I gt_groupes.py <dossier des artefacts ch-mois-* et ch-prep du run 51243479424> <out>
OBSERVATION SEULEMENT, aucun verdict. Empreintes seulement, aucune adresse.
- TOP 20 : exactement le classement C-H (mêmes filtres, mêmes mois M−2 et M−1, t du gain net quotidien).
- TÉMOIN : 40 comptes tirés au hasard (graine 20261223) parmi les comptes ACTIFS de la même fenêtre qui passent les seuls
  filtres d'activité (≥ 15 jours actifs, ≥ 30 trades, part faiseur ≤ 60 %, frais > 0, ≤ 500 exécutions/jour, pas un coffre)
  et qui ne sont pas dans le top 20 (aucun filtre de résultat).
- Mois observés : 2026-01 … 2026-12 (déc. = 1–14, tranche réservée après le 14/12 jamais lue)."""
import glob, json, os, sys
import numpy as np, pandas as pd

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
coffres = set(json.load(open(glob.glob(os.path.join(src, "**", "coffres.json"), recursive=True)[0])))
D = pd.concat([pd.read_parquet(f) for f in sorted(glob.glob(os.path.join(src, "**", "jours-*.parquet"), recursive=True))])
D = D[~D.h.isin(coffres)]
D["net"] = D.pnl - D.fee
D["jour"] = pd.to_datetime(D.jour)
TOUS = sorted(D.jour.unique())


def tstat(m):
    m = np.nan_to_num(m, nan=0.0); n = m.shape[1]; sd = m.std(axis=1, ddof=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(sd > 0, m.mean(axis=1) / sd * np.sqrt(n), 0.0)


RNG = np.random.default_rng(20261223)
G = {}
for M in [f"2026-{k:02d}" for k in range(1, 13)]:
    p = pd.Period(M, "M")
    jw = [j for j in TOUS if pd.Period(j, "M") in (p - 2, p - 1)]
    w = D[D.jour.isin(jw)]
    a = w.groupby("h").agg(jact=("jour", "nunique"), net=("net", "sum"), ntr=("ntr", "sum"), nf=("nf", "sum"),
                           usd=("usd", "sum"), mk=("mk", "sum"), fee=("fee", "sum"), best=("best", "max"))
    wk = w.assign(s=w.jour.dt.to_period("W")).groupby(["h", "s"]).net.sum()
    a["wk"] = (wk > 0).groupby(level="h").mean()
    a["nfj"] = a.nf / a.jact
    a["mkp"] = a.mk / a.usd.where(a.usd > 0)
    act = (a.jact >= 15) & (a.ntr >= 30) & (a.mkp <= 0.6) & (a.fee > 0) & (a.nfj <= 500)
    ok = act & (a.wk >= 0.6) & (a.net - a.best > 0) & (a.best < 0.5 * a.net)
    pool = a[ok].copy()
    if len(pool) < 40: print(M, "vivier trop petit"); continue
    m = w[w.h.isin(pool.index)].pivot_table(index="h", columns="jour", values="net", aggfunc="sum").reindex(index=pool.index, columns=jw)
    pool["t"] = tstat(m.values)
    top = list(pool.t.nlargest(20).index)
    cand = sorted(set(a[act].index) - set(top))
    tem = list(RNG.choice(cand, min(40, len(cand)), replace=False))
    G[M] = dict(top=top, temoin=tem)
    print(f"{M} : actifs {int(act.sum())}, vivier {len(pool)}, top {len(top)}, témoin {len(tem)}")
ft = glob.glob(os.path.join(src, "**", "top20.json"), recursive=True)
if ft:
    ref = json.load(open(ft[0]))
    for M in G:
        print(f"contrôle {M} : top 20 identique au classement C-H pour {len(set(G[M]['top']) & set(ref.get(M, [])))}/20")
json.dump(G, open(os.path.join(out, "groupes.json"), "w"))
