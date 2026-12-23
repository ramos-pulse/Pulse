"""C-H (23/12, séance ponctuelle voulue par Ramos) : outils communs. Aucune adresse n'est imprimée ni écrite :
chaque adresse est remplacée par une empreinte (sha256 tronqué). Aucune base, aucun secret."""
import hashlib, json, os, subprocess, time, urllib.request

REPO = "https://huggingface.co/api/datasets/Hydromancer/hyperliquid-reservoir"
RES = "https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir/resolve/"
# Tranche réservée (règle C-G) : les jours publiés après le 14/12/2026 ne sont jamais lus ici ; ils serviront à la
# lecture unique finale. Reservoir a publié jusqu'au 20/12 entre le 21 et le 23/12.
FIN = "2026-12-14"


def empreinte(a):
    return hashlib.sha256(("pulse-ch|" + str(a).lower()).encode()).hexdigest()[:16]


def get_json(url, timeout=120):
    for k in range(4):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "pulse-sonde"}), timeout=timeout))
        except Exception:
            if k == 3: raise
            time.sleep(10 * (k + 1))


def jours(sha, dossier):
    """Jours publiés (AAAA-MM-JJ) d'un dossier de Reservoir, au commit sha."""
    tree = get_json(f"{REPO}/tree/{sha}/{dossier}")
    return sorted(d for d in (x["path"][-18:-8] for x in tree if x["type"] == "file" and x["path"].endswith(".parquet")) if d <= FIN)


def telecharger(sha, chemin, f):
    r = subprocess.run(["curl", "-sfL", "--retry", "5", "--retry-delay", "10", "-m", "1500", "-o", f, RES + f"{sha}/{chemin}"])
    return r.returncode == 0 and os.path.exists(f)


def mois_de(jour):
    return jour[:7]
