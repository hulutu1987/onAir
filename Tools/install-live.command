#!/bin/zsh
# Install only the screened publisher collector. No personal databases or mobile pairing secrets.
set -eu
umask 077
cd "${0:A:h:h}"
. Tools/node-runtime.zsh
label=org.onair.selfhost.aggregate
base="$HOME/Library/Application Support/newsman/aggregator"
if [[ -e "$base/cloud-only.json" ]]; then
  echo "onAir 已切换到云端采集。保留当前配置，跳过安装 Mac 定时任务。"
  exit 0
fi
agent="$HOME/Library/LaunchAgents/$label.plist"
domain=gui/$(id -u)
config=.build-live/cloud/newsman-cloud.json
test -f "$config"
node --input-type=module -e "import {target} from './Service/live.mjs';import c from './$config' with {type:'json'};target(c.endpoint)"
test -x Service/data/safety/review-mac
mkdir -p "$base"/{firebase,Service/data/safety} "$HOME/Library/LaunchAgents"
if [[ ! -f "$base/firebase/node_modules/firebase-tools/lib/bin/firebase.js" ]]; then
  (cd "$base/firebase"; npm install --ignore-scripts --no-audit --no-fund firebase-tools@15.34.2)
fi
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
fi
cp "$config" "$base/newsman-cloud.json"
cp Service/*.mjs Service/package*.json "$base/Service/"
rsync -a --exclude='*.test.mjs' Service/feeds/ "$base/Service/feeds/"
mkdir -p "$base/Service/edge"
cp Service/edge/event-match.mjs "$base/Service/edge/"
rsync -a Service/safety/ "$base/Service/safety/"
rsync -a Service/node_modules/ "$base/Service/node_modules/"
cp Service/data/safety/{review-mac,group1-shard1of1,model.json,tf.cjs} "$base/Service/data/safety/"
if [[ -d Service/data/safety/covers ]]; then
  rsync -a --include='safe-*' --exclude='*' Service/data/safety/covers/ "$base/Service/data/safety/covers/"
fi
(cd "$base"; node --input-type=module -e "import './Service/live.mjs';import {verifyWeights} from './Service/safety/setup.mjs';await verifyWeights()")
/usr/bin/python3 - "$agent" "$label" "$base" "$(command -v node)" <<'PY'
import plistlib,sys,os
path,name,home,node=sys.argv[1:]
job=dict(Label=name,ProgramArguments=[node,home+'/Service/live.mjs'],WorkingDirectory=home,
    EnvironmentVariables=dict(HOME=os.path.expanduser('~'),PATH=os.path.dirname(node)+':/opt/homebrew/bin:/usr/bin:/bin'),
    RunAtLoad=True,StartInterval=300,ProcessType='Background',StandardOutPath=home+'/worker.log',StandardErrorPath=home+'/worker.log')
with open(path,'wb') as target:
    plistlib.dump(job,target)
PY
plutil -lint "$agent"
launchctl bootstrap "$domain" "$agent"
