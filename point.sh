#!/bin/bash
# Lance le diagnostic chiffré de Pulse et le déchiffre dans $OUT (défaut /tmp/dd.txt).
# Usage : GNUPGHOME=<dossier> bash point.sh   (à lancer depuis une copie de la branche diag-perps du dépôt)
# Si la clé privée de $GNUPGHOME ne correspond pas à la clé publique du workflow, une NOUVELLE paire est créée,
# la clé publique est mise dans le workflow (branche diag-perps, un seul commit) : seul ce dossier peut lire le résultat.
set -e
REPO=ramos-pulse/Pulse; OUT=${OUT:-/tmp/dd.txt}; export GNUPGHOME=${GNUPGHOME:-$HOME/.pulse-diag}
mkdir -p "$GNUPGHOME"; chmod 700 "$GNUPGHOME"
WF=.github/workflows/diag.yml
cur_fp=$(gpg --batch --list-secret-keys --with-colons diag@pulse.local 2>/dev/null | awk -F: '/^fpr/{print $10; exit}')
emb=$(awk '/BEGIN PGP PUBLIC KEY BLOCK/,/END PGP PUBLIC KEY BLOCK/' "$WF" | sed 's/^ *//' | gpg --batch --with-colons --import-options show-only --import 2>/dev/null | awk -F: '/^fpr/{print $10; exit}')
if [ -z "$cur_fp" ] || [ "$cur_fp" != "$emb" ]; then
  [ -z "$cur_fp" ] && gpg --batch --passphrase '' --quick-gen-key 'Pulse diag <diag@pulse.local>' ed25519 sign 0 >/dev/null 2>&1 && \
    fp=$(gpg --batch --list-secret-keys --with-colons diag@pulse.local | awk -F: '/^fpr/{print $10; exit}') && gpg --batch --passphrase '' --quick-add-key "$fp" cv25519 encr 0 >/dev/null 2>&1
  gpg --batch --armor --export diag@pulse.local | sed 's/^/            /' > /tmp/newpub.asc
  python3 - "$WF" /tmp/newpub.asc <<'PY'
import sys,re
wf,pub=sys.argv[1],open(sys.argv[2]).read().rstrip("\n")
s=open(wf).read()
s=re.sub(r" *-----BEGIN PGP PUBLIC KEY BLOCK-----.*?-----END PGP PUBLIC KEY BLOCK-----", lambda m: pub, s, count=1, flags=re.S)
open(wf,"w").write(s)
PY
  git add -A && git commit -q --amend -m diag && git push -q -f origin HEAD:diag-perps
  sleep 5
fi
old=$(gh run list -R $REPO -w diag.yml -L 1 --json databaseId -q '.[0].databaseId')
gh workflow run diag.yml -R $REPO --ref diag-perps >/dev/null
id=""; for i in $(seq 1 30); do sleep 5; n=$(gh run list -R $REPO -w diag.yml -L 1 --json databaseId -q '.[0].databaseId'); [ "$n" != "$old" ] && id=$n && break; done
[ -z "$id" ] && { echo "le diagnostic n'a pas démarré"; exit 1; }
timeout 420 gh run watch "$id" -R $REPO >/dev/null 2>&1 || true
gh run view "$id" -R $REPO --log | cut -f3- | sed 's/^[^ ]* //' | awk '/^=== DEBUT CHIFFRE ===$/{f=1;next} /^=== FIN CHIFFRE ===$/{f=0} f' > /tmp/c.asc
gpg --batch --quiet --decrypt /tmp/c.asc > "$OUT"
gh api -X DELETE "repos/$REPO/actions/runs/$id" >/dev/null 2>&1 || true
echo "diagnostic déchiffré : $OUT ($(wc -l < "$OUT") lignes)"
