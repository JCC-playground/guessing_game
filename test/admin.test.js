import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApp } from '../server.js';
import { questions } from '../questions.js';

async function startApp(t, options) {
  const app = createApp(options);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise(resolve => app.close(resolve)));
  const origin = 'http://127.0.0.1:' + app.address().port;
  async function call(path, { token, method = 'GET', body, contentType = 'application/json' } = {}) {
    const response = await fetch(origin + path, {
      method,
      headers: {
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(body !== undefined && { 'Content-Type': contentType }),
      },
      body: body === undefined || contentType !== 'application/json' ? body : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  return { call, origin };
}

test('hosts select the played questions, control the clock, and carry edits to the next room', async (t) => {
  let now = 100_000;
  const { call, origin } = await startApp(t, { databasePath: ':memory:', now: () => now });
  assert.equal((await fetch(origin + '/admin')).status, 200);
  const { data: host } = await call('/api/rooms', { method: 'POST', body: {} });
  const path = '/api/rooms/' + host.code;
  const admin = { token: host.hostToken };
  assert.equal((await call(path + '/settings')).status, 403);
  const { data: player } = await call(path + '/players', { method: 'POST', body: { name: '阿明', department: '測試部' } });
  const participant = { token: player.token };
  assert.equal((await call(path + '/settings', participant)).status, 403);
  const { data: defaults } = await call(path + '/settings', admin);
  assert.equal(defaults.settings.seconds, 10);
  assert.equal(defaults.settings.questions.length, 10);
  const first = { text: '第一個啟用題', options: ['甲', '乙', '丙', '丁'], answer: 0, enabled: true };
  const second = { ...first, text: '第二個啟用題', answer: 3 };
  const settings = { seconds: 4, shuffle: false, limit: 2, questions: [{ ...first, enabled: false }, second, first] };
  const save = (body, authorization = admin) => call(path + '/settings', { ...authorization, method: 'PUT', body });
  assert.equal((await save(settings, participant)).status, 403);
  assert.equal((await save({ ...settings, seconds: 0 })).status, 400);
  assert.equal((await save({ ...settings, limit: 3 })).status, 400);
  assert.equal((await save(settings)).status, 200);
  const lobby = (await call(path, participant)).data;
  assert.equal(lobby.seconds, 4);
  assert.equal(lobby.total, 2);
  assert.equal(lobby.settings, undefined);

  const { data: start } = await call(path + '/start', { ...admin, method: 'POST', body: {} });
  now = start.startAt + 45;
  const active = (await call(path, participant)).data;
  assert.equal(active.question.text, second.text);
  assert.equal(active.question.answer, undefined);
  assert.equal(active.deadline - active.questionStart, 4000);
  const future = { ...settings, seconds: 7, shuffle: true, limit: 1 };
  const updated = (await save(future)).data;
  assert.equal(updated.appliesToNextGame, true);
  now = start.startAt + 4000;
  assert.equal((await call(path, participant)).data.question.text, first.text);
  assert.equal((await call(path + '/answers', { ...participant, method: 'POST', body: { questionIndex: 0, choice: 3 } })).status, 409);
  const receipt = await call(path + '/answers', { ...participant, method: 'POST', body: { questionIndex: 1, choice: 0 } });
  assert.equal(receipt.status, 200);
  now = start.startAt + 8000;
  assert.equal((await call(path, participant)).data.myResult.score, 1);

  assert.equal((await call('/api/rooms', { ...participant, method: 'POST', body: { copyFrom: host.code } })).status, 403);
  const { data: successor } = await call('/api/rooms', { ...admin, method: 'POST', body: { copyFrom: host.code } });
  const successorPath = '/api/rooms/' + successor.code;
  const successorAdmin = { token: successor.hostToken };
  assert.deepEqual((await call(successorPath + '/settings', successorAdmin)).data.settings, future);
  const { data: next } = await call(successorPath + '/start', { ...successorAdmin, method: 'POST', body: {} });
  now = next.startAt;
  const picked = (await call(successorPath, successorAdmin)).data;
  assert.equal(picked.total, 1);
  assert.equal(picked.deadline - picked.questionStart, 7000);
  assert.ok([first.text, second.text].includes(picked.question.text));
});

test('upgrades legacy rooms and serves authorized uploaded images', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'quiz-admin-'));
  const databasePath = join(directory, 'legacy.sqlite');
  const db = new DatabaseSync(databasePath);
  db.exec('CREATE TABLE rooms (code TEXT PRIMARY KEY, host_token TEXT NOT NULL, start_at INTEGER, deck TEXT NOT NULL)');
  const hostToken = 'a'.repeat(48);
  db.prepare('INSERT INTO rooms VALUES (?, ?, ?, ?)').run('LEGACY', hostToken, 100_000, JSON.stringify(questions));
  db.close();
  const { call, origin } = await startApp(t, { databasePath, now: () => 110_002 });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = '/api/rooms/LEGACY';
  const state = (await call(path, { token: hostToken })).data;
  assert.equal(state.seconds, 10);
  assert.equal(state.question.index, 1);
  assert.equal((await call(path + '/settings', { token: hostToken })).data.settings.questions.length, 10);
  const image = await readFile(new URL('../public/images/questions/koi.jpg', import.meta.url));
  const upload = (body, token) => call(path + '/images', { body, token, method: 'POST', contentType: 'image/jpeg' });
  assert.equal((await upload(image)).status, 403);
  assert.equal((await upload(Buffer.from('not a picture'), hostToken)).status, 415);
  const { status, data } = await upload(image, hostToken);
  assert.equal(status, 201);
  assert.match(data.image, /^\/images\/uploads\/[0-9a-f-]+\.jpg$/);
  const served = await fetch(origin + data.image);
  assert.equal(served.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), image);
});

