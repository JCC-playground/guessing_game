import { createNarrator } from './narration.js';

const shapes = {
  bolt: '<path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z"/>',
  screen: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>',
  full: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',
  shrink: '<path d="M3 8h5V3m8 0v5h5M8 21v-5H3m18 0h-5v5"/>',
  qr: '<path d="M3 9V4a1 1 0 0 1 1-1h5m6 0h5a1 1 0 0 1 1 1v5m0 6v5a1 1 0 0 1-1 1h-5m-6 0H4a1 1 0 0 1-1-1v-5"/><path d="M8 8h2v2H8zm6 0h2v2h-2zm-6 6h2v2H8zm6 0h2v2h-2z"/>',
  link: '<path d="m10 13 4-4m-5 6-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m0 12a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1" transform="rotate(-7 12 12)"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/><circle cx="9" cy="7" r="4"/>',
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2m-4-13h4m4 4 2-2"/>',
  layers: '<rect x="4" y="3" width="15" height="18" rx="2"/><path d="M8 8h7m-7 4h7m-7 4h4"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="8" cy="7" r="2.5" fill="#181521"/><circle cx="15" cy="17" r="2.5" fill="#181521"/>',
  play: '<path d="m8 4 12 8-12 8V4Z" fill="currentColor" stroke-width="0"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  cross: '<path d="m6 6 12 12M18 6 6 18"/>',
  trophy: '<path d="M8 21h8m-4-4v4M7 4h10v6a5 5 0 0 1-10 0V4Zm0 2H3v2a3 3 0 0 0 4 3m10-5h4v2a3 3 0 0 1-4 3"/>',
  send: '<path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13"/>',
  speak: '<path d="M3 9v6h4l5 4V5L7 9H3Zm13 0a4.2 4.2 0 0 1 0 6m2.5-8a7 7 0 0 1 0 10"/>',
};
const icon = (name) => '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + shapes[name] + '</svg>';
const el = (id) => document.getElementById(id);
const safe = (value = '') => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const choices = ['A', 'B', 'C', 'D'];
const roomPattern = /^[A-Z2-9]{6}$/;
const playerMode = location.pathname === '/play';
const demoMode = location.pathname === '/demo' || document.body.dataset.demo === 'browser';
const browserDemo = demoMode && document.body.dataset.demo === 'browser'
  ? (await import('./demo.js')).createBrowserDemo({ run: new URLSearchParams(location.search).get('run') })
  : null;
const main = el('main');
document.body.classList.toggle('player', playerMode);
document.body.classList.toggle('demo', demoMode);
if (demoMode) document.querySelector('.brand').href = '/demo';

function saved(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* The current page can still play. */ }
}
function storedHost() {
  try { return JSON.parse(saved('quiz-host')) ?? {}; } catch { return {}; }
}
function newCredential() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
}

const requestedRoom = (new URLSearchParams(location.search).get('room') ?? '').toUpperCase();
const host = playerMode || demoMode ? {} : storedHost();
let code = playerMode ? requestedRoom : host.code;
let credential = playerMode ? saved('quiz-player-' + code) : host.hostToken;
let game;
let currentView = '';
let syncedAt = 0;
let serverNow = 0;
let poll;
let pending = false;
let generation = 0;
let picked = null;
let receipt = null;
let roster = '';
let connectionState = '';
let clockText = '';
const preloadedImages = new Set();
let narrationRound = null;
let narrationEnabled = saved('quiz-narration') !== 'off';
const narrator = playerMode ? null : createNarrator({
  onStatus(status) {
    const message = el('narration-state');
    if (message) message.textContent = ({ recording: '正在播放題目錄音', speech: '正在朗讀題目' })[status] ?? '';
  },
});

function narrationControl() {
  return narrator?.supported
    ? `<button class="secondary narration-control" type="button" id="narration-toggle" aria-label="題目朗讀">${icon('speak')}<span></span></button>` : '';
}

function updateNarrationControl() {
  const control = el('narration-toggle');
  if (!control) return;
  const needsGesture = game?.phase === 'question' && !narrator.unlocked;
  control.setAttribute('aria-pressed', String(narrationEnabled && !needsGesture));
  control.querySelector('span').textContent = narrationEnabled && !needsGesture ? '朗讀開啟' : '開啟朗讀';
}

function stopNarration() {
  narrator?.stop();
  narrationRound = null;
}

