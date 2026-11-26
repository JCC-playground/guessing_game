import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../server.js';

const image = '/images/lightning.jpg';
const choices = ['文字選項', { image, alt: '紫色閃電' }, { text: '閃電圖案', image }, '另一個選項'];
const bank = (options) => [
  { text: '測試圖片選項', options, answer: 1 },
  ...Array.from({ length: 9 }, () => ({ text: '測試文字題', options: ['甲', '乙', '丙', '丁'], answer: 0 })),
];

test('serves mixed choices and their images and grades the selected index', async (t) => {
  let now = 100_000;
  const app = createApp({ databasePath: ':memory:', questionBank: bank(choices), now: () => now });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise(resolve => app.close(resolve)));
  const origin = 'http://127.0.0.1:' + app.address().port;
  async function call(path, { body, token } = {}) {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  }

  const { code, hostToken } = await call('/api/rooms', { body: {} });
  const path = '/api/rooms/' + code;
  const { token } = await call(path + '/players', { body: { name: '小安', department: '測試部' } });
  const waiting = await call(path, { token });
  assert.deepEqual(waiting.imageAssets, [image]);
  assert.equal(waiting.question, undefined);

  const asset = await fetch(origin + image);
  assert.equal(asset.headers.get('content-type'), 'image/jpeg');
  assert.ok(asset.headers.get('cache-control')?.includes('max-age='));
  assert.deepEqual([...new Uint8Array(await asset.arrayBuffer()).slice(0, 2)], [255, 216]);
  const hiddenFile = await fetch(origin + '/images/..%2F..%2Fquestions.js');
  assert.equal(hiddenFile.status, 404);

  const { startAt } = await call(path + '/start', { token: hostToken, body: {} });
  now = startAt + 200;
  for (const credential of [hostToken, token]) {
    const { question } = await call(path, { token: credential });
    assert.deepEqual(question.options, choices);
    assert.equal(question.answer, undefined);
  }
  const receipt = await call(path + '/answers', { token, body: { questionIndex: 0, choice: 1 } });
  assert.equal(receipt.choice, 1);
  now = startAt + 100_000;
  const finished = await call(path, { token });
  assert.equal(finished.myResult.score, 1);
});

test('flags image choices with a missing description or a path outside the image folder', () => {
  for (const option of [{ image }, { image: '/images/../private.png', alt: '圖' }, { image: 'https://example.com/圖.png', alt: '圖' }]) {
    assert.throws(() => createApp({ databasePath: ':memory:', questionBank: bank([option, ...choices.slice(1)]) }),
      /第 1 題.*A 選項/);
  }
});
