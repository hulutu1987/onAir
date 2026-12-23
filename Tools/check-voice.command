#!/bin/zsh
set -eu
cd "${0:A:h:h}"
. Tools/node-runtime.zsh
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
work="$(mktemp -d)"
trap 'rm -f "$work/recording.wav" "$work/transcript"; rmdir "$work"' EXIT
/usr/bin/say -v Samantha -o "$work/recording.wav" --file-format=WAVE --data-format=LEI16@16000 "The library will be open on Monday."
node --input-type=module - "$work/recording.wav" <<'JS'
import {readFileSync} from 'node:fs'
import {cleanVoice} from './Service/discussion.mjs'
const clip=cleanVoice(readFileSync(process.argv[2]).toString('base64'))
console.log('Passed 16 kHz mono PCM validation, seconds:',clip.seconds)
JS
xcrun --sdk macosx swiftc -parse-as-library -target "$(uname -m)-apple-macos26" iOS/Sources/Reading/OnDeviceTranscript.swift Tools/speech-check.swift -o "$work/transcript"
"$work/transcript" "$work/recording.wav"
