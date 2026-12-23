"""Gestion des meilleurs comptes — étape 3 : synthèse descriptive top 20 contre témoin (aucun verdict).
  python -I gt_synthese.py <dossier des artefacts gt-mois-*>
Unité de comparaison : compte × mois avec au moins 10 trades fermés. Médianes par groupe + test de Mann-Whitney."""
import glob, os, sys
import numpy as np, pandas as pd
from scipy.stats import mannwhitneyu, spearmanr

src = sys.argv[1]
R = pd.concat([pd.read_parquet(f) for f in sorted(glob.glob(os.path.join(src, "**", "trades-*.parquet"), recursive=True))])
P = pd.concat([pd.read_parquet(f) for f in sorted(glob.glob(os.path.join(src, "**", "vol-*.parquet"), recursive=True))])
P = P.groupby(["coin", "heure"]).price.last().reset_index().sort_values(["coin", "heure"])
P["r"] = np.log(P.price).groupby(P.coin).diff()
P["vol24"] = P.groupby("coin").r.transform(lambda s: s.rolling(24, min_periods=12).std().shift(1))
R["heure"] = R.t0.dt.floor("h")
R = R.merge(P[["coin", "heure", "vol24"]], on=["coin", "heure"], how="left")
R["dur_h"] = (R.t1 - R.t0).dt.total_seconds() / 3600
R["gagne"] = R.net > 0
R["bp"] = R.net / R.maxn * 1e4
R["hu"] = R.t0.dt.hour
R = R.sort_values(["h", "mois", "t0"]).reset_index(drop=True)
print(f"trades fermés : {len(R)} ; par groupe : {R.groupby('groupe').size().to_dict()} ; comptes×mois : {R.groupby(['groupe']).apply(lambda z: z[['h','mois']].drop_duplicates().shape[0]).to_dict()}")


def couverture(z):
    """Part des trades ouverts alors que le compte tient une position OPPOSÉE sur un autre marché (tous / BTC-ETH-SOL)."""
    t0, t1, s, c = z.t0.values, z.t1.values, z.s.values, z.coin.values
    a = b = 0
    maj = {"BTC", "ETH", "SOL"}
    for i in range(len(z)):
        m = (t0 < t0[i]) & (t1 > t0[i]) & (s != s[i]) & (c != c[i])
        a += bool(m.any())
        if c[i] in maj: b += bool((m & np.isin(c, list(maj))).any())
    return a / len(z), b / max(1, int(np.isin(c, list(maj)).sum()))


L = []
for (h, mo), z in R.groupby(["h", "mois"]):
    if len(z) < 10: continue
    w, l = z[z.gagne], z[~z.gagne]
    med = z.n0.median()
    zn = z.n0 / med if med > 0 else z.n0 * np.nan
    prev = z.sort_values("t1")
    # résultat du dernier trade FERMÉ avant chaque entrée
    idx = np.searchsorted(prev.t1.values, z.t0.values, side="left") - 1
    pw = np.where(idx >= 0, prev.gagne.values[np.clip(idx, 0, None)], np.nan)
    aw, al = zn[pw == 1].mean(), zn[pw == 0].mean()
    vv = z.dropna(subset=["vol24"])
    rho = spearmanr(vv.n0, vv.vol24).statistic if len(vv) >= 10 and vv.vol24.nunique() > 2 else np.nan
    cv, cvm = couverture(z)
    L.append(dict(h=h, mois=mo, groupe=z.groupe.iloc[0], n=len(z),
                  reussite=z.gagne.mean(), gain_perte=(w.net.mean() / -l.net.mean()) if len(w) and len(l) and l.net.mean() < 0 else np.nan,
                  pf=(w.net.sum() / -l.net.sum()) if len(l) and l.net.sum() < 0 else np.nan, bp_med=z.bp.median(),
                  dur_g=w.dur_h.median(), dur_p=l.dur_h.median(), dur_rapport=(l.dur_h.median() / w.dur_h.median()) if len(w) and len(l) and w.dur_h.median() > 0 else np.nan,
                  perdants_1h=(l.dur_h < 1).mean() if len(l) else np.nan, gagnants_1h=(w.dur_h < 1).mean() if len(w) else np.nan,
                  taille_apres_gain=aw, taille_apres_perte=al, taille_rapport=aw / al if al and al > 0 else np.nan, rho_taille_vol=rho,
                  une_fois=(z.morceaux <= 1).mean(), avec_renfort=(z.renforts > 0).mean(),
                  renfort_gagnant=z.renforts_gagnant.sum() / z.renforts.sum() if z.renforts.sum() else np.nan,
                  pire_perte_pct_taille=-z.net.min() / med * 100 if med > 0 else np.nan, perte_med_bp=-l.bp.median() if len(l) else np.nan,
                  couverture=cv, couverture_maj=cvm, preneur_entree=z.preneur_entree.mean(),
                  part_16_24=(z.hu >= 16).mean(), part_0_8=(z.hu < 8).mean(), part_btc_eth_sol=z.coin.isin(["BTC", "ETH", "SOL"]).mean()))