function narrateQuestion() {
  if (!narrator?.unlocked || !narrationEnabled || game?.phase !== 'question' || remaining() <= 0) return;
  const key = game.code + ':' + game.question.index;
  if (key === narrationRound) return;
  narrationRound = key;
  void narrator.play(game.question, () => narrationRound === key && remaining() > 0);
}

main.addEventListener('click', event => {
  if (!event.target.closest('#narration-toggle')) return;
  if (!(narrationEnabled && !narrator.unlocked && game?.phase === 'question')) narrationEnabled = !narrationEnabled;
  remember('quiz-narration', narrationEnabled ? 'on' : 'off');
  if (narrationEnabled) {
    narrator.unlock();
    narrator.preload(game?.narrationAssets);
    narrateQuestion();
  } else {
    stopNarration();
  }
  updateNarrationControl();
});
window.addEventListener('pagehide', stopNarration);

function preloadQuestionImages(images = []) {
  for (const url of images) {
    if (preloadedImages.has(url)) continue;
    preloadedImages.add(url);
    const image = new Image();
    image.src = url;
  }
}

function setConnection(status) {
  if (status === connectionState) return;
  connectionState = status;
  const node = el('connection');
  node.dataset.state = status;
  const onlineLabel = browserDemo ? '瀏覽器模擬展示' : '已連線';
  node.innerHTML = '<i></i>' + (status === 'online' ? onlineLabel : '連線中斷，重新連線中');
}
function announce(text) {
  el('announcement').textContent = text;
}
function pageHeading(label, title, description, glyph = 'screen') {
  return `<div class="page-heading"><p class="eyebrow">${icon(glyph)}${label}</p><h1 id="view-title" tabindex="-1">${title}</h1>${description ? `<p>${description}</p>` : ''}</div>`;
}
function panelIcon(glyph) {
  return `<span class="panel-icon">${icon(glyph)}</span>`;
}
function roomPath(action = '') {
  if (demoMode) return '/api/demo';
  return '/api/rooms/' + code + action;
}
function playerUrl(room = code) {
  return '/play' + (roomPattern.test(room ?? '') ? '?room=' + room : '');
}

async function request(path, body) {
  const sentAt = performance.now();
  if (browserDemo && path === '/api/demo') {
    if (body) {
      const url = new URL(location.href);
      url.searchParams.set('run', browserDemo.start());
      history.replaceState(null, '', url);
    }
    return { data: browserDemo.state(), sentAt };
  }
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(credential ? { Authorization: 'Bearer ' + credential } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(5000),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return { data, sentAt };
}

function displayError(error, id = 'form-error') {
  const field = el(id);
  if (field) field.textContent = error.status ? error.message : '連線失敗，請確認網路後再試一次。';
}

function header() {
  if (playerMode) return;
  const otherAction = demoMode ? `<span class="demo-badge">${browserDemo ? '虛擬玩家示範' : '模擬測試'}</span>`
    : `<a class="nav-action admin-entry" href="/demo" aria-label="模擬展示" title="模擬展示">${icon('users')}<span>模擬展示</span></a>
      <a class="nav-action admin-entry" href="/admin" aria-label="遊戲後台" title="遊戲後台">${icon('settings')}<span>遊戲後台</span></a>
      <a class="nav-action admin-entry" href="${playerUrl()}" target="_blank" rel="noopener" aria-label="玩家入口" title="玩家入口">${icon('phone')}<span>玩家入口</span></a>`;
  el('top-actions').innerHTML = `${otherAction}
    ${document.fullscreenEnabled ? `<button type="button" id="fullscreen" class="nav-action icon-only" aria-label="全螢幕" title="全螢幕">${icon('full')}</button>` : ''}`;
  el('fullscreen')?.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      announce('目前無法開啟全螢幕。');
    }
  });
  updateFullScreen();
}
function updateFullScreen() {
  const button = el('fullscreen');
  if (!button) return;
  const expanded = Boolean(document.fullscreenElement);
  const label = expanded ? '離開全螢幕' : '全螢幕';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = icon(expanded ? 'shrink' : 'full');
}
document.addEventListener('fullscreenchange', updateFullScreen);

