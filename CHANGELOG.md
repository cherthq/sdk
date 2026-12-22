# Changelog

## Unreleased (npm)

### Added

- **`@trychert/sdk/spectrum`, an iMessage provider for apps on `spectrum-ts`.**
  An app changes one import and its key, and runs on Chert lines. `spectrum-ts`
  and `zod` are optional peer dependencies. See
  [the guide](packages/spectrum/README.md).

### Changed

- **Default API addresses are now app.chert.dev and console.chert.dev; the
  trychert.com addresses keep working.** Every language client now defaults to
  `https://console.chert.dev` for iMessage and `https://app.chert.dev` for
  FaceTime, with the same `/api/v1` paths. A base URL that you set yourself is
  used unchanged.
- **The SDK installs no provider SDK and no TypeScript.** `sendblue`,
  `@linqapp/sdk` and `@blooio/sdk` are optional peer dependencies, and
  `typescript` is no longer a dependency. A plain install is one package.
- **Provider adapters need the provider SDK in your project.** The `linq`,
  `sendblue` and `blooio` adapters extend it. `chert-sdk adopt --write` now keeps
  that package in `package.json`; it used to remove it.
- **`chert-sdk adopt` needs TypeScript 5 to read JavaScript and TypeScript.** It
  loads the compiler only when it scans code, and says how to run it when the
  compiler is missing: `npx -p @trychert/sdk -p typescript@5 chert-sdk adopt <path>`.

### Upgrade steps for adapter users

- If you import `@trychert/sdk/sendblue-adapter`, `linq-adapter` or
  `blooio-adapter`, install the provider SDK in your own project. These are the
  tested versions:
  `npm install sendblue@3.20.1`, `npm install @linqapp/sdk@0.78.0` or
  `npm install @blooio/sdk@0.0.2`.
- If you ran `chert-sdk adopt --write` with 0.4.0, it removed the provider
  package from your `package.json`. Add it back with the command above, or the
  adapter import fails with `ERR_MODULE_NOT_FOUND`.
- Other subpaths (`imessage`, `facetime`, the fetch adapters and the root
  export) need no extra package.

## npm 0.4.0 and Python 0.3.0 source

npm 0.4.0 is published from the verified artifact in the
[v0.4.0 release](https://github.com/cherthq/sdk/releases/tag/v0.4.0).
Python 0.3.0 remains unpublished; PyPI remains 0.2.3 pending its separate
publisher path. See the [release record](docs/RELEASING.md) for verification.

### Changed in Python 0.3.0 (since PyPI 0.2.3)

- **Missing-transcript errors report `transcript_not_found`.** The newly exposed
  transcript helper raises this code for a missing transcript rather than
  returning an empty transcript or the generic `request_failed` code. Existing
  generic requests also recognize this server code. Branch on the code, not
  formatted error text. Recognized error codes do not retain raw server messages.

### Fixed in npm 0.4.0 (since npm 0.3.0)

- Align JavaScript `getMessage` validation with the standalone hosted API.
  `MessageLookup.chat_id` is optional because the host can omit it. The legacy
  `received` variant exposes `spectrum_message_guid`, not `message_guid`.
  Callers must handle an absent chat ID and read the recorded identifier under
  its actual server field. The SDK preserves the response without synthesizing
  aliases. This corrects the previously published TypeScript response contract.

### Added in npm 0.4.0 and Python 0.3.0 source

- **Gated FaceTime Add People.** TypeScript and Python add invitation submission
  and operation lookup methods, with matching examples in
  [Add People](docs/ADD_PEOPLE.md). The backend must explicitly enable the
  capability for the call. An accepted operation is not proof that anyone joined;
  reconcile its recorded outcome. This does not enable production support.
  Participant errors expose allowlisted codes and a valid operation UUID for
  reconciliation, not arbitrary server details or message text.

### Added in Python 0.3.0 (since PyPI 0.2.3)

- **Public resource reads.** Add project discovery, integration metadata, recorded
  call transcripts and the newest recorded chat-message window. Discovery uses a
  signed-in user bearer without a project header; other reads require authorized
  project or messaging credentials. History is not a delivery probe or a complete
  paginated export. Python does not add JavaScript's chat-creation or single-message
  lookup helper. See the [Python examples](python/README.md#unreleased-public-resource-reads).
- **Direct-media request fields.** Customer-managed call requests can describe
  `media_transport`, `media_url`, `media_token` and an optional remote participant
  identity. The hosted backend does not yet accept direct transport; these fields
  are not a service-availability or interoperability claim.

Other language versions remain unchanged source previews. Internal transfer
routes are not public SDK operations. Native taps, Android invites and automated
onboarding (#42) are not functional features of these candidates.

## 0.3.0

`@trychert/sdk` 0.3.0 (npm). Python source is versioned 0.3.0, but this release
does **not** publish it: `chert-sdk` remains 0.2.3 on PyPI.

### Changed

- **Missing-transcript errors have a new `code`.** When a FaceTime response
  contains `error.code: "transcript_not_found"`, JavaScript
  `ChertApiError.code` is now `transcript_not_found`, not `request_failed` as in
  0.2.3. The formatted error text includes that code and changes too. Update
  handlers that matched `request_failed` for missing transcripts to match
  `transcript_not_found`; do not branch on formatted error text. The new
  transcript helper also reports a missing transcript as an error, not an empty
  transcript. This release is not purely additive.

### Added

- **Inspect FaceTime error codes without retaining server messages.** JavaScript
  `ChertApiError.serverCode` exposes recognized codes, maps unrecognized or
  malformed codes to `unknown`, and is `undefined` when no code is provided.
  This property is additive; it does not make the release's `code` behavior
  unchanged (see **Changed** above). Error text keeps its existing format and
  does not include raw server messages. Raw server messages and response bodies
  are not retained in the error.
- **Add public resource helpers.** JavaScript adds project discovery,
  integration metadata and recorded call transcripts, plus chat creation,
  recorded chat history and message status. Chat creation requires a stable
  idempotency key; replay outcomes must be reconciled rather than treated as
  delivery receipts. Project discovery uses a signed-in user bearer.
- **Add Better Auth phone transport alongside email.** The optional server-only
  `@trychert/sdk/better-auth` subpath sends phone verification messages through
  Chert. Better Auth owns code storage, verification and expiry. This transport
  does not guarantee iMessage-only delivery or prevent SMS fallback. Codes can
  remain in the recipient's message history after they expire.
- **Add direct-media request fields.** Customer-managed calls can describe
  `media_transport: "direct"`, `media_url`, `media_token` and an optional remote
  participant identity. Existing LiveKit request bodies are unchanged. These
  fields do not establish hosted service availability or media interoperability.
- **Preserve deployment URLs and replay details.** Integration helpers retain
  inherited host configuration and recorded chat replay outcomes. Setup guides
  distinguish package availability from service support.

Other language clients remain source previews, not new registry releases.
Custom video, living services, screen sharing, call video composition and
terminal billing retain their documented service-availability limits.

## 0.2.3

See the [0.2.3 release notes](https://github.com/cherthq/sdk/releases/tag/v0.2.3)
for the npm and PyPI release, including the text-send route correction and
unchanged limits on unavailable services.
