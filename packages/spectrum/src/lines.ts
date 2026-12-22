import { createLogger } from 'spectrum-ts/authoring';

export type Rec = Record<string, unknown>;
export type SpaceRef = { id: string; phone: string };
type CallOptions = { again?: boolean; signal?: AbortSignal };
type Options = { projectId?: string; apiKey?: string; phone?: string; baseUrl: string; pollMs: number };

/** A refusal of the Chert API. `retryable` says if the same call can work later. */
export class ChertError extends Error {
  override readonly name = 'ChertError';
  constructor(message: string, readonly status: number, readonly code: number | undefined, readonly retryable: boolean) { super(message); }
}

const EXTENSION = /\b(?:ext|extension|x)\.?\s*\d+\s*$/i;

/** A person as the server writes them, or undefined when it does not take this form. A wrong reading would reach another person. */
export function handleOf(input: string): string | undefined {
  const value = input.trim();
  if (value.includes('@')) return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(value) ? value.toLowerCase() : undefined;
  const phone = value.replace(EXTENSION, '').trim(), digits = phone.replace(/\D/g, '');
  if (/[A-Za-z,;]/.test(phone)) return undefined;
  const full = phone.startsWith('+') ? digits : phone.startsWith('00') ? digits.replace(/^0+/, '') : digits.length === 10 ? `1${digits}` : digits.length === 11 && digits.startsWith('1') ? digits : '';
  return /^[1-9]\d{1,14}$/.test(full) ? `+${full}` : undefined;
}
const bare = (handle: string) => handleOf(handle) ?? handle.trim();