function renderDemoLobby() {
  const description = browserDemo ? '200 位虛擬玩家會隨機加入並作答，展示倒數、答對答錯和排名。' : '觀看模擬玩家加入、同步作答與公布排名。';
  const qrUrl = browserDemo ? game.demo.qrUrl : '/api/rooms/' + game.code + '/qr';
  main.innerHTML = `${pageHeading('多人連線示範', browserDemo ? '200 人互動示範' : '模擬測試大廳', description, 'users')}
    <div class="lobby-grid">
      <section class="panel hero demo-hero" aria-label="啟動多人模擬">
        <img class="hero-art" src="/images/lightning.jpg" alt="" width="1152" height="768">
        <div class="hero-content"><h2>${game.demo.target} 人<br><span>同步作答。</span></h2>
          <div class="hero-meta"><span class="meta-chip">${icon('layers')}10 道題目</span><span class="meta-chip">${icon('timer')}每題 10 秒</span></div>
          <div class="hero-buttons"><button class="primary" type="button" id="run-demo"></button>${narrationControl()}</div>
          <p class="error" id="form-error" role="alert"></p>
        </div>
      </section>
      <section class="panel demo-lobby-stats" aria-labelledby="demo-joining-title">
        <div class="panel-heading">${panelIcon('qr')}<div><h2 id="demo-joining-title">${browserDemo ? '手機觀看示範' : '掃碼加入'}</h2><p id="demo-join-hint"></p></div></div>
        <div class="demo-join-layout">
          ${game.code ? `<div class="demo-scan"><figure class="qr-display demo-qr"><img src="${safe(qrUrl)}" width="110" height="110" alt="${browserDemo ? '同步觀看這場示範的 QR Code' : '房間 ' + safe(game.code) + ' 的加入 QR Code'}"></figure>${browserDemo ? `<a class="copy-button" href="${safe(game.demo.shareUrl)}" target="_blank" rel="noopener">開啟同步示範</a>` : `<p class="room-code">${safe(game.code)}</p>`}</div>` : ''}
          <div class="demo-join-status">
            <div class="demo-join-count" id="demo-join-count"><strong id="demo-joined">0</strong><span> / ${game.demo.target} 位玩家</span></div>
            <progress id="demo-join-progress" max="${game.demo.target}" value="0" aria-label="模擬玩家加入進度"></progress>
          </div>
        </div>
        <ul class="player-list demo-names" id="demo-names" aria-label="最近加入的模擬玩家"></ul>
      </section>
    </div>`;
  el('run-demo').addEventListener('click', startDemo);
  roster = '';
}

function updateDemoLobby() {
  const { target, status, error } = game.demo;
  const count = game.playerCount ?? 0;
  const running = status === 'running';
  const button = el('run-demo');
  button.disabled = running;
  const label = running ? '模擬進行中…' : '開始 ' + target + ' 人模擬';
  if (button.textContent !== label) button.innerHTML = icon('play') + label;
  el('form-error').textContent = error ?? '';
  let hint = browserDemo ? '開始後可掃碼同步觀看這場示範' : '等待開始模擬';
  if (running) hint = browserDemo ? '虛擬玩家陸續加入，掃碼可同步觀看' : '模擬玩家正在掃碼加入';
  if (running && count >= target) hint = '即將開始第一題';
  el('demo-join-hint').textContent = hint;
  el('demo-joined').textContent = count;
  el('demo-join-progress').value = count;
  const players = game.players ?? [];
  const key = players.length;
  if (key === roster) return;
  roster = key;
  el('demo-names').innerHTML = players.slice(-4).reverse().map(player =>
    `<li class="player-pill" title="${safe(player.department)}">${safe(player.name)}</li>`).join('');
}

async function startDemo(event) {
  const button = event.currentTarget;
  if (narrationEnabled) narrator?.unlock();
  button.disabled = true;
  generation++;
  clearTimeout(poll);
  try {
    applyState(await request(roomPath(), {}));
    schedule(0);
  } catch (error) {
    displayError(error);
    button.disabled = false;
  }
}

