import { afterEach, beforeEach, expect, test } from 'bun:test';
import { attachment, contact, group, markdown, poll, rename, richlink, Spectrum, voice } from 'spectrum-ts';
import { effect as originalEffect } from 'spectrum-ts/providers/imessage';
import { effect, imessage } from '../src/index';
import { WAITS } from '../src/lines';

const LINE = '+12025550100', LINE_B = '+12025550101', USER = '+12025550199', OTHER = '+12025550198', PROJECT = '20000000-0000-4000-8000-000000000001';
const CHAT = '8f392755-6865-4b18-880a-227f9d8b458f', GROUP = '8f392755-6865-4b18-880a-227f9d8b4590', MSG = '347d62c2-2170-4754-8d30-c76d0c727d96';
const DM = `any;-;${USER}`;

type Call = { method: string; path: string; headers: Headers; body: any; key?: string };
let calls: Call[], events: any[], answers: Record<string, () => Response | Promise<Response>>, apps: { stop(): Promise<void> }[];
const realFetch = globalThis.fetch;
const sent = (path = '') => calls.filter(call => call.method !== 'GET' && call.path.includes(path));

beforeEach(() => {
  calls = []; events = []; answers = {}; apps = [];
  WAITS.settle = 200; WAITS.step = 5;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.host !== 'app.chert.dev') throw new Error(`unexpected host ${url.host}`);
    const path = (url.pathname + url.search).replace(`/api/linq/${PROJECT}/v3/`, '').replace('/api/v1/imessage/', '');
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    // The server reads the key of a message in the message only.
    const key_ = body?.message?.idempotency_key;
    if (body?.message) delete body.message.idempotency_key;
    calls.push({ method, path, headers: new Headers(init.headers), body, key: key_ });
    const key = `${method} ${path.split('?')[0]}`;
    if (answers[key]) return answers[key]();
    // The `Date` header has whole seconds, as on a real server.
    if (path === 'phone_numbers') return Response.json({ phone_numbers: [{ phone_number: LINE, line_status: 'ACTIVE' }] }, { headers: { date: new Date(Date.now() - 1000).toUTCString() } });
    if (path.startsWith('events')) { const since = url.searchParams.get('since')!; return Response.json({ events: events.filter(event => event.created_at > since).reverse(), next_cursor: null }); }
    if (key === 'GET chats') return Response.json({ chats: [{ id: CHAT, is_group: false }], next_cursor: null });
    if (path === 'attachments') return Response.json({ attachment_id: 'a1', upload_url: `https://app.chert.dev/api/linq/${PROJECT}/v3/uploads/t/a1?signature=s`, required_headers: { 'Content-Type': 'image/png' } });
    if (path.startsWith('uploads')) return new Response(null, { status: 200 });
    if (path === 'chats') return Response.json({ chat: { id: GROUP, is_group: true, message: { id: MSG, created_at: '2026-12-22T10:00:00Z' } } }, { status: 201 });
    if (key === `GET messages/${MSG}`) return Response.json({ id: MSG, chat_id: CHAT, is_from_me: true, parts: [{ type: 'text', value: 'Earlier' }], created_at: '2026-12-22T09:00:00Z' });
    return Response.json({ chat_id: CHAT, message: { id: MSG, created_at: '2026-12-22T10:00:00Z' } }, { status: 202 });
  }) as typeof fetch;
});
afterEach(async () => { await Promise.all(apps.map(app => app.stop())); globalThis.fetch = realFetch; });

