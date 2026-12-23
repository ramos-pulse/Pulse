"""C-H étape 2 : classement figé et persistance en validation glissante, puis contrôle C-I.
  python -I ch_classement.py <dossier des artefacts> <out>
RÉGLAGES FIGÉS AVANT DE REGARDER (brainstorming 2 du 22/12, un seul essai) :
- mois testés M = 2026-01 … 2026-12 (déc. = 1–14) ; classement sur les mois civils M−2 et M−1 (≈ 60 j ; pour janvier :
  18/11–31/12/2025, seul historique publié) ; mesure sur M seulement.
- filtres sur la fenêtre : ≥ 15 jours actifs, ≥ 30 trades (ordres de fermeture), part faiseur ≤ 60 % du volume, frais > 0,
  ≤ 500 exécutions par jour actif, ≥ 60 % de semaines gagnantes (semaines actives), gain net > 0 sans le meilleur trade,
  meilleur trade < 50 % du gain ; coffres exclus (liste publique stats-data, par empreinte).
- classement : t de Student du gain net quotidien (jours civils de la fenêtre, 0 si inactif) ; top 20.
- mesure sur M : moyenne, sur les 20, du t du gain net quotidien de M (jours civils, 0 si inactif).
- hasard : 1 000 tirages de 20 comptes parmi ceux qui passent les mêmes filtres (graine 20261223).
- mois réussi si la mesure du top 20 dépasse le 95e centile du hasard. REJET si moins de 8 mois sur 12.
Écart au plan, déclaré avant le run : durée de détention médiane et position oscillant autour de zéro non mesurées
(remplacées par les filtres faiseur, frais et exécutions/jour)."""
import glob, json, os, sys
import numpy as np, pandas as pd

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
coffres = set(json.load(open(glob.glob(os.path.join(src, "**", "coffres.json"), recursive=True)[0])))
fj = sorted(glob.glob(os.path.join(src, "**", "jours-*.parquet"), recursive=True))
D = pd.concat([pd.read_parquet(f) for f in fj])
print(f"fichiers mois : {len(fj)} ; lignes compte×jour : {len(D)} ; comptes : {D.h.nunique()} ; jours : {D.jour.nunique()} ({D.jour.min()} → {D.jour.max()})")
D = D[~D.h.isin(coffres)]
D["net"] = D.pnl - D.fee
D["jour"] = pd.to_datetime(D.jour)
TOUS = sorted(D.jour.unique())


def net(idx, cols):
    """Matrice compte × jour du gain net (NaN = inactif), limitée aux comptes et jours demandés."""
    w = D[D.h.isin(idx) & D.jour.isin(cols)]
    return w.pivot_table(index="h", columns="jour", values="net", aggfunc="sum").reindex(index=idx, columns=cols)


