#!/bin/zsh
set -eu
cd "${0:A:h}"
. Tools/node-runtime.zsh
if [[ -s .build-live/community/device.json ]]; then
  echo "newsman 已迁至云端，手机无需本机服务。"
  echo "使用个人密码管理器中保存的管理员口令登录。"
  node --input-type=module <<'JS'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
const {endpoint}=JSON.parse(readFileSync('.build-live/community/device.json','utf8'))
if(!/^https:\/\/onair-community\.[a-z0-9-]+\.workers\.dev$/.test(endpoint)) throw Error('Invalid service')
execFileSync('open',[endpoint+'/manage'])
JS
  exit 0
fi
if ! (cd Service && node -e "require('sharp')" 2>/dev/null); then (cd Service && npm ci); fi
node Tools/review-supervisor.mjs
