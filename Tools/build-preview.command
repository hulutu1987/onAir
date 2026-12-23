#!/bin/zsh
set -eu
cd "${0:A:h:h}"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
xcodebuild -quiet -project iOS/FieldNews.xcodeproj -scheme FieldNews \
    -destination "platform=macOS,arch=$(uname -m),variant=Mac Catalyst" -configuration Release \
    -derivedDataPath .build-mac SWIFT_ACTIVE_COMPILATION_CONDITIONS='$(inherited) LOCAL_PREVIEW' \
    CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM="" ENABLE_HARDENED_RUNTIME=YES \
    CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO build
mkdir -p Preview
out="Preview/onAir.app"
ditto ".build-mac/Build/Products/Release-maccatalyst/FieldNews.app" "$out"
codesign --verify --strict "$out"
echo "Mac 本机预览版已生成"