A = pd.DataFrame(L)
print(f"comptes×mois retenus (≥ 10 trades) : {A.groupby('groupe').size().to_dict()}")
NOMS = {"reussite": "(b) taux de réussite", "gain_perte": "(b) gain moyen / perte moyenne", "pf": "(b) PF du compte-mois", "bp_med": "    net médian / trade (pb de la taille)",
        "dur_g": "(a) durée gagnants (h, méd.)", "dur_p": "(a) durée perdants (h, méd.)", "dur_rapport": "(a) durée perdants / gagnants",
        "perdants_1h": "(d) perdants coupés < 1 h", "gagnants_1h": "    gagnants fermés < 1 h",
        "taille_apres_gain": "(c) taille après un gain (÷ méd.)", "taille_apres_perte": "(c) taille après une perte (÷ méd.)", "taille_rapport": "(c) rapport après gain / après perte",
        "rho_taille_vol": "(c) rang taille ~ volatilité 24 h", "une_fois": "(d) sortie en une fois", "avec_renfort": "(d) trades avec renfort",
        "renfort_gagnant": "(d) renforts faits en gain (pyramide)", "pire_perte_pct_taille": "(d) pire perte (% taille médiane)", "perte_med_bp": "(d) perte médiane (pb de la taille)",
        "couverture": "(e) ouverts avec opposé ailleurs", "couverture_maj": "(e) idem BTC/ETH/SOL entre eux", "preneur_entree": "    entrée au marché (preneur)",
        "part_16_24": "(f) entrées 16–24 h UTC", "part_0_8": "(f) entrées 0–8 h UTC", "part_btc_eth_sol": "(f) part BTC/ETH/SOL"}
print(f"{'mesure':42s} {'top':>9s} {'témoin':>9s}  p(MW)")
for k, nom in NOMS.items():
    a, b = A.loc[A.groupe == "top", k].dropna(), A.loc[A.groupe == "temoin", k].dropna()
    p = mannwhitneyu(a, b).pvalue if len(a) >= 5 and len(b) >= 5 else np.nan
    print(f"{nom:42s} {a.median():9.3f} {b.median():9.3f}  {p:.3g}")
for gr in ("top", "temoin"):
    z = R[R.groupe == gr]
    print(f"{gr} : marchés préférés", (z.coin.value_counts(normalize=True).head(6) * 100).round(1).to_dict())
    print(f"{gr} : heures UTC (part des entrées, %) ", (z.hu.value_counts(normalize=True).sort_index() * 100).round(1).to_dict())
# Contrôle de cohérence (aucune décision) : la durée de tenue dépend-elle du résultat dans le top 20 ? (trades groupés)
for gr in ("top", "temoin"):
    z = R[R.groupe == gr]
    print(f"{gr} : durée médiane gagnants {z[z.gagne].dur_h.median():.2f} h, perdants {z[~z.gagne].dur_h.median():.2f} h ; "
          f"réussite {z.gagne.mean() * 100:.1f} % ; PF global {z[z.gagne].net.sum() / -z[~z.gagne].net.sum():.2f}")
os.makedirs("/tmp/gt", exist_ok=True)
A.drop(columns=["h"]).to_csv("/tmp/gt/comptes_mois.csv", index=False)
