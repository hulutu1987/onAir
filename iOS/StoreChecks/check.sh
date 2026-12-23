#!/bin/zsh
set -eu
umask 077
cd "${0:A:h}/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
work="$(mktemp -d)"
function removeStoreCheckBinary {
  for name in store-check OnAirReader.js OnAirSources.json; do
    if [[ -f "$work/$name" ]]; then unlink "$work/$name"; fi
  done
  rmdir "$work"
}
trap removeStoreCheckBinary EXIT
cp Resources/OnAirReader.js Resources/OnAirSources.json "$work"
xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 -D ONAIR_STORE_AUDIT -o "$work/store-check" \
    Sources/Core/*.swift Sources/Editor/ComposerDraft.swift Sources/Reading/PublisherReader.swift StoreChecks/StoreChecks.swift
"$work/store-check" "$@"
