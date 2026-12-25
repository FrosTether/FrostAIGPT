#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
src=android/frosted/app/src/main/assets/www/fotr.js
git show e3005d0140a41f7be4f7f21cac2348f03af5ae28:"$src" > "$dir/legacy.mjs"
cp "../../$src" "$dir/fotr.mjs"
cp native_test.py test.mjs fotr_wave.h fotr_wave.c "$dir/"
cd "$dir"
node test.mjs
python3 native_test.py
