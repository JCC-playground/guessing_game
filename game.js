import { randomBytes, randomInt } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { narrationContentType } from './question-audio.js';
import { imageContentType } from './question-images.js';
import { questions } from './questions.js';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const readyMs = 3_000;
const token = () => randomBytes(24).toString('hex');

const nonemptyText = value => typeof value === 'string' && Boolean(value.trim());

function validateQuestionBank(bank) {
  if (!Array.isArray(bank) || bank.length < 1 || bank.length > 100) throw new GameError(400, '題庫須有 1 至 100 題。');
  for (const [index, question] of bank.entries()) {
    const label = '第 ' + (index + 1) + ' 題';
    if (!question || !nonemptyText(question.text) || !Array.isArray(question.options) || question.options.length !== 4 ||
      !Number.isInteger(question.answer) || question.answer < 0 || question.answer > 3) {
      throw new GameError(400, label + '必須有題目、4 個選項與有效的正解。');
    }
    if (question.narration != null && !narrationContentType(question.narration)) {
      throw new GameError(400, label + '的題目錄音無效，請重新上傳。');
    }
    for (const [choice, option] of question.options.entries()) {
      if (nonemptyText(option)) continue;
      if (option && typeof option === 'object' && !Array.isArray(option) && imageContentType(option.image) &&
        (nonemptyText(option.alt) || nonemptyText(option.text)) &&
        (option.text === undefined || nonemptyText(option.text)) && (option.alt === undefined || nonemptyText(option.alt))) continue;
      throw new GameError(400, label + '的 ' + 'ABCD'[choice] + ' 選項須提供文字，或有效的圖片路徑與說明。');
    }
  }
}

function defaultSettings(bank) {
  return { seconds: 10, shuffle: false, limit: null, questions: bank.map(question => ({ ...question, enabled: true })) };
}

function readSettings(room) {
  return room.settings ? JSON.parse(room.settings) : defaultSettings(JSON.parse(room.deck));
}

function validateSettings({ seconds, shuffle, limit, questions: bank }) {
  validateQuestionBank(bank);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 300) throw new GameError(400, '每題秒數須為 1 至 300 的整數。');
  if (typeof shuffle !== 'boolean' || bank.some(question => typeof question.enabled !== 'boolean')) {
    throw new GameError(400, '請確認是否隨機播放，以及每題是否出題。');
  }
  const enabledCount = bank.filter(question => question.enabled).length;
  if (!enabledCount) throw new GameError(400, '請至少勾選一道出題。');
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > enabledCount)) {
    throw new GameError(400, '本場出題數須介於 1 與勾選題數之間。');
  }
  return { seconds, shuffle, limit, questions: bank.map(({ text, options, answer, enabled, narration }) => ({
    text, answer, enabled, ...(narration && { narration }),
    options: options.map(option => {
      if (typeof option === 'string') return option;
      const { text, alt, image } = option;
      return { text, alt, image };
    }),
  })) };
}

function requireHost(room, credential) {
  if (credential !== room.host_token) throw new GameError(403, '只有本場主持人可以執行這項操作。');
}

export class GameError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const gameSchema = [
  `CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY, host_token TEXT NOT NULL, start_at INTEGER, deck TEXT NOT NULL,
      settings TEXT, question_seconds INTEGER NOT NULL DEFAULT 10
    )`,
  `CREATE TABLE IF NOT EXISTS players (
      id INTEGER PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(code),
      token TEXT NOT NULL, name TEXT NOT NULL, department TEXT NOT NULL, UNIQUE(room, token)
    )`,
  `CREATE TABLE IF NOT EXISTS answers (
      player INTEGER NOT NULL REFERENCES players(id), question INTEGER NOT NULL,
      choice INTEGER NOT NULL, elapsed INTEGER NOT NULL, correct INTEGER NOT NULL,
      PRIMARY KEY (player, question)
    )`,
];