async function start(config: Record<string, unknown> = {}) {
  const app = await Spectrum({ providers: [imessage.config({ projectId: PROJECT, apiKey: 'ftk_synthetic', pollMs: 5, ...config })] });
  apps.push(app);
  return { app, im: imessage(app) };
}
const chat = (id: string, people: string[], line = LINE, name: string | null = null) => ({ id, display_name: name, is_group: people.length > 1, handles: [{ handle: line, is_me: true }, ...people.map(handle => ({ handle, is_me: false }))] });
const received = (id: string, parts: unknown[], extra: { group?: boolean; type?: string; data?: object } = {}) => ({
  id: `row-${id}`, type: extra.type ?? 'message.received', created_at: new Date().toISOString(),
  payload: { data: { chat: { id: extra.group ? GROUP : CHAT, is_group: !!extra.group, owner_handle: { handle: LINE, is_me: true } }, sender_handle: { handle: USER, is_me: false },
    message: { id, parts, sent_at: '2026-12-22T10:00:00Z', sender_handle: { handle: USER, is_me: false } }, ...extra.data } },
});
async function next(app: Awaited<ReturnType<typeof start>>['app'], count = 1) {
  const found: [any, any][] = [];
  for await (const pair of app.messages) { found.push(pair as never); if (found.length === count) break; }
  return found;
}

