import { createNarrator } from './narration.js';

const byId = id => document.getElementById(id);
const form = byId('settings-form');
const list = byId('question-list');
const editor = byId('question-editor');
const letters = 'ABCD';
const storageKey = 'quiz-host';
const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const blankOption = () => ({ kind: 'text', text: '', image: '', alt: '' });

let room;
let draft;
let selected = 0;
let appliesToNextGame;
let narrationPartBytes;
let revision = 0;
let savedRevision = 0;
let saving = false;
let uploads = 0;
let previewAttempt = 0;
const narrationPreview = createNarrator({
  onStatus(status) {
    const message = byId('recording-playback');
    if (message) message.textContent = status === 'recording' ? '正在試聽錄音' : '';
  },
});

function stopRecordingPreview() {
  previewAttempt++;
  narrationPreview.stop();
}

function storedHost() {
  try {
    const host = JSON.parse(localStorage.getItem(storageKey));
    if (/^[A-Z2-9]{6}$/.test(host?.code) && /^[a-f0-9]{48}$/.test(host?.hostToken)) return host;
  } catch {
    // A fresh browser can create its own room.
  }
}

async function request(path, { method = 'GET', body, file } = {}) {
  const response = await fetch(path, {
    method,
    headers: {
      ...(room?.hostToken && { Authorization: 'Bearer ' + room.hostToken }),
      ...(file && { 'Content-Type': file.type || 'application/octet-stream' }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: file ?? (body ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(file ? 20000 : 6000),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

function settingsPath(action = 'settings') {
  return '/api/rooms/' + room.code + '/' + action;
}

async function uploadRecording(file) {
  const path = settingsPath('narration');
  if (!narrationPartBytes || file.size <= narrationPartBytes) return request(path, { method: 'POST', file });
  const upload = crypto.randomUUID();
  let result;
  for (let offset = 0; offset < file.size; offset += narrationPartBytes) {
    const part = offset / narrationPartBytes;
    const params = new URLSearchParams({ upload, part, size: file.size });
    result = await request(path + '?' + params, { method: 'POST', file: file.slice(offset, offset + narrationPartBytes, file.type) });
  }
  return result;
}

async function newRoom() {
  const { code, hostToken } = await request('/api/rooms', { method: 'POST', body: {} });
  localStorage.setItem(storageKey, JSON.stringify({ code, hostToken }));
  return { code, hostToken };
}

function fromSettings(settings) {
  return {
    ...settings,
    questions: settings.questions.map(question => ({
      ...question,
      options: question.options.map(option => typeof option === 'string'
        ? { ...blankOption(), text: option }
        : { ...blankOption(), ...option, kind: option.text ? 'mixed' : 'image' }),
    })),
  };
}

function toSettings() {
  return {
    ...draft,
    questions: draft.questions.map(({ text, answer, enabled, options, narration }) => ({
      text: text.trim(), answer, enabled, ...(narration && { narration }),
      options: options.map(option => {
        const text = option.text.trim();
        if (option.kind === 'text') return text;
        const alt = option.alt.trim();
        return {
          image: option.image.trim(),
          ...(option.kind === 'mixed' && { text }),
          ...(alt && { alt }),
        };
      }),
    })),
  };
}

function updateScope() {
  byId('applies-to').textContent = appliesToNextGame
    ? '儲存後會在下一場生效。'
    : '儲存後會套用到本場。';
}

function updateOverview() {
  const count = draft.questions.filter(question => question.enabled).length;
  byId('bank-count').textContent = '共 ' + draft.questions.length + ' 題，已勾選 ' + count + ' 題';
  byId('limit-hint').textContent = count ? '可留空，目前勾選 ' + count + ' 題。' : '請至少勾選一道題。';
  byId('question-limit').max = Math.max(1, count);
  byId('add-question').disabled = draft.questions.length >= 100;
}

function updateSaveState() {
  byId('save-settings').disabled = saving || uploads > 0;
  byId('admin-status').textContent = uploads ? '正在上傳檔案…'
    : saving ? '正在儲存設定…'
    : revision !== savedRevision ? '有尚未儲存的變更'
    : savedRevision > 0 ? '設定已儲存' : '設定已載入';
}

function markChanged() {
  revision++;
  byId('admin-error').textContent = '';
  updateSaveState();
}

function renderList() {
  list.innerHTML = draft.questions.map((question, index) => {
    const current = index === selected ? ' aria-current="true"' : '';
    const text = escapeHtml(question.text.trim() || '未命名題目');
    return `<li class="admin-question-row">
      <button type="button" class="admin-question-name" data-select="${index}"${current}><span>${String(index + 1).padStart(2, '0')}</span><span>${text}</span></button>
      <label class="admin-include"><input type="checkbox" data-include="${index}" aria-label="顯示第 ${index + 1} 題" ${question.enabled ? 'checked' : ''}></label>
    </li>`;
  }).join('');
  updateOverview();
}

function optionMarkup(option, letter, index, answer) {
  return `<div class="admin-option" data-option="${index}">
    <div class="admin-option-heading"><h3>${letter} 選項</h3>
      <label class="admin-correct"><input type="radio" name="correct" value="${index}" ${answer === index ? 'checked' : ''} aria-label="${letter} 為正解">正解</label></div>
    <label class="field"><span>選項類型</span>
      <select data-field="kind" aria-label="${letter} 選項類型">
        <option value="text" ${option.kind === 'text' ? 'selected' : ''}>純文字</option>
        <option value="image" ${option.kind === 'image' ? 'selected' : ''}>純圖片</option>
        <option value="mixed" ${option.kind === 'mixed' ? 'selected' : ''}>圖文並列</option>
      </select>
    </label>
    <label class="field" data-text><span>選項文字</span><input data-field="text" aria-label="${letter} 選項文字" value="${escapeHtml(option.text)}"></label>
    <div class="admin-media" data-media>
      <label class="field"><span>圖片路徑</span><input data-field="image" aria-label="${letter} 圖片路徑" value="${escapeHtml(option.image)}" placeholder="/images/questions/圖片.jpg"></label>
      <label class="field"><span>上傳圖片（最多 2 MB）</span>
        <input type="file" data-upload accept="image/jpeg,image/png,image/webp,image/gif,image/avif" aria-label="上傳 ${letter} 選項圖片"></label>
      <label class="field"><span>圖片說明</span><input data-field="alt" aria-label="${letter} 圖片說明" value="${escapeHtml(option.alt)}" placeholder="簡短描述圖片內容"></label>
      <img class="admin-image-preview" alt="${letter} 選項圖片預覽" hidden>
      <small class="admin-preview-note" hidden>圖片預覽無法載入。</small>
    </div>
    <p class="error" data-upload-error role="alert"></p>
  </div>`;
}

function setOptionVisibility(card, option) {
  const showText = option.kind !== 'image';
  const showImage = option.kind !== 'text';
  card.querySelector('[data-text]').hidden = !showText;
  card.querySelector('[data-media]').hidden = !showImage;
  card.querySelector('[data-field="text"]').required = showText;
  card.querySelector('[data-field="image"]').required = showImage;
  card.querySelector('[data-field="alt"]').required = option.kind === 'image';
  if (showImage) updatePreview(card, option.image);
}

function updatePreview(card, image) {
  const preview = card.querySelector('img');
  const note = card.querySelector('.admin-preview-note');
  const path = image.trim();
  if (!path.startsWith('/images/')) {
    preview.removeAttribute('src');
    preview.hidden = true;
    note.hidden = true;
    return;
  }
  if (preview.getAttribute('src') === path) return;
  preview.hidden = true;
  note.hidden = true;
  preview.onload = () => { preview.hidden = false; note.hidden = true; };
  preview.onerror = () => { preview.hidden = true; note.hidden = false; };
  preview.src = path;
}

function renderEditor() {
  const question = draft.questions[selected];
  stopRecordingPreview();
  editor.innerHTML = `<div class="admin-section-title">
    <div><h2 id="editor-title">編輯第 ${selected + 1} 題</h2><p class="muted">設定四個選項並選出正解。</p></div>
    <div class="admin-moves">
      <button type="button" class="secondary admin-small" data-move="-1" ${selected === 0 ? 'disabled' : ''}>上移</button>
      <button type="button" class="secondary admin-small" data-move="1" ${selected === draft.questions.length - 1 ? 'disabled' : ''}>下移</button>
      <button type="button" class="secondary admin-small admin-danger" data-delete ${draft.questions.length <= 1 ? 'disabled' : ''}>刪除題目</button>
    </div>
  </div>
  <label class="field"><span>題目內容</span><textarea id="question-text" rows="2" required>${escapeHtml(question.text)}</textarea></label>
  <section class="admin-recording" aria-labelledby="recording-title">
    <div><h3 id="recording-title">真人錄音</h3><p id="recording-state" class="muted"></p></div>
    <label class="field"><span>上傳題目錄音</span><input type="file" data-recording-upload accept=".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/mp4"><small>MP3、WAV 或 M4A，最多 8 MB。</small></label>
    <div class="recording-actions">
      <button type="button" class="secondary admin-small" id="recording-preview">試聽錄音</button>
      <button type="button" class="secondary admin-small" id="recording-stop">停止試聽</button>
      <button type="button" class="secondary admin-small" id="recording-remove">移除錄音</button>
      <span id="recording-playback" class="muted" role="status"></span>
    </div>
    <p class="error" id="recording-error" role="alert"></p>
  </section>
  <fieldset class="admin-choices"><legend>選項與正解</legend>
    ${question.options.map((option, index) => optionMarkup(option, letters[index], index, question.answer)).join('')}
  </fieldset>`;
  for (const [index, card] of [...editor.querySelectorAll('[data-option]')].entries()) {
    setOptionVisibility(card, question.options[index]);
  }
  updateRecordingControls(question);
}

function updateRecordingControls(question) {
  const configured = Boolean(question.narration);
  byId('recording-state').textContent = configured ? '換題時會播放這段錄音。' : '目前使用繁體中文系統朗讀。';
  byId('recording-preview').disabled = !configured || !narrationPreview.supported;
  byId('recording-stop').disabled = !configured || !narrationPreview.supported;
  byId('recording-remove').disabled = !configured;
}

function chooseQuestion(index, focusEditor = false) {
  selected = index;
  renderList();
  renderEditor();
  if (focusEditor) byId('question-text').focus();
}

function inputOptionField(event) {
  const { target } = event;
  const question = draft.questions[selected];
  if (target.id === 'question-text') {
    question.text = target.value;
    list.querySelector('[data-select="' + selected + '"] span:last-child').textContent = target.value.trim() || '未命名題目';
    markChanged();
    return;
  }
  const card = target.closest('[data-option]');
  if (!card) return;
  const field = target.dataset.field;
  if (target.name === 'correct') question.answer = Number(target.value);
  else if (field) {
    const option = question.options[Number(card.dataset.option)];
    option[field] = target.value;
    if (field === 'kind') setOptionVisibility(card, option);
    if (field === 'image') updatePreview(card, option.image);
  } else return;
  markChanged();
}

async function uploadMedia(event) {
  const input = event.target;
  const file = input.files?.[0];
  const isRecording = input.hasAttribute('data-recording-upload');
  if (!file || (!isRecording && !input.hasAttribute('data-upload'))) return;
  const question = draft.questions[selected];
  const card = isRecording ? null : input.closest('[data-option]');
  const error = isRecording ? byId('recording-error') : card.querySelector('[data-upload-error]');
  const maxSize = isRecording ? 8 : 2;
  error.textContent = '';
  if (file.size > maxSize * 1024 * 1024) {
    error.textContent = (isRecording ? '錄音' : '圖片') + '須在 ' + maxSize + ' MB 以內。';
    input.value = '';
    return;
  }
  uploads++;
  input.disabled = true;
  updateSaveState();
  try {
    const uploaded = isRecording ? await uploadRecording(file)
      : await request(settingsPath('images'), { method: 'POST', file });
    if (isRecording) {
      question.narration = uploaded.narration;
      if (draft.questions[selected] === question) {
        stopRecordingPreview();
        updateRecordingControls(question);
      }
    } else {
      const option = question.options[Number(card.dataset.option)];
      option.image = uploaded.image;
      if (card.isConnected) {
        card.querySelector('[data-field="image"]').value = option.image;
        updatePreview(card, option.image);
      }
    }
    markChanged();
  } catch (problem) {
    const message = problem.status ? problem.message : '上傳失敗，請再試一次。';
    (error.isConnected ? error : byId('admin-error')).textContent = message;
  } finally {
    input.value = '';
    input.disabled = false;
    uploads--;
    updateSaveState();
  }
}

list.addEventListener('click', event => {
  const button = event.target.closest('[data-select]');
  if (button) chooseQuestion(Number(button.dataset.select), true);
});
list.addEventListener('change', event => {
  const checkbox = event.target;
  if (!checkbox.hasAttribute('data-include')) return;
  draft.questions[Number(checkbox.dataset.include)].enabled = checkbox.checked;
  updateOverview();
  markChanged();
});
byId('add-question').addEventListener('click', () => {
  draft.questions.push({ text: '', options: Array.from({ length: 4 }, blankOption), answer: 0, enabled: true });
  chooseQuestion(draft.questions.length - 1, true);
  markChanged();
});
editor.addEventListener('input', inputOptionField);
editor.addEventListener('change', uploadMedia);
editor.addEventListener('click', event => {
  const question = draft.questions[selected];
  if (event.target.id === 'recording-preview' && question.narration) {
    const error = byId('recording-error');
    error.textContent = '';
    narrationPreview.unlock();
    const attempt = ++previewAttempt;
    void narrationPreview.play({ narration: question.narration }).then(played => {
      if (!played && attempt === previewAttempt && error.isConnected) error.textContent = '無法試聽錄音，請檢查檔案。';
    });
  }
  if (event.target.id === 'recording-stop') stopRecordingPreview();
  if (event.target.id === 'recording-remove') {
    stopRecordingPreview();
    delete question.narration;
    updateRecordingControls(question);
    markChanged();
  }
  const move = event.target.closest('[data-move]');
  if (move) {
    const index = selected + Number(move.dataset.move);
    [draft.questions[selected], draft.questions[index]] = [draft.questions[index], draft.questions[selected]];
    chooseQuestion(index, true);
    markChanged();
  }
  if (event.target.closest('[data-delete]') && confirm('刪除這道題目？儲存後會套用變更。')) {
    draft.questions.splice(selected, 1);
    chooseQuestion(Math.min(selected, draft.questions.length - 1), true);
    markChanged();
  }
});
byId('question-seconds').addEventListener('input', ({ target }) => {
  draft.seconds = target.valueAsNumber;
  markChanged();
});
byId('question-limit').addEventListener('input', ({ target }) => {
  draft.limit = target.value === '' ? null : target.valueAsNumber;
  markChanged();
});
byId('shuffle-questions').addEventListener('change', ({ target }) => {
  draft.shuffle = target.checked;
  markChanged();
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (saving || uploads) return;
  const sentRevision = revision;
  saving = true;
  byId('admin-error').textContent = '';
  updateSaveState();
  try {
    const data = await request(settingsPath(), { method: 'PUT', body: toSettings() });
    appliesToNextGame = data.appliesToNextGame;
    savedRevision = sentRevision;
    updateScope();
    byId('save-settings').textContent = '已儲存';
    setTimeout(() => { byId('save-settings').textContent = '儲存設定'; }, 1400);
  } catch (error) {
    byId('admin-error').textContent = error.status ? error.message : '儲存失敗，請再試一次。';
  } finally {
    saving = false;
    updateSaveState();
  }
});
window.addEventListener('beforeunload', event => {
  if (revision !== savedRevision || uploads) event.preventDefault();
});
window.addEventListener('pagehide', stopRecordingPreview);

async function load() {
  byId('admin-loading').textContent = '正在載入設定…';
  byId('admin-retry').hidden = true;
  try {
    room = storedHost() ?? await newRoom();
    let data;
    try {
      data = await request(settingsPath());
    } catch (error) {
      if (![403, 404].includes(error.status)) throw error;
      room = await newRoom();
      data = await request(settingsPath());
    }
    draft = fromSettings(data.settings);
    narrationPartBytes = data.narrationPartBytes;
    appliesToNextGame = data.appliesToNextGame;
    byId('admin-room').textContent = '房號 ' + room.code;
    byId('admin-room').hidden = false;
    byId('question-seconds').value = draft.seconds;
    byId('question-limit').value = draft.limit ?? '';
    byId('shuffle-questions').checked = draft.shuffle;
    updateScope();
    chooseQuestion(0);
    updateSaveState();
    byId('admin-loading').hidden = true;
    form.hidden = false;
  } catch (error) {
    byId('admin-loading').textContent = error.status ? error.message : '無法載入設定，請重新連線。';
    byId('admin-retry').hidden = false;
  }
}
byId('admin-retry').addEventListener('click', load);
load();
