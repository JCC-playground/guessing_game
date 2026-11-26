import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { GameError, openGame } from './game.js';
import { imageContentType, imagePrefix } from './question-images.js';

const root = dirname(fileURLToPath(import.meta.url));
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/play', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
]);
const publicRoot = resolve(root, 'public');
const imageRoot = realpathSync(resolve(publicRoot, 'images')) + sep;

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

async function jsonBody(request) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 8192) throw new GameError(413, '送出的資料太長。');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new GameError(400, '無法讀取送出的資料。');
  }
}

async function serveImage(path, method, response) {
  const notFound = () => json(response, 404, { error: '找不到圖片。' });
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return notFound(); }
  const type = imageContentType(decoded);
  if (!type) return notFound();
  try {
    const file = await realpath(resolve(publicRoot, '.' + decoded));
    if (!file.startsWith(imageRoot) || !(await stat(file)).isFile()) return notFound();
    const data = method === 'GET' ? await readFile(file) : undefined;
    return reply(response, 200, type, data, 'public, max-age=300');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return notFound();
    throw error;
  }
}

export function createApp({
  databasePath = resolve(root, '.data', 'quiz.sqlite'),
  joinOrigin = process.env.PUBLIC_URL,
  now = Date.now,
  questionBank,
  demo,
} = {}) {
  if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });
  const game = openGame(databasePath, now, questionBank);
  const files = new Map(Array.from(staticFiles, ([route, [file, type]]) =>
    [route, [type, readFileSync(resolve(root, 'public', file))]]));
  const configuredOrigin = joinOrigin ? new URL(joinOrigin).origin : '';
  if (demo) files.set('/demo', files.get('/'));

  function joinLink(request, code) {
    const address = new URL(request.url, 'http://' + request.headers.host);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname);
    const origin = configuredOrigin || (loopback ? localOrigin(server.address().port) : address.origin);
    return new URL('/play?room=' + code, origin).href;
  }

  const server = createServer(async (request, response) => {
    const { method } = request;
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      const credential = request.headers.authorization?.match(/^Bearer ([a-f0-9]{48})$/)?.[1];
      const match = path.match(/^\/api\/rooms\/([A-Z2-9]{6})(?:\/(qr|players|start|answers))?$/);

      if (demo && path === '/api/demo' && (method === 'GET' || method === 'POST')) {
        if (method === 'POST') {
          await jsonBody(request);
          demo.start();
        }
        const { status, code, hostToken, error } = demo.state();
        const state = code && status !== 'failed'
          ? game.state(game.room(code), hostToken, { showCorrectness: true })
          : { phase: 'demo', serverNow: now() };
        return json(response, 200, { ...state, demo: { status, target: demo.playerCount, error } });
      }

      if (method === 'POST' && path === '/api/rooms') {
        await jsonBody(request);
        const room = game.create();
        return json(response, 201, { ...room, joinUrl: joinLink(request, room.code) });
      }

      if (match) {
        const [, code, action] = match;
        if (method === 'POST' && ['players', 'start', 'answers'].includes(action)) {
          const body = await jsonBody(request);
          const receivedAt = now();
          const room = game.room(code);
          if (action === 'players') return json(response, 201, game.register(room, body));
          if (action === 'start') return json(response, 200, game.start(room, credential));
          return json(response, 200, game.answer(room, credential, body, receivedAt));
        }
        if (method === 'GET') {
          const room = game.room(code);
          if (action === 'qr') {
            const png = await QRCode.toBuffer(joinLink(request, code), { errorCorrectionLevel: 'M', margin: 4, width: 384 });
            return reply(response, 200, 'image/png', png);
          }
          if (!action) {
            return json(response, 200, { ...game.state(room, credential), joinUrl: joinLink(request, code) });
          }
        }
      }

      if ((method === 'GET' || method === 'HEAD') && files.has(path)) {
        const [type, body] = files.get(path);
        if (type.startsWith('text/html')) {
          response.setHeader('Content-Security-Policy',
            "default-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'self'; form-action 'self'");
        }
        return reply(response, 200, type, method === 'HEAD' ? undefined : body);
      }
      if ((method === 'GET' || method === 'HEAD') && path.startsWith(imagePrefix)) {
        return await serveImage(path, method, response);
      }

      return json(response, 404, { error: '找不到這個頁面。' });
    } catch (error) {
      if (error instanceof GameError) return json(response, error.status, { error: error.message });
      console.error(error);
      return json(response, 500, { error: '伺服器暫時無法回應，請再試一次。' });
    }
  });
  server.on('close', game.close);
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