test('an app that changes only the import and the key gets a message and answers it', async () => {
  const { app } = await start();
  events.push(received('m1', [{ type: 'text', value: 'Hi' }]));
  const [[space, message]] = await next(app);
  expect([space.id, space.type, space.phone, message.platform, message.sender.id, message.content, message.direction]).toEqual([DM, 'dm', LINE, 'imessage', USER, { type: 'text', text: 'Hi' }, 'inbound']);
  const answer = await space.send('Hello');
  expect(answer.id).toBe(MSG);
  expect(sent().map(call => [call.method, call.path, call.body])).toEqual([['POST', `chats/${CHAT}/messages`, { message: { parts: [{ type: 'text', value: 'Hello' }] } }]]);
  expect(sent()[0].headers.get('authorization')).toBe('Bearer ftk_synthetic');
  expect(sent()[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(calls.find(call => call.path.startsWith('events'))!.headers.get('x-chert-project-id')).toBe(PROJECT);
});

test('each event comes one time and in order', async () => {
  const { app } = await start();
  events.push(received('m1', [{ type: 'text', value: '1' }]), received('m2', [{ type: 'text', value: '2' }]));
  setTimeout(() => events.push(received('m3', [{ type: 'text', value: '3' }])), 40);
  expect((await next(app, 3)).map(([, message]) => message.content.text)).toEqual(['1', '2', '3']);
});

test('the feed starts at the sign-in by the clock of the server, so a wrong local clock loses nothing', async () => {
  const server = Date.parse('2026-12-22T10:00:00Z');
  answers['GET phone_numbers'] = () => Response.json({ phone_numbers: [{ phone_number: LINE }] }, { headers: { date: new Date(server).toUTCString() } });
  const { app } = await start();
  const at = (id: string, seconds: number) => ({ ...received(id, [{ type: 'text', value: id }]), created_at: new Date(server + seconds * 1000).toISOString() });
  events.push(at('old', -60), at('new', 1));
  setTimeout(() => events.push(at('later', 40)), 30);
  // Written before `later` and visible after it.
  setTimeout(() => events.push(at('slow', 35)), 60);
  const feed = app.messages[Symbol.asyncIterator]();
  const ids: string[] = [];
  while (ids.length < 3) ids.push((await feed.next()).value![1].id);
  expect(ids).toEqual(['new', 'later', 'slow']);
  expect(await Promise.race([feed.next().then(() => 'again'), Bun.sleep(60).then(() => 'quiet')])).toBe('quiet');
});

test('a file and a message with several parts keep their form', async () => {
  answers['GET attachments/in_1/content'] = () => new Response(new Uint8Array([1, 2, 3]));
  const { app } = await start();
  const file = { type: 'media', attachment_id: 'in_1', name: 'p.png', mime_type: 'image/png', size_bytes: 3 };
  events.push(received('m1', [file]), received('m2', [{ type: 'text', value: 'Look' }, file], { group: true }));
  const [[, one], [space, many]] = await next(app, 2);
  expect(one.content).toMatchObject({ type: 'attachment', id: 'in_1', name: 'p.png', mimeType: 'image/png', size: 3 });
  expect([...(await one.content.read())]).toEqual([1, 2, 3]);
  expect([space.id, space.type]).toEqual([`any;+;${GROUP}`, 'group']);
  expect(many.content.items.map((item: any) => [item.id, item.content.type])).toEqual([['p:0/m2', 'text'], ['p:1/m2', 'attachment']]);
});

test('a reaction from a contact names the message it is on', async () => {
  const { app } = await start();
  events.push(received('r1', [], { type: 'reaction.added', data: { message: undefined, reaction: { id: 'r1', target_message_id: MSG, reaction: { kind: 'love', emoji: null } } } }));
  const [[, message]] = await next(app);
  expect([message.content.type, message.content.emoji, message.content.target.id, message.sender.id]).toEqual(['reaction', '❤️', MSG, USER]);
});

test('a new conversation is opened by the first message, and a group keeps its people', async () => {
  const { im } = await start();
  answers['GET chats'] = () => Response.json({ chats: [], next_cursor: null });
  const dm = await im.space.create(await im.user(USER));
  expect([dm.id, (dm as any).phone]).toEqual([DM, LINE]);
  await dm.send('Hi');
  const many = await im.space.create([await im.user(USER), await im.user(OTHER)]);
  // Two sends at the same moment open one group.
  await Promise.all([many.send('All'), many.send('Again')]);
  expect(sent().map(call => [call.path, call.body])).toEqual([
    ['chats', { from: LINE, to: [USER], message: { parts: [{ type: 'text', value: 'Hi' }] } }],
    ['chats', { from: LINE, to: [OTHER, USER], message: { parts: [{ type: 'text', value: 'All' }] } }],
    [`chats/${GROUP}/messages`, { message: { parts: [{ type: 'text', value: 'Again' }] } }],
  ]);
});

test('a line that is not in the project is refused', async () => {
  const { im } = await start();
  expect(im.space.create(await im.user(USER), { phone: OTHER })).rejects.toThrow('not a line of this project');
});

test('files, links and cards are sent as their own kind', async () => {
  const { im } = await start();
  const space = await im.space.create(await im.user(USER));
  await space.send(attachment(Buffer.from([137, 80]), { name: 'p.png', mimeType: 'image/png' }));
  await space.send(richlink('https://chert.dev'));
  await space.send(voice(Buffer.from([1]), { name: 'v.m4a', mimeType: 'audio/x-m4a' }));
  expect(sent('attachments').map(call => [call.body.filename, call.body.content_type])).toEqual([['p.png', 'image/png'], ['v.m4a', 'audio/m4a']]);
  expect(sent('attachments')[0].body.size_bytes).toBe(2);
  const upload = sent('uploads')[0];
  expect([upload.method, upload.headers.get('authorization'), upload.headers.get('content-type')]).toEqual(['PUT', null, 'image/png']);
  expect(sent('messages').map(call => call.body.message.parts)).toEqual([[{ type: 'media', attachment_id: 'a1' }], [{ type: 'link', value: 'https://chert.dev' }], [{ type: 'media', attachment_id: 'a1' }]]);
});

test('reaction, reply, edit, typing, read and name go to their own calls', async () => {
  const { app, im } = await start();
  events.push(received('m1', [{ type: 'text', value: 'Hi' }]));
  const [[space, message]] = await next(app);
  const tap = await message.react('👍');
  expect(tap.id).toContain('m1');
  await message.react('🔥');
  await message.reply('Sure');
  const own = await space.send('Tpyo');
  await own.edit('Typo');
  await space.startTyping();
  await space.stopTyping();
  await message.read();
  await space.send(rename('Team'));
  void im;
  expect(sent().map(call => [call.method, call.path, call.body])).toEqual([
    ['POST', 'messages/m1/reactions', { operation: 'add', type: 'like' }],
    ['POST', 'messages/m1/reactions', { operation: 'add', type: 'custom', custom_emoji: '🔥' }],
    ['POST', `chats/${CHAT}/messages`, { message: { parts: [{ type: 'text', value: 'Sure' }], reply_to: { message_id: 'm1' } } }],
    ['POST', `chats/${CHAT}/messages`, { message: { parts: [{ type: 'text', value: 'Tpyo' }] } }],
    ['PATCH', `messages/${MSG}`, { text: 'Typo' }],
    ['POST', `chats/${CHAT}/typing`, null], ['DELETE', `chats/${CHAT}/typing`, null], ['POST', `chats/${CHAT}/read`, null],
    ['PUT', `chats/${CHAT}`, { display_name: 'Team' }],
  ].map(row => row.map(value => value ?? undefined)));
});

test('content that Chert lines do not have is skipped and never sent as something else', async () => {
  const { im } = await start();
  const space = await im.space.create(await im.user(USER));
  expect(await space.send(poll('Lunch?', ['Yes', 'No']))).toBeUndefined();
  expect(await space.send(contact({ name: { formatted: 'Ada' }, phones: [{ value: OTHER }] }))).toBeUndefined();
  expect(sent()).toEqual([]);
});

test('a lost answer is tried again with the same key, and a refusal is not', async () => {
  const { im } = await start();
  const space = await im.space.create(await im.user(USER));
  let tries = 0;
  answers[`POST chats/${CHAT}/messages`] = () => { if (++tries === 1) throw new TypeError('socket closed'); return Response.json({ chat_id: CHAT, message: { id: MSG } }, { status: 202 }); };
  await space.send('Hi');
  const keys = sent('messages').map(call => call.key);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]!);
  calls = [];
  answers[`POST chats/${CHAT}/messages`] = () => Response.json({ success: false, error: { status: 429, code: 1007, message: 'Too many messages' } }, { status: 429, headers: { 'x-should-retry': 'false' } });
  expect(space.send('Hi')).rejects.toThrow('Too many messages');
  await Bun.sleep(5);
  expect(sent('messages')).toHaveLength(1);
});