function renderHostLobby() {
  main.innerHTML = `${pageHeading('主持人控制台', '遊戲大廳', '邀請大家加入，準備迎接限時挑戰。')}
  <div class="lobby-grid">
    <section class="panel hero" aria-label="開始遊戲">
      <img class="hero-art" src="/images/lightning.jpg" alt="" width="1152" height="768">
      <div class="hero-content">
        <h2>比速度，<br><span>也比準度。</span></h2>
        <div class="hero-meta">
          <span class="meta-chip">${icon('layers')}<span id="lobby-total"></span></span>
          <span class="meta-chip">${icon('timer')}<span id="lobby-seconds"></span></span>
        </div>
        <div class="hero-buttons"><button class="primary" id="start" type="button">${icon('play')}開始遊戲</button>${narrationControl()}</div>
        <p class="error" role="alert" id="form-error"></p>
      </div>
    </section>
    <section class="panel join-panel" aria-labelledby="join-title">
      <div class="panel-heading">${panelIcon('qr')}<div><h2 id="join-title">掃碼加入</h2><p>用手機掃描 QR Code 進入遊戲</p></div></div>
      <figure class="qr-display"><img width="165" height="165" src="${roomPath('/qr')}" alt="房間 ${code} 的加入 QR Code"></figure>
      <p class="room-label">遊戲房號</p>
      <p class="room-code">${code}</p>
      <button class="copy-button" type="button" id="copy">${icon('link')}複製加入連結</button>
      <div class="manual-link" id="manual-link" hidden><label for="join-link" class="sr-only">加入連結</label><input id="join-link" readonly></div>
    </section>
  </div>
  <section class="panel players-panel" aria-labelledby="lobby-players">
    <div class="panel-heading">${panelIcon('users')}<div><h2 id="lobby-players">已加入玩家</h2><p id="player-hint" aria-live="polite">等待玩家加入…</p></div></div>
    <ul id="player-list" class="player-list"></ul>
    <span class="count" id="player-count">0 位玩家</span>
  </section>`;
  el('start').addEventListener('click', startGame);
  el('copy').addEventListener('click', copyJoin);
  roster = '';
  updateRoster();
}

function updateRoster() {
  const players = game.players ?? [];
  const key = players.map(player => player.id).join(',');
  el('lobby-total').textContent = game.total + ' 道題目';
  el('lobby-seconds').textContent = '每題 ' + game.seconds + ' 秒';
  el('player-count').textContent = game.playerCount + ' 位玩家';
  const hint = game.playerCount ? '確認玩家到齊後即可開始' : '等待玩家加入…';
  if (el('player-hint').textContent !== hint) el('player-hint').textContent = hint;
  if (key === roster) return;
  roster = key;
  el('player-list').innerHTML = players.slice(0, 5).map(player => `<li class="player-pill" title="${safe(player.department)}"><span class="player-dot" aria-hidden="true">${safe(Array.from(player.name)[0])}</span>${safe(player.name)}</li>`).join('')
    + (players.length > 5 ? `<li class="player-pill">另有 ${players.length - 5} 位</li>` : '');
}

async function copyJoin() {
  const button = el('copy');
  const text = game.joinUrl;
  const input = el('join-link');
  const manual = el('manual-link');
  if (!text || !input || !manual) return;
  input.value = text;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      manual.hidden = false;
      input.select();
      if (!document.execCommand('copy')) throw new Error();
      manual.hidden = true;
      button.focus();
    }
    if (!button.isConnected) return;
    button.innerHTML = icon('check') + '已複製連結';
    announce('已複製加入連結');
    setTimeout(() => { if (button.isConnected) button.innerHTML = icon('link') + '複製加入連結'; }, 2000);
  } catch {
    if (!manual.isConnected) return;
    manual.hidden = false;
    input.select();
    input.focus();
  }
}

async function startGame() {
  const button = el('start');
  if (narrationEnabled) narrator?.unlock();
  button.disabled = true;
  el('form-error').textContent = '';
  try {
    const result = await request(roomPath('/start'), {});
    applyState(result);
    schedule();
  } catch (error) {
    displayError(error);
    button.disabled = false;
  }
}

function renderJoinCode(error = '') {
  main.innerHTML = `<section class="panel simple-panel">
    ${panelIcon('qr')}<h1>加入遊戲</h1><p class="muted">輸入主持人畫面上的六碼房號。</p>
    <form class="form" id="code-form">
      <div class="field"><label for="code">遊戲房號</label><input id="code" class="input-code" name="code" pattern="[A-Za-z2-9]{6}" title="請輸入六碼房號" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="例如 X7D4KM" required></div>
      <p class="error" role="alert">${safe(error)}</p>
      <button class="primary" type="submit">進入房間</button>
    </form></section>`;
  el('code').value = roomPattern.test(requestedRoom) ? requestedRoom : '';
  el('code-form').addEventListener('submit', event => {
    event.preventDefault();
    location.href = playerUrl(el('code').value.trim().toUpperCase());
  });
}

function renderRegistration() {
  main.innerHTML = `<section class="panel simple-panel">
    ${panelIcon('phone')}<h1 id="view-title" tabindex="-1">加入秒答擂台</h1><p class="muted">填寫部門和姓名，等待主持人開始。</p>
    <span class="count">房號 ${code}</span>
    <form class="form" id="registration">
      <div class="field"><label for="department">部門</label><input id="department" name="department" maxlength="32" autocomplete="organization" placeholder="例如 行銷部" required></div>
      <div class="field"><label for="name">姓名</label><input id="name" name="name" maxlength="32" autocomplete="name" placeholder="輸入你的姓名" required></div>
      <p class="error" role="alert" id="form-error"></p>
      <button class="primary" type="submit">${icon('bolt')}加入遊戲</button>
    </form></section>`;
  el('registration').addEventListener('submit', register);
}

