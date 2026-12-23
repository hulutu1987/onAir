#!/bin/zsh
# Build from private resources outside the source project. Keep the old pairing for recovery.
set -eu
umask 077
cd "${0:A:h:h}"
team="${DEVELOPMENT_TEAM:-}"
if [[ ${#team} != 10 || "$team" == *[^A-Z0-9]* ]]; then
  print -u2 'Set DEVELOPMENT_TEAM to your 10-character Apple team ID for this private build.'
  exit 1
fi
. Tools/node-runtime.zsh
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
mkdir -p .build-phone
dir="$PWD/.build-phone"
device="$dir/phone.json"
if [[ -f .build-live/community/device.json ]]; then
  device="$PWD/.build-live/community/device.json"
  node --input-type=module - "$device" <<'JS'
import {readFileSync} from 'node:fs'
const config = JSON.parse(readFileSync(process.argv[2]))
if (!/^https:\/\/[\w-]+\.[\w-]+\.workers\.dev$/.test(config.endpoint) ||
    !/^[a-f0-9]{64}$/.test(config.ticket) || config.certificate !== '') throw Error('Invalid community configuration')
JS
elif [[ ! -e "$dir/phone.json" ]]; then
  host=$(ipconfig getifaddr en0)
  cat > "$dir/server.cnf" <<CONF
[req]
distinguished_name=dn
prompt=no
x509_extensions=v3
[dn]
CN=$host
[v3]
subjectAltName=IP:$host
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
basicConstraints=critical,CA:FALSE
CONF
  openssl req -newkey rsa:2048 -x509 -sha256 -nodes -days 30 -keyout "$dir/phone.key" -out "$dir/phone.crt" -config "$dir/server.cnf" 2>"$dir/issue.log"
  node --input-type=module - "$host" <<'JS'
import {writeFileSync, readFileSync} from 'node:fs'
import {randomBytes, X509Certificate} from 'node:crypto'
import {isIPv4} from 'node:net'
const address=process.argv[2]
if(!isIPv4(address)||! /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) throw Error('Use a private Wi-Fi network')
const cert=new X509Certificate(readFileSync('.build-phone/phone.crt'))
writeFileSync('.build-phone/phone.json',JSON.stringify({endpoint:'https://'+address+':18796',certificate:cert.raw.toString('base64'),ticket:randomBytes(32).toString('hex')}))
JS
fi
if [[ -d "$dir/src" ]]; then
  mv "$dir/src" "$(mktemp -d "$dir/previous.XXXXXX")/src"
fi
mkdir -p "$dir/src/iOS"
cp -R iOS/{project.yml,Sources,Resources,Tests,Preview.entitlements} "$dir/src/iOS/"
cp "$device" "$dir/src/iOS/Resources/newsman-device.json"
if [[ -f .build-live/cloud/newsman-cloud.json ]]; then
  cp .build-live/cloud/newsman-cloud.json "$dir/src/iOS/Resources/"
fi
flags='DEBUG NEWSMAN_DEVICE'
if [[ "${NEWSMAN_APNS:-0}" == 1 ]]; then
  cp iOS/Push.entitlements "$dir/src/iOS/"
  flags="$flags NEWSMAN_APNS"
  # Set the entitlement on the phone app only. The UI test runner has its own ID.
  sed -i '' '/"CODE_SIGN_ENTITLEMENTS\[sdk=macosx/a\
        "CODE_SIGN_ENTITLEMENTS[sdk=iphoneos*]": Push.entitlements
' "$dir/src/iOS/project.yml"
  grep -q 'iphoneos.*Push.entitlements' "$dir/src/iOS/project.yml"
fi
cd "$dir/src/iOS"
xcodegen generate
xcodebuild -project FieldNews.xcodeproj -scheme FieldNews -destination 'generic/platform=iOS' -configuration Debug -derivedDataPath "$dir/DD" DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic SWIFT_ACTIVE_COMPILATION_CONDITIONS="$flags" build-for-testing
if [[ "${NEWSMAN_APNS:-0}" == 1 ]]; then
  result=$(codesign -d --entitlements :- "$dir/DD/Build/Products/Debug-iphoneos/FieldNews.app" 2>/dev/null | plutil -extract aps-environment raw -o - -)
  [[ "$result" == "development" ]] || { print -u2 'Missing development APNs entitlement'; exit 1; }
fi
