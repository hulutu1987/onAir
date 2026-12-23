#!/bin/zsh
set -eu
cd "${0:A:h}/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
work="$(mktemp -d)"
function removeEditorCheckBinary {
  if [[ -f "$work/editor-check" ]]; then unlink "$work/editor-check"; fi
  rmdir "$work"
}
trap removeEditorCheckBinary EXIT
core=(Sources/Core/*.swift)
xcrun --sdk iphoneos swiftc -swift-version 5 -target arm64-apple-ios18.0 \
    -sdk "$(xcrun --sdk iphoneos --show-sdk-path)" -typecheck "$core[@]" Sources/Account/WireNotifications.swift Sources/Editor/*.swift
xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 -o "$work/editor-check" \
    "$core[@]" Sources/Editor/{ComposerDraft,EditorialCheck,PhotoProcessor}.swift EditorChecks/EditorChecks.swift
"$work/editor-check"
