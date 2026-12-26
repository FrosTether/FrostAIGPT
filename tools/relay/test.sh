#!/usr/bin/env bash
# Runs the app's rooms code on several phones over two real Qore relay nodes that are linked to each other.
# Usage: test.sh QORE_RELAY_PROGRAM JAVA_CLASSPATH
set -euo pipefail
cd "$(dirname "$0")/../.."
WORK="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$WORK"' EXIT
"$1" "$WORK/a" 127.0.0.1:47301 > "$WORK/a.log" &
"$1" "$WORK/b" 127.0.0.1:47302 127.0.0.1:47301 > "$WORK/b.log" &
mkdir "$WORK/out"
javac -nowarn -cp "$2" -d "$WORK/out" src/org/smssecure/smssecure/relay/*.java tools/relay/RelayTest.java
run() { timeout 300 java -cp "$2:$WORK/out" RelayTest 127.0.0.1:47301 127.0.0.1:47302 "${@:3}"; }
run "$@" lock &
LOCK=$!
run "$@"
wait $LOCK
