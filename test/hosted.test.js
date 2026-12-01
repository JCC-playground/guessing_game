import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from '@libsql/client';
import { hostedStorage } from '../hosted-storage.js';
import { createApp } from '../server.js';

test('hosted requests share rooms and complete uploads across separate instances', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'quiz-hosted-'));
  const servers = [];
  const clients = [];
  t.after(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    for (const client of clients) client.close();
    await rm(directory, { recursive: true, force: true });
  });
  let time = Date.now();
  const now = () => time;
  async function instance() {
    const client = createClient({ url: 'file:' + join(directory, 'quiz.sqlite') });
    const server = createApp({ now, hosted: hostedStorage({ client, now }), joinOrigin: 'https://quiz.example' });
    clients.push(client);
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
  }
  const host = await instance();
  const player = await instance();
  function call(origin, path, { token, body, method, expected = 200 } = {}) {
    const bytes = Buffer.isBuffer(body);
    return fetch(origin + path, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers: {
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(body && { 'Content-Type': bytes ? 'application/octet-stream' : 'application/json' }),
      },
      body: bytes || !body ? body : JSON.stringify(body),
    }).then(async response => {
      assert.equal(response.status, expected, response.ok ? undefined : await response.text());
      return response;
    });
  }

  const { code, hostToken, joinUrl } = await (await call(host, '/api/rooms', { body: {}, expected: 201 })).json();
  assert.equal(joinUrl, 'https://quiz.example/play?room=' + code);
  const room = '/api/rooms/' + code;
  const { token } = await (await call(player, room + '/players', {
    body: { name: '測試玩家', department: '測試部門' }, expected: 201,
  })).json();
  const options = { token: hostToken };
  const { settings, narrationPartBytes } = await (await call(player, room + '/settings', options)).json();
  const audio = Buffer.alloc(5 * 1024 * 1024 + 99, 0x7f);
  audio.write('RIFF', 0);
  audio.write('WAVE', 8);
  const upload = randomUUID();
  const narration = '/audio/uploads/' + upload + '.wav';
  for (let offset = 0; offset < audio.length; offset += narrationPartBytes) {
    const index = offset / narrationPartBytes;
    const end = Math.min(offset + narrationPartBytes, audio.length);
    const final = end === audio.length;
    const part = await call(index % 2 ? player : host, room + '/narration?' + new URLSearchParams({
      upload, part: index, size: audio.length,
    }), { ...options, body: audio.subarray(offset, end), expected: final ? 201 : 202 });
    if (final) assert.equal((await part.json()).narration, narration);
    else await call(player, narration, { expected: 404 });
  }
  assert.deepEqual(Buffer.from(await (await call(player, narration)).arrayBuffer()), audio);
  settings.limit = 1;
  settings.questions[0].narration = narration;
  await call(player, room + '/settings', { ...options, method: 'PUT', body: settings });
  const start = await (await call(host, room + '/start', { ...options, body: {} })).json();
  time = start.startAt + 1000;
  const body = { questionIndex: 0, choice: settings.questions[0].answer };
  await Promise.all([call(host, room + '/answers', { token, body }), call(player, room + '/answers', { token, body })]);
  const state = await (await call(host, room, options)).json();
  assert.equal(state.answerCount, 1);
  assert.equal(state.question.narration, narration);
  const phone = await (await call(player, room, { token })).json();
  assert.equal(phone.myAnswer.choice, body.choice);
  time = start.startAt + 10_000;
  const finished = await (await call(player, room, { token })).json();
  assert.equal(finished.myResult.score, 1);
  assert.equal(finished.myResult.rank, 1);
});