export function openGame(path, now, questionBank = questions) {
  validateQuestionBank(questionBank);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(gameSchema.join(';'));

  // Existing rooms retain their saved order and ten-second clock after upgrading.
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(rooms)').all().map(column => column.name));
    if (!columns.has('settings')) db.exec('ALTER TABLE rooms ADD COLUMN settings TEXT');
    if (!columns.has('question_seconds')) {
      db.exec('ALTER TABLE rooms ADD COLUMN question_seconds INTEGER NOT NULL DEFAULT 10');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  return createGame(db, now, questionBank);
}

export function createGame(db, now, questionBank = questions) {
  const prepareWrite = sql => db.prepareWrite?.(sql) ?? db.prepare(sql);
  const findRoom = db.prepare('SELECT * FROM rooms WHERE code = ?');
  const insertRoom = db.prepare('INSERT OR IGNORE INTO rooms (code, host_token, deck, settings) VALUES (?, ?, ?, ?)');
  const updateSettings = db.prepare('UPDATE rooms SET settings = ? WHERE code = ?');
  const findPlayer = db.prepare('SELECT id, name, department FROM players WHERE room = ? AND token = ?');
  const insertPlayer = prepareWrite(`
    INSERT OR IGNORE INTO players (room, token, name, department)
    SELECT code, ?, ?, ? FROM rooms WHERE code = ? AND start_at IS NULL
  `);
  const findPlayers = db.prepare('SELECT id, name, department FROM players WHERE room = ? ORDER BY id');
  const findRoomState = db.prepare(`
    SELECT rooms.*, (SELECT COUNT(*) FROM players WHERE room = rooms.code) AS playerCount,
      players.id AS playerId, players.name, players.department,
      answers.choice, answers.elapsed AS elapsedMs
    FROM rooms
    LEFT JOIN players ON players.room = rooms.code AND players.token = ? AND ? <> rooms.host_token
    LEFT JOIN answers ON answers.player = players.id
      AND answers.question = CAST((? - rooms.start_at) / (rooms.question_seconds * 1000) AS INTEGER)
    WHERE rooms.code = ?
  `);
  const startRoom = db.prepare('UPDATE rooms SET start_at = ?, deck = ?, question_seconds = ? WHERE code = ? AND start_at IS NULL');
  const findAnswer = db.prepare('SELECT choice, elapsed AS elapsedMs FROM answers WHERE player = ? AND question = ?');
  const insertAnswer = prepareWrite('INSERT OR IGNORE INTO answers VALUES (?, ?, ?, ?, ?)');
  const findAnswerStatus = db.prepare(`
    SELECT players.id, name, department, answers.question IS NOT NULL AS answered, answers.correct
    FROM players LEFT JOIN answers ON player = players.id AND question = ?
    WHERE room = ? ORDER BY players.id
  `);
  const standings = db.prepare(`
    SELECT players.id, name, department, COUNT(answers.question) AS answered,
      COUNT(CASE WHEN correct = 1 THEN 1 END) AS score,
      SUM(CASE WHEN correct = 1 THEN elapsed END) AS correctTime
    FROM players LEFT JOIN answers ON player = players.id
    WHERE room = ?
    GROUP BY players.id
    ORDER BY score DESC, correctTime ASC, players.id ASC
  `);
  const deckJson = JSON.stringify(questionBank);

  function requireRoom(result) {
    if (!result) throw new GameError(404, '找不到這個房間，請確認房號或重新掃碼。');
    return result;
  }

  async function room(code) {
    return requireRoom(await findRoom.get(code));
  }

  function phase(game, time, total) {
    const startAt = game.start_at;
    if (startAt === null) return { phase: 'lobby' };
    if (time < startAt) return { phase: 'starting', startAt, deadline: startAt };
    const questionMs = game.question_seconds * 1000;
    const index = Math.floor((time - startAt) / questionMs);
    if (index >= total) return { phase: 'finished' };
    const questionStart = startAt + index * questionMs;
    return { phase: 'question', index, questionStart, deadline: questionStart + questionMs };
  }

  async function state(code, credential, { showCorrectness = false } = {}) {
    const serverNow = now();
    const lookupToken = credential ?? null;
    const game = requireRoom(await findRoomState.get(lookupToken, lookupToken, serverNow, code));
    const settings = game.start_at === null ? readSettings(game) : null;
    const deck = settings ? settings.questions.filter(question => question.enabled) : JSON.parse(game.deck);
    const total = settings?.limit ?? deck.length;
    const { index, ...timing } = phase(game, serverNow, total);
    const isHost = credential === game.host_token;
    const player = game.playerId !== null ? { id: game.playerId, name: game.name, department: game.department } : null;
    const result = {
      code: game.code, serverNow, total, seconds: settings?.seconds ?? game.question_seconds,
      playerCount: game.playerCount, ...timing,
    };
    if (player) result.me = { name: player.name, department: player.department };
    if (['lobby', 'starting'].includes(timing.phase)) {
      if (isHost) result.players = await findPlayers.all(game.code);
      if (isHost || player) {
        const available = settings?.shuffle ? deck : deck.slice(0, total);
        const images = new Set(available.flatMap(question => question.options.map(option => option.image).filter(Boolean)));
        if (images.size) result.imageAssets = [...images];
      }
    }
    if (isHost && timing.phase === 'starting') {
      const recordings = deck.slice(0, 2).map(question => question.narration).filter(Boolean);
      if (recordings.length) result.narrationAssets = recordings;
    }
    if (timing.phase === 'question') {
      const { text, options, narration } = deck[index];
      result.question = { index, text, options };
      if (isHost) {
        if (narration) result.question.narration = narration;
        if (deck[index + 1]?.narration) result.narrationAssets = [deck[index + 1].narration];
        result.players = (await findAnswerStatus.all(index, game.code)).map(({ answered, correct, ...player }) => ({
          ...player, answered: Boolean(answered),
          ...(showCorrectness && answered ? { correct: Boolean(correct) } : {}),
        }));
        result.answerCount = result.players.filter(player => player.answered).length;
      }
      if (player) result.myAnswer = game.choice === null ? null : { choice: game.choice, elapsedMs: game.elapsedMs };
    }
    if (timing.phase === 'finished' && (isHost || player)) {
      let previous;
      result.leaderboard = (await standings.all(game.code)).map(({ id, ...entry }, position) => {
        const tied = previous?.score === entry.score && previous.correctTime === entry.correctTime;
        const row = { ...entry, rank: tied ? previous.rank : position + 1 };
        previous = row;
        if (player?.id === id) result.myResult = row;
        return row;
      });
    }
    return result;
  }

  function getSettings(game, credential) {
    requireHost(game, credential);
    return { settings: readSettings(game), appliesToNextGame: game.start_at !== null };
  }

  async function saveSettings(game, credential, body) {
    requireHost(game, credential);
    const settings = validateSettings(body);
    await updateSettings.run(JSON.stringify(settings), game.code);
    return getSettings(await room(game.code), credential);
  }

  async function create({ copyFrom } = {}, credential) {
    if (copyFrom !== undefined && (typeof copyFrom !== 'string' || !/^[A-Z2-9]{6}$/.test(copyFrom))) {
      throw new GameError(400, '無法辨識要沿用設定的房號。');
    }
    const settings = copyFrom ? getSettings(await room(copyFrom), credential).settings : defaultSettings(questionBank);
    const hostToken = token();
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
      if ((await insertRoom.run(code, hostToken, deckJson, JSON.stringify(settings))).changes) return { code, hostToken };
    }
    throw new GameError(503, '目前無法建立房間，請再試一次。');
  }

  async function register(game, body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const department = typeof body.department === 'string' ? body.department.trim() : '';
    if (!name || !department || name.length > 32 || department.length > 32) {
      throw new GameError(400, '請填寫部門和姓名，每欄最多 32 個字。');
    }
    const playerToken = typeof body.registrationKey === 'string' && /^[a-f0-9]{48}$/.test(body.registrationKey)
      ? body.registrationKey
      : token();
    if (!(await insertPlayer.run(playerToken, name, department, game.code)).changes) {
      if (await findPlayer.get(game.code, playerToken)) return { token: playerToken };
      throw new GameError(409, '本場報名已截止，請向主持人索取新場次的 QR Code。');
    }
    return { token: playerToken };
  }

  async function start(game, credential) {
    requireHost(game, credential);
    if (game.start_at === null) {
      const settings = readSettings(game);
      const deck = settings.questions.filter(question => question.enabled);
      if (settings.shuffle) {
        for (let position = deck.length - 1; position > 0; position--) {
          const swap = randomInt(position + 1);
          [deck[position], deck[swap]] = [deck[swap], deck[position]];
        }
      }
      await startRoom.run(now() + readyMs, JSON.stringify(deck.slice(0, settings.limit ?? deck.length)), settings.seconds, game.code);
    }
    return state(game.code, credential);
  }

  async function answer(game, credential, body, receivedAt) {
    const player = credential && await findPlayer.get(game.code, credential);
    if (!player) throw new GameError(401, '請先登記部門和姓名。');
    const { questionIndex, choice } = body;
    if (!Number.isInteger(questionIndex) || !Number.isInteger(choice) || choice < 0 || choice > 3) {
      throw new GameError(400, '請選擇有效的答案。');
    }

    const deck = JSON.parse(game.deck);
    const current = phase(game, receivedAt, deck.length);
    if (current.phase !== 'question' || questionIndex !== current.index) {
      const previous = await findAnswer.get(player.id, questionIndex);
      if (previous?.choice === choice) return previous;
      if (previous) throw new GameError(409, '這題已送出答案。');
      throw new GameError(409, '這題的作答時間已截止或尚未開始。');
    }
    const elapsedMs = receivedAt - current.questionStart;
    const correct = Number(choice === deck[current.index].answer);
    if ((await insertAnswer.run(player.id, current.index, choice, elapsedMs, correct)).changes) return { choice, elapsedMs };
    const saved = await findAnswer.get(player.id, current.index);
    if (saved.choice !== choice) throw new GameError(409, '這題已送出答案。');
    return saved;
  }

  return { room, state, create, register, start, answer, getSettings, saveSettings, requireHost, close: () => db.close() };
}