async function register(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  if (button.disabled) return;
  const body = Object.fromEntries(new FormData(event.currentTarget));
  body.name = body.name.trim();
  body.department = body.department.trim();
  if (!body.name || !body.department) {
    el('form-error').textContent = '請填寫部門和姓名。';
    return;
  }
  button.disabled = true;
  button.textContent = '正在加入…';
  el('form-error').textContent = '';
  credential = credential || newCredential();
  remember('quiz-player-' + code, credential);
  try {
    const { data } = await request(roomPath('/players'), { ...body, registrationKey: credential });
    credential = data.token;
    remember('quiz-player-' + code, credential);
    await loadRoom();
  } catch (error) {
    displayError(error);
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.innerHTML = icon('bolt') + '加入遊戲';
    }
  }
}

function renderWaiting() {
  main.innerHTML = `<section class="panel simple-panel center">
    ${panelIcon('check')}<h1 id="view-title" tabindex="-1">${safe(game.me.name)}，已加入！</h1>
    <p class="muted">${safe(game.me.department)} · 房號 ${code}</p>
    <p class="wait-indicator">等待主持人開始遊戲</p>
    </section>`;
}
function renderStarting() {
  main.innerHTML = `<section class="panel simple-panel center">
    ${panelIcon('bolt')}<h1 id="view-title" tabindex="-1">遊戲即將開始</h1>
    <p class="muted">${demoMode ? game.playerCount + ' 位模擬玩家已就緒 · ' : ''}共 ${game.total} 題，每題 ${game.seconds} 秒</p>
    <p class="pre-count" role="timer" aria-label="開賽倒數" id="clock">3</p>
  </section>`;
}
function renderClosed() {
  main.innerHTML = `<section class="panel simple-panel center">${panelIcon('timer')}
    <h1 id="view-title" tabindex="-1">報名已截止</h1><p class="muted">請向主持人索取新場次的 QR Code。</p>
    <a href="/play" class="secondary">輸入其他房號</a></section>`;
}

function renderQuestion() {
  const { index, text, options } = game.question;
  const progress = '第 ' + (index + 1) + ' / ' + game.total + ' 題';
  const heading = `<h1 id="view-title" tabindex="-1">${safe(text)}</h1>`;
  const answerLayout = options.some(option => option.image) ? 'answers has-images' : 'answers';
  const answers = options.map(renderAnswerOption).join('');

  if (playerMode) {
    main.innerHTML = `<section class="panel player-question">
      <div class="mobile-clock" id="meter"><p class="clock-caption"><span>${progress}</span><span class="clock-value" role="timer">${icon('timer')}<strong id="clock">${game.seconds}</strong> 秒</span></p>
      <div class="clock-track" aria-hidden="true"><i></i></div></div>
      <div class="question-panel">${heading}
        <form id="answer-form">
          <fieldset class="${answerLayout}" id="answer-options"><legend class="sr-only">選擇答案</legend>${answers}</fieldset>
          <button type="submit" id="submit-answer" class="primary" disabled>${icon('send')}送出答案</button>
          <p id="answer-message" class="answer-confirmation" role="status" hidden></p>
          <p id="form-error" class="error" role="alert"></p>
        </form>
      </div></section>`;
    el('answer-form').addEventListener('submit', submitAnswer);
    el('answer-options').addEventListener('change', event => {
      picked = Number(event.target.value);
      updateAnswerControls();
    });
  } else {
    main.innerHTML = `<div class="stage-grid">
      <section class="panel question-panel"><p class="eyebrow">${icon('layers')}${progress}</p>
      <div class="step-strip" aria-hidden="true">${Array.from({ length: game.total }, (_, step) =>
        `<i class="${step < index ? 'past' : step === index ? 'current' : ''}"></i>`).join('')}</div>
      ${heading}<div class="${answerLayout}">${answers}</div></section>
      <aside class="panel timer-panel"><h2>作答倒數</h2>
        <div class="timer-dial" id="meter"><div class="timer-core" role="timer"><strong id="clock">${game.seconds}</strong><span>秒</span></div></div>
        <p class="answer-count" id="answer-count"></p>
        <div class="timer-narration">${narrationControl()}<p class="muted" id="narration-state"></p></div>
      </aside></div>
      <section class="panel participation" aria-labelledby="participation-title">
        <div class="participation-heading">
          <div class="panel-heading">${panelIcon('users')}<div><h2 id="participation-title">多人作答進度</h2><p id="participation-total"></p></div></div>
          <div class="participation-legend"><span class="legend-done">${icon('check')}<span id="submitted-total"></span></span>
            ${demoMode ? `<span class="legend-wrong">${icon('cross')}<span id="incorrect-total"></span></span>` : ''}
            <span class="legend-wait"><i></i><span id="pending-total"></span></span></div>
        </div>
        <progress class="participation-progress" id="response-progress" value="0" max="1" aria-label="目前題目的作答進度"></progress>
        <ul class="participation-grid" id="participation-grid" aria-label="個別玩家作答狀態"></ul>
        <p class="muted" id="participation-empty" hidden>本場尚無玩家加入。</p>
      </section>`;
  }
  for (const image of main.querySelectorAll('.answer-media img')) {
    const showFallback = () => {
      image.hidden = true;
      image.nextElementSibling.hidden = false;
    };
    image.addEventListener('error', showFallback, { once: true });
    if (image.complete && !image.naturalWidth) showFallback();
  }
}

