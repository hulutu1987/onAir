#!/bin/zsh
# Native Mac checks of the reader models and store, without launching a device.
set -eu
cd "${0:A:h}/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
work="$(mktemp -d)"
function removeReaderCheckBinary {
  if [[ -f "$work/reader-check" ]]; then unlink "$work/reader-check"; fi
  rmdir "$work"
}
trap removeReaderCheckBinary EXIT
xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 -o "$work/reader-check" \
    Sources/Core/*.swift Sources/Editor/ComposerDraft.swift ReaderChecks/*.swift
"$work/reader-check" "$@"
