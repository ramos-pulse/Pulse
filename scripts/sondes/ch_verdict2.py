"""C-H ESSAI 2 — verdict (23/12, séance ponctuelle voulue par Ramos). python -I ch_verdict2.py <dossier des artefacts>
Réglages figés avant tout calcul (voir ch_signal2.py). Trade = signal EXÉCUTÉ en faiseur, tenu 12 h.
Frais : faiseur 0,015 % à l'entrée + preneur 0,045 % à la sortie, le tout ×2 = 0,12 % par trade.
Mêmes 6 critères du directeur que l'essai 1 : ≥ 50 trades, PF net ≥ 1,2, ≥ +0,1 R contre le témoin, positif en haussier ET
en baissier, ≥ 3 trades par semaine ; plus la persistance (≥ 8/12). R = médiane |rendement 12 h| des trades.
Témoin = mêmes trades exécutés (même marché, même minute d'entrée, même prix), sens tiré au hasard (graine 20261223), frais
×2 aussi. Régime = BTC au-dessus / au-dessous de sa clôture d'il y a 30 jours, la veille de l'entrée.
DEUX essais sur C-H (essai 1 : run 51284223878, REJET 3/6) : à signaler dans le verdict."""
import glob, json, os, sys, urllib.request
import numpy as np, pandas as pd

src = sys.argv[1]
P = json.load(open(glob.glob(os.path.join(src, "**", "persistance.json"), recursive=True)[0]))
fs = sorted(glob.glob(os.path.join(src, "**", "signal-*.parquet"), recursive=True))
print(f"ESSAI 2 — fichiers de signal : {len(fs)}/12")
A = pd.concat([pd.read_parquet(f) for f in fs]) if fs else pd.DataFrame()
if len(fs) < 12 or len(A) == 0 or "execute" not in A:
    print(f"::error::essai 2 incomplet : {len(fs)}/12 mois, {len(A)} signaux. Pas de verdict sur un run incomplet."); sys.exit(1)
conn = A[A.px.notna()]
E = A[A.execute.astype(bool)].dropna(subset=["r720"]).copy()
taux = float(A.execute.astype(bool).sum() / len(conn)) if len(conn) else float("nan")
print(f"Signaux : {len(A)} ; prix C connu : {len(conn)} ; exécutés en faiseur : {int(A.execute.astype(bool).sum())} "
      f"(taux d'exécution {taux * 100:.1f} %) ; trades avec sortie 12 h : {len(E)} ; attente médiane {E.attente_min.median():.0f} min")
if len(E) == 0:
    print("::error::0 trade exécuté"); sys.exit(1)
print(f"Persistance : {P['reussis']}/{len(P['mois'])} mois → {P['verdict']}")
for m, g in E.groupby("mois"):
    print(f"   {m} : {len(g)} trades, brut moyen 12 h {g.r720.mean() * 100:+.3f} %")
x = E.r720
print(f"Brut 12 h : n={len(x)}, moyenne {x.mean() * 100:+.3f} %, médiane {x.median() * 100:+.3f} %, gagnants {(x > 0).mean() * 100:.0f} %, t={x.mean() / x.std(ddof=1) * np.sqrt(len(x)):.2f}")
FR = (0.00015 + 0.00045) * 2
E["net"] = E.r720 - FR
R = float(E.r720.abs().median())
pf = lambda v: float(v[v > 0].sum() / -v[v < 0].sum()) if (v < 0).any() else float("inf")
rng = np.random.default_rng(20261223)
tem = E.r720 * E.s * rng.choice([-1, 1], len(E)) - FR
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
    "≥ 3 trades par semaine": (round(len(E) / sem, 1), len(E) / sem >= 3),
}
print(f"R (médiane |12 h|) = {R * 100:.3f} % ; frais ×2 {FR * 100:.2f} % ; net moyen {E.net.mean() * 100:+.3f} % ; témoin net {tem.mean() * 100:+.3f} % ; régimes : "
      + ", ".join(f"{k} {n} trades {v * 100:+.3f} %" for k, (n, v) in reg.items()))
for k, (v, ok) in crit.items(): print(f"   {'OK ' if ok else 'NON'} {k} : {v}")
fin = "PASSE" if P["verdict"] == "PASSE" and all(ok for _, ok in crit.values()) else "REJET"
print(f"VERDICT C-H ESSAI 2 (critère du directeur) : {sum(ok for _, ok in crit.values())}/{len(crit)}, persistance {P['verdict']} → {fin} "
      f"(2 essais sur C-H : essai 1 REJET 3/6)")