function renderAnswerOption(option, choice) {
  const { text, image, alt = text } = typeof option === 'string' ? { text: option } : option;
  const letter = choices[choice];
  const description = [text, alt !== text ? alt : null].filter(Boolean).join(' ');
  const media = image ? `<span class="answer-media">
    <img src="${safe(image)}" alt="${safe(alt === text ? '' : alt)}" decoding="async">
    <span class="answer-image-fallback" hidden>圖片無法載入 · ${safe(alt)}</span></span>` : '';
  const content = `<span class="answer-key" aria-hidden="true">${letter}</span>
    <span class="answer-copy">${media}${text ? `<span>${safe(text)}</span>` : ''}</span>`;
  const attributes = `class="answer${image ? ' answer--image' : ''}" data-choice="${choice}"`;
  return playerMode
    ? `<label ${attributes}><input type="radio" name="choice" value="${choice}" aria-label="${letter} ${safe(description)}">${content}</label>`
    : `<div ${attributes}>${content}</div>`;
}

function updateParticipation() {
  const players = game.players ?? [];
  const grid = el('participation-grid');
  const done = game.answerCount ?? 0;
  const total = game.playerCount;
  el('answer-count').textContent = done + ' / ' + total + ' 人已送出';
  el('participation-total').textContent = total + ' 位' + (demoMode ? '模擬' : '') + '玩家 · 每格代表一人';
  if (demoMode) {
    const correct = players.filter(player => player.correct === true).length;
    el('submitted-total').textContent = '答對 ' + correct;
    el('incorrect-total').textContent = '答錯 ' + (done - correct);
  } else {
    el('submitted-total').textContent = '已送出 ' + done;
  }
  el('pending-total').textContent = '待送出 ' + (total - done);
  el('response-progress').max = Math.max(1, total);
  el('response-progress').value = done;
  el('participation-empty').hidden = players.length > 0;
  if (players.length !== grid.children.length) {
    grid.innerHTML = players.map(player => `<li class="participation-tile"><span class="sr-only"></span></li>`).join('');
  }
  for (const [index, player] of players.entries()) {
    const tile = grid.children[index];
    let status = '待送出';
    if (player.answered) status = demoMode ? player.correct ? '答對' : '答錯' : '已送出';
    if (tile.dataset.state === status) continue;
    tile.dataset.state = status;
    tile.classList.toggle('submitted', player.answered);
    tile.classList.toggle('incorrect', demoMode && player.correct === false);
    tile.title = player.name + ' · ' + status;
    tile.firstElementChild.textContent = tile.title;
  }
}

