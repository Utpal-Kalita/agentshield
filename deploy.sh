#!/usr/bin/env bash
# Deploy AgentShield: the demo target MCP server first, then the app.
# Needs CLOUDFLARE_API_TOKEN (Workers Scripts:Edit, Workers KV Storage:Edit) and GEMINI_API_KEY.
set -euo pipefail
cd "$(dirname "$0")"

: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN}"
: "${GEMINI_API_KEY:?set GEMINI_API_KEY}"

echo "== account"
ACCOUNT=$(curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" https://api.cloudflare.com/client/v4/accounts | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["result"][0]["id"])')
echo "account $ACCOUNT"

echo "== kv namespace"
NS=$(curl -s -X POST -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'content-type: application/json' \
  --data '{"title":"agentshield-store"}' \
  "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/storage/kv/namespaces" \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["result"]["id"] if d.get("success") else "")')
if [ -z "$NS" ]; then
  NS=$(curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/storage/kv/namespaces" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print([n["id"] for n in d["result"] if n["title"]=="agentshield-store"][0])')
fi
echo "kv $NS"
python3 - "$NS" <<'PY'
import sys, re
ns = sys.argv[1]
p = 'wrangler.target.toml'
s = open(p).read()
if '[[kv_namespaces]]' in s:
    s = re.sub(r'\[\[kv_namespaces\]\][\s\S]*?(?=\n\[|\Z)', f'[[kv_namespaces]]\nbinding = "STORE"\nid = "{ns}"\n', s)
else:
    s += f'\n[[kv_namespaces]]\nbinding = "STORE"\nid = "{ns}"\n'
open(p, 'w').write(s)
print(open(p).read())
PY

echo "== deploy target"
CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_TOKEN" npx wrangler deploy -c wrangler.target.toml 2>&1 | tail -6

echo "== deploy app"
python3 - <<'PY'
import re
p = 'wrangler.toml'
s = open(p).read()
if 'DEMO_TARGET_URL' not in s:
    s += '\n[vars]\nDEMO_TARGET_URL = "https://agentshield-target.roadsense-demo.workers.dev/mcp"\n'
open(p, 'w').write(s)
PY
CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_TOKEN" npx wrangler deploy 2>&1 | tail -6
printf '%s' "$GEMINI_API_KEY" | CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_TOKEN" npx wrangler secret put GEMINI_API_KEY 2>&1 | tail -3

echo "== health"
curl -s https://agentshield.roadsense-demo.workers.dev/api/health; echo
curl -s https://agentshield-target.roadsense-demo.workers.dev/health; echo