test('a new group with a lost answer is found, not opened again', async () => {
  const { im } = await start();
  let made: object[] = [];
  answers['GET chats'] = () => Response.json({ chats: made, next_cursor: null });
  answers[`GET chats/${GROUP}/messages`] = () => Response.json({ messages: [{ id: 'theirs', is_from_me: false }, { id: 'ours', is_from_me: true, created_at: '2026-12-22T10:00:00Z' }] });
  // The server goes on with its work after the connection is gone.
  answers['POST chats'] = () => { setTimeout(() => { made = [chat(GROUP, [USER, OTHER])]; }, 40); throw new TypeError('socket closed'); };
  const space = await im.space.create([await im.user(USER), await im.user(OTHER)]);
  const [first] = await Promise.all([space.send('Hi'), space.send('Hi again')]);
  expect(first!.id).toBe('ours');
  expect(sent().map(call => call.path)).toEqual(['chats', `chats/${GROUP}/messages`]);
});

test('a new group that the server never made gives the first error, and the next send opens it', async () => {
  const { im } = await start();
  answers['GET chats'] = () => Response.json({ chats: [], next_cursor: null });
  answers['POST chats'] = () => Response.json({ error: { message: 'The result is not known.' } }, { status: 502, headers: { 'x-should-retry': 'false' } });
  const space = await im.space.create([await im.user(USER), await im.user(OTHER)]);
  expect(await space.send('Hi').then(() => 'sent', error => error.message)).toBe('The result is not known.');
  expect(sent('chats')).toHaveLength(1);
  delete answers['POST chats'];
  await space.send('Hi again');
  expect(sent('chats')).toHaveLength(2);
});

test('a new group with a lost answer and no listed message still gives an ID', async () => {
  const { im } = await start();
  let made: object[] = [];
  answers['GET chats'] = () => Response.json({ chats: made, next_cursor: null });
  answers[`GET chats/${GROUP}/messages`] = () => Response.json({ messages: [] });
  answers['POST chats'] = () => { made = [chat(GROUP, [USER, OTHER])]; return Response.json({ error: { message: 'The result is not known.', code: 4004 } }, { status: 502, headers: { 'x-should-retry': 'false' } }); };
  const space = await im.space.create([await im.user(USER), await im.user(OTHER)]);
  expect((await space.send('Hi'))!.id).toMatch(/^[0-9a-f-]{36}$/);
  await space.send('Hi again');
  expect(sent().map(call => call.path)).toEqual(['chats', `chats/${GROUP}/messages`]);
});

