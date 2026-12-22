import { definePlatform, UnsupportedError, type Content, type Platform, type Space } from 'spectrum-ts';
import { asAttachment, asCustom, asText, asVoice, createLogger, ensureM4a, type ProviderMessageRecord } from 'spectrum-ts/authoring';
import { background, effect as withEffect, imessage as original, nativeContactCard } from 'spectrum-ts/providers/imessage';
import z from 'zod';
import { ChertLines, chatOf, handleOf, spaceId, type Rec, type SpaceRef } from './lines.js';

export { ChertError } from './lines.js';
/** The builders of the original module, so one import gives them all. What lines cannot do is skipped with a warning. */
export { background, customizedMiniApp, nativeContactCard, read } from 'spectrum-ts/providers/imessage';
/** Lines have no effects. The message goes out without it, because the person must get the words. */
export const effect: typeof withEffect = (input, name) => ({ build: async () => (await withEffect(input, name).build() as unknown as { content: Content }).content });

const NAME = 'imessage';
const log = createLogger('spectrum.imessage');
const spaceSchema = z.object({ id: z.string(), type: z.enum(['dm', 'group']), phone: z.string() });
const messageSchema = z.object({ partIndex: z.number().optional(), parentId: z.string().optional() });
const env = (name: string) => (typeof process === 'undefined' ? undefined : process.env[name] || undefined);

const config = z.object({
  /** Your Chert project ID. Default: `CHERT_PROJECT_ID`. */
  projectId: z.string().optional(),
  /** A Chert project API key (`ftk_...`). Default: `CHERT_FACETIME_TOKEN`. */
  apiKey: z.string().optional(),
  /** The line for new conversations. Default: the first line of the project. */
  phone: z.string().optional(),
  baseUrl: z.string().default('https://app.chert.dev'),
  /** Time between two reads for new messages, in milliseconds. */
  pollMs: z.number().positive().default(1500),
});

const TAPBACKS = { love: '❤️', like: '👍', dislike: '👎', laugh: '😂', emphasize: '‼️', question: '❓' } as const;
const plain = (emoji: string) => emoji.replace(/\uFE0F/g, '');
const tapback = (emoji: string) => Object.entries(TAPBACKS).find(([, value]) => plain(value) === plain(emoji))?.[0];

const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const date = (value: unknown): Date => new Date(str(value) ?? Date.now());

/** The parts of one message. A kind that lines do not have is refused, so nothing goes out in another form. */
async function partsOf(client: ChertLines, content: Content): Promise<Rec[]> {
  switch (content.type) {
    case 'text': return [{ type: 'text', value: content.text }];
    case 'richlink': return [{ type: 'link', value: content.url }];
    case 'attachment': return [{ type: 'media', attachment_id: await client.upload(content.name, content.mimeType, await content.read()) }];
    case 'voice': {
      const bytes = await content.read(), { buffer } = /m4a/i.test(content.mimeType) ? { buffer: bytes } : await ensureM4a(bytes, content.mimeType);
      return [{ type: 'media', attachment_id: await client.upload(`${(content.name ?? 'voice').replace(/\.\w+$/, '')}.m4a`, 'audio/m4a', buffer) }];
    }
    // An effect from the original module. The framework does not make its markdown plain, so the source goes out.
    case 'effect' as never: {
      const { content: inner } = content as unknown as { content: Content };
      return partsOf(client, inner.type === 'markdown' ? asText(inner.markdown) : inner);
    }
    case 'group': return (await Promise.all(content.items.map(item => partsOf(client, item.content)))).flat().reduce<Rec[]>((parts, part) => {
      const last = parts.at(-1);
      // The server refuses two texts next to each other.
      return last?.type === 'text' && part.type === 'text' ? [...parts.slice(0, -1), { type: 'text', value: `${last.value}\n${part.value}` }] : [...parts, part];
    }, []);
    default: throw UnsupportedError.content(content.type, NAME, 'Chert lines do not have this kind of message.');
  }
}

/** A part of a message has the ID `p:<n>/<message ID>`. */
function partOf(id: string): { message_id: string; part_index?: number } {
  const [, index, message] = /^p:(\d+)\/(.+)$/.exec(id) ?? [];
  return message ? { message_id: message, part_index: Number(index) } : { message_id: id };
}

