#!/bin/zsh
set -euo pipefail
cd "${0:A:h:h}"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
. Tools/node-runtime.zsh
mkdir -p QA
# Dedicated test simulator only. The app will save synthetic drafts during this suite.
D="$(xcrun simctl list devices available -j | node -e "const ds=Object.values(JSON.parse(require('fs').readFileSync(0)).devices).flat(); console.log(ds.find(d=>d.name==='FieldNews iPhone 17 Pro')?.udid || '')")"
if [[ -z "$D" ]]; then
  D="$(xcrun simctl create 'FieldNews iPhone 17 Pro' com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro)"
fi
xcrun simctl bootstatus "$D" -b
for port in 18791 18792 18793 18794; do
  if nc -z 127.0.0.1 "$port"; then echo "端口 $port 已占用，停止测试"; exit 1; fi
done
node Service/safety/setup.mjs
node Tools/test-services.mjs &
testpid=$!
trap 'kill "$testpid" 2>/dev/null || true' EXIT
testname="ui-$(date +%Y%m%d-%H%M%S)"
testArgs=()
testSummary=QA/tests.json
if [[ "${1:-}" == "--supervisor" ]]; then
  testArgs=(-only-testing:FieldNewsUITests/FieldNewsUITests/testActiveSupervisor)
  testSummary=QA/supervisor-tests.json
elif [[ "${1:-}" == "--ranking" ]]; then
  testArgs=(-only-testing:FieldNewsUITests/FieldNewsUITests/testCreator -only-testing:FieldNewsUITests/FieldNewsUITests/testSourcesAndDates)
  testSummary=QA/ranking-tests.json
elif [[ "${1:-}" == "--branding" ]]; then
  testArgs=(-only-testing:FieldNewsUITests/FieldNewsUITests/testOffline)
  testSummary=QA/branding-tests.json
fi
xcodebuild -project iOS/FieldNews.xcodeproj -scheme FieldNews -sdk iphonesimulator \
  -destination "id=$D" -derivedDataPath .build -parallel-testing-enabled NO \
  -resultBundlePath "QA/$testname.xcresult" "${testArgs[@]}" test > "QA/$testname.log" 2>&1 || {
  tail -30 "QA/$testname.log"
  exit 1
}
xcrun xcresulttool get test-results summary --path "QA/$testname.xcresult" > "$testSummary"
xcrun xcresulttool export attachments --path "QA/$testname.xcresult" --output-path ".build/$testname"
node - "$testname" <<'JS'
const fs = require('fs'), dir = './.build/' + process.argv[2] + '/'
for(const item of require(dir+'manifest.json').flatMap(f=>f.attachments)) {
  const name = item.suggestedHumanReadableName.split('_')[0]
  if (/^[a-z]+$/.test(name)) fs.copyFileSync(dir + item.exportedFileName, 'QA/'+name+'.png')
}
JS
grep -E "Test Case .* passed|TEST SUCCEEDED" "QA/$testname.log"
