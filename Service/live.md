# onAir edition distribution

See [Self-hosting](SELF_HOSTING.md) for the public stack. The collector publishes editorial data in one atomic Firebase update under a privately configured path. Mobile apps use the public account Worker. The reader Worker verifies publication data before importing a new edition.

| Relative database path | Purpose |
| --- | --- |
| `edition` | Timestamp, serialized edition and integrity digest |
| `channels/global`, `channels/english` | Two sets of ten headlines |
| `channels/topic-*` | [Interest feeds](topics.mjs) |
| `photos/safe-*` | Screened media thumbnails with content identifiers |
| `edge` | Private collector state, lease, mode and health records |

The 24-hour live wire comes from the same edition. The client omits items outside the rolling window. Headlines have a separate minimum holding period. Only the first four branches above have public read rules. Drafts, account data, comments and creator media belong in the community service.

Use `node Tools/verify-publication.mjs` from the repository root to inspect a configured edition. This can consume significant bandwidth. Collection cadence and source checks are covered in the [collector notes](edge/README.md).