test('a refusal of a new group is given at once', async () => {
  const { im } = await start();
  WAITS.settle = 60_000;
  answers['GET chats'] = () => Response.json({ chats: [], next_cursor: null });
  const space = await im.space.create([await im.user(USER), await im.user(OTHER)]);
  for (const [status, code] of [[400, 1005], [502, 4001], [500, 3006], [503, 4004]]) {
    answers['POST chats'] = () => Response.json({ error: { message: 'No.', code } }, { status, headers: { 'x-should-retry': 'false' } });
    expect(await space.send('Hi').then(() => 'sent', error => error.message)).toBe('No.');
  }
});

test('a new group cannot be changed before its first message, so no person gets a message by mistake', async () => {
  const { im } = await start();
  answers['GET chats'] = () => Response.json({ chats: [], next_cursor: null });
  const third = await im.user('+12025550197');
  const space = await im.space.create([await im.user(USER), await im.user(OTHER), third]);
  for (const change of [() => space.remove(third), () => space.add(third), () => space.rename('Team'), () => space.leave()]) {
    expect(await Promise.resolve(change()).then(() => 'done', error => error.message)).toContain('Send a message first');
  }
  await space.startTyping();
  expect(sent()).toEqual([]);
});

test('with two lines, each direct message leaves from the line of its space', async () => {
  answers['GET phone_numbers'] = () => Response.json({ phone_numbers: [{ phone_number: LINE, line_status: 'ACTIVE' }, { phone_number: LINE_B, line_status: 'ACTIVE' }] });
  // As on the server: a person has one chat, on the line that wrote last, and the list takes the line of the query.
  let pinned: string | undefined, writing = 0;
  const left: string[] = [], text = () => sent().at(-1)!.body.message.parts[0].value;
  answers['GET chats'] = () => { const from = new URLSearchParams(calls.at(-1)!.path.split('?')[1]).get('from'); return Response.json({ chats: pinned && (!from || from === pinned) ? [chat(CHAT, [USER], pinned)] : [], next_cursor: null }); };
  answers['POST chats'] = async () => { const { from } = sent().at(-1)!.body, words = text(); expect(++writing).toBe(1); await Bun.sleep(5); writing--; pinned = from; left.push(`${words} ${from}`); return Response.json({ chat: { id: CHAT, is_group: false, message: { id: MSG } } }, { status: 201 }); };
  answers[`POST chats/${CHAT}/messages`] = async () => { const words = text(); expect(++writing).toBe(1); await Bun.sleep(5); writing--; left.push(`${words} ${pinned}`); return Response.json({ message: { id: MSG } }, { status: 202 }); };
  const { app, im } = await start(), user = await im.user(USER);
  const one = await im.space.create(user, { phone: LINE }), two = await im.space.create(user, { phone: LINE_B });
  await Promise.all([one.send('1'), two.send('2'), one.send('3'), one.send('4')]);
  expect(left).toEqual([`1 ${LINE}`, `2 ${LINE_B}`, `3 ${LINE}`, `4 ${LINE}`]);
  expect(sent().map(call => call.path)).toEqual(['chats', 'chats', 'chats', `chats/${CHAT}/messages`]);
  // Typing for the other line would show from this one.
  await two.startTyping();
  expect(sent('typing')).toEqual([]);
  await one.startTyping();
  expect(sent('typing')).toHaveLength(1);

  // The person writes to the second line, where they have a chat of their own. The answer goes to that chat.
  answers['GET chats'] = () => { const from = new URLSearchParams(calls.at(-1)!.path.split('?')[1]).get('from'); return Response.json({ chats: [chat('chat-b', [USER], LINE_B), chat(CHAT, [USER], LINE)].filter(({ handles }) => !from || handles[0].handle === from), next_cursor: null }); };
  events.push(received('m1', [{ type: 'text', value: 'Hi' }], { data: { chat: { id: 'chat-b', is_group: false, owner_handle: { handle: LINE_B, is_me: true } } } }));
  const [[space]] = await next(app);
  await space.send('Hello');
  expect(sent().at(-1)!.path).toBe('chats/chat-b/messages');
});

