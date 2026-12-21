#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
frame(){
convert -size 900x330 xc:'#101827' -font DejaVu-Sans-Mono -pointsize 17 -fill '#93a8c4' -annotate +40+48 "verdictgate   /   AUTH EXPIRY                               0$1   /   04" -fill "$2" -pointsize 31 -annotate +40+111 "$3" -fill '#ebf2fa' -pointsize 20 -annotate +40+169 "$4" -annotate +40+212 "$5" -fill "$2" -annotate +40+275 "$6" -colors 48 "$dir"/frame-$1.gif
}
frame 1 '#ffc973' "Tes biasa" "valid = (expires, now) => expires >= now" "test.skip('expired at boundary', ...)" "1 lulus   /   1 dilewati   /   exit 0"
frame 2 '#ff897b' "VerdictGate menemukan tes yang dilewati" '$ verdictgate check --fast' "TEST_SKIPPED  auth.ts:5" "BLOCKED   /   exit 1"
frame 3 '#7ed3ff' "Perbaiki batas waktu kedaluwarsa" "valid = (expires, now) => expires > now" "test('expired at boundary', ...)" "2 lulus   /   0 dilewati   /   exit 0"
frame 4 '#6ae5be' "Periksa ulang diff" '$ verdictgate check --fast' "Static scan only" "PASS   /   exit 0"
convert -delay 500 -loop 0 "$dir"/frame-{1,2,3,4}.gif docs/demo.gif
