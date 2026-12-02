#!/bin/bash
# Smoke test for the self-hosted Amazon Ergo vLLM server.
# Runs ON the GPU box (the server is bound to 127.0.0.1 only):
#   ssh -i ~/.ssh/ergo-gpu ec2-user@<gpu-private-ip> 'bash -s' < smoke_test.sh
set -u
KEY=$(cat /data/logs/api_key)
BASE=${BASE:-http://127.0.0.1:8100}
PROMPT=${PROMPT:-"Write a Python function that returns the n-th Fibonacci number iteratively, then show fib(10)."}

echo "== models =="
curl -s -m 20 -H "Authorization: Bearer $KEY" "$BASE/v1/models" |
  python3 -c 'import json,sys; d=json.load(sys.stdin); [print(m["id"], "max_model_len=", m.get("max_model_len")) for m in d["data"]]'

echo "== chat completion =="
REQ=$(python3 - "$PROMPT" <<'PY'
import json, sys
print(json.dumps({
    "model": "Amazon-FMR/Ergo",
    "messages": [{"role": "user", "content": sys.argv[1]}],
    "temperature": 1.0, "top_p": 0.99,      # model card's recommended sampling
    # Ergo always reasons and reasoning counts against max_tokens: 2048 was
    # fully consumed by reasoning on a medium prompt (content came back empty).
    "max_tokens": 16384,
}))
PY
)
T0=$(date +%s.%N)
RESP=$(curl -s -m 600 -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  "$BASE/v1/chat/completions" -d "$REQ")
T1=$(date +%s.%N)
RESP="$RESP" ELAPSED=$(echo "$T1 - $T0" | bc) python3 - <<'PY'
import json, os
raw = os.environ["RESP"]
try:
    d = json.loads(raw)
except Exception:
    print("NON-JSON RESPONSE:", raw[:2000]); raise SystemExit(1)
if "choices" not in d:
    print("ERROR RESPONSE:", json.dumps(d)[:2000]); raise SystemExit(1)
m = d["choices"][0]["message"]
reasoning = m.get("reasoning_content") or m.get("reasoning") or ""
u = d.get("usage", {})
el = float(os.environ["ELAPSED"])
print("finish_reason:", d["choices"][0].get("finish_reason"))
print(f"--- reasoning ({len(reasoning)} chars) ---")
print(reasoning[:1200] + (" ...[truncated]" if len(reasoning) > 1200 else ""))
print("--- content ---")
print(m.get("content"))
print("--- usage ---")
print(u)
ct = u.get("completion_tokens") or 0
print(f"elapsed={el:.2f}s  completion_tokens={ct}  end-to-end tok/s={ct/el:.1f}" if el else "")
PY