function secondsText(ms) {
  return ms === null ? '—' : (ms / 1000).toFixed(3) + ' 秒';
}
function renderResults() {
  const leaderboard = game.leaderboard ?? [];
  const winners = leaderboard.filter(entry => entry.rank === 1 && entry.score > 0);
  const winner = winners.length === 1 ? safe(winners[0].name) : winners.map(entry => safe(entry.name)).join('、');
  main.innerHTML = `${pageHeading('遊戲結束', '最終排行榜', '', 'trophy')}
  ${demoMode ? `<section class="panel demo-result" aria-label="模擬測試結果">
    <div class="panel-heading">${panelIcon('check')}<div><h2 id="demo-verdict"></h2><p>${game.playerCount} 位模擬玩家 · ${leaderboard.reduce((total, row) => total + row.answered, 0).toLocaleString('zh-TW')} 份答案</p></div></div>
    <button id="run-demo" class="primary" type="button">${icon('play')}重新模擬</button><p class="error" role="alert" id="form-error"></p>
  </section>` : ''}
  ${game.myResult ? `<p class="my-result">你的成績 · 第 ${game.myResult.rank} 名 · 答對 ${game.myResult.score} / ${game.total} 題</p>` : ''}
  <section class="panel ranking-panel" aria-label="最終排名">
    ${winners.length ? `<div class="winner">${panelIcon('trophy')}<div>
      <p>${winners.length > 1 ? '並列第一名' : '第一名'}</p><strong>${winner}</strong>
      </div></div>` : ''}
    ${leaderboard.length ? `<table class="standings"><thead><tr><th scope="col">名次</th><th scope="col">玩家</th><th scope="col">答對</th><th scope="col">答對用時</th></tr></thead>
    <tbody>${leaderboard.map(entry => `<tr><td>${entry.rank}</td><td>${safe(entry.name)}<span>${safe(entry.department)}</span></td>
    <td>${entry.score} / ${game.total}</td><td>${secondsText(entry.correctTime)}</td></tr>`).join('')}</tbody></table>
    <p class="ranking-note">依答對題數排名，同分時比較答對題目的累計作答時間。</p>` : '<p class="muted">本場尚無玩家成績。</p>'}
  </section>
  ${playerMode || demoMode ? '' : `<div class="results-actions"><button id="new-game" class="primary" type="button">${icon('bolt')}開新一場</button><p class="error" role="alert" id="form-error"></p></div>`}`;
  el('run-demo')?.addEventListener('click', startDemo);
  el('new-game')?.addEventListener('click', async () => {
    const button = el('new-game');
    button.disabled = true;
    try { await createRoom(code); } catch (error) {
      displayError(error);
      button.disabled = false;
    }
  });
}

function remaining() {
  return Math.max(0, (game?.deadline ?? 0) - serverNow - (performance.now() - syncedAt));
}

function updateAnswerControls() {
  const options = el('answer-options');
  if (!options) return;
  const timeUp = remaining() <= 0;
  const button = el('submit-answer');
  const message = el('answer-message');
  options.disabled = pending || timeUp || Boolean(receipt);
  button.disabled = options.disabled || picked === null;
  button.hidden = Boolean(receipt);
  if (receipt) {
    options.querySelector('input[value="' + receipt.choice + '"]').checked = true;
    if (message.hidden) {
      message.innerHTML = icon('check') + '答案已送出';
      message.hidden = false;
      el('form-error').textContent = '';
    }
  } else {
    const label = pending ? '送出中…' : timeUp ? '作答時間到' : '送出答案';
    if (!button.textContent.includes(label)) button.innerHTML = icon('send') + label;
  }
}

async function submitAnswer(event) {
  event.preventDefault();
  const questionIndex = game.question?.index;
  if (picked === null || receipt || pending || remaining() <= 0) return;
  pending = true;
  updateAnswerControls();
  el('form-error').textContent = '';
  try {
    const { data } = await request(roomPath('/answers'), { questionIndex, choice: picked });
    if (game.question?.index === questionIndex) receipt = data;
  } catch (error) {
    if (game.question?.index === questionIndex) displayError(error);
  } finally {
    if (game.question?.index === questionIndex) {
      pending = false;
      updateAnswerControls();
    }
  }
}

function tick() {
  const clock = el('clock');
  if (!clock || !game?.deadline) return;
  const left = remaining();
  const value = String(Math.ceil(left / 1000));
  if (clockText !== value) {
    clock.textContent = value;
    clockText = value;
  }
  const meter = el('meter');
  if (meter) {
    meter.style.setProperty('--progress', Math.min(1, left / (game.seconds * 1000)));
    meter.dataset.low = left <= 3000;
  }
  if (playerMode && game.phase === 'question' && left <= 0) updateAnswerControls();
  if (left <= 0 && narrationRound) stopNarration();
}

function viewFor(state) {
  if (demoMode && ['demo', 'lobby'].includes(state.phase)) return 'demo';
  if (!playerMode) return state.phase === 'question' ? 'question-' + state.question.index : state.phase;
  if (!state.me) return state.phase === 'lobby' ? 'register' : 'closed';
  if (state.phase === 'lobby') return 'waiting';
  return state.phase === 'question' ? 'question-' + state.question.index : state.phase;
}

