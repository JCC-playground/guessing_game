import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNarrator } from '../public/narration.js';

function platformFor(fetch) {
  const events = [];
  class AudioContext {
    state = 'running';
    destination = {};
    decodeAudioData(data) { return Promise.resolve(data); }
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        start() { events.push('recording'); },
        stop() { events.push('stop recording'); },
      };
    }
  }
  const voice = { lang: 'zh-TW', localService: true };
  const platform = {
    fetch, AudioContext,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    speechSynthesis: {
      getVoices: () => [voice],
      speak: utterance => events.push(utterance),
      cancel: () => events.push('stop speech'),
    },
  };
  return { platform, voice, events };
}

test('narration prefers the recording, stops it on transition, and speaks the next question in zh-TW', async () => {
  const { platform, voice, events } = platformFor(async () => new Response(new Uint8Array([1])));
  const narrator = createNarrator({ platform });
  const question = { text: '第一題', narration: '/audio/uploads/first.wav' };
  assert.equal(await narrator.play(question), false);
  assert.deepEqual(events, []);
  narrator.unlock();
  assert.equal(await narrator.play(question), true);
  assert.deepEqual(events, ['recording']);
  assert.equal(await narrator.play({ text: '第二題' }), true);
  assert.equal(events[1], 'stop recording');
  assert.equal(events[2].text, '第二題');
  assert.equal(events[2].lang, 'zh-TW');
  assert.equal(events[2].voice, voice);
  narrator.stop();
  assert.equal(events.at(-1), 'stop speech');
});

test('narration ignores late recording downloads and falls back for a missing current recording', async () => {
  let load;
  const { platform, events } = platformFor(path =>
    path.endsWith('late.wav') ? new Promise(resolve => { load = resolve; }) : Promise.resolve(new Response('', { status: 404 })));
  const narrator = createNarrator({ platform });
  narrator.unlock();
  const play = narrator.play({ text: '過時題目', narration: '/audio/uploads/late.wav' });
  narrator.stop();
  load(new Response(new Uint8Array([1])));
  assert.equal(await play, false);
  assert.deepEqual(events, []);
  await narrator.play({ text: '目前題目', narration: '/audio/uploads/missing.wav' });
  assert.equal(events[0].text, '目前題目');
});