def tstat(m):
    m = np.nan_to_num(m, nan=0.0)
    n = m.shape[1]
    sd = m.std(axis=1, ddof=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(sd > 0, m.mean(axis=1) / sd * np.sqrt(n), 0.0)


def fenetre(jw):
    w = D[D.jour.isin(jw)]
    a = w.groupby("h").agg(jact=("jour", "nunique"), net=("net", "sum"), ntr=("ntr", "sum"), nf=("nf", "sum"),
                           usd=("usd", "sum"), mk=("mk", "sum"), fee=("fee", "sum"), best=("best", "max"))
    wk = w.assign(s=w.jour.dt.to_period("W")).groupby(["h", "s"]).net.sum()
    a["wk"] = (wk > 0).groupby(level="h").mean()
    a["nfj"] = a.nf / a.jact
    a["mkp"] = a.mk / a.usd.where(a.usd > 0)
    ok = ((a.jact >= 15) & (a.ntr >= 30) & (a.mkp <= 0.6) & (a.fee > 0) & (a.nfj <= 500) & (a.wk >= 0.6)
          & (a.net - a.best > 0) & (a.best < 0.5 * a.net))
    pool = a[ok].copy()
    pool["t"] = tstat(net(pool.index, jw).values)
    return a, pool


RNG = np.random.default_rng(20261223)
res, top = [], {}
for M in [f"2026-{k:02d}" for k in range(1, 13)]:
    p = pd.Period(M, "M")
    jw = [j for j in TOUS if pd.Period(j, "M") in (p - 2, p - 1)]
    jm = [j for j in TOUS if pd.Period(j, "M") == p]
    if not jm or not jw: print(M, ": données absentes"); continue
    a, pool = fenetre(jw)
    if len(pool) < 40: print(M, ": vivier trop petit", len(pool)); continue
    t20 = pool.t.nlargest(20).index
    NM = net(pool.index, jm)
    tm = pd.Series(tstat(NM.values), index=pool.index)
    nm = NM.sum(axis=1)
    v = tm.values
    draws = np.array([v[RNG.choice(len(v), 20, replace=False)].mean() for _ in range(1000)])
    m20 = tm[t20].mean()
    p95 = np.percentile(draws, 95)
    r = dict(mois=M, jours_fenetre=len(jw), jours_mesure=len(jm), comptes_actifs=int(len(a)), vivier=int(len(pool)),
             t_top20_fenetre=round(float(pool.t[t20].mean()), 2), mesure_top20=round(float(m20), 3),
             hasard_mediane=round(float(np.median(draws)), 3), hasard_p95=round(float(p95), 3),
             centile=round(float((draws < m20).mean() * 100), 1), reussi=bool(m20 > p95),
             gain_top20_usd=round(float(nm[t20].sum())), gagnants_top20=int((nm[t20] > 0).sum()),
             gagnants_vivier_pct=round(float((nm > 0).mean() * 100), 1))
    res.append(r); top[M] = list(t20)
    print(json.dumps(r, ensure_ascii=False))
ok = sum(r["reussi"] for r in res)
verdict = "PASSE" if ok >= 8 else "REJET"
print(f"PERSISTANCE C-H : {ok}/{len(res)} mois au-dessus du 95e centile du hasard → {verdict} (seuil 8/12)")
json.dump(dict(mois=res, reussis=ok, verdict=verdict), open(os.path.join(out, "persistance.json"), "w"), ensure_ascii=False, indent=1)
json.dump(top, open(os.path.join(out, "top20.json"), "w"))

# Contrôle C-I (aucune décision) : déséquilibre preneur de l'heure h contre le rendement h → h+1, 30 marchés les plus actifs
fc = sorted(glob.glob(os.path.join(src, "**", "ci-*.parquet"), recursive=True))
C = pd.concat([pd.read_parquet(f) for f in fc]).groupby(["coin", "heure"]).agg(achat=("achat", "sum"), vente=("vente", "sum"), px=("px", "last")).reset_index()
vol = C.groupby("coin")[["achat", "vente"]].sum().sum(axis=1).nlargest(30).index
C = C[C.coin.isin(vol)].sort_values(["coin", "heure"])
C["I"] = (C.achat - C.vente) / (C.achat + C.vente).where(C.achat + C.vente > 0)
C["suiv"] = C.groupby("coin").heure.shift(-1)
C["r1"] = C.groupby("coin").px.shift(-1) / C.px - 1
C = C[(C.suiv - C.heure) == pd.Timedelta(hours=1)].dropna(subset=["I", "r1"])
C["mois"] = pd.to_datetime(C.heure).dt.strftime("%Y-%m")
lig = []
for m, g in C.groupby("mois"):
    q = g.I.rank(pct=True)
    lig.append(dict(mois=m, heures=len(g), spearman=round(float(g.I.rank().corr(g.r1.rank())), 3),
                    ecart_deciles_pb=round(float((g.r1[q > 0.9].mean() - g.r1[q <= 0.1].mean()) * 1e4), 1)))
    print("C-I", json.dumps(lig[-1]))
rho = C.I.rank().corr(C.r1.rank())
print(f"C-I global : spearman {rho:.3f} sur {len(C)} heures-marché")
json.dump(lig, open(os.path.join(out, "ci.json"), "w"), indent=1)
# 23/12 (correction) : contrôle bloquant. Les artefacts du run 51240580905 (code d'avant f502371) n'ont que side « A »
# compté en vente → vente = 0 partout → I = 1 constant → rang constant → NaN. Un tel run doit échouer, pas conclure.
nv = int(C.I.nunique()) if len(C) else 0
if len(C) == 0 or not np.isfinite(rho) or nv < 3 or float(C.vente.sum()) <= 0:
    print(f"::error::C-I invalide : {len(C)} heures, {nv} valeurs distinctes de I, vente totale {float(C.vente.sum()) if len(C) else 0:.0f} $ (artefacts repris d'un code ancien ?)")
    sys.exit(1)
