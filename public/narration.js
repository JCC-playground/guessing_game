export function createNarrator({ platform = globalThis, onStatus = () => {} } = {}) {
  const Context = platform.AudioContext ?? platform.webkitAudioContext;
  const speech = platform.speechSynthesis;
  const Utterance = platform.SpeechSynthesisUtterance;
  const supported = Boolean(Context || (speech && Utterance));
  const recordings = new Map();
  let context;
  let unlocked = false;
  let source;
  let utterance;
  let generation = 0;

  function unlock() {
    unlocked = supported;
    if (!Context) return;
    try {
      context ??= new Context();
      if (context.state !== 'running') void context.resume().catch(() => {});
    } catch {
      // The speech engine can still be used when audio output is unavailable.
    }
  }

  function stop() {
    generation++;
    if (source) {
      source.onended = null;
      source.stop();
      source.disconnect();
      source = null;
    }
    if (utterance) {
      utterance = null;
      speech.cancel();
    }
    onStatus('idle');
  }

  function loadRecording(path) {
    if (recordings.has(path)) {
      const cached = recordings.get(path);
      recordings.delete(path);
      recordings.set(path, cached);
      return cached;
    }
    const pending = platform.fetch(path, { signal: AbortSignal.timeout(4500) }).then(async response => {
      if (!response.ok) throw new Error('無法讀取錄音。');
      return context.decodeAudioData(await response.arrayBuffer());
    }).catch(error => {
      if (recordings.get(path) === pending) recordings.delete(path);
      throw error;
    });
    recordings.set(path, pending);
    if (recordings.size > 4) recordings.delete(recordings.keys().next().value);
    return pending;
  }

  function preload(paths = []) {
    if (!context) return;
    for (const path of paths) void loadRecording(path).catch(() => {});
  }

  async function play({ text, narration }, stillCurrent = () => true) {
    stop();
    const current = generation;
    const available = () => current === generation && stillCurrent();
    if (!unlocked || !available()) return false;

    if (narration && context) {
      try {
        const buffer = await loadRecording(narration);
        if (!available()) return false;
        if (context.state === 'running') {
          const recording = context.createBufferSource();
          recording.buffer = buffer;
          recording.connect(context.destination);
          recording.onended = () => {
            if (source !== recording) return;
            source = null;
            recording.disconnect();
            onStatus('idle');
          };
          recording.start();
          source = recording;
          onStatus('recording');
          return true;
        }
      } catch {
        // If the file cannot play, read the current question using speech synthesis.
      }
    }

    if (!available() || !text || !speech || !Utterance) return false;
    try {
      const next = new Utterance(text);
      next.lang = 'zh-TW';
      const voices = speech.getVoices();
      const taiwanese = voice => voice.lang.toLowerCase().replace('_', '-') === 'zh-tw';
      const voice = voices.find(item => item.localService && taiwanese(item)) ?? voices.find(taiwanese)
        ?? voices.find(item => item.localService && item.lang.toLowerCase().startsWith('zh'));
      if (voice) next.voice = voice;
      next.onstart = () => {
        if (utterance === next) onStatus('speech');
      };
      next.onend = next.onerror = () => {
        if (utterance !== next) return;
        utterance = null;
        onStatus('idle');
      };
      utterance = next;
      speech.speak(next);
      return true;
    } catch {
      utterance = null;
      return false;
    }
  }

  return { supported, unlock, stop, preload, play, get unlocked() { return unlocked; } };
}
