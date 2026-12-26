#!/usr/bin/env bash
# Makes Frozen Messenger's permanent signing key on your own computer and gives it to the
# protected GitHub release environment. Run it once, from inside a clone of this repository:
#
#   bash tools/frosted-messenger/setup-release-key.sh
#
# Every later update must be signed by this same key. If the key is lost, phones can't update the
# app without uninstalling it, so back up the folder this script makes. Running it again reuses
# the key that is already there; it never replaces it.
#
# With "approve <commit>", it also allows that one commit to be published and starts the release.
# GitHub then asks the owner twice in the browser: once before signing, once before publishing.
#
#   bash tools/frosted-messenger/setup-release-key.sh approve <full commit sha>
set -euo pipefail
umask 077

REPO="FrosTether/FrostAIGPT"
ENVIRONMENT="frosted-messenger-release"
ALIAS="frozen-messenger"
DIR="${FROZEN_SIGNING_DIR:-$HOME/frozen-messenger-signing}"
KEYSTORE="$DIR/frozen-messenger-release.p12"
PASSWORD_FILE="$DIR/password.txt"

APPROVE=""
if [ "${1:-}" = "approve" ]; then
  APPROVE="${2:-}"
  [[ "$APPROVE" =~ ^[0-9a-f]{40}$ ]] || { echo "Give the full 40-character commit after \"approve\"."; exit 1; }
elif [ $# -gt 0 ]; then
  echo "Usage: $0 [approve <full commit sha>]"; exit 1
fi

command -v openssl > /dev/null || { echo "Install openssl first."; exit 1; }

if [ -e "$KEYSTORE" ] || [ -e "$PASSWORD_FILE" ]; then
  [ -s "$KEYSTORE" ] && [ -s "$PASSWORD_FILE" ] || { echo "$DIR holds only half of a key. Restore it from your backup."; exit 1; }
  echo "Using the key already in $DIR"
else
  mkdir -p "$DIR"
  WORK="$(mktemp -d "$DIR/.new.XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT
  openssl rand -hex 32 > "$WORK/password.txt"
  openssl req -x509 -newkey rsa:4096 -sha256 -days 10950 -nodes -subj "/CN=Frozen Messenger" \
    -keyout "$WORK/key.pem" -out "$WORK/cert.pem" 2> /dev/null
  openssl pkcs12 -export -name "$ALIAS" -inkey "$WORK/key.pem" -in "$WORK/cert.pem" \
    -out "$WORK/key.p12" -passout "file:$WORK/password.txt"
  mv "$WORK/password.txt" "$PASSWORD_FILE"
  mv "$WORK/key.p12" "$KEYSTORE"
  echo "Made a new signing key in $DIR"
fi

SIGNER="$(openssl pkcs12 -in "$KEYSTORE" -passin "file:$PASSWORD_FILE" -nokeys -clcerts 2> /dev/null \
  | openssl x509 -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f')"
[[ "$SIGNER" =~ ^[0-9a-f]{64}$ ]] || { echo "Couldn't read the key in $DIR."; exit 1; }
echo "Signer SHA-256: $SIGNER"

if ! command -v gh > /dev/null || ! gh auth status > /dev/null 2>&1; then
  echo
  echo "The key is ready. To send it to GitHub, install the GitHub command line tool"
  echo "(https://cli.github.com), run: gh auth login"
  echo "and then run this script again."
  exit 2
fi

base64 < "$KEYSTORE" | tr -d '\n' | gh secret set FROSTED_MESSENGER_KEYSTORE_B64 --repo "$REPO" --env "$ENVIRONMENT"
tr -d '\n' < "$PASSWORD_FILE" | gh secret set FROSTED_MESSENGER_KEYSTORE_PASSWORD --repo "$REPO" --env "$ENVIRONMENT"
gh variable set FROSTED_MESSENGER_KEY_ALIAS --repo "$REPO" --env "$ENVIRONMENT" --body "$ALIAS"
gh variable set FROSTED_MESSENGER_SIGNER_SHA256 --repo "$REPO" --env "$ENVIRONMENT" --body "$SIGNER"
if [ -n "$APPROVE" ]; then
  gh variable set FROSTED_MESSENGER_APPROVED_SHA --repo "$REPO" --env "$ENVIRONMENT" --body "$APPROVE"
  gh variable set FROSTED_MESSENGER_ALLOW_PUBLISH --repo "$REPO" --env "$ENVIRONMENT" --body "yes"
fi
echo "GitHub has the signing key. Back up $DIR somewhere safe and private."

if [ -n "$APPROVE" ]; then
  VERSION="$(gh api "repos/$REPO/contents/build.gradle?ref=$APPROVE" -H 'Accept: application/vnd.github.raw' \
    | sed -n 's/^ *versionCode \([0-9][0-9]*\)$/\1/p')"
  [[ "$VERSION" =~ ^[0-9]+$ ]] || { echo "Couldn't read versionCode at $APPROVE."; exit 1; }
  gh api "repos/$REPO/git/refs" -f "ref=refs/tags/frosted-messenger-v$VERSION" -f "sha=$APPROVE" > /dev/null
  echo "Release $VERSION started. Approve it here: https://github.com/$REPO/actions/workflows/frosted-messenger-release.yml"
fi
