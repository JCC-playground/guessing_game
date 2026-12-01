// The hosted demo uses its own example questions and virtual participants.
const questions = [
  {
    text: '圖片中哪一種動物主要生活在水裡？',
    options: [
      { image: '/images/questions/macaw.jpg', alt: '金剛鸚鵡' },
      { image: '/images/questions/koi.jpg', alt: '錦鯉' },
      { image: '/images/questions/red-fox.jpg', alt: '赤狐' },
      { image: '/images/questions/monarch.jpg', alt: '帝王蝶' },
    ],
    answer: 1,
  },
  { text: '彩虹通常分成幾種顏色？', options: ['七種', '六種', '八種', '五種'], answer: 0 },
  { text: '什麼東西要先打破才能使用？', options: ['杯子', '雞蛋', '雨傘', '時鐘'], answer: 1 },
  {
    text: '圖片中哪一種動物有八隻腕足？',
    options: [
      { image: '/images/questions/koi.jpg', alt: '錦鯉' },
      { image: '/images/questions/blue-crab.jpg', alt: '藍蟹' },
      { image: '/images/questions/macaw.jpg', alt: '金剛鸚鵡' },
      { image: '/images/questions/octopus.jpg', alt: '章魚' },
    ],
    answer: 3,
  },
  { text: '一小時有幾分鐘？', options: ['30 分鐘', '45 分鐘', '60 分鐘', '90 分鐘'], answer: 2 },
  { text: '一週有幾天？', options: ['5 天', '6 天', '7 天', '8 天'], answer: 2 },
  { text: '一天有幾小時？', options: ['12 小時', '24 小時', '36 小時', '48 小時'], answer: 1 },
  {
    text: '圖片中哪一種動物有一對螯？',
    options: [
      { text: '藍蟹', image: '/images/questions/blue-crab.jpg' },
      { text: '赤狐', image: '/images/questions/red-fox.jpg' },
      { text: '帝王蝶', image: '/images/questions/monarch.jpg' },
      { text: '金剛鸚鵡', image: '/images/questions/macaw.jpg' },
    ],
    answer: 0,
  },
  { text: '什麼東西有很多頁，可以用來閱讀？', options: ['書本', '石頭', '鉛筆', '杯子'], answer: 0 },
  { text: '正方形有幾條一樣長的邊？', options: ['2 條', '3 條', '4 條', '5 條'], answer: 2 },
];

const playerCount = 200;
const questionMs = 10_000;
const lobbyMs = 11_500;
const readyMs = 3000;

export function parseDemoRun(value) {
  if (typeof value !== 'string' || !/^[0-9a-z]{8,10}-[0-9a-f]{8}$/.test(value)) return;
  const [timestamp, seed] = value.split('-');
  const startAt = parseInt(timestamp, 36);
  if (!Number.isSafeInteger(startAt) || startAt > 8_640_000_000_000_000) return;
  return { startAt, seed: parseInt(seed, 16) };
}

function randomFrom(seed) {
  let state = seed || 0x9e3779b9;
  return (minimum, maximum) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return minimum + Math.floor((state >>> 0) / 0x100000000 * (maximum - minimum + 1));
  };
}

function planRun(seed) {
  const random = randomFrom(seed);
  const players = Array.from({ length: playerCount }, (_, index) => ({
    id: index + 1,
    name: '模擬玩家 ' + (index + 1),
    department: '模擬部門 ' + (index % 10 + 1),
    joinAt: random(1200, 9200),
  }));
  const answers = questions.map(question => {
    const order = players.map((_, index) => index);
    for (let index = order.length - 1; index > 0; index--) {
      const swap = random(0, index);
      [order[index], order[swap]] = [order[swap], order[index]];
    }
    const wrongPlayers = new Set(order.slice(0, random(40, 80)));
    return players.map((_, index) => ({
      elapsedMs: random(700, 8500),
      correct: !wrongPlayers.has(index),
      choice: wrongPlayers.has(index) ? (question.answer + random(1, 3)) % 4 : question.answer,
    }));
  });
  return { players, answers };
}

function standings(players, answers) {
  const sorted = players.map(({ name, department }, index) => {
    const correct = answers.map(question => question[index]).filter(answer => answer.correct);
    return {
      name, department, answered: questions.length, score: correct.length,
      correctTime: correct.length ? correct.reduce((sum, answer) => sum + answer.elapsedMs, 0) : null,
    };
  }).sort((left, right) => right.score - left.score || left.correctTime - right.correctTime);
  let previous;
  return sorted.map((entry, index) => {
    const tied = previous?.score === entry.score && previous.correctTime === entry.correctTime;
    const row = { ...entry, rank: tied ? previous.rank : index + 1 };
    previous = row;
    return row;
  });
}

export function createBrowserDemo({ run, now = Date.now } = {}) {
  let current;

  function restore(value) {
    const parsed = parseDemoRun(value);
    if (!parsed) return;
    const plan = planRun(parsed.seed);
    current = { run: value, epoch: parsed.startAt, ...plan, leaderboard: standings(plan.players, plan.answers) };
  }

  function start() {
    const seed = crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, '0');
    restore(now().toString(36) + '-' + seed);
    return current.run;
  }

  function state() {
    const serverNow = now();
    const base = {
      serverNow, total: questions.length, seconds: questionMs / 1000, playerCount: 0,
      demo: { status: current ? 'running' : 'idle', target: playerCount, kind: 'browser' },
    };
    if (!current) return { ...base, phase: 'demo' };
    const { epoch, players, answers } = current;
    base.code = 'demo-' + current.run;
    base.demo.qrUrl = '/api/demo/qr?run=' + current.run;
    base.demo.shareUrl = '/demo?run=' + current.run;
    const startAt = epoch + lobbyMs + readyMs;
    const elapsed = serverNow - epoch;
    const joined = players.filter(player => player.joinAt <= elapsed).sort((left, right) => left.joinAt - right.joinAt);
    base.playerCount = joined.length;
    if (serverNow < startAt) {
      const imageAssets = [...new Set(questions.flatMap(question => question.options.map(option => option.image).filter(Boolean)))];
      if (elapsed < lobbyMs) return { ...base, phase: 'lobby', players: joined, imageAssets };
      return { ...base, phase: 'starting', startAt, deadline: startAt, players: joined, imageAssets };
    }
    const index = Math.floor((serverNow - startAt) / questionMs);
    if (index >= questions.length) {
      return { ...base, phase: 'finished', demo: { ...base.demo, status: 'passed' }, leaderboard: current.leaderboard };
    }
    const questionStart = startAt + index * questionMs;
    const { text, options } = questions[index];
    const participants = players.map(({ joinAt, ...player }, position) => {
      const answer = answers[index][position];
      const answered = serverNow >= questionStart + answer.elapsedMs;
      return { ...player, answered, ...(answered && { correct: answer.correct }) };
    });
    return {
      ...base, phase: 'question', question: { index, text, options }, questionStart,
      deadline: questionStart + questionMs, players: participants,
      answerCount: participants.filter(player => player.answered).length,
    };
  }

  restore(run);
  return { start, state };
}
