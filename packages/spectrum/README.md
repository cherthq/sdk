# @trychert/sdk/spectrum

An iMessage provider for apps on `spectrum-ts` that use Chert lines. The app
keeps its code. The import and the key change.

```sh
npm install @trychert/sdk
```

```ts
import { Spectrum } from 'spectrum-ts';
import { imessage } from '@trychert/sdk/spectrum'; // was 'spectrum-ts/providers/imessage'

const app = await Spectrum({
  providers: [imessage.config({ projectId: process.env.CHERT_PROJECT_ID, apiKey: process.env.CHERT_FACETIME_TOKEN })],
});

for await (const [space, message] of app.messages) {
  if (message.content.type === 'text') await space.send(`You said: ${message.content.text}`);
}
```

Remove `projectId` and `projectSecret` from `Spectrum({ ... })`, and
`SPECTRUM_PROJECT_ID` and `SPECTRUM_PROJECT_SECRET` from the environment.
Without `projectId` and `apiKey`, the provider reads `CHERT_PROJECT_ID` and
`CHERT_FACETIME_TOKEN`. The key is a project API key (`ftk_...`) from
https://app.chert.dev, under **Developer**, **Project API keys**.

`spectrum-ts` 12.18 and `zod` 4 are peer dependencies.

## What stays the same

- `message.platform` is `imessage`. A direct chat has the ID `any;-;<phone number>`, so stored IDs of direct chats stay good.
- Text, streamed text, links, files and voice, also several in one message. Two texts next to each other become one text with a line break.
- `space.create`, `space.get`, `getMembers`, `getDisplayName`, `message.react`, `message.reply`, `message.edit`, `message.read`, typing, group name, members and leave.
- Received text, files, voice, groups and reactions. A file is downloaded when you call `read()`. `sender.address`, `partIndex` and `parentId` have the same names.
- `effect`, `background`, `nativeContactCard`, `customizedMiniApp` and `read` can be imported from here.

## What is different

| Feature | On Chert lines |
| --- | --- |
| Groups made with another provider | They are not on Chert. Open the group again with `space.create` and the same people. |
| ID of a new group | `space.create` gives `any;+;<the people>`. Messages from the group have its final ID, `any;+;<chat ID>`. Both IDs reach the group, also after a restart. Store the final ID if you add or remove people. |
| First message to a new group | Text without a link. Send a link or a file as the second message. Change the name or the people after the first message. |
| Files | JPEG, PNG, GIF, HEIC, WebP, MP4, MOV, MP3, M4A, WAV, AAC and PDF, up to 4.5 MB. Another file throws a `ChertError`. |
| Reply to one message, effect | Sent as a normal message |
| Voice | Sent as an audio file. A format other than M4A needs `ffmpeg`, as before. |
| Markdown | Sent as plain text |
| Contact cards, polls, stickers, apps, backgrounds, unsend, group photo | Not sent. The framework writes a warning and goes on. |
| Read receipts, poll votes and group changes from people | Not received |
| `app.webhook` | Not served. Keep the app running and read `app.messages`. |
| `fileCursorStore`, and messages while the app is off | Not available. Read those messages at `GET /api/v1/imessage/events`. |
| `getAttachment`, `getAvatar`, and other fields of a received message | Not available |
| More than one line | `space.create` uses the first line that can send, or `phone`. `space.get` uses the line of the conversation. If that is not clear, it uses `phone` of the configuration, or asks for it. |

A send that lost its answer is tried again with the same key, so it does not
make a second message. The first message to a new group is not tried again: the
provider looks for the group for up to one minute, and later sends to it wait.
After an error with no `status`, or with status 500 or higher, the message can
still have gone out, so read the conversation before you send it again. A
refusal throws a `ChertError` with `status`, `code` and `retryable`. When the
key stays refused for some minutes, `app.messages` ends with that error.