function applyState({ data, sentAt }) {
  if (game && data.code === game.code && data.serverNow < game.serverNow) return;
  if (demoMode && game && data.code !== game.code) {
    game = null;
    currentView = '';
  }
  preloadQuestionImages(data.imageAssets);
  const received = performance.now();
  serverNow = data.serverNow + Math.min(120, (received - sentAt) / 2);
  syncedAt = received;
  game = { ...game, ...data, question: data.question, deadline: data.deadline, narrationAssets: data.narrationAssets };
  if (narrationEnabled) narrator?.preload(data.narrationAssets);
  setConnection('online');
  const view = viewFor(data);
  if (view !== currentView) {
    const focus = main.contains(document.activeElement);
    stopNarration();
    currentView = view;
    clockText = '';
    pending = false;
    picked = null;
    receipt = null;
    if (view.startsWith('question-')) renderQuestion();
    else ({
      lobby: renderHostLobby, register: renderRegistration, waiting: renderWaiting,
      starting: renderStarting, finished: renderResults, closed: renderClosed, demo: renderDemoLobby,
    })[view]();
    if (focus) el('view-title')?.focus({ preventScroll: true });
    updateNarrationControl();
    if (data.question && view.startsWith('question-')) {
      announce('第 ' + (data.question.index + 1) + ' 題。' + data.question.text);
      narrateQuestion();
    }
  }
  if (view === 'lobby') updateRoster();
  if (view === 'demo') updateDemoLobby();
  if (demoMode && view === 'finished') {
    const passed = game.demo.status === 'passed';
    const completeLabel = browserDemo ? '示範完成 · 已產生 2,000 份模擬答案' : '模擬通過 · 答案與排名已核對';
    el('demo-verdict').textContent = passed ? completeLabel : '正在核對答案與排名…';
    el('run-demo').disabled = !passed;
  }
  if (view.startsWith('question-')) {
    if (playerMode) {
      if (data.myAnswer) receipt = data.myAnswer;
      updateAnswerControls();
    } else {
      updateParticipation();
    }
  }
  tick();
}

function schedule(delay) {
  clearTimeout(poll);
  if (!code && !demoMode) return;
  let interval = 1000;
  if (game?.deadline) interval = Math.min(425, Math.max(40, remaining() + 20));
  else if (demoMode && game?.demo.status === 'running' && game.phase === 'lobby') interval = 425;
  poll = setTimeout(loadRoom, delay ?? interval);
}

async function loadRoom() {
  const active = generation;
  try {
    const result = await request(roomPath());
    if (active !== generation) return;
    applyState(result);
    if (demoMode ? game.demo.status !== 'passed' : game.phase !== 'finished' && currentView !== 'closed') schedule();
  } catch (error) {
    if (active !== generation) return;
    if (error.status === 404) {
      if (demoMode) {
        renderBootError(error);
      } else if (playerMode) {
        setConnection('online');
        renderJoinCode(error.message);
      } else {
        try { await createRoom(); } catch (createError) { renderBootError(createError); }
      }
      return;
    }
    setConnection('offline');
    if (!currentView) renderBootError(error);
    else schedule(1400);
  }
}

async function createRoom(copyFrom) {
  const { data } = await request('/api/rooms', copyFrom ? { copyFrom } : {});
  generation++;
  clearTimeout(poll);
  game = null;
  code = data.code;
  credential = data.hostToken;
  currentView = '';
  remember('quiz-host', JSON.stringify({ code, hostToken: credential }));
  header();
  await loadRoom();
}

function renderBootError(error) {
  setConnection('offline');
  main.innerHTML = `<section class="panel simple-panel">${panelIcon('screen')}
    <h1>目前無法連線</h1><p class="error" id="form-error"></p>
    <button type="button" class="secondary" id="retry">重新連線</button>
  </section>`;
  displayError(error);
  el('retry').addEventListener('click', begin);
}

async function begin() {
  header();
  if (demoMode) {
    await loadRoom();
  } else if (playerMode && !roomPattern.test(code)) {
    setConnection('online');
    renderJoinCode(code ? '請確認房號格式。' : '');
  } else if (roomPattern.test(code ?? '') && (playerMode || credential)) {
    await loadRoom();
  } else {
    try { await createRoom(); } catch (error) { renderBootError(error); }
  }
}

setInterval(tick, 60);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (code || demoMode) && currentView && currentView !== 'closed') schedule(0);
});
begin();
