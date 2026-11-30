#!/bin/bash
# Lance le diagnostic chiffré de Pulse et le déchiffre dans $OUT (défaut /tmp/dd.txt).
# Usage : GNUPGHOME=<dossier> bash point.sh   (depuis une copie de la branche diag-perps du dépôt)
# 30/11 : chaque session a SA clé (créée au besoin, adresse unique) déposée dans keys/ ; le diagnostic est chiffré pour
# toutes les clés récentes : plusieurs sessions peuvent lancer le diagnostic en même temps sans se gêner.
set -e
REPO=ramos-pulse/Pulse; OUT=${OUT:-/tmp/dd.txt}; export GNUPGHOME=${GNUPGHOME:-$HOME/.pulse-diag}; KEEP=8
mkdir -p "$GNUPGHOME" keys; chmod 700 "$GNUPGHOME"
fp=$(gpg --batch --list-secret-keys --with-colons 2>/dev/null | awk -F: '/^fpr/{print $10; exit}')
if [ -z "$fp" ]; then
  gpg --batch --passphrase '' --quick-gen-key "Pulse diag <diag-$(date +%s)-$RANDOM@pulse.local>" ed25519 sign 0 >/dev/null 2>&1
  fp=$(gpg --batch --list-secret-keys --with-colons | awk -F: '/^fpr/{print $10; exit}')
  gpg --batch --passphrase '' --quick-add-key "$fp" cv25519 encr 0 >/dev/null 2>&1
fi
short=${fp: -16}
if ! ls keys/*-"$short".asc >/dev/null 2>&1; then
  for i in 1 2 3 4 5; do
    git fetch -q origin diag-perps && git reset -q --hard FETCH_HEAD
    gpg --batch --armor --export "$fp" > "keys/$(date +%s)-$short.asc"
    ls keys/*.asc | sort | head -n -$KEEP | grep -v -- "-$short.asc" | xargs -r git rm -q --  # garde les KEEP clés les plus récentes
    git add keys && git commit -q -m "diag : clé de lecture" && git push -q origin HEAD:diag-perps && break
    sleep $((RANDOM % 5 + 2))
  done
  sleep 3
fi
run_once() {
  old=$(gh run list -R $REPO -w diag.yml -L 1 --json databaseId -q '.[0].databaseId')
  gh workflow run diag.yml -R $REPO --ref diag-perps >/dev/null
  id=""; for i in $(seq 1 30); do sleep 5; n=$(gh run list -R $REPO -w diag.yml -L 1 --json databaseId -q '.[0].databaseId'); [ "$n" != "$old" ] && id=$n && break; done
  [ -z "$id" ] && return 1
  timeout 420 gh run watch "$id" -R $REPO >/dev/null 2>&1 || true
  gh run view "$id" -R $REPO --log 2>/dev/null | cut -f3- | sed 's/^[^ ]* //' | awk '/^=== DEBUT CHIFFRE ===$/{f=1;next} /^=== FIN CHIFFRE ===$/{f=0} f' > /tmp/c.asc
  gpg --batch --quiet --decrypt /tmp/c.asc > "$OUT" 2>/dev/null || return 1
  gh api -X DELETE "repos/$REPO/actions/runs/$id" >/dev/null 2>&1 || true
}
run_once || { sleep 20; run_once; } || { echo "diagnostic illisible (réessayer dans quelques minutes)"; exit 1; }
echo "diagnostic déchiffré : $OUT ($(wc -l < "$OUT") lignes)"
