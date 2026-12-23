# onAir for iPhone and iPad

The SwiftUI app targets iOS and iPadOS 18 or later. Open [FieldNews.xcodeproj](FieldNews.xcodeproj) in Xcode and select the **FieldNews** scheme. The project includes the reader scripts, publisher allowlist, app icons and privacy manifest. No additional Swift packages are required.

## Run your own installation

1. Follow the [repository setup](../README.md) to deploy the public API and sharing website on your infrastructure. Use the public `--store` builds of the community and sharing services. Both Debug and Release use your public HTTPS endpoints by default. The example hosts are deliberately offline. A fresh install has no bundled news.
2. Configure the API and site hostnames before compiling. [PublicationPolicy.swift](Sources/Core/PublicationPolicy.swift) holds the two origins. [NewsLinks.swift](Sources/Core/NewsLinks.swift) and [UniversalLinks.entitlements](UniversalLinks.entitlements) must match the site host. Use bare HTTPS origins without a port, path or trailing slash. Keep the link tests in [ReaderChecks.swift](ReaderChecks/ReaderChecks.swift) in sync.
3. Use a unique bundle ID and select your team under **Signing & Capabilities**. If you use the UI test target, select a matching team and distinct test bundle ID for it too. The repository includes no team ID or signing secrets. [project.yml](project.yml) is the source for XcodeGen. Keep your local customizations there before regenerating the project with `xcodegen generate` in this directory.
4. Select a device and run the app. Check the feed and **Profile → Library sync**. See the [account guide](Community.md) for linking a second phone and the [editor guide](EditorChecks/README.md) for drafting a story.

## Build and test without signing

Run from the repository root on a Mac with full Xcode installed. The commands below were checked with Xcode 27.3. Adjust the developer directory if needed.

```sh
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcodebuild -project iOS/FieldNews.xcodeproj -scheme FieldNews \
  -configuration Debug -destination 'generic/platform=iOS' \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
./iOS/ReaderChecks/check.sh
./iOS/EditorChecks/check.sh
./iOS/StoreChecks/check.sh
```

Use `-configuration Release` to check the production build. The three check scripts run local tests on macOS, including iOS editor type checking. They do not install an app, require cloud credentials or launch a simulator. The separate Xcode UI tests expect a configured test environment.

## Optional capabilities

- **Remote alerts** require a signed app with the Push Notifications capability. Define `NEWSMAN_APNS` in Active Compilation Conditions on the app target. For production APNs, also define `NEWSMAN_APNS_PRODUCTION` and verify the final entitlements and provisioning profile. [Push.entitlements](Push.entitlements) is a development template. Set the APNs topic in the [server provider](../Service/community/providers.mjs) to the app bundle ID. Keep the `APNS_SENDER` secret on the server.
- **Universal Links** require Associated Domains, the matching site host and a deployed Apple association file for your signed application ID. Merge the applicable entries into the app target's entitlement file when enabling multiple capabilities.
- **Private device development** uses a separate opt-in script, [prepare-phone.command](../Tools/prepare-phone.command). Supply your own `DEVELOPMENT_TEAM` and install XcodeGen and Node.js 24+. This mode embeds a private pairing credential. Keep the generated workspace and app private and use the normal public build for distribution.
