# onAir sharing

The public website and its support forms are built by [the self-hosting guide](../SELF_HOSTING.md). The service binding reads an approved story, its source credit and its public cover. Personal settings, contact data and unpublished drafts stay in the API.

| Route | Purpose |
| --- | --- |
| `/s/{id}` | Story card with Open Graph metadata and an app link |
| `/read/{id}` | Browser reader and optional download links |
| `/cover/{id}.jpg` | Credited current media thumbnail when available |
| `/download`, `/privacy`, `/terms` | Public distribution and policy pages |
| `/support`, `/copyright`, `/delete-account` | Forms delivered to the operator inbox |

Social apps control their previews and cache lifetimes. Unavailable images fall back to onAir artwork. Changing a source or removing a story can take time to appear in third-party caches. Set up verified mobile app links and check them on signed devices before advertising direct handoff.

For a separate private API, omit `--store` to build the optional `onair-preview` Worker. Its service binding expects `onair-community`, and mobile associations are empty. Use the host of the preview Worker in the separate website and mobile source trees when testing a private deployment.