/** The content of a received message. Several parts become one group, and each part has its own ID. */
function contentOf(client: ChertLines, message: { id: string; parts: unknown }, base: Omit<ProviderMessageRecord, 'id' | 'content'>): Content {
  const contents = (Array.isArray(message.parts) ? message.parts.map(rec) : []).map((part, index): Content => {
    const text = str(part.value) ?? str(part.text) ?? str(part.url);
    if (['text', 'link', 'rich_link', 'richlink'].includes(String(part.type)) && text) return asText(text);
    if (part.type !== 'media' && part.type !== 'voice') return asCustom({ imessage_type: 'unsupported-message', part });
    const id = str(part.attachment_id) ?? str(part.id), url = str(part.url), mimeType = str(part.mime_type) ?? 'application/octet-stream';
    const file = { id: id ?? `${message.id}:${index}`, name: str(part.name) ?? str(part.filename) ?? 'attachment', mimeType, size: typeof part.size_bytes === 'number' ? part.size_bytes : undefined,
      read: async () => { if (!id && !url) throw new Error('The file of this message was not stored.'); return client.download(id ?? '', url); } };
    return part.type === 'voice' ? asVoice(file) : asAttachment(file);
  });
  if (contents.length <= 1) return contents[0] ?? asCustom({ imessage_type: 'unsupported-message' });
  // The framework gives the items their methods when it wraps the message.
  return { type: 'group', items: contents.map((content, index) => ({ ...base, id: `p:${index}/${message.id}`, partIndex: index, parentId: message.id, content })) } as unknown as Content;
}

async function received(client: ChertLines, event: Rec): Promise<ProviderMessageRecord | undefined> {
  const data = rec(rec(event.payload).data), chat = rec(data.chat), message = rec(data.message);
  const line = str(rec(chat.owner_handle).handle) ?? str(rec(event.payload).to) ?? '';
  const person = str(rec(message.sender_handle).handle) ?? str(rec(data.sender_handle).handle) ?? str(rec(event.payload).from);
  const chatId = str(chat.id);
  if (!person || !chatId) return undefined;
  const type = chat.is_group === true ? 'group' as const : 'dm' as const;
  const space = { id: type === 'group' ? spaceId.group(chatId) : spaceId.direct(person), type, phone: line };
  client.remember(space, chatId);
  const base = { direction: 'inbound' as const, sender: { id: person, address: person }, space };

  if (event.type === 'reaction.added') {
    const reaction = rec(data.reaction), target = str(reaction.target_message_id);
    const kind = str(rec(reaction.reaction).kind) ?? str(reaction.reaction) ?? '';
    const emoji = TAPBACKS[kind as keyof typeof TAPBACKS] ?? str(rec(reaction.reaction).emoji) ?? kind;
    if (!target || !emoji) return undefined;
    const found = await client.message(target).catch(() => undefined);
    const outbound = found?.is_from_me === true;
    const about = { id: target, direction: outbound ? 'outbound' as const : 'inbound' as const, space, timestamp: date(found?.created_at), ...(outbound ? {} : { sender: base.sender }) };
    const on = { ...about, content: contentOf(client, { id: target, parts: found?.parts }, about) };
    return { ...base, id: str(reaction.id) ?? str(event.event_id) ?? `${target}:reaction`, timestamp: date(reaction.applied_at),
      content: { type: 'reaction', emoji, target: on } as unknown as Content };
  }
  const id = str(message.id);
  if (!id) return undefined;
  const at = { ...base, timestamp: date(message.sent_at ?? event.created_at) };
  const parts = message.parts ?? [{ type: 'text', value: message.text }];
  return { ...at, id, content: contentOf(client, { id, parts }, at) };
}

/** A generator that waits cannot be closed from outside. This one gets a signal that ends its wait. */
function closable<T>(run: (signal: AbortSignal) => AsyncGenerator<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const stop = new AbortController(), source = run(stop.signal);
      return { next: () => source.next(), return: async value => { stop.abort(); return source.return(value); } };
    },
  };
}

