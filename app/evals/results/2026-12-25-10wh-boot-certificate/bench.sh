#!/bin/bash
# The entrypoint's certificate step, before and after, on a copy of Debian's trust store. No container.
#   bash bench.sh <old entrypoint.sh> <new entrypoint.sh> <deb> [runs]
# <deb>: the image's pinned ca-certificates package (20250419~deb12u2, from security.debian.org), unpacked: its usr/
# with share/ca-certificates and sbin/update-ca-certificates (run unmodified). Needs dash and Homebrew's openssl.
# Prints the processes each step starts, whether both leave the same store, then times in ABAB order.
set -eu
OLD=$1 NEW=$2 DEB=$3 RUNS=${4:-5}
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
REAL=/opt/homebrew/bin:/bin:/usr/bin
mkdir "$W/count" "$W/plain" "$W/none" "$W/tmp" "$W/local"
(cd "$DEB/usr/share/ca-certificates" && find . -name '*.crt' | sed 's|^\./||' | LC_ALL=C sort) > "$W/conf"
# macOS's sed has no `$a\` (GNU: end the last line). Each certificate here ends its last line, so cat is the same.
SED='case "$2" in \$a*) exec /bin/cat "$3";; esac; exec /usr/bin/sed "$@"'
printf '#!/bin/dash\n%s\n' "$SED" > "$W/plain/sed"
printf '#!/bin/dash\nprintf . >> "%s/n"\n%s\n' "$W" "$SED" > "$W/count/sed"
for c in awk basename cat chmod date find grep install ln mkdir mktemp mv openssl readlink rm sort tail test wc; do
  printf '#!/bin/dash\nprintf . >> "%s/n"\nexec %s "$@"\n' "$W" "$(PATH=$REAL type -P $c)" > "$W/count/$c"
done
# Debian's tool on this copy, as the old entrypoint calls it (by name, no arguments). $ETC and $LOCAL are the run's.
for v in plain count; do
  printf '#!/bin/dash\n%s\nTMPDIR="%s/tmp" exec /bin/dash "%s/usr/sbin/update-ca-certificates" --certsconf "%s/conf" --certsdir "%s/usr/share/ca-certificates" --localcertsdir "$LOCAL" --etccertsdir "$ETC" --hooksdir "%s/nohooks"\n' \
    "$([ $v = count ] && echo "printf . >> \"$W/n\"" || true)" "$W" "$DEB" "$W" "$DEB" "$W" > "$W/$v/update-ca-certificates"
done
chmod +x "$W"/plain/* "$W"/count/*
mkdir "$W/base"; ETC="$W/base" LOCAL="$W/none" PATH="$W/plain:$REAL" update-ca-certificates > /dev/null   # as the image is built
cp "$W/base/ca-certificates.crt" "$W/ca-base.crt"
for n in a b; do openssl req -x509 -newkey rsa:2048 -nodes -keyout /dev/null -subj "/CN=Containers CA $n" -days 2 -out "$W/$n.crt" 2>/dev/null; done
boot() { # <entrypoint> <shims> <certificate>
  ETC="$W/etc" LOCAL="$W/local" PATH="$W/$2:$REAL" INHOUSE_CA_FILE="$W/$3.crt" INHOUSE_CA_TRUST_DIR="$W/local" \
    INHOUSE_CA_CERTS_DIR="$W/etc" INHOUSE_CA_BASE_BUNDLE="$W/ca-base.crt" /bin/dash "$1" /usr/bin/true > /dev/null
}
fresh() { rm -rf "$W/etc" "$W/local"; mkdir "$W/local"; cp -R "$W/base" "$W/etc"; }
store() { (cd "$W/etc"; shasum ca-certificates.crt; find . -type l | LC_ALL=C sort | while read -r l; do echo "$l $(readlink "$l")"; done) | shasum | cut -c1-12; }
ms() { /usr/bin/perl -MTime::HiRes=time -e 'printf "%d", time*1000'; }
echo "public CAs: $(wc -l < "$W/conf" | tr -d ' '), openssl: $(PATH=$REAL openssl version | cut -d' ' -f2)"
for v in old new; do
  [ $v = old ] && e=$OLD || e=$NEW
  fresh; : > "$W/n"; boot "$e" count a; echo "$v first start: processes $(wc -c < "$W/n" | tr -d ' '), store $(store)"
  : > "$W/n"; boot "$e" count a; echo "$v restart, same certificate: processes $(wc -c < "$W/n" | tr -d ' '), store $(store)"
  : > "$W/n"; boot "$e" count b; echo "$v restart, another certificate: processes $(wc -c < "$W/n" | tr -d ' '), store $(store), found by its hash link: $(PATH=$REAL openssl verify -no-CAfile -CApath "$W/etc" "$W/b.crt" > /dev/null 2>&1 && echo yes || echo no)"
done
for _ in $(seq "$RUNS"); do for v in old new; do
  [ $v = old ] && e=$OLD || e=$NEW
  fresh; a=$(ms); boot "$e" plain a; b=$(ms); echo "$v ms $((b - a))"
done; done
