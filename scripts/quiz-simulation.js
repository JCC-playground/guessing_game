import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { questions } from '../questions.js';

export const playerCount = 200;
export const timeoutMs = 5000;
const pollMs = 425;

export async function simulateQuiz({ origin, staged = false, onRoom = () => {} }) {
  const { Agent, request } = new URL(origin).protocol === 'https:' ? https : http;
  const clientAgent = () => new Agent({ keepAlive: true, maxSockets: 1 });
  const clients = Array.from({ length: playerCount }, (_, index) => ({
    agent: clientAgent(),
    name: '測試玩家 ' + (index + 1),
    department: '測試部門 ' + (index % 10 + 1),
    correctTarget: index % questions.length + 1,
    score: 0,
    correctTime: 0,
  }));
  const hostAgent = clientAgent();
  const durations = { page: [], registration: [], status: [], answer: [], results: [] };

  function call(path, { body, token, expected = 200, metric, agent = hostAgent } = {}) {
    const started = performance.now();
    return new Promise((resolve, reject) => {
      const req = request(origin + path, {
        agent,
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        signal: AbortSignal.timeout(timeoutMs),
      }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode !== expected) {
            reject(new Error(`${path} 預期 HTTP ${expected}，實際為 ${res.statusCode}。${text.slice(0, 120)}`));
            return;
          }
          try {
            const value = res.headers['content-type'].startsWith('application/json') ? JSON.parse(text) : text;
            if (metric) durations[metric].push(performance.now() - started);
            resolve(value);
          } catch (error) {
            reject(error);
          }
        });
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  async function batch(label, list, operation) {
    const results = await Promise.allSettled(list.map(operation));
    const failures = results.filter(result => result.status === 'rejected');
    if (failures.length) {
      throw new Error(`${label}有 ${failures.length} / ${list.length} 筆失敗。第一筆：${failures[0].reason.message}`);
    }
    return results.map(result => result.value);
  }

  async function pollRoom(path, hostToken, signal) {
    const viewers = [{ token: hostToken, agent: hostAgent }, ...clients];
    while (!signal.aborted) {
      const start = performance.now();
      await batch('同步更新題目', viewers, async ({ token, agent }) => {
        const options = { token, agent, metric: 'status' };
        const room = await call(path, options).catch(error => {
          // An idle lobby socket can close while the first question is loading.
          if (!staged || error.code !== 'ECONNRESET') throw error;
          return call(path, options);
        });
        assert.equal(room.playerCount, playerCount);
        assert.ok(['starting', 'question', 'finished'].includes(room.phase));
        if (room.phase === 'question') assert.equal(room.question.options.length, 4);
      });
      try {
        await delay(Math.max(0, pollMs - (performance.now() - start)), undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
  }

  try {
    const { code, hostToken, joinUrl } = await call('/api/rooms', { body: {}, expected: 201 });
    onRoom({ code, hostToken });
    const path = '/api/rooms/' + code;
    const entry = new URL(joinUrl);
    async function openPhone({ agent }) {
      const html = await call(entry.pathname + entry.search, { agent, metric: 'page' });
      assert.match(html, /lang="zh-Hant"/);
    }
    async function register(client) {
      const result = await call(path + '/players', {
        body: { name: client.name, department: client.department }, agent: client.agent, expected: 201, metric: 'registration',
      });
      assert.match(result.token, /^[a-f0-9]{48}$/);
      client.token = result.token;
    }
    if (staged) {
      await batch('掃碼加入', clients, async client => {
        await delay(randomInt(1200, 8001));
        await openPhone(client);
        await delay(randomInt(300, 1201));
        await register(client);
      });
      await delay(2000);
    } else {
      await batch('開啟手機頁', clients, openPhone);
      await batch('報名', clients, register);
    }
    assert.equal(new Set(clients.map(client => client.token)).size, playerCount);
    const lobby = await call(path, { token: hostToken });
    assert.equal(lobby.playerCount, playerCount);
    assert.equal(lobby.players.length, playerCount);
    console.log('200 / 200 位玩家已載入手機頁並完成報名。');

    const start = await call(path + '/start', { body: {}, token: hostToken });
    assert.equal(start.phase, 'starting');
    const questionMs = start.seconds * 1000;
    assert.equal(questionMs, 10_000);
    assert.equal(start.total, 10);
    const polling = new AbortController();
    const pollingTask = pollRoom(path, hostToken, polling.signal);

    async function answerQuestions() {
      for (const [index, question] of questions.entries()) {
        const opensAt = start.startAt + index * questionMs;
        const wrongPlayers = new Set();
        if (staged) {
          const wrongCount = randomInt(40, 81);
          while (wrongPlayers.size < wrongCount) wrongPlayers.add(clients[randomInt(clients.length)]);
        } else {
          const burstAt = opensAt + (index === questions.length - 1 ? 9000 : 2000);
          await delay(Math.max(0, burstAt - Date.now()), undefined, { signal: polling.signal });
        }
        async function submit(client) {
          if (staged) {
            // Leave room for requests to reach the server before the deadline.
            const submitAt = opensAt + randomInt(700, questionMs - 1500 + 1);
            await delay(Math.max(0, submitAt - Date.now()), undefined, { signal: polling.signal });
          }
          const correct = staged ? !wrongPlayers.has(client) : index < client.correctTarget;
          const choice = correct ? question.answer : (question.answer + (staged ? randomInt(1, 4) : 1)) % 4;
          const answer = await call(path + '/answers', {
            token: client.token, body: { questionIndex: index, choice }, agent: client.agent, metric: 'answer',
          });
          assert.equal(answer.choice, choice);
          assert.ok(Number.isInteger(answer.elapsedMs) && answer.elapsedMs >= 0 && answer.elapsedMs < questionMs);
          if (correct) {
            client.score++;
            client.correctTime += answer.elapsedMs;
          }
        }
        await batch('第 ' + (index + 1) + ' 題送出答案', clients, submit);
        const state = await call(path, { token: hostToken });
        assert.equal(state.question?.index, index);
        assert.equal(state.answerCount, playerCount);
        assert.equal(state.players.filter(player => player.answered).length, playerCount);
        console.log(`第 ${index + 1} 題，${state.answerCount} / ${playerCount} 份答案已收錄。`);
      }

      await delay(Math.max(0, start.startAt + questions.length * questionMs + 100 - Date.now()), undefined,
        { signal: polling.signal });
    }

    try {
      await Promise.race([answerQuestions(), pollingTask]);
    } finally {
      polling.abort();
      await pollingTask;
    }

    const final = await call(path, { token: hostToken, metric: 'results' });
    assert.equal(final.phase, 'finished');
    const expected = clients.map(({ name, department, score, correctTime }) => ({
      name, department, score, correctTime, answered: questions.length,
    })).sort((left, right) => right.score - left.score || left.correctTime - right.correctTime);

    // Identify tied contestants by name so SQLite can choose their display order.
    const byName = new Map();
    let rank = 0;
    for (const [index, entry] of expected.entries()) {
      const previous = expected[index - 1];
      if (previous?.score !== entry.score || previous.correctTime !== entry.correctTime) rank = index + 1;
      byName.set(entry.name, { ...entry, rank });
    }
    assert.equal(final.leaderboard.length, playerCount);
    assert.equal(new Set(final.leaderboard.map(row => row.name)).size, playerCount);
    for (const [index, row] of final.leaderboard.entries()) {
      assert.equal(row.rank, byName.get(expected[index].name).rank);
      assert.deepEqual(row, byName.get(row.name));
    }

    await batch('取得手機排行榜', clients, async ({ name, token, agent }) => {
      const result = await call(path, { token, agent, metric: 'results' });
      assert.equal(result.phase, 'finished');
      assert.equal(result.leaderboard.length, playerCount);
      assert.deepEqual(result.myResult, byName.get(name));
    });
    return { code, durations };
  } finally {
    hostAgent.destroy();
    for (const client of clients) client.agent.destroy();
  }
}
