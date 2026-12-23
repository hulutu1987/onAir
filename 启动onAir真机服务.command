#!/bin/zsh
set -eu
cd "${0:A:h}"
. Tools/node-runtime.zsh
if [[ -s .build-live/community/device.json ]]; then
  echo "onAir 已迁至云端，手机无需本机服务。"
  node Tools/community-status.mjs
  exit 0
fi
if [[ ! -f .build-phone/phone.json ]]; then
  echo "请先生成与测试手机配对的开发版。"
  exit 1
fi
if lsof -nP -iTCP:18796 -sTCP:LISTEN -Fn 2>/dev/null | grep -q '^n'; then
  echo "真机服务端口已在使用，请勿重复启动。"
  exit 0
fi
node Tools/phone-server.mjs