test('stores and serves host recordings and exposes playback metadata only to the projection', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'quiz-narration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = 100_000;
  const { call, origin } = await startApp(t, { databasePath: join(directory, 'quiz.sqlite'), now: () => now });
  const { data: host } = await call('/api/rooms', { method: 'POST', body: {} });
  const path = '/api/rooms/' + host.code;
  const { data: player } = await call(path + '/players', { method: 'POST', body: {name: '試聽者', department: '測試部'} });
  const recording = Buffer.alloc(364);
  recording.write('RIFF', 0);
  recording.writeUInt32LE(recording.length - 8, 4);
  recording.write('WAVEfmt ', 8);
  recording.writeUInt32LE(16, 16);
  recording.writeUInt16LE(1, 20);
  recording.writeUInt16LE(1, 22);
  recording.writeUInt32LE(8000, 24);
  recording.writeUInt32LE(16000, 28);
  recording.writeUInt16LE(2, 32);
  recording.writeUInt16LE(16, 34);
  recording.write('data', 36);
  recording.writeUInt32LE(recording.length - 44, 40);
  const upload = (body, token) => call(path + '/narration', { body, token, method: 'POST', contentType: 'audio/wav' });
  assert.equal((await upload(recording, player.token)).status, 403);
  assert.equal((await upload(Buffer.from('not audio'), host.hostToken)).status, 415);
  const result = await upload(recording, host.hostToken);
  assert.equal(result.status, 201);
  const { narration } = result.data;
  assert.match(narration, /^\/audio\/uploads\/[0-9a-f-]+\.wav$/);
  const asset = await fetch(origin + narration);
  assert.equal(asset.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), recording);

  const admin = { token: host.hostToken };
  const { data: { settings } } = await call(path + '/settings', admin);
  settings.questions[0].narration = 'https://example.com/voice.wav';
  const save = () => call(path + '/settings', { ...admin, method: 'PUT', body: settings });
  assert.equal((await save()).status, 400);
  settings.questions[0].narration = narration;
  assert.equal((await save()).data.settings.questions[0].narration, narration);
  const { data: { startAt } } = await call(path + '/start', { ...admin, method: 'POST', body: {} });
  now = startAt + 100;
  assert.equal((await call(path, admin)).data.question.narration, narration);
  assert.equal((await call(path, { token: player.token })).data.question.narration, undefined);
});
