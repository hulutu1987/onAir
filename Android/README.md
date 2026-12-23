# onAir for Android

The native Kotlin and Jetpack Compose app supports Android 10 (API 29) and later. It shares the same onAir service and reader assets as the iOS client. Home, 24h Live, interests, story playback, exports, writing and account tools are in `app/src/main`. The module contains no feed snapshot or operator credentials.

## Build from source

Open this directory in Android Studio, or install JDK 17 or 21, Android SDK Platform 36 and the Android SDK Build Tools. Set `ANDROID_HOME` or let Android Studio create `local.properties`. Run from `Android/` with the included Gradle wrapper. The first build downloads dependencies.

```sh
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

On Windows use `gradlew.bat`. The debug APK is `app/build/outputs/apk/debug/app-debug.apk`. To install on your own USB debugging device, use `adb -s "$SERIAL" install -r app/build/outputs/apk/debug/app-debug.apk`, with `SERIAL` set to its identifier from `adb devices`.

## Choose your server

**Hosted service.** Follow the [repository setup](../README.md) to deploy the public `--store` API and companion website. Configure the checkout before building. By default `debug` and `release` use that API over HTTPS with a separate session for each device. They refuse cross-origin redirects and ignore local pairing files. The `.invalid` hosts initially in the source do not resolve. Until you configure them these builds can compile but cannot fetch a feed.

**Local service.** To try your own development server over USB, start the [Node service](../Service/README.md) on port 8790. In this directory run the commands below. This separate app ID has the `.preview` suffix, allows loopback HTTP and keeps its own account and drafts. Use an ARM device for this variant.

```sh
./gradlew :app:assemblePreview
adb -s "$SERIAL" reverse tcp:8790 tcp:8790
adb -s "$SERIAL" install -r app/build/outputs/apk/preview/app-preview.apk
```

Keep the USB tunnel open while reading. Remove it afterward with `adb -s "$SERIAL" reverse --remove tcp:8790`. The optional `-Ppaired=true` and `-Pcloud=true` flags embed your private test pairing or cloud reader configuration into `preview` only. Leave both off for local use. Keep paired builds private.

## Configure a fork

- Change the example application ID in `app/build.gradle` to a unique ID. Keep the Kotlin source namespace `com.fieldnews.reader` unchanged. Use the same application ID in your web association, Android Intent links, Firebase registration and server notification settings.
- The API origin and public website live in `PublicEdition.kt`. Keep the host in `StoryLinks.kt`, `StoryLinksTest.kt` and the `app/src/main/AndroidManifest.xml` `/s/` link filter aligned with your website. The server needs your distribution signing certificate SHA-256 fingerprint in `/.well-known/assetlinks.json`. For Play App Signing, use the app signing certificate that signs the installed APK.
- `storecheck` is a debug-signed, minified build for testing the public service side by side. It uses the `.storecheck` suffix and omits App Links and push registration.
- A link to another service can open an article on the web. Sign-in and device pairing only work between installations that use the same service. Registration, posting approvals and content screening are handled by the server.

## Optional push and signing

For Firebase Cloud Messaging, register the exact application ID, save the Android **client** file as `app/google-services.json`, and build with `-PstorePush=true`. Only the four required client resources are added to normal debug and release builds. Configure the corresponding FCM sender on the server. Keep service accounts and sender keys off the device. Readers can enable notifications in Profile after the server is ready. All builds work without push configuration.

```sh
./gradlew :app:bundleRelease
# With Firebase client configuration
./gradlew :app:bundleRelease -PstorePush=true
```

By default `app/build/outputs/bundle/release/app-release.aab` is unsigned. For a signed bundle, provide all three environment variables in the build environment and repeat the same command. Use a secret manager for the password and keep your keystore outside the checkout.

| Variable | Value |
| --- | --- |
| `ONAIR_UPLOAD_STORE` | Absolute path to your PKCS#12 upload keystore |
| `ONAIR_UPLOAD_ALIAS` | Alias for the upload key |
| `ONAIR_UPLOAD_PASSWORD` | Shared store and key password |

## Development tests

- Run `./gradlew :app:lintRelease` for static checks. The JVM tests above can run without a device or service account.
- The optional Android instrumentation tests use local fixtures and write accounts, comments and drafts. On a dedicated test phone use `-PlocalUiTests=true` to give debug the `.uitest` application ID suffix and enable the loopback endpoints. Start `node ../Tools/test-services.mjs` after installing service dependencies. In a second terminal, forward ports 18791, 18792 and 18794 with `adb reverse`, then run `./gradlew -PlocalUiTests=true :app:connectedDebugAndroidTest` with only the test device connected. Stop the fixture service and remove the port forwards afterward.
- News outlets, video hosts and platform services retain their own terms. Review the media rights and privacy information for your deployment before distribution.