const defined = definePlatform(NAME, {
  config,
  static: { effect: original.effect },
  lifecycle: {
    createClient: ({ config: { projectId = env('CHERT_PROJECT_ID'), apiKey = env('CHERT_FACETIME_TOKEN'), ...rest }, signal }) =>
      ChertLines.open({ projectId, apiKey, ...rest }, signal),
    destroyClient: async ({ client }) => client.close(),
  },
  user: {
    schema: z.object({ address: z.string().optional(), country: z.string().optional(), service: z.enum(['iMessage', 'SMS', 'RCS', 'unknown']).optional() }),
    resolve: async ({ input }) => ({ id: input.userID, address: input.userID }),
  },
  space: {
    schema: spaceSchema,
    params: z.object({ phone: z.string().optional() }),
    create: async ({ input, client }) => {
      const phone = client.line(input.params?.phone);
      const people = input.users.map(({ id }) => {
        const handle = handleOf(id);
        if (!handle) throw new Error(`"${id}" is not a phone number or an email address. Write a number as +12025550100.`);
        return handle;
      });
      if (people.length === 0) throw new Error('A conversation needs at least one person.');
      return people.length === 1 ? { id: spaceId.direct(people[0]), type: 'dm' as const, phone } : { id: spaceId.newGroup(people), type: 'group' as const, phone };
    },
    get: async ({ input, client }) => ({ id: input.id, type: chatOf(input.id).group ? 'group' as const : 'dm' as const, phone: await client.lineOf(input.id, input.params?.phone) }),
    actions: {
      background: async (space: Space, input: Parameters<typeof background>[0], options?: Parameters<typeof background>[1]) => { await space.send(background(input, options)); },
      shareContactCard: async (space: Space) => { await space.send(nativeContactCard()); },
    },
  },

  message: { schema: messageSchema },
  messages: ({ client }) => closable(async function* (signal) {
    for await (const event of client.events(signal)) {
      // One message that cannot be read must not end the feed for all others.
      const record = await received(client, event).catch(error => {
        log.warn('A received message was skipped.', { 'spectrum.imessage.event': String(event.id), 'spectrum.imessage.error': String(error) });
      });
      if (record) yield record as never;
    }
  }),

  send: async ({ space, content, client }) => {
    const at = space as SpaceRef;
    const record = (id: string, sent: Content = content, timestamp = new Date()): ProviderMessageRecord => ({ id, content: sent, direction: 'outbound', space: { ...space }, timestamp });
    const deliver = async (sent: Content, more: Rec = {}) => {
      const message = await client.send(at, { parts: await partsOf(client, sent), ...more });
      return record(message.id, content, date(message.created_at));
    };
    /** Typing and read marks have nothing to show in a chat with no message yet. A change that cannot be made must not look done. */
    const onChat = async (method: string, path: string, body?: Rec) => {
      const chatId = await client.chatId(at);
      if (chatId) await client.call(method, `chats/${chatId}${path}`, body);
      else if (path !== '/typing' && path !== '/read') throw new Error('This conversation has no message yet, so it cannot be changed. Send a message first.');
      return undefined;
    };
    switch (content.type) {
      case 'reaction': {
        const kind = tapback(content.emoji), { message_id, ...part } = partOf(content.target.id);
        await client.call('POST', `messages/${message_id}/reactions`, { operation: 'add', ...part, ...(kind ? { type: kind } : { type: 'custom', custom_emoji: content.emoji }) });
        return record(`${content.target.id}:reaction:${content.emoji}`);
      }
      case 'reply': return deliver(content.content as Content, { reply_to: partOf(content.target.id) });
      case 'edit': {
        if (content.content.type !== 'text') throw UnsupportedError.content('edit', NAME, 'Only text can be edited.');
        const { message_id, ...part } = partOf(content.target.id);
        await client.call('PATCH', `messages/${message_id}`, { text: content.content.text, ...part });
        return undefined;
      }
      case 'typing': return onChat(content.state === 'start' ? 'POST' : 'DELETE', '/typing');
      case 'read': return onChat('POST', '/read');
      case 'rename': return onChat('PUT', '', { display_name: content.displayName });
      case 'addMember':
      case 'removeMember':
        for (const handle of content.members) await onChat(content.type === 'addMember' ? 'POST' : 'DELETE', '/participants', { handle });
        return undefined;
      case 'leaveSpace': return onChat('POST', '/leave');
      default: return deliver(content);
    }
  },

  actions: {
    getMembers: async ({ client }, space) => (await client.chat(space as SpaceRef)).people.map(handle => ({ id: handle, address: handle })),
    getDisplayName: async ({ client }, space) => (await client.chat(space as SpaceRef)).name,
    getMessage: async ({ client }, space, id) => {
      const found = await client.message(partOf(id).message_id).catch(() => undefined);
      if (!found) return undefined;
      const outbound = found.is_from_me === true, sender = str(rec(found.from_handle).handle);
      const base = { direction: outbound ? 'outbound' as const : 'inbound' as const, space: { ...space }, timestamp: date(found.created_at), ...(!outbound && sender ? { sender: { id: sender, address: sender } } : {}) };
      return { ...base, id, content: contentOf(client, { id, parts: found.parts }, base) } as never;
    },
  },
});

type Defined = typeof defined extends Platform<infer Definition> ? Definition : never;
/**
 * The iMessage provider for Chert lines. It has the name and the space IDs of
 * `spectrum-ts/providers/imessage`, so an app changes the import and the key.
 */
export const imessage = defined as unknown as Platform<Omit<Defined, 'message'> & { message: NonNullable<Defined['message']> & { schema: typeof messageSchema } }> & Pick<typeof defined, 'effect'>;
