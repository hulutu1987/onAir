export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' 2>/dev/null; then
  for bin in "$HOME"/.nvm/versions/node/v*/bin(NOn); do
    if "$bin/node" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)'; then
      export PATH="$bin:$PATH"
      break
    fi
  done
fi
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' 2>/dev/null; then
  echo '需要 Node.js 24 或更新版本。'
  exit 1
fi
