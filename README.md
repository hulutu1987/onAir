# onAir

**A self-hosted news reader with native iOS and Android apps.** Follow ten headlines, switch to a topic-filtered 24-hour wire and open the reporting behind each story.

[简体中文](README.zh-CN.md) · [Download source ZIP](https://github.com/hulutu1987/onAir/archive/refs/heads/main.zip) · [Self-hosting](Service/SELF_HOSTING.md) · [MIT license](LICENSE)

**Recommendations adapted from [X’s open-source algorithm](https://github.com/xai-org/x-algorithm).** onAir uses its own weights for saves, ratings, reposts, comments and reports to order Interests and select important alerts. [See the weights and privacy controls](docs/recommendations.md).

![onAir — The world in 10 headlines](docs/onair.png)

## What you can run

- **Read.** Open a headline for the full article, credited images, related coverage and video. Use **Show original** to switch back from a device translation. When the publisher’s page is unavailable, the app can show a report matched to the same event from another outlet. It identifies the source of the text and links to both publishers. If no complete report is available, you can open the publisher’s page from the summary.
- **Follow.** Choose interests, filter the text wire and set quiet hours. The ranking service uses recency, geography, independent coverage, trends and reader feedback.
- **Report.** Write short, medium or long reports with photos or video, save drafts and export credited images and PDFs. The hosted service handles creator verification, comments, ratings, reports and moderation.
- **Sync.** Pair devices to share saved stories, drafts, preferences and account state across platforms. Host the collector, ranking service, community API and web reader under your own accounts.

The default mobile endpoints end in `.invalid`. A fresh build never connects to the maintainer’s account service. The repository contains the applications, backend, deployment tooling and tests. You provide live sources, hosting and any credentials required by the features you enable.

## Inside onAir

Captured on a Pixel 9a. Select any screenshot to open it at full size.

<table>
  <tr>
    <td align="center" width="33%">
      <a href="docs/screenshots/top-ten.png"><img src="docs/screenshots/top-ten.png" width="100%" alt="Trending headlines with a credited cover image"></a><br>
      <strong>Top 10</strong>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshots/live.png"><img src="docs/screenshots/live.png" width="100%" alt="The live news timeline with topic filters"></a><br>
      <strong>24h Live</strong>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshots/topics.png"><img src="docs/screenshots/topics.png" width="100%" alt="Choose which topics to follow"></a><br>
      <strong>Interests</strong>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="docs/screenshots/translation.png"><img src="docs/screenshots/translation.png" width="100%" alt="A report translated into Chinese with the Show original button"></a><br>
      <strong>Translate</strong>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshots/ratings.png"><img src="docs/screenshots/ratings.png" width="100%" alt="Voice comments and a 1 to 10 rating scale"></a><br>
      <strong>Ratings</strong>
    </td>
    <td align="center" width="33%">
      <a href="docs/screenshots/editor.png"><img src="docs/screenshots/editor.png" width="100%" alt="Report templates, topic menu and writing tools"></a><br>
      <strong>Editor</strong>
    </td>
  </tr>
</table>

## Try it locally

Install Node.js 24 with npm. Download the ZIP above and open the extracted folder, or clone with Git.

```sh
git clone https://github.com/hulutu1987/onAir.git
cd onAir
npm ci --prefix Service
node Tools/smoke.mjs
```

The smoke check starts a temporary server, creates one in-memory reader, verifies the empty feed and exits. No cloud account is needed. To collect live news locally, run these commands from the repository root.

```sh
# On macOS with Xcode, install the optional local moderation engine first.
# node Service/safety/setup.mjs

NEWSMAN_PORTABLE_MEDIA=1 npm start --prefix Service
```

Check [local service health](http://127.0.0.1:8790/health) in another window. Wait for `updatedAt` to fill in. The first edition needs enough eligible live reports. There is no sample feed fallback. The portable mode screens publisher text and limits images to approved media. On macOS, run the setup command and then `npm start --prefix Service` without the flag for full local screening. Keep the development server on loopback.

## Build the clients

| Target | Requirements | Instructions |
| --- | --- | --- |
| iPhone and iPad | Xcode, iOS 18 or later, your team for installation | [Open the project, build and sign](iOS/README.md) |
| Android | JDK 17 or 21, Android SDK 36, Android 10 or later | [Build the APK or connect a USB phone to the local server](Android/README.md) |
| Mac preview | Xcode with Mac Catalyst, Node.js 24 | Run `./启动onAir.command` on macOS for a local development build |

## Connect your own service

Follow the [deployment guide](Service/SELF_HOSTING.md). The public stack uses Cloudflare Workers, Durable Objects and a dedicated Firebase Realtime Database. Check provider quotas and pricing for your traffic. You can inspect, modify and test the code without a cloud subscription.

Start with a fresh checkout. Replace all four sample values with your public settings. Use only the subdomain label before `.workers.dev`. Run the command once with `--dry-run` to validate the inputs, then without that flag to update both clients, the website, the service and the related tests.

```sh
node Tools/configure.mjs --tenant my-tenant --project my-project-id \
  --app-id org.example.reader --contact desk@example.org --dry-run
```

This edits source files locally when applied. It never contacts a provider. Keep database credentials, administrator secrets, signing keys, pairing codes and local databases outside source control. Before opening registration, configure the site policies and contact desk for your operation, arrange moderation and check permissions for each source.

## Development

```sh
npm ci --prefix Service/edge
npm ci --prefix Service/deploy
node Tools/build-reader.mjs --check
npm test --prefix Service
node Service/build-store.mjs
```

The last command builds all four Workers locally. Some tests require the optional macOS classifier. Test fixtures stay in the test suite. A cloud deployment is a separate step.

| Change | Start here |
| --- | --- |
| Publishers and selection | [Source list](Service/feeds/sources.mjs) · [Feed pipeline](Service/feeds/README.md) · [Social sources](Service/feeds/social.md) |
| Ranking and points | [Trend signals](Service/trends/README.md) · [Points](Service/points.md) |
| Article extraction | [Shared reader](Reader/README.md) · [Extractor](Reader/extract.js) |
| Accounts and moderation | [Service](Service/README.md) · [Community](Service/community/README.md) · [Videos and ratings](Service/community/video-ratings.md) |
| Public sharing | [Web reader and support pages](Service/share/README.md) |

## License

Copyright (c) 2026 hulutu1987. The original onAir software is available under the [MIT License](LICENSE). You may use, modify, self-host, redistribute and sell copies. Keep the copyright and permission notice with copies or substantial portions. [Third-party components and publisher content](THIRD_PARTY.md) retain their own terms.
