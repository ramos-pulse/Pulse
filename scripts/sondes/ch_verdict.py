"""C-H étape 4 : verdict final. python -I ch_verdict.py <dossier des artefacts>
REJET si persistance < 8/12 mois, OU si le signal rapporte en moyenne moins de 0,30 % brut à 2 h (deux fois les frais
aller-retour ≈ 0,15 %), retard d'une minute compris. 1 h et 4 h sont donnés pour information seulement."""
import glob, json, os, sys
import numpy as np, pandas as pd

src = sys.argv[1]
P = json.load(open(glob.glob(os.path.join(src, "**", "persistance.json"), recursive=True)[0]))
fs = sorted(glob.glob(os.path.join(src, "**", "signal-*.parquet"), recursive=True))
E = pd.concat([pd.read_parquet(f) for f in fs]) if fs else pd.DataFrame()
E = E.dropna(subset=["r120"]) if "r120" in E else E
print(f"Persistance : {P['reussis']}/{len(P['mois'])} mois → {P['verdict']}")
for m, g in (E.groupby("mois") if len(E) else []):
    print(f"   {m} : {len(g)} signaux, moyenne 2 h {g.r120.mean() * 100:+.2f} %")
if len(E):
    for k in ("r60", "r120", "r240"):
        x = E[k].dropna()
        print(f"Signal {k[1:]} min : n={len(x)}, moyenne {x.mean() * 100:+.3f} %, médiane {x.median() * 100:+.3f} %, gagnants {(x > 0).mean() * 100:.0f} %, t={x.mean() / x.std(ddof=1) * np.sqrt(len(x)):.2f}")
    print(f"Marchés : {E.coin.nunique()} ; signaux par mois (médiane) : {E.groupby('mois').size().median():.0f} ; retard médian {E.retard_min.median():.2f} min")
m2 = float(E.r120.mean()) if len(E) else float("nan")
sig_ok = len(E) >= 30 and m2 >= 0.003
final = "PASSE" if P["verdict"] == "PASSE" and sig_ok else "REJET"
print(f"VERDICT C-H : persistance {P['verdict']}, signal 2 h {m2 * 100:+.3f} % sur {len(E)} ({'OK' if sig_ok else 'insuffisant'}) → {final}")
