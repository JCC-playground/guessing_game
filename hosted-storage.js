import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createClient } from '@libsql/client/web';
import { createGame, gameSchema, GameError } from './game.js';
import { narrationExtension, narrationPrefix } from './question-audio.js';

const partBytes = 2 * 1024 * 1024;
const segmentBytes = 256 * 1024;
const maxNarrationBytes = 8 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const mediaSchema = [
  `CREATE TABLE IF NOT EXISTS media_assets (
    id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(code), path TEXT NOT NULL UNIQUE,
    byte_length INTEGER NOT NULL, part_count INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media_segments (
    asset TEXT NOT NULL REFERENCES media_assets(id), part INTEGER NOT NULL, segment INTEGER NOT NULL,
    data BLOB NOT NULL, PRIMARY KEY (asset, part, segment)
  )`,
];

function groupWrites(client) {
  const pending = [];
  let scheduled = false;

  async function flush() {
    while (pending.length) {
      const batch = pending.splice(0, 64);
      try {
        const results = await client.batch(batch.map(item => item.statement), 'write');
        for (const [index, result] of results.entries()) batch[index].resolve({ changes: result.rowsAffected });
      } catch (error) {
        for (const item of batch) item.reject(error);
      }
    }
    scheduled = false;
  }

  return (sql, args) => new Promise((resolve, reject) => {
    pending.push({ statement: { sql, args }, resolve, reject });
    if (!scheduled) {
      scheduled = true;
      // One durable transaction can complete a burst of independent player submissions.
      setTimeout(flush, 15);
    }
  });
}

function mediaStore(client) {
  const findAsset = sql => async (...args) => (await client.execute({ sql, args })).rows[0];
  const byId = findAsset('SELECT * FROM media_assets WHERE id = ?');
  const completeByPath = findAsset(`
    SELECT id, byte_length, part_count FROM media_assets
    WHERE path = ? AND part_count = (SELECT COUNT(*) FROM media_segments WHERE asset = id AND segment = 0)
  `);
  const insertAsset = `INSERT OR IGNORE INTO media_assets (id, room, path, byte_length, part_count)
    VALUES (?, ?, ?, ?, ?)`;

  function segments(id, part, bytes) {
    const statements = [];
    for (let offset = 0; offset < bytes.length; offset += segmentBytes) {
      statements.push({
        sql: 'INSERT OR IGNORE INTO media_segments (asset, part, segment, data) VALUES (?, ?, ?, ?)',
        args: [id, part, offset / segmentBytes, bytes.subarray(offset, offset + segmentBytes)],
      });
    }
    return statements;
  }

  async function save(room, prefix, extension, bytes) {
    const id = randomUUID();
    const path = prefix + id + '.' + extension;
    await client.batch([{ sql: insertAsset, args: [id, room, path, bytes.length, 1] }, ...segments(id, 0, bytes)], 'write');
    return path;
  }

  async function saveNarrationPart(room, params, bytes) {
    const id = params.get('upload');
    const part = params.get('part');
    const size = Number(params.get('size'));
    if (!uuid.test(id) || !/^[0-3]$/.test(part) || !Number.isInteger(size) ||
      size <= partBytes || size > maxNarrationBytes || bytes.length === 0) {
      throw new GameError(400, '錄音上傳資料無效，請重新選擇檔案。');
    }
    const index = Number(part);
    const partCount = Math.ceil(size / partBytes);
    if (index >= partCount || bytes.length !== Math.min(partBytes, size - index * partBytes)) {
      throw new GameError(400, '錄音分段大小無效，請重新選擇檔案。');
    }
    if (index === 0) {
      const extension = narrationExtension(bytes);
      if (!extension) throw new GameError(415, '請上傳 MP3、WAV 或 M4A 錄音。');
      await client.execute({ sql: insertAsset, args: [id, room, narrationPrefix + id + '.' + extension, size, partCount] });
    }
    const asset = await byId(id);
    if (asset?.room !== room || asset.byte_length !== size || !asset.path.startsWith(narrationPrefix)) {
      throw new GameError(409, '找不到這次錄音上傳，請重新選擇檔案。');
    }
    await client.batch(segments(id, index, bytes), 'write');
    if (index === partCount - 1 && !await completeByPath(asset.path)) {
      throw new GameError(409, '錄音尚未完整上傳，請重新選擇檔案。');
    }
    return index === partCount - 1 ? asset.path : undefined;
  }

  async function serve(path, type, method, response) {
    const asset = await completeByPath(path);
    if (!asset) throw new GameError(404, '找不到上傳的檔案。');
    response.setHeader('Content-Type', type);
    response.setHeader('Cache-Control', 'public, max-age=300');
    if (method === 'HEAD' || asset.part_count === 1) response.setHeader('Content-Length', asset.byte_length);
    if (method === 'HEAD') return response.end();
    async function* readParts() {
      for (let part = 0; part < asset.part_count; part++) {
        const { rows } = await client.execute({
          sql: 'SELECT data FROM media_segments WHERE asset = ? AND part = ? ORDER BY segment',
          args: [asset.id, part],
        });
        for (const { data } of rows) yield Buffer.from(data);
      }
    }
    return pipeline(Readable.from(readParts()), response);
  }

  return { partBytes, save, saveNarrationPart, serve };
}

export function hostedStorage({
  url = process.env.TURSO_DATABASE_URL,
  authToken = process.env.TURSO_AUTH_TOKEN,
  now = Date.now,
  client,
} = {}) {
  const database = client ?? (url && authToken ? createClient({ url: url.replace(/^libsql:/, 'https:'), authToken }) : null);
  const write = groupWrites(database);
  let ready;
  const game = async () => {
    if (!database) throw new GameError(503, '雲端資料庫尚未設定。');
    ready ??= database.batch([...gameSchema, ...mediaSchema], 'write').then(() => createGame({
      prepare(sql) {
        const execute = (...args) => database.execute({ sql, args });
        return {
          get: async (...args) => (await execute(...args)).rows[0],
          all: async (...args) => (await execute(...args)).rows,
          run: async (...args) => ({ changes: (await execute(...args)).rowsAffected }),
        };
      },
      prepareWrite: sql => ({ run: (...args) => write(sql, args) }),
    }, now)).catch(error => {
      ready = undefined;
      throw error;
    });
    return ready;
  };
  return { game, media: mediaStore(database) };
}
