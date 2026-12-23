#!/bin/zsh
set -eu
cd "${0:A:h}"
. Tools/node-runtime.zsh
if [[ ! -x Preview/onAir.app/Contents/MacOS/FieldNews ]]; then
  echo '正在构建 Mac 版…'
  Tools/build-preview.command
fi
function fieldnews_is_ready {
  curl --connect-timeout 1 --max-time 2 -fsS http://127.0.0.1:8790/health 2>/dev/null | grep -q '"updatedAt"'
}
if ! fieldnews_is_ready; then
  echo '正在启动新闻服务…'
  if ! (cd Service && node -e "for(const dep in require('./package.json').dependencies)require(dep)" 2>/dev/null); then
    (cd Service && npm ci)
  fi
  node Service/safety/setup.mjs || echo '本地审核不可用。可阅读已审核的内容，无法通过审核的稿件不会发布。'
  node Service/server.mjs &
  srv=$!
  trap 'kill "$srv" 2>/dev/null || true' EXIT
  for attempt in {1..40}; do
    if fieldnews_is_ready; then break; fi
    sleep 0.25
  done
  if ! fieldnews_is_ready; then
    echo '无法连接 8790 端口。请查看上面的错误信息。'
    exit 1
  fi
  echo '新闻服务运行中，请保留此窗口。退出onAir后服务自动停止。'
  open -W "$PWD/Preview/onAir.app"
else
  echo '已连接本机新闻服务。'
  open "$PWD/Preview/onAir.app"
fi
