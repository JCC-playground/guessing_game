import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createApp } from '../server.js';
import { questions } from '../questions.js';

let app;
let base;
let now = 100_000;
let demoRoom;

before(async () => {
  app = createApp({
    databasePath: ':memory:', now: () => now, joinOrigin: 'http://10.0.0.161:3000',
    demo: { playerCount: 3, state: () => ({ status: 'running', ...demoRoom }) },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  base = 'http://127.0.0.1:' + app.address().port;
});

after(async () => {
  if (app?.listening) await new Promise(resolve => app.close(resolve));
});

async function call(path, { body, token } = {}) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, data: await response.json() };
}

test('serves the mobile entry and a QR image pointing to the room’s network URL', async () => {
  const created = await call('/api/rooms', { body: {} });
  assert.equal(created.status, 201);
  assert.match(created.data.code, /^[A-Z2-9]{6}$/);
  assert.equal(created.data.joinUrl, 'http://10.0.0.161:3000/play?room=' + created.data.code);
  const mobile = await fetch(base + '/play?room=' + created.data.code);
  assert.equal(mobile.status, 200);
  assert.match(await mobile.text(), /lang="zh-Hant"/);
  const qr = await fetch(base + '/api/rooms/' + created.data.code + '/qr');
  assert.equal(qr.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await qr.arrayBuffer()).slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
});

test('registers players, opens each question for ten seconds and ranks accuracy before speed', async () => {
  const { data: room } = await call('/api/rooms', { body: {} });
  const path = '/api/rooms/' + room.code;
  const register = (department, name) => call(path + '/players', { body: { department, name } });
  assert.equal((await register('', '')).status, 400);
  const players = await Promise.all([
    register(' 業務部 ', '小安'),
    register('行銷部', '小明'),
    register('研發部', '小華'),
    register('客服部', '小亞'),
  ]);
  for (const player of players) assert.equal(player.status, 201);
  assert.equal((await call(path, { token: room.hostToken })).data.players[0].department, '業務部');
  assert.equal((await call(path)).data.players, undefined);
  assert.equal((await call(path + '/start', { body: {}, token: players[0].data.token })).status, 403);
  const start = await call(path + '/start', { body: {}, token: room.hostToken });
  const { startAt } = start.data;
  assert.equal(start.status, 200);
  assert.equal(start.data.phase, 'starting');
  assert.equal(start.data.players.length, 4);
  assert.equal((await register('行政部', '遲到者')).status, 409);
  const submit = (player, questionIndex, choice) => call(path + '/answers', {
    token: players[player].data.token, body: { questionIndex, choice },
  });
  assert.equal((await submit(0, 0, questions[0].answer)).status, 409);
  for (const [index, question] of questions.entries()) {
    now = startAt + index * 10_000 + 150;
    const current = (await call(path, { token: players[0].data.token })).data;
    assert.equal(current.phase, 'question');
    assert.equal(current.question.index, index);
    assert.equal(current.question.options.length, 4);
    assert.equal(current.question.answer, undefined);
    assert.equal(current.deadline - current.questionStart, 10_000);
    assert.equal(current.leaderboard, undefined);
    if (index > 0) assert.equal((await submit(3, index - 1, 0)).status, 409);
    if (index < 9) assert.equal((await submit(2, index, question.answer)).status, 200);
    now += 100;
    assert.equal((await submit(0, index, question.answer)).status, 200);
    const replay = await submit(0, index, question.answer);
    assert.equal(replay.status, 200);
    assert.equal(replay.data.elapsedMs, 250);
    assert.equal((await submit(0, index, (question.answer + 1) % 4)).status, 409);
    now += 200;
    assert.equal((await submit(1, index, question.answer)).status, 200);
    if (index === 0) {
      const playerState = (await call(path, { token: players[0].data.token })).data;
      assert.deepEqual(playerState.myAnswer, { choice: question.answer, elapsedMs: 250 });
      assert.equal(playerState.players, undefined);
      const stage = (await call(path, { token: room.hostToken })).data;
      assert.equal(stage.players.find(player => player.name === '小安').answered, true);
      assert.equal(stage.players.find(player => player.name === '小亞').answered, false);
      assert.equal(stage.players.filter(player => player.answered).length, stage.answerCount);
      assert.ok(stage.players.every(player => !('choice' in player) && !('token' in player)));
    }
  }
  now = startAt + 100_000;
  assert.equal((await submit(3, 9, questions[9].answer)).status, 409);
  const host = (await call(path, { token: room.hostToken })).data;
  assert.equal(host.phase, 'finished');
  assert.deepEqual(host.leaderboard.map(entry => [entry.name, entry.score, entry.correctTime]), [
    ['小安', 10, 2500], ['小明', 10, 4500], ['小華', 9, 1350], ['小亞', 0, null],
  ]);
  assert.equal((await call(path, { token: players[2].data.token })).data.myResult.rank, 3);
});

test('shows both correct and incorrect submissions only in the demo projection', async () => {
  ({ data: demoRoom } = await call('/api/rooms', { body: {} }));
  const path = '/api/rooms/' + demoRoom.code;
  const tokens = new Map();
  for (const name of ['答對', '答錯', '等待']) {
    const { data } = await call(path + '/players', { body: { name, department: '測試部' } });
    tokens.set(name, data.token);
  }
  const { data: start } = await call(path + '/start', { token: demoRoom.hostToken, body: {} });
  now = start.startAt + 500;
  const correct = questions[0].answer;
  for (const [name, choice] of [['答對', correct], ['答錯', (correct + 1) % 4]]) {
    assert.equal((await call(path + '/answers', {
      token: tokens.get(name), body: { questionIndex: 0, choice },
    })).status, 200);
  }

  const { data: normal } = await call(path, { token: demoRoom.hostToken });
  assert.ok(normal.players.every(player => !('correct' in player)));
  const { data: player } = await call(path, { token: tokens.get('答錯') });
  assert.ok(!('correct' in player.myAnswer));

  const { data: demo } = await call('/api/demo');
  assert.equal(demo.answerCount, 2);
  assert.deepEqual(demo.players.map(entry => [entry.name, entry.answered, entry.correct]), [
    ['答對', true, true], ['答錯', true, false], ['等待', false, undefined],
  ]);
});
