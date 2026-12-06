#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (c) 2026 Jeff Moore
# The Thinking setting (protocol 1.20), from the trial client: the chat model's
# levels are listed, a level is taken up at once without the client starting
# again, a reply still comes with it on, and off puts it back. Run inside remote.sh:
#
#   tests/remote.sh tests/thinking.sh
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
log="$TRIAL_DATA/../client.log"
fail=0
check() { if [ "$2" = "yes" ]; then echo "ok   $1"; else echo "FAIL $1: $3"; fail=1; fi; }
admin() { "$root/bin/heymorgan" admin "$1"; }
field() { python3 -c "import json,sys; d=json.load(sys.stdin); print(json.dumps(eval(sys.argv[1], {'d': d})))" "$1"; }

# The trial client starts again once on its first mirror of the server's settings: wait for it to settle.
for _ in $(seq 60); do
  [ "$(grep -c "home: connected" "$log")" -ge 2 ] && admin '{"op":"config.get"}' 2>/dev/null | grep -q '"ollama"' && break
  sleep 0.5
done
got=$(admin '{"op":"config.get"}')
model=$(echo "$got" | field 'd["ollama"]["model"]' | tr -d '"')
check "config.get says thinking is off" "$([ "$(echo "$got" | field 'd["ollama"]["think"]')" = "false" ] && echo yes)" "$got"

levels=$(admin '{"op":"ollama.models"}' | field "next(m.get('think') for m in d['chat'] if m['name'] == '$model')")
echo "     $model thinks at: $levels"
level=$(echo "$levels" | python3 -c "import json,sys; l=json.load(sys.stdin) or []; s=[x for x in l if isinstance(x,str)]; print(s[0] if s else ('true' if True in l else ''))")
check "ollama.models names the chat model's levels" "$([ -n "$level" ] && echo yes)" "$levels"

before=$(grep -c "starting again" "$log" || true)
value=$([ "$level" = "true" ] && echo true || echo "\"$level\"")
said=$(admin "{\"op\":\"config.set\",\"args\":{\"values\":{\"ollama.think\":$value}}}")
check "config.set takes it without a restart" "$(echo "$said" | grep -q '"restart":false' && echo yes)" "$said"
sleep 3
check "config.get says $level" "$([ "$(admin '{"op":"config.get"}' | field 'd["ollama"]["think"]')" = "$value" ] && echo yes)" "$(admin '{"op":"config.get"}' | field 'd["ollama"]')"
check "the client did not start again" "$([ "$(grep -c "starting again" "$log" || true)" = "$before" ] && echo yes)" "$(grep "starting again" "$log" | tail -1)"

refused=$(admin '{"op":"config.set","args":{"values":{"ollama.think":"Loud noises!"}}}' 2>&1)
check "a level that is not a word is refused" "$(echo "$refused" | grep -qi "ollama.think is" && echo yes)" "$refused"

events=$(mktemp)
(timeout 200 "$root/bin/heymorgan" watch > "$events" 2>/dev/null &)
sleep 1
start=$(date +%s)
"$root/bin/heymorgan" type "Reply with just the word ready." > /dev/null
for _ in $(seq 180); do
  sleep 1
  grep -qa '"type":"assistant"' "$events" && [ "$("$root/bin/heymorgan" status | python3 -c 'import json,sys; print(json.load(sys.stdin)["state"])')" = idle ] && break
done
reply=$(grep -a '"type":"assistant"' "$events" | tail -1 | cut -c1-200)
echo "     reply at $level in $(( $(date +%s) - start )) s: $reply"
check "a reply comes with thinking on" "$(echo "$reply" | grep -qi "ready" && echo yes)" "$reply"
rm -f "$events"

admin '{"op":"config.set","args":{"values":{"ollama.think":false}}}' > /dev/null
sleep 2
check "off puts it back" "$([ "$(admin '{"op":"config.get"}' | field 'd["ollama"]["think"]')" = "false" ] && echo yes)" "$(admin '{"op":"config.get"}')"
exit $fail
