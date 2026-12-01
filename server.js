import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { GameError, openGame } from './game.js';
import { narrationContentType, narrationExtension, narrationPrefix } from './question-audio.js';
import { imageContentType, imageExtension, imagePrefix, uploadPrefix } from './question-images.js';
import { parseDemoRun } from './public/demo.js';

const root = dirname(fileURLToPath(import.meta.url));
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/play', ['index.html', 'text/html; charset=utf-8']],
  ['/demo', ['demo.html', 'text/html; charset=utf-8']],
  ['/demo.js', ['demo.js', 'text/javascript; charset=utf-8']],
  ['/admin', ['admin.html', 'text/html; charset=utf-8']],
  ['/admin.js', ['admin.js', 'text/javascript; charset=utf-8']],
  ['/narration.js', ['narration.js', 'text/javascript; charset=utf-8']],
  ['/admin.css', ['admin.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
]);
const publicRoot = resolve(root, 'public');

function localOrigin(port) {
  const interfaces = networkInterfaces();
  const adapters = ['en0', 'en1', ...Object.keys(interfaces)];
  for (const adapter of adapters) {
    const ip = interfaces[adapter]?.find(entry =>
      entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.'));
    if (ip) return 'http://' + ip.address + ':' + port;
  }
  return 'http://localhost:' + port;
}

function reply(response, status, type, body, cacheControl = 'no-store') {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': cacheControl });
  response.end(body);
}

function json(response, status, data) {
  reply(response, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

async function readBody(request, maxBytes, message) {
  if (Number(request.headers['content-length']) > maxBytes) throw new GameError(413, message);
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      request.resume();
      throw new GameError(413, message);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

async function jsonBody(request, maxBytes = 8192) {
  const data = await readBody(request, maxBytes, '送出的資料太長。');
  try {
    const body = JSON.parse(data.toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new GameError(400, '無法讀取送出的資料。');
  }
}

async function serveImage(path, method, response, uploadDirectory) {
  const notFound = () => json(response, 404, { error: '找不到圖片。' });
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return notFound(); }
  const type = imageContentType(decoded);
  if (!type) return notFound();
  try {
    let file;
    let directory = realpathSync(resolve(publicRoot, 'images')) + sep;
    if (decoded.startsWith(uploadPrefix)) {
      const name = decoded.slice(uploadPrefix.length);
      if (!/^[0-9a-f-]{36}\.[a-z]+$/.test(name)) return notFound();
      directory = await realpath(uploadDirectory) + sep;
      file = await realpath(resolve(directory, name));
    } else {
      file = await realpath(resolve(publicRoot, '.' + decoded));
    }
    if (!file.startsWith(directory) || !(await stat(file)).isFile()) return notFound();
    const data = method === 'GET' ? await readFile(file) : undefined;
    return reply(response, 200, type, data, 'public, max-age=300');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return notFound();
    throw error;
  }
}

async function serveNarration(path, method, response, directory) {
  const type = narrationContentType(path);
  if (!type) throw new GameError(404, '找不到題目錄音。');
  try {
    const audioRoot = await realpath(directory) + sep;
    const file = await realpath(resolve(audioRoot, path.slice(narrationPrefix.length)));
    if (!file.startsWith(audioRoot) || !(await stat(file)).isFile()) throw new GameError(404, '找不到題目錄音。');
    return reply(response, 200, type, method === 'GET' ? await readFile(file) : undefined, 'public, max-age=300');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw new GameError(404, '找不到題目錄音。');
    throw error;
  }
}

export function createHandler({
  databasePath = resolve(root, '.data', 'quiz.sqlite'),
  joinOrigin = process.env.PUBLIC_URL,
  now = Date.now,
  questionBank,
  demo,
  hosted,
} = {}) {
  if (!hosted && databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });
  const localGame = hosted ? null : openGame(databasePath, now, questionBank);
  const dataDirectory = databasePath === ':memory:' ? resolve(root, '.data') : dirname(databasePath);
  const uploadDirectory = resolve(dataDirectory, 'question-images');
  const narrationDirectory = resolve(dataDirectory, 'question-audio');
  const files = new Map(Array.from(hosted ? [] : staticFiles, ([route, [file, type]]) =>
    [route, [type, readFileSync(resolve(root, 'public', file))]]));
  const configuredOrigin = joinOrigin ? new URL(joinOrigin).origin : '';
  if (demo) files.set('/demo', files.get('/'));

  function joinLink(request, code) {
    const scheme = hosted ? 'https://' : 'http://';
    const address = new URL(request.url, scheme + request.headers.host);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname);
    const origin = configuredOrigin || (loopback && !hosted ? localOrigin(Number(address.port)) : address.origin);
    return new URL('/play?room=' + code, origin).href;
  }

  const handler = async (request, response) => {
    const { method } = request;
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const { pathname: path, searchParams } = new URL(request.url, 'http://localhost');
      const credential = request.headers.authorization?.match(/^Bearer ([a-f0-9]{48})$/)?.[1];
      const match = path.match(/^\/api\/rooms\/([A-Z2-9]{6})(?:\/(qr|players|start|answers|settings|images|narration))?$/);
      if (path === '/api/demo/qr' && method === 'GET') {
        const run = searchParams.get('run');
        if (!parseDemoRun(run)) throw new GameError(400, '示範連結無效，請重新開始示範。');
        const url = new URL('/demo', joinLink(request, ''));
        url.searchParams.set('run', run);
        const png = await QRCode.toBuffer(url.href, { errorCorrectionLevel: 'M', margin: 4, width: 384 });
        return reply(response, 200, 'image/png', png);
      }
      const game = localGame ?? await hosted.game();

      if (demo && path === '/api/demo' && (method === 'GET' || method === 'POST')) {
        if (method === 'POST') {
          await jsonBody(request);
          demo.start();
        }
        const { status, code, hostToken, error } = demo.state();
        const state = code && status !== 'failed'
          ? await game.state(code, hostToken, { showCorrectness: true })
          : { phase: 'demo', serverNow: now() };
        return json(response, 200, { ...state, demo: { status, target: demo.playerCount, error } });
      }

      if (method === 'POST' && path === '/api/rooms') {
        const body = await jsonBody(request);
        const room = await game.create(body, credential);
        return json(response, 201, { ...room, joinUrl: joinLink(request, room.code) });
      }

      if (match) {
        const [, code, action] = match;
        if (action === 'settings' && method === 'GET') {
          const settings = game.getSettings(await game.room(code), credential);
          return json(response, 200, hosted ? { ...settings, narrationPartBytes: hosted.media.partBytes } : settings);
        }
        if (action === 'settings' && method === 'PUT') {
          game.requireHost(await game.room(code), credential);
          const body = await jsonBody(request, 256 * 1024);
          return json(response, 200, await game.saveSettings(await game.room(code), credential, body));
        }
        if (action === 'images' && method === 'POST') {
          game.requireHost(await game.room(code), credential);
          const bytes = await readBody(request, 2 * 1024 * 1024, '圖片須在 2 MB 以內。');
          const ext = imageExtension(bytes);
          if (!ext) throw new GameError(415, '請上傳 JPG、PNG、WebP、GIF 或 AVIF 圖片。');
          if (hosted) {
            const image = await hosted.media.save(code, uploadPrefix, ext, bytes);
            return json(response, 201, { image });
          }
          const filename = randomUUID() + '.' + ext;
          await mkdir(uploadDirectory, { recursive: true });
          await writeFile(resolve(uploadDirectory, filename), bytes, { flag: 'wx' });
          return json(response, 201, { image: uploadPrefix + filename });
        }
        if (action === 'narration' && method === 'POST') {
          game.requireHost(await game.room(code), credential);
          const bytes = await readBody(request, hosted?.media.partBytes ?? 8 * 1024 * 1024, '題目錄音須在 8 MB 以內。');
          if (hosted && searchParams.has('upload')) {
            const narration = await hosted.media.saveNarrationPart(code, searchParams, bytes);
            return json(response, narration ? 201 : 202, narration ? { narration } : {});
          }
          const ext = narrationExtension(bytes);
          if (!ext) throw new GameError(415, '請上傳 MP3、WAV 或 M4A 錄音。');
          if (hosted) {
            const narration = await hosted.media.save(code, narrationPrefix, ext, bytes);
            return json(response, 201, { narration });
          }
          const filename = randomUUID() + '.' + ext;
          await mkdir(narrationDirectory, { recursive: true });
          await writeFile(resolve(narrationDirectory, filename), bytes, { flag: 'wx' });
          return json(response, 201, { narration: narrationPrefix + filename });
        }
        if (method === 'POST' && ['players', 'start', 'answers'].includes(action)) {
          const body = await jsonBody(request);
          const receivedAt = now();
          const room = await game.room(code);
          if (action === 'players') return json(response, 201, await game.register(room, body));
          if (action === 'start') return json(response, 200, await game.start(room, credential));
          return json(response, 200, await game.answer(room, credential, body, receivedAt));
        }
        if (method === 'GET') {
          if (action === 'qr') {
            await game.room(code);
            const png = await QRCode.toBuffer(joinLink(request, code), { errorCorrectionLevel: 'M', margin: 4, width: 384 });
            return reply(response, 200, 'image/png', png);
          }
          if (!action) {
            return json(response, 200, { ...await game.state(code, credential), joinUrl: joinLink(request, code) });
          }
        }
      }

      if (hosted && (method === 'GET' || method === 'HEAD')) {
        const type = path.startsWith(uploadPrefix) ? imageContentType(path) : narrationContentType(path);
        if (type) return await hosted.media.serve(path, type, method, response);
      }

      if ((method === 'GET' || method === 'HEAD') && files.has(path)) {
        const [type, body] = files.get(path);
        if (type.startsWith('text/html')) {
          response.setHeader('Content-Security-Policy',
            "default-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'self'; form-action 'self'");
        }
        return reply(response, 200, type, method === 'HEAD' ? undefined : body);
      }
      if (!hosted && (method === 'GET' || method === 'HEAD') && path.startsWith(imagePrefix)) {
        return await serveImage(path, method, response, uploadDirectory);
      }
      if (!hosted && (method === 'GET' || method === 'HEAD') && path.startsWith(narrationPrefix)) {
        return await serveNarration(path, method, response, narrationDirectory);
      }

      return json(response, 404, { error: '找不到這個頁面。' });
    } catch (error) {
      if (error instanceof GameError) return json(response, error.status, { error: error.message });
      console.error(error);
      if (response.headersSent) return response.destroy();
      return json(response, 500, { error: '伺服器暫時無法回應，請再試一次。' });
    }
  };
  return { handler, close: () => localGame?.close() };
}

export function createApp(options) {
  const { handler, close } = createHandler(options);
  const server = createServer(handler);
  server.on('close', close);
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3210);
  const server = createApp();
  server.listen(port, '0.0.0.0', () => {
    const actualPort = server.address().port;
    console.log('主持人畫面 ' + 'http://localhost:' + actualPort);
    console.log('同網路活動入口 ' + (process.env.PUBLIC_URL || localOrigin(actualPort)));
  });
}
