# Self-host onAir

Run the commands from the repository root using Node.js 24 and a POSIX shell. Use accounts and projects you control. The repository contains no shared backend account, signing identity, administrator password or media archive. You can build and test all four Worker bundles locally without cloud credentials.

| Worker | Role | Connections |
| --- | --- | --- |
| `onair-trends` | Ranks reports with source, topic, time, search and reader signals | Scheduled every ten minutes. Private service binding. |
| `onair-api` | Runs accounts, sync, community moderation, video uploads, ratings, alerts and the support inbox | HTTPS, WebSockets, SQLite Durable Objects, Firebase reads, Workers AI, Images and the ranking service |
| `onair` | Serves story cards, the public reader and support pages | HTTPS and a private binding to the API |
| `onair-collector` | Collects and screens publishers' feeds, then commits a verified edition | Alternating one-minute checks, Firebase writes and private calls to ranking and API services |

The two collector roles share infrastructure. The API uses one ordered account database. Review your [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Durable Objects usage](https://developers.cloudflare.com/durable-objects/platform/pricing/), AI, image processing and [Firebase quotas](https://firebase.google.com/pricing). Collection, media and reader traffic consume resources. Decide on a budget and alert thresholds before enabling scheduled work. MIT covers onAir code. Check rights to display, process, redistribute or download third-party media separately.

## 1. Check out and configure

Use an empty Cloudflare Workers namespace with a workers.dev subdomain. Check that the four script names above are unused in your account. The deployment commands update existing names. Set up SQLite Durable Objects, Workers AI and Images where required for your account. Create a dedicated Firebase project and a **locked** default [Realtime Database in us-central1](https://firebase.google.com/docs/database/locations). This version validates the exact HTTPS address `PROJECT_ID-default-rtdb.firebaseio.com`. Use a project without unrelated data.

Replace the example values with your workers.dev subdomain label, Firebase project ID, application ID and public support email. Use the same application ID for both phones. See the [repository guide](../README.md) if you only want to build locally.

```sh
npm ci --prefix Service
npm ci --prefix Service/edge
npm ci --prefix Service/deploy
node Tools/configure.mjs --tenant your-tenant --project your-project-id --app-id org.example.reader --contact desk@example.org
node Tools/configure-live.mjs
npm test --prefix Service
node Service/build-store.mjs
```

The first configuration command updates files in your checkout. The second generates a private path and Firebase rules under `.build-live/cloud/`. The build command verifies the service names and bindings and writes four deployment directories under `Service/dist/`. It makes no deployments. Keep both generated directories out of any public archive. Back up the private directory securely. If you move to a fresh checkout, restore your own saved files so the database path stays the same.

## 2. Initialize the dedicated database and credentials

1. In the Firebase console verify the project and default instance. Review `.build-live/cloud/database.rules.json`. Publish its contents in the Realtime Database Rules editor **only on the new dedicated database**. This replaces the selected database's rules. The rules permit reads of the public edition, named channels and screened images at the generated path. They deny client writes and access to collector state. Treat all material under the readable branches as public.
2. Create a [service account](https://firebase.google.com/docs/database/rest/auth) named `newsman-collector` in that project. Its email must be `newsman-collector@PROJECT_ID.iam.gserviceaccount.com`. It needs read and write access to this Realtime Database. See [Firebase database roles](https://firebase.google.com/docs/projects/iam/roles-predefined-product) and restrict privileges to this dedicated project. Save its JSON key in a private directory outside this checkout.
3. Run the following command once, using your key's actual path. It checks the project and account, generates a random administrator secret, and creates two private Wrangler input files without overwriting previous values.

```sh
node Service/prepare-store-secrets.mjs "$HOME/private/collector.json"
```

Only the collector gets the database write identity. Only the API gets `OWNER`, which grants access to sensitive user and moderation data. Keep both secret files, the original key and the private database path out of chats, Git, screenshots, build logs, mobile apps and browser code. Never enable a public database write rule.

## 3. Deploy in dependency order

Review the website policies and contact text in [share/site.mjs](share/site.mjs) against your own practices before publishing. Set `ONAIR_OPERATOR` and any optional variables below, then rebuild. Use [Wrangler](https://developers.cloudflare.com/workers/wrangler/commands/workers/) from the lockfile. Verify the authenticated account before the first deploy command.

```sh
export ONAIR_OPERATOR="Your public operator name"
node Service/build-store.mjs
wrangler=Service/edge/node_modules/.bin/wrangler
"$wrangler" login
"$wrangler" whoami
```

The commands below publish to your Cloudflare account. The collector starts checking its mode on deployment.

```sh
"$wrangler" deploy --config Service/dist/trends/wrangler.json
"$wrangler" deploy --config Service/dist/api/wrangler.json --secrets-file .build-live/cloud/api.secrets.json
"$wrangler" deploy --config Service/dist/site/wrangler.json
"$wrangler" deploy --config Service/dist/collector/wrangler.json --secrets-file .build-live/cloud/collector.secrets.json
```

## 4. Enable collection and check the first edition

In Realtime Database, locate the path from the local `newsman-cloud.json` endpoint. Under `v1/<generated key>/edge/mode`, create a **string** with value `active`. Create parent nodes as needed. This deliberate step enables publishing. Missing or unrecognized modes leave publishing paused. Use `probe` for a collection check without committing an edition or `off` to pause publishing. The scheduled tasks can still consume resources while paused.

Allow several schedule cycles. Check the sibling `primary` and `standby` records in the database, then `edition/updatedAt` next to the `edge` branch. Run the read-only site check.

```sh
node Tools/store-status.mjs
```

A health response alone does not establish a successful collection. Check the timestamp, then open the configured apps and verify a headline, an attributed image and the original source. If the first edition stays empty, inspect publisher availability, Worker bindings, database roles, rules, schedule and AI or image quotas. The collector requires enough recent distinct stories and accepted media. Collection failures preserve the previous successful edition.

The API serves the moderation page at `https://onair-api.YOUR-TENANT.workers.dev/manage`. Use the `OWNER` value from the private API secrets file. Review support, rights requests, deletion requests, reported posts, identity applications and videos regularly. A web form creates an inbox request. Account removal requires additional ownership verification. Users can also delete their own accounts in the app.

## Editor and private feedback

The API uses its existing Workers AI binding to run [Google Gemma 4](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/) for opt-in copyediting. No Google API key is needed. Check [Workers AI pricing and quotas](https://developers.cloudflare.com/workers-ai/platform/pricing/) for your account. Moderation and editing share the account allowance. To disable editing while keeping moderation, set the API Worker secret `DISABLE_GEMMA_EDITOR` to `1`. Recheck `gemmaEditorEnabled` with an authenticated `GET /library` after deployment.

- Each `POST /editor/gemma` requires a session, explicit `consent: true`, a `title` of up to 120 characters, a `body` and a `format` of `short`, `medium` or `long`. Limits are 300, 1,000 and 2,000 graphemes respectively, with a combined title and body limit of 9,600 UTF-8 bytes. The response contains a suggested title and body. The endpoint neither saves nor publishes them.
- By default, the public API permits two requests per minute per reader, five per reader per 24 hours, eight per network address per 24 hours and twelve per deployment per 24 hours. The private deployment caps usage at four per 24 hours. These limits count attempts, including failed requests. They do not guarantee a particular cost. Local paragraph tools remain available without AI.
- The API creates the private dismissal table at startup. Older clients ignore the extra fields. New clients check `supportsDismissals` and send `dismiss` or `restore` with a story ID, device ID and unique operation ID in a library patch. See [how ranking handles feedback](../docs/recommendations.md).
- Run `node --test Service/test/{gemma-editor,recommendations,coverage,front,global-trends}.test.mjs` in Bash or Zsh. After deployment verify that a fresh authenticated account can read its feed with personalization on and off, undo a hide on a linked session and receive a preview for a non-sensitive sample. Never use a real reader’s manuscript to check the provider.

## Optional services and updates

- **Recommendations.** The account API runs [personalized ranking](../docs/recommendations.md) on its local SQLite data. Existing accounts receive an additive index migration. The API exposes `recommendations` in `GET /health` and `supportsPersonalizedNews` in the authenticated library. The standard store build binds the collector to this API. Check two consecutive automatic edition updates before testing phone delivery. An X account, X API token and external inference service are unnecessary for ranking.
- **Two APIs consuming one edition.** For operators running both services in one namespace with the same verified publisher endpoint, `node Service/edge/build.mjs Service/dist/dual --also-store` keeps preview alerts and regional replication and adds `STORE_ALERTS` for the public API. Deploy this collector in place of the single-target build. Each API deduplicates separately. Only the published news crosses this boundary. Keep account databases, device registrations and credentials separate. For isolated environments keep the standard single-target builds.

- **Notifications.** Set encrypted Worker secrets on the API only. `FCM_SENDER` is a separate service-account JSON value with permission to send notifications in this Firebase project. `APNS_SENDER` is JSON with `team`, `kid` and `key` fields. Complete the platform steps in [Android](../Android/README.md) and [iOS](../iOS/README.md). Without these values the corresponding remote provider is unavailable.
- **Links.** Supply `ANDROID_APP_SIGNING_SHA256` for the actual installed signing certificate and `APPLE_APP_ID_PREFIX` plus `APPLE_BUNDLE_ID` for a build with Associated Domains. Add verified public store URLs as `ONAIR_ANDROID_DOWNLOAD` and `ONAIR_IOS_DOWNLOAD`. These are build environment variables for the website. Unconfigured association files list no apps.
- **Private testing.** The optional [regional replica setup](global/README.md) uses a separate preview API and access ticket. Its collector build has different downstream bindings. Keep this stack in a separate account and database if you also operate the public service.
- **Upgrades.** Preserve the configured names, instance IDs, secret files, migrations, schedules and database path. Rebuild after configuration changes, verify the resulting configuration, and deploy in the order above. Test a rollback against a separate database before changing storage schemas. Keep backups and rotate credentials with your own providers.
