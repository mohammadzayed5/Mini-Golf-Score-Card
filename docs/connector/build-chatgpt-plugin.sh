#!/bin/bash
# Packs chatgpt-plugin/ into the ZIP that OpenAI's plugin page takes.
# The demo video address is left out of the ZIP until it is set in plugin.json;
# it can also be typed on the plugin page under Supporting content.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cp -R chatgpt-plugin/. "$work/"
python3 - "$work/plugin.json" <<'P'
import json, sys
p = json.load(open(sys.argv[1]))
r = p["extensions"]["com.openai"]["review"]
if r.get("demo_recording_url", "").startswith("REPLACE"):
    del r["demo_recording_url"]
    print("No demo video address yet: building a draft.")
json.dump(p, open(sys.argv[1], "w"), indent=2)
P
out="$PWD/mini-golf-chatgpt-plugin-draft.zip"
rm -f "$out"
(cd "$work" && zip -q -r "$out" plugin.json mcp.json assets -x '*/.*')
echo "Wrote $out"
