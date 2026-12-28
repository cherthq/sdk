# Chert SDK

This public repository contains Chert language clients, provider compatibility
adapters and the developer CLI. See README.md for each language's supported API
surface and package availability. Source previews are not registry releases.

Tests use synthetic credentials and local HTTP contracts. Package publication
and service deployment are separate from source integration.

## Public documentation

Edit [docs.chert.dev](https://docs.chert.dev) in [`mintlify/`](mintlify/).
Keep navigation in `mintlify/docs.json` and the site index in
`mintlify/llms.txt` in sync. The root `llms.txt` and the guides in `docs/`
serve SDK users separately.

With the Mintlify CLI installed, run these commands from the repository root.

```sh
cd mintlify
mint validate
mint broken-links
mint dev
```

Review the preview before merging. Changes to the site on `main` deploy
through Mintlify without an SDK release. Keep internal material out of this
public repository.

The site content and assets in `mintlify/`, including logos, photos and
screenshots, retain their existing terms and are outside the SDK’s MIT license.
