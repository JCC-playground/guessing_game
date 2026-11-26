import { fork } from 'node:child_process';
import { createApp } from '../server.js';
import { playerCount } from './quiz-simulation.js';

const port = Number(process.env.DEMO_PORT || 3211);
let current = { status: 'idle' };
let worker;

const app = createApp({
  databasePath: ':memory:',
  joinOrigin: 'http://localhost:' + port,
  demo: {
    playerCount,
    state: () => current,
    start() {
      if (current.status === 'running') return;
      current = { status: 'running' };
      const child = fork(new URL('./demo-client.js', import.meta.url), ['http://127.0.0.1:' + app.address().port]);
      worker = child;
      function fail(error) {
        if (worker !== child || current.status !== 'running') return;
        current = { status: 'failed', error };
      }
      child.on('message', message => {
        if (worker !== child) return;
        if (message.room) current = { ...current, ...message.room };
        if (message.error) fail(message.error);
        if (message.passed) {
          current = { ...current, status: 'passed' };
          console.log('模擬完成。200 位玩家的 2,000 份答案和排名已核對。');
        }
      });
      child.on('error', error => fail(error.message));
      child.on('exit', (code, signal) => fail(`模擬程序提前結束（${code ?? signal}）。`));
    },
  },
});

app.listen(port, '127.0.0.1', () => {
  console.log('200 人連線示範 http://localhost:' + app.address().port + '/demo');
});
