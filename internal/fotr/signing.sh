#!/usr/bin/env bash
# Run on a trusted release machine with JDK 17+ and Android build-tools on PATH.
set -euo pipefail
umask 077
case "${1:-}" in
  chat) pkg=tech.finux.frosted ;;
  sms) pkg=tech.finux.frosted.sms ;;
  *) echo 'Use signing.sh chat|sms init|sign [reviewed.apk output.apk]' >&2; exit 2 ;;
esac
dir="$HOME/.local/share/finux-signing"
ks="$dir/$1.p12"
case "${2:-}" in
  init)
    mkdir -p "$dir"
    [[ ! -e "$ks" && ! -L "$ks" ]] || { echo 'Key already exists.' >&2; exit 1; }
    keytool -genkeypair -storetype PKCS12 -keystore "$ks" -alias frosted \
      -keyalg RSA -keysize 3072 -validity 11000 -dname "CN=$pkg"
    echo "Back up $ks offline. Store the password separately."
    ;;
  sign)
    [[ $# == 4 && -f "$ks" && -f "$3" && ! -e "$4" && ! -L "$4" ]] || exit 2
    actual=$(aapt dump badging "$3" | sed -n "s/^package: name='\\([^']*\\)'.*/\\1/p")
    [[ "$actual" == "$pkg" ]] || { echo 'Wrong Android package.' >&2; exit 1; }
    temp=$(mktemp -d)
    trap 'rm -rf "$temp"' EXIT
    zipalign -f 4 "$3" "$temp/aligned.apk"
    apksigner sign --ks "$ks" --ks-key-alias frosted --out "$temp/signed.apk" "$temp/aligned.apk"
    apksigner verify --verbose --print-certs "$temp/signed.apk"
    (set -C; cat "$temp/signed.apk" > "$4")
    sha256sum "$4"
    ;;
  *) exit 2 ;;
esac
