import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createBrowserDemo } from '../public/demo.js';
import { createApp } from '../server.js';

test('browser demo joins gradually, varies answer timing and accuracy, and ranks all 200 players', () => {
  const epoch = 1_790_000_000_000;
  let time = epoch;
  const run = epoch.toString(36) + '-abc12345';
  const demo = createBrowserDemo({ run, now: () => time });
  assert.equal(demo.state().playerCount, 0);
  time += 4000;
  const early = demo.state();
  assert.ok(early.playerCount > 0 && early.playerCount < 200);
  time = epoch + 9200;
  const joined = demo.state();
  assert.equal(joined.playerCount, 200);
  assert.ok(new Set(joined.players.map(player => player.joinAt)).size > 150);
  time = epoch + 11_500;
  const starting = demo.state();
  assert.equal(starting.phase, 'starting');
  assert.equal(starting.deadline - time, 3000);
  const startAt = starting.startAt;
  const scores = new Map(joined.players.map(player => [player.name, 0]));

  for (let index = 0; index < 10; index++) {
    time = startAt + index * 10_000;
    const opens = demo.state();
    assert.equal(opens.question.index, index);
    assert.equal(opens.question.options.length, 4);
    assert.equal(opens.deadline - time, 10_000);
    assert.equal(opens.answerCount, 0);
    assert.ok(opens.players.every(player => !Object.hasOwn(player, 'correct')));
    time += 3000;
    const partial = demo.state();
    assert.ok(partial.answerCount > 0 && partial.answerCount < 200);
    time += 3000;
    assert.ok(demo.state().answerCount > partial.answerCount);
    time = startAt + index * 10_000 + 8500;
    const complete = demo.state();
    assert.equal(complete.answerCount, 200);
    const wrong = complete.players.filter(player => !player.correct).length;
    assert.ok(wrong >= 40 && wrong <= 80);
    for (const player of complete.players) {
      if (player.correct) scores.set(player.name, scores.get(player.name) + 1);
    }
  }

  time = startAt + 100_000;
  const finished = demo.state();
  assert.equal(finished.phase, 'finished');
  assert.equal(finished.demo.status, 'passed');
  assert.equal(finished.leaderboard.length, 200);
  assert.equal(finished.leaderboard.reduce((total, player) => total + player.answered, 0), 2000);
  let previous;
  for (const [index, player] of finished.leaderboard.entries()) {
    assert.equal(player.score, scores.get(player.name));
    if (player.score) assert.ok(player.correctTime >= player.score * 700 && player.correctTime <= player.score * 8500);
    if (previous) {
      assert.ok(previous.score >= player.score);
      if (previous.score === player.score) assert.ok(previous.correctTime <= player.correctTime);
    }
    const tied = previous?.score === player.score && previous.correctTime === player.correctTime;
    assert.equal(player.rank, tied ? previous.rank : index + 1);
    previous = player;
  }
  const restartedRun = demo.start();
  assert.notEqual(restartedRun, run);
  assert.equal(demo.state().playerCount, 0);
  assert.equal(demo.state().phase, 'lobby');
});

test('a shared demo link restores the same progress, answers and results on another device', () => {
  const epoch = 1_790_000_000_000;
  const run = epoch.toString(36) + '-cafe0011';
  let time = epoch;
  const first = createBrowserDemo({ run, now: () => time });
  for (const elapsed of [5000, 13_000, 19_000, 70_000, 120_000]) {
    time = epoch + elapsed;
    const restored = createBrowserDemo({ run, now: () => time });
    assert.deepEqual(restored.state(), first.state());
  }
  for (const value of [undefined, '', 'invalid', '<script>', 'zzzzzzzzzzz-abcdef12']) {
    assert.equal(createBrowserDemo({ run: value }).state().phase, 'demo');
  }
});

test('serves a shareable demo QR code without depending on cloud database availability', async t => {
  const server = createApp({ hosted: { game() { throw new Error('Database must not be accessed'); } } });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const run = Date.now().toString(36) + '-1234abcd';
  const response = await fetch(origin + '/api/demo/qr?run=' + run);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await response.arrayBuffer()).toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal((await fetch(origin + '/api/demo/qr?run=invalid')).status, 400);
});
