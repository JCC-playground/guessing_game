import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { questions } from '../questions.js';

import { playerCount, simulateQuiz, timeoutMs } from './quiz-simulation.js';

const serve = `
  import { createApp } from './server.js';
  const app = createApp({ databasePath: process.argv[1], joinOrigin: 'http://127.0.0.1' });
  app.listen(0, '127.0.0.1', () => process.send(app.address().port));
  process.on('SIGTERM', () => app.close());
`;

function verifyDatabase(path, code) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare(`
      SELECT question, COUNT(*) AS count
      FROM answers JOIN players ON players.id = answers.player
      WHERE room = ?
      GROUP BY question ORDER BY question
    `).all(code);
    assert.deepEqual(rows.map(({ question, count }) => [question, count]),
      questions.map((_, index) => [index, playerCount]));
  } finally {
    db.close();
  }
}

function printMetrics(durations) {
  console.log('HTTP 延遲（毫秒），含用戶端排隊與回應讀取');
  console.table(Object.fromEntries(Object.entries(durations).map(([step, measurements]) => {
    const sorted = measurements.toSorted((left, right) => left - right);
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
    return [step, { requests: sorted.length, p95: Math.round(p95), max: Math.round(sorted.at(-1)) }];
  })));
}

async function testLocal() {
  const directory = await mkdtemp(join(tmpdir(), 'quiz-load-'));
  const database = join(directory, 'quiz.sqlite');
  const server = spawn(process.execPath, ['--input-type=module', '--eval', serve, database], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const exited = once(server, 'exit');
  try {
    const [port] = await Promise.race([
      once(server, 'message', { signal: AbortSignal.timeout(timeoutMs) }),
      exited.then(([code, signal]) => { throw new Error(`伺服器提前結束（${code ?? signal}）`); }),
    ]);
    const { code, durations } = await Promise.race([
      simulateQuiz({ origin: 'http://127.0.0.1:' + port }),
      exited.then(([code, signal]) => { throw new Error(`壓測期間伺服器提前結束（${code ?? signal}）`); }),
    ]);
    verifyDatabase(database, code);
    printMetrics(durations);
    console.log('通過。伺服器持續運行、SQLite 共收錄 2,000 份答案，200 位玩家的排名與個人成績均正確。');
  } finally {
    try {
      if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM');
      await exited;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

const [testUrl] = process.argv.slice(2);
if (testUrl) {
  const origin = new URL(testUrl).origin;
  const { durations } = await simulateQuiz({ origin });
  printMetrics(durations);
  console.log('通過。共收錄 2,000 份答案，200 位玩家的排名與個人成績均正確。');
} else {
  await testLocal();
}