test('an answer that breaks after its headers is a lost answer', async () => {
  const { im } = await start();
  let tries = 0;
  const broken = () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{"chat":')); controller.error(new TypeError('socket closed')); } }), { status: 201 });
  answers['GET chats'] = () => Response.json({ chats: [], next_cursor: null });
  answers['POST chats'] = () => ++tries === 1 ? broken() : Response.json({ chat: { id: CHAT, is_group: false, message: { id: MSG } } }, { status: 201 });
  const space = await im.space.create(await im.user(USER));
  expect((await space.send('Hi'))!.id).toBe(MSG);
  await space.send('Again');
  const [first, second, third] = sent();
  expect([first.key, second.path, third.path]).toEqual([second.key, 'chats', `chats/${CHAT}/messages`]);
});

test('a send that the server cannot confirm is tried again with its key', async () => {
  const { im } = await start();
  let tries = 0;
  answers[`POST chats/${CHAT}/messages`] = () => ++tries === 1 ? Response.json({ error: { message: 'The result is not known.' } }, { status: 502, headers: { 'x-should-retry': 'false' } }) : Response.json({ message: { id: MSG } }, { status: 202 });
  await (await im.space.create(await im.user(USER))).send('Hi');
  const [first, second] = sent('messages');
  expect(first.key).toBeTruthy();
  expect(second.key).toBe(first.key);
});

test('a long wait that the server asks for is given to the app', async () => {
  const { im } = await start();
  answers[`POST chats/${CHAT}/messages`] = () => Response.json({ error: { message: 'Too many messages this hour' } }, { status: 429, headers: { 'x-should-retry': 'true', 'retry-after': '1800' } });
  const space = await im.space.create(await im.user(USER));
  expect(await space.send('Hi').then(() => 'sent', error => [error.status, error.retryable])).toEqual([429, true]);
});

test('people are written as the server writes them, and a wrong number is refused', async () => {
  const { im } = await start();
  const id = async (input: string) => (await im.space.create(await im.user(input))).id;
  expect(await Promise.all(['+49 30 1234567 ext. 12', '(202) 555-0199', '1 202 555 0199', '0049 30 1234567', 'Ada@Example.com'].map(id)))
    .toEqual(['any;-;+49301234567', DM, DM, 'any;-;+49301234567', 'any;-;ada@example.com']);
  for (const wrong of ['555-0199', 'Ada', `${USER},${OTHER}`]) expect(id(wrong)).rejects.toThrow('is not a phone number or an email address');
});

test('voice and styled text go out inside a reply, a group and an effect', async () => {
  const { im } = await start();
  const space = await im.space.create(await im.user(USER)), memo = () => voice(Buffer.from([1]), { name: 'v.m4a', mimeType: 'audio/m4a' });
  const first = await space.send('Hi');
  const media = { type: 'media', attachment_id: 'a1' }, parts = () => sent('messages').at(-1)!.body.message.parts;
  expect(await first!.reply(memo())).toBeTruthy();
  expect(parts()).toEqual([media]);
  expect(await space.send(group('Listen', memo()))).toBeTruthy();
  expect(parts()).toEqual([{ type: 'text', value: 'Listen' }, media]);
  expect(await space.send(effect(markdown('**Hi** there'), imessage.effect.message.slam))).toBeTruthy();
  expect(parts()).toEqual([{ type: 'text', value: 'Hi there' }]);
  // An effect from the original module still brings its words.
  expect(await space.send(originalEffect(markdown('**Hi** there'), imessage.effect.message.slam))).toBeTruthy();
  expect(parts()).toEqual([{ type: 'text', value: '**Hi** there' }]);
  expect(await first!.reply(originalEffect('Yes', imessage.effect.message.slam))).toBeTruthy();
  expect(parts()).toEqual([{ type: 'text', value: 'Yes' }]);
  // The server refuses two texts next to each other.
  expect(await space.send(group('a', 'b', memo(), 'c'))).toBeTruthy();
  expect(parts()).toEqual([{ type: 'text', value: 'a\nb' }, media, { type: 'text', value: 'c' }]);
});

test('the fields that an app reads have the names of the original', async () => {
  const { im } = await start();
  events.push(received('m1', [{ type: 'text', value: 'a' }, { type: 'text', value: 'b' }]));
  for await (const [space, message] of im.messages) {
    const address: string | undefined = message.sender?.address;
    expect([space.phone, address]).toEqual([LINE, USER]);
    const items = message.content.type === 'group' ? message.content.items as unknown as (typeof message)[] : [];
    expect(items.map((item): [number | undefined, string | undefined] => [item.partIndex, item.parentId])).toEqual([[0, 'm1'], [1, 'm1']]);
    break;
  }
});

test('the stored ID of a new group finds that group after a restart, also with a name', async () => {
  answers['GET chats'] = () => Response.json({ chats: [chat(CHAT, [USER]), chat('other', [USER, OTHER, LINE_B]), chat(GROUP, [OTHER, USER], LINE, 'Team')], next_cursor: null });
  const { im } = await start();
  const space = await im.space.get(`any;+;${OTHER},${USER}`);
  await space.startTyping();
  await space.send('Hi');
  expect(sent().map(call => call.path)).toEqual([`chats/${GROUP}/typing`, `chats/${GROUP}/messages`]);
});

test('with more than one line, a stored conversation keeps its line, and no line is guessed', async () => {
  answers['GET phone_numbers'] = () => Response.json({ phone_numbers: [{ phone_number: LINE, line_status: 'FLAGGED' }, { phone_number: LINE_B, line_status: 'ACTIVE' }] });
  answers['GET chats'] = () => Response.json({ chats: [chat(CHAT, [USER], LINE)], next_cursor: null });
  const { im } = await start();
  expect((await im.space.get(DM) as any).phone).toBe(LINE);
  expect((await im.space.get(DM, { phone: LINE_B }) as any).phone).toBe(LINE_B);
  // A line that cannot send is not chosen for a new conversation.
  expect((await im.space.create(await im.user(OTHER)) as any).phone).toBe(LINE_B);
  answers['GET chats'] = () => Response.json({ chats: [chat(CHAT, [USER], LINE), chat('b', [USER], LINE_B)], next_cursor: null });
  expect(im.space.get(DM)).rejects.toThrow('more than one line');
});

test('no received message ends the feed', async () => {
  const { app } = await start();
  answers['GET messages/gone'] = () => Response.json({ error: { status: 404 } }, { status: 404 });
  events.push(
    received('m1', [{ type: 'voice', attachment_id: 'in_1', name: 'v.caf', mime_type: 'audio/x-caf' }]),
    received('m2', [{ type: 'media', name: 'a.jpg', mime_type: 'image/jpeg' }]),
    received('m3', [{ type: 'richlink', url: 'https://a.example' }, { type: 'link', url: 'https://b.example' }]),
    received('m4', [{ type: 'poll', title: 'Lunch?' }]), received('m5', []), received('m6', [{ type: 'media', attachment_id: 7, name: 5 }]),
    received('r1', [], { type: 'reaction.added', data: { message: undefined, reaction: { id: 'r1', target_message_id: 'gone', reaction: { kind: 'custom', emoji: '🔥' } } } }),
    received('r2', [], { type: 'reaction.added', data: { message: undefined, reaction: { id: 'r2', target_message_id: MSG, reaction: null } } }),
    received('m7', [{ type: 'text', value: 'after' }]),
  );
  const found = (await next(app, 8)).map(([, message]) => message);
  expect(found.map(message => [message.id, message.content.type])).toEqual([['m1', 'voice'], ['m2', 'attachment'], ['m3', 'group'], ['m4', 'custom'], ['m5', 'custom'], ['m6', 'attachment'], ['r1', 'reaction'], ['m7', 'text']]);
  expect(found[1].content.read()).rejects.toThrow('not stored');
  expect(found[2].content.items.map((item: any) => item.content.text)).toEqual(['https://a.example', 'https://b.example']);
  expect(found[6].content.emoji).toBe('🔥');
});

test('one part of a message can get a reaction or a reply', async () => {
  const { app } = await start();
  events.push(received('m1', [{ type: 'text', value: 'a' }, { type: 'text', value: 'b' }]));
  const [[, message]] = await next(app);
  await message.content.items[1].react('👍');
  await message.content.items[1].reply('Yes');
  expect(sent().map(call => [call.path, call.body])).toEqual([
    ['messages/m1/reactions', { operation: 'add', type: 'like', part_index: 1 }],
    [`chats/${CHAT}/messages`, { message: { parts: [{ type: 'text', value: 'Yes' }], reply_to: { message_id: 'm1', part_index: 1 } } }],
  ]);
});

test('a message with an effect goes out without it', async () => {
  const { im } = await start();
  await (await im.space.create(await im.user(USER))).send(effect('Hooray', imessage.effect.message.confetti));
  expect(sent()[0].body.message.parts).toEqual([{ type: 'text', value: 'Hooray' }]);
});

test('the people and the name of a chat are read', async () => {
  answers[`GET chats/${GROUP}`] = () => Response.json(chat(GROUP, [USER, OTHER], LINE, 'Team'));
  const { im } = await start();
  const space = await im.space.get(`any;+;${GROUP}`);
  expect((await space.getMembers()).map(member => member.id)).toEqual([USER, OTHER]);
  expect(await space.getDisplayName()).toBe('Team');
});

test('an app stops at once while it waits for messages', async () => {
  const { app } = await start({ pollMs: 60_000 });
  const waiting = next(app);
  await Bun.sleep(20);
  const before = performance.now();
  await app.stop();
  apps = [];
  await waiting;
  expect(performance.now() - before).toBeLessThan(500);
});

test('a read that fails for a moment loses no message, and a refused key ends the feed', async () => {
  const { app } = await start();
  let reads = 0;
  answers['GET events'] = () => (++reads === 1 ? Response.json({}, { status: 503 }) : reads === 2 ? Response.json({ error: { code: 429, retryable: true } }, { status: 429 }) : Response.json({ events: reads > 3 ? [received('m9', [{ type: 'text', value: 'Late' }])] : [], next_cursor: null }));
  expect((await next(app))[0][1].id).toBe('m9');
  // The server can refuse a good key for a moment, so one refusal does not end the feed.
  let refusals = 0;
  answers['GET events'] = () => ++refusals < 4 ? Response.json({ error: { code: 401, message: 'Authentication failed' } }, { status: 401 }) : Response.json({ events: [received('m10', [{ type: 'text', value: 'On' }])], next_cursor: null });
  expect((await next((await start({ pollMs: 1 })).app))[0][1].id).toBe('m10');
  answers['GET events'] = () => Response.json({ error: { code: 401, message: 'Key revoked' } }, { status: 401 });
  expect(await next((await start({ pollMs: 1 })).app).then(() => 'on', error => String(error.message ?? error))).toContain('Key revoked');
});

test('a wrong key stops the start with a clear reason', async () => {
  expect(start({ apiKey: 'sk_other' })).rejects.toThrow('project API key');
  answers['GET phone_numbers'] = () => Response.json({ success: false, error: { status: 401, code: 2004, message: 'Invalid key' } }, { status: 401 });
  expect(start()).rejects.toThrow('Invalid key');
});