/** The IDs of `spectrum-ts/providers/imessage`, so IDs of direct chats that an app has stored stay good. */
export const spaceId = {
  direct: (person: string) => `any;-;${bare(person)}`,
  group: (chatId: string) => `any;+;${chatId}`,
  /** A group that no message has opened yet. The same people on one line are the same group. */
  newGroup: (people: string[]) => `any;+;${[...new Set(people.map(bare))].sort().join(',')}`,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a space ID names: a chat of ours, or the people of one that must be found or opened. */
export function chatOf(id: string): { group: boolean; chatId?: string; people: string[] } {
  const [, kind, ...rest] = id.split(';'), value = rest.join(';');
  if (!value || (kind !== '-' && kind !== '+')) throw new Error(`"${id}" is not a conversation ID. Use "any;-;<phone number>".`);
  if (kind === '-') return { group: false, people: [value] };
  if (UUID.test(value)) return { group: true, chatId: value, people: [] };
  const people = value.split(',');
  if (people.length < 2) throw new Error('This group is not on Chert. Open it again with space.create and the same people.');
  return { group: true, people };
}

const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
/** True when the server did not say what became of a call: a stopped wait, or a gateway that lost its answer (4004). */
const unknown = ({ status, code }: ChertError) => status === 408 || status === 504 || (status === 502 && (code === undefined || code === 4004));
const recs = (value: unknown): Rec[] => (Array.isArray(value) ? value.map(rec) : []);
const TRIES = 3;
/** A longer wait than this is for the app to decide. */
const LONGEST_WAIT_MS = 60_000;
/** The feed ends after this many refusals in a row. The waits between them grow, to some minutes in all. */
const REFUSALS = 8;
/** How long, and how often, the provider looks for a new group when the answer of its first message is lost. The server works on a call for at most one minute. */
export const WAITS = { settle: 60_000, step: 1_500 };
/** The server takes these names of a type and no other. */
const TYPES: Record<string, string> = { 'image/jpg': 'image/jpeg', 'audio/mp4': 'audio/m4a', 'audio/x-m4a': 'audio/m4a', 'audio/mp3': 'audio/mpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav' };
/** Events can become visible a little out of order, so each read starts earlier than the last one ended. */
const OVERLAP_MS = 15_000;

export class ChertLines {
  private readonly chats = new Map<string, string>();
  private readonly stop = new AbortController();
  /** The last send of each conversation whose sends must wait for each other. */
  private readonly turns = new Map<string, Promise<unknown>>();
  private readonly log = createLogger('spectrum.imessage');
  private lines: string[] = [];
  /** The line for new conversations when the app names none. */
  private first = '';
  /** The time of the server at sign-in. A local clock can be wrong. */
  private openedAt = Date.now();
  private constructor(private readonly options: Options & { projectId: string; apiKey: string }) {}

  static async open(options: Options, signal?: AbortSignal): Promise<ChertLines> {
    const { projectId, apiKey } = options;
    if (!projectId || !UUID.test(projectId)) throw new Error('Set projectId, or CHERT_PROJECT_ID, to your Chert project ID.');
    if (!apiKey?.startsWith('ftk_')) throw new Error('Set apiKey, or CHERT_FACETIME_TOKEN, to a project API key. It starts with ftk_.');
    const client = new ChertLines({ ...options, projectId, apiKey });
    const lines = recs((await client.call('GET', 'phone_numbers', undefined, { signal })).phone_numbers);
    if (lines.length === 0) throw new Error('This Chert project has no line yet.');
    client.lines = lines.map(line => String(line.phone_number));
    client.first = options.phone ?? String((lines.find(line => line.line_status === 'ACTIVE') ?? lines[0]).phone_number);
    client.line(options.phone);
    return client;
  }

  close(): void { this.stop.abort(); }

  line(asked?: string): string {
    const line = asked ?? this.first;
    if (!this.lines.includes(line)) throw new Error(`${line} is not a line of this project. Its lines are ${this.lines.join(', ')}.`);
    return line;
  }

  /** The line of a stored conversation. A wrong guess would write to a person from another number. */
  async lineOf(id: string, asked?: string): Promise<string> {
    if (asked || this.lines.length === 1) return this.line(asked);
    const { chatId } = chatOf(id);
    const chats = chatId ? [await this.call('GET', `chats/${chatId}`)] : await this.chatsWith(id);
    const found = new Set(chats.map(chat => recs(chat.handles).find(handle => handle.is_me === true)?.handle));
    if (found.size === 1) return this.line(String([...found][0]));
    if (this.options.phone) return this.line();
    throw new Error(`This project has more than one line. Give space.get the phone of this conversation: ${this.lines.join(', ')}.`);
  }

  private key = (space: SpaceRef) => `${space.phone} ${space.id}`;
  remember(space: SpaceRef, chatId: string): void { this.chats.set(this.key(space), chatId); }

  /**
   * `again` says that the call can run two times with one result, so a lost answer is tried again.
   * `read` runs in the same try, because an answer can also break after its headers.
   */
  private async request<T>(url: string, init: RequestInit & { headers: Record<string, string> }, read: (response: Response) => Promise<T>, { again = init.method === undefined, signal = this.stop.signal }: CallOptions = {}): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let response: Response | undefined, fault: unknown;
      try {
        response = await fetch(url, { ...init, signal });
        if (response.ok) return await read(response);
      } catch (error) { fault = error; }
      const refused = response && !response.ok ? response : undefined, asked = refused?.headers.get('x-should-retry');
      const error = rec(rec(await refused?.json().catch(() => null)).error);
      const retry = !refused ? again && !signal.aborted
        : asked === 'true' || (again && (refused.status === 408 || refused.status >= 500 || (refused.status === 429 && asked !== 'false')));
      const wait = Math.max(Number(refused?.headers.get('retry-after')) * 1000 || 0, 200 * attempt);
      if (!retry || attempt >= TRIES || wait > LONGEST_WAIT_MS) {
        if (!refused) throw fault;
        throw new ChertError(typeof error.message === 'string' ? error.message : `Chert answered ${refused.status}`, refused.status, typeof error.code === 'number' ? error.code : undefined, retry);
      }
      await this.sleep(wait, signal);
    }
  }

  async call(method: string, path: string, body?: Rec, options: CallOptions = {}): Promise<Rec> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.options.apiKey}`, ...(body ? { 'content-type': 'application/json' } : {}) };
    const parse = async (response: Response) => {
      if (path === 'phone_numbers') this.openedAt = Date.parse(response.headers.get('date') ?? '') || this.openedAt;
      const text = await response.text();
      return text ? rec(JSON.parse(text)) : {};
    };
    // A write that worked and cannot run again is done, also when its answer is broken.
    const read = method === 'GET' || options.again ? parse : (response: Response) => parse(response).catch(() => ({}));
    return this.request(`${this.options.baseUrl}/api/linq/${this.options.projectId}/v3/${path}`,
      { ...(method === 'GET' ? {} : { method }), headers, ...(body ? { body: JSON.stringify(body) } : {}) }, read, options);
  }

  private read<T>(path: string, read: (response: Response) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.request(`${this.options.baseUrl}/api/v1/imessage/${path}`, { headers: { authorization: `Bearer ${this.options.apiKey}`, 'x-chert-project-id': this.options.projectId } }, read, { signal });
  }

  /** The chats with exactly these people, the newest first. */
  private async chatsWith(id: string, from?: string): Promise<Rec[]> {
    const { group, people } = chatOf(id), asked = new Set(people.map(bare));
    const { chats } = await this.call('GET', `chats?${new URLSearchParams({ ...(from ? { from } : {}), to: people[0], limit: '100' })}`);
    return recs(chats).filter(chat => {
      if (!group) return chat.is_group !== true;
      const others = recs(chat.handles).filter(handle => handle.is_me !== true).map(handle => bare(String(handle.handle)));
      return chat.is_group === true && others.length === asked.size && others.every(handle => asked.has(handle));
    });
  }

  /** The chat of a space, or undefined when no message has opened it. */
  async chatId(space: SpaceRef): Promise<string | undefined> {
    const { group, chatId } = chatOf(space.id);
    // A person has one chat, on the line that wrote last. With several lines it moves between them, so it is looked up each time.
    const known = chatId ?? (group || this.lines.length === 1 ? this.chats.get(this.key(space)) : undefined);
    if (known) return known;
    const [found] = await this.chatsWith(space.id, space.phone);
    if (!found) return undefined;
    this.remember(space, String(found.id));
    return String(found.id);
  }

  /** The server reads the key in the message, and keeps it with the send. So a lost answer never makes a second message. */
  async send(space: SpaceRef, content: Rec): Promise<{ id: string; created_at?: unknown }> {
    const key = crypto.randomUUID(), message = { ...content, idempotency_key: key };
    const { group, chatId, people } = chatOf(space.id);
    // One after the other: two first messages must not open two groups, and a chat must not move to another line between the look and the send.
    const name = group ? this.key(space) : space.id, moves = !group && this.lines.length > 1;
    const result = (chat: unknown, sent: unknown) => {
      if (typeof chat === 'string') this.remember(space, chat);
      const { id, created_at } = rec(sent);
      return { id: typeof id === 'string' ? id : key, created_at };
    };
    const run = async () => {
      const known = await this.chatId(space);
      if (known) return result(known, (await this.call('POST', `chats/${known}/messages`, { message }, { again: true })).message);
      const body = { from: space.phone, to: people, message };
      const chat = group ? await this.openGroup(space, body) : rec((await this.call('POST', 'chats', body, { again: true })).chat);
      return result(chat.id, chat.message);
    };
    if (!moves && (!group || chatId || this.chats.has(name))) return run();
    const turn = (this.turns.get(name) ?? Promise.resolve()).then(run, run);
    const done = turn.then(() => {}, () => {});
    this.turns.set(name, done);
    void done.then(() => { if (this.turns.get(name) === done) this.turns.delete(name); });
    return turn;
  }

  /**
   * The key of a new group is stored after its message went out, so this call must not run two times.
   * When its answer is lost the server can still be at work, so the group is looked for before anything else is sent.
   */
  private async openGroup(space: SpaceRef, body: Rec): Promise<Rec> {
    let fault: unknown;
    try {
      const chat = rec((await this.call('POST', 'chats', body)).chat);
      if (typeof chat.id === 'string') return chat;
      fault = new Error('The answer to the first message of this group was not complete.');
    } catch (error) {
      if (error instanceof ChertError && !unknown(error)) throw error;
      fault = error;
    }
    for (const end = Date.now() + WAITS.settle; !this.stop.signal.aborted; await this.sleep(WAITS.step)) {
      const [chat] = await this.chatsWith(space.id, space.phone).catch(() => []);
      if (chat) return { id: chat.id, message: await this.firstMessage(String(chat.id)) };
      if (Date.now() >= end) break;
    }
    throw fault;
  }

  /** Our message in a new group. The server stores the group after the message went out, and the message a moment later. */
  private async firstMessage(chatId: string): Promise<Rec | undefined> {
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      const { messages } = await this.call('GET', `chats/${chatId}/messages?limit=50`).catch((): Rec => ({}));
      const message = recs(messages).find(({ is_from_me }) => is_from_me === true);
      if (message) return message;
      await this.sleep(WAITS.step);
    }
    return undefined;
  }

  /** The people of a conversation, without our line, and its name. */
  async chat(space: SpaceRef): Promise<{ people: string[]; name?: string }> {
    const chatId = await this.chatId(space);
    if (!chatId) return { people: chatOf(space.id).people };
    const { handles, display_name } = await this.call('GET', `chats/${chatId}`);
    return { people: recs(handles).filter(handle => handle.is_me !== true).map(handle => String(handle.handle)), ...(typeof display_name === 'string' ? { name: display_name } : {}) };
  }

  message(id: string): Promise<Rec> { return this.call('GET', `messages/${encodeURIComponent(id)}`); }

  async upload(filename: string, type: string, bytes: Uint8Array): Promise<string> {
    const content_type = TYPES[type.toLowerCase()] ?? type.toLowerCase();
    const made = await this.call('POST', 'attachments', { filename, content_type, size_bytes: bytes.byteLength }, { again: true });
    // The address holds the permission, so the key stays out of this call.
    await this.request(String(made.upload_url), { method: 'PUT', headers: { 'content-type': content_type }, body: bytes as BodyInit }, async () => {}, { again: true });
    return String(made.attachment_id);
  }

  async download(id: string, url?: string): Promise<Buffer> {
    const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer());
    return url ? this.request(url, { headers: {} }, bytes) : this.read(`attachments/${encodeURIComponent(id)}/content`, bytes);
  }

  /** New events from the sign-in on, oldest first, each one time. */
  async *events(stop: AbortSignal): AsyncGenerator<Rec> {
    const signal = AbortSignal.any([this.stop.signal, stop]);
    let since = new Date(this.openedAt).toISOString();
    const seen = new Map<string, number>();
    let down = false, refusals = 0;
    while (!signal.aborted) {
      const fresh: Rec[] = [];
      try {
        let cursor: string | null = null;
        do {
          const query = new URLSearchParams({ since, limit: '200', ...(cursor ? { cursor } : {}) });
          const page: Rec = await this.read(`events?${query}`, async response => rec(await response.json()), signal);
          fresh.push(...recs(page.events).filter(event => !seen.has(String(event.id))));
          cursor = typeof page.next_cursor === 'string' ? page.next_cursor : null;
        } while (cursor);
      } catch (error) {
        if (signal.aborted) return;
        // The server can refuse a good key for a moment. A key that stays refused ends the feed, and everything else is tried again.
        const refused = error instanceof ChertError && error.status < 500 && error.status !== 408 && error.status !== 429;
        refusals = refused ? refusals + 1 : 0;
        if (refusals >= REFUSALS) throw error;
        if (!down) this.log.warn('New messages cannot be read now. The provider tries again.', { 'spectrum.imessage.error': error instanceof Error ? error.message : String(error) });
        down = true;
        await this.sleep(this.options.pollMs * 4 * 2 ** Math.max(refusals - 1, 0), signal);
        continue;
      }
      down = false;
      refusals = 0;
      for (const event of fresh.reverse()) {
        seen.set(String(event.id), Date.parse(String(event.created_at)) || Date.parse(since));
        if (event.type === 'message.received' || event.type === 'reaction.added') yield event;
      }
      const newest = Math.max(Date.parse(since) + OVERLAP_MS, ...seen.values());
      if (seen.size > 0) since = new Date(newest - OVERLAP_MS).toISOString();
      for (const [id, at] of seen) if (at < Date.parse(since)) seen.delete(id);
      await this.sleep(this.options.pollMs, signal);
    }
  }

  private sleep(ms: number, signal: AbortSignal = this.stop.signal): Promise<void> {
    return new Promise(resolve => {
      if (signal.aborted) return resolve();
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
    });
  }
}
