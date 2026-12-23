"""C-H étape 4 : verdict final. python -I ch_verdict.py <dossier des artefacts>
Critère d'origine (figé le 22/12) : REJET si persistance < 8/12 mois, OU si le signal rapporte en moyenne moins de 0,30 % brut
à 2 h (deux fois les frais aller-retour ≈ 0,15 %), retard d'une minute compris. 1 h et 4 h : information seulement.
23/12 (correction, séance ponctuelle) : (1) le run ÉCHOUE si un mois de signal manque ou s'il y a 0 signal (le run repris
51255852443 concluait « REJET » sur 0 signal : job signal sauté). (2) Critère du directeur lu en plus, sans rien changer au
signal : ≥ 50 trades, PF ≥ 1,2 net de frais ×2 (0,15 % par trade), ≥ +0,1 R contre le témoin, positif en haussier ET en
baissier, ≥ 3 signaux par semaine. Trade = signal tenu 2 h. R = médiane de |rendement 2 h| des signaux (pas de stop dans le
signal). Témoin = même marché, même heure d'entrée, sens tiré au hasard (graine 20261223), frais ×2 aussi.
Régime = BTC au-dessus (haussier) ou au-dessous (baissier) de sa clôture d'il y a 30 jours, la veille de l'entrée
(bougies 1d publiques Hyperliquid, lues depuis GitHub)."""
import glob, json, os, sys, urllib.request
import numpy as np, pandas as pd

src = sys.argv[1]
P = json.load(open(glob.glob(os.path.join(src, "**", "persistance.json"), recursive=True)[0]))
fs = sorted(glob.glob(os.path.join(src, "**", "signal-*.parquet"), recursive=True))
print(f"fichiers de signal : {len(fs)}/12")
E = pd.concat([pd.read_parquet(f) for f in fs]) if fs else pd.DataFrame()
E = E.dropna(subset=["r120"]) if "r120" in E else E
if len(fs) < 12 or len(E) == 0:
    print(f"::error::signal incomplet : {len(fs)}/12 mois, {len(E)} signaux exploitables. Pas de verdict sur un run incomplet.")
    sys.exit(1)
print(f"Persistance : {P['reussis']}/{len(P['mois'])} mois → {P['verdict']}")
for m, g in E.groupby("mois"):
    print(f"   {m} : {len(g)} signaux, moyenne 2 h {g.r120.mean() * 100:+.2f} %")
for k in ("r60", "r120", "r240"):
    x = E[k].dropna()
    print(f"Signal {k[1:]} min : n={len(x)}, moyenne {x.mean() * 100:+.3f} %, médiane {x.median() * 100:+.3f} %, gagnants {(x > 0).mean() * 100:.0f} %, t={x.mean() / x.std(ddof=1) * np.sqrt(len(x)):.2f}")
print(f"Marchés : {E.coin.nunique()} ; signaux par mois (médiane) : {E.groupby('mois').size().median():.0f} ; retard médian {E.retard_min.median():.2f} min")
m2 = float(E.r120.mean())
sig_ok = len(E) >= 30 and m2 >= 0.003
final = "PASSE" if P["verdict"] == "PASSE" and sig_ok else "REJET"
print(f"VERDICT C-H (critère d'origine) : persistance {P['verdict']}, signal 2 h {m2 * 100:+.3f} % sur {len(E)} ({'OK' if sig_ok else 'insuffisant'}) → {final}")

# Critère du directeur
FR = 0.0015
E["net"] = E.r120 - FR
R = float(E.r120.abs().median())
pf = lambda v: float(v[v > 0].sum() / -v[v < 0].sum()) if (v < 0).any() else float("inf")
rng = np.random.default_rng(20261223)
tem = E.r120 * E.s * rng.choice([-1, 1], len(E)) - FR          # r120 est déjà signé : × s redonne le brut du marché
ecart_R = float((E.net.mean() - tem.mean()) / R)
try:
    t1 = int(pd.Timestamp("2027-01-01", tz="UTC").timestamp() * 1000); t0 = int(pd.Timestamp("2025-10-01", tz="UTC").timestamp() * 1000)
    q = json.dumps({"type": "candleSnapshot", "req": {"coin": "BTC", "interval": "1d", "startTime": t0, "endTime": t1}}).encode()
    B = json.load(urllib.request.urlopen(urllib.request.Request("https://api.hyperliquid.xyz/info", q, {"Content-Type": "application/json"}), timeout=60))
    b = pd.Series({pd.Timestamp(int(k["t"]), unit="ms", tz="UTC").normalize(): float(k["c"]) for k in B}).sort_index()
    veille = pd.to_datetime(E.entree, utc=True).dt.normalize() - pd.Timedelta(days=1)
    c0 = veille.map(b); c30 = (veille - pd.Timedelta(days=30)).map(b)
    E["regime"] = np.where(c0 > c30, "haussier", np.where(c0 < c30, "baissier", "inconnu"))
except Exception as e:
    print("régime BTC indisponible :", type(e).__name__); E["regime"] = "inconnu"
sem = (pd.Timestamp("2026-12-15") - pd.Timestamp("2026-01-01")).days / 7
reg = {r: (len(g), float(g.net.mean())) for r, g in E.groupby("regime")}
crit = {
    "trades ≥ 50": (len(E), len(E) >= 50),
    "PF net (frais ×2) ≥ 1,2": (round(pf(E.net), 3), pf(E.net) >= 1.2),
    "≥ +0,1 R contre le témoin": (round(ecart_R, 3), ecart_R >= 0.1),
    "positif en haussier": (round(reg.get("haussier", (0, np.nan))[1] * 100, 3), reg.get("haussier", (0, -1))[1] > 0),
    "positif en baissier": (round(reg.get("baissier", (0, np.nan))[1] * 100, 3), reg.get("baissier", (0, -1))[1] > 0),
    "≥ 3 signaux par semaine": (round(len(E) / sem, 1), len(E) / sem >= 3),
}
print(f"R (médiane |2 h|) = {R * 100:.3f} % ; net moyen {E.net.mean() * 100:+.3f} % ; témoin net {tem.mean() * 100:+.3f} % ; régimes : " + ", ".join(f"{k} {n} trades {v * 100:+.3f} %" for k, (n, v) in reg.items()))
for k, (v, ok) in crit.items(): print(f"   {'OK ' if ok else 'NON'} {k} : {v}")
fin2 = "PASSE" if P["verdict"] == "PASSE" and all(ok for _, ok in crit.values()) else "REJET"
print(f"VERDICT C-H (critère du directeur) : {sum(ok for _, ok in crit.values())}/{len(crit)} → {fin2}")
