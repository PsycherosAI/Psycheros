/**
 * Audio clips and files in the chat (docs/design/audio-clips.md).
 *
 * The browser does every bit of audio work — holding the microphone,
 * reading an uploaded file, writing the WAV — so Linux, Mac and Windows
 * behave the same and the server never decodes. psycheros.js hands this
 * module a file to upload, and takes back what the server stored.
 *
 * Loaded as a module; psycheros.js reaches it as `window.PsycherosAudio`.
 */

// A clip is 16 kHz mono: the one format every listening source takes, and
// what the live call already sends.
const TARGET_RATE = 16000;
const MIN_CLIP_BYTES = (TARGET_RATE * 2 * 300) / 1000;
const MAX_CLIP_MS = 10 * 60 * 1000;
const MAX_FILE_MS = 20 * 60 * 1000;
const MAX_FILE_BYTES = 60 * 1024 * 1024;

const HINT_HOLD = 'Slide up to lock, left to cancel';
const HINT_LOCKED = 'Recording… Done keeps the clip for Send; × throws it away';

function toast(message, variant) {
  globalThis.showToast?.(message, variant);
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

// =============================================================================
// Encoding
// =============================================================================

function toInt16(value) {
  const v = Math.max(-1, Math.min(1, value));
  return v < 0 ? v * 32768 : v * 32767;
}

function floatToInt16(input) {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = toInt16(input[i]);
  return out;
}

/**
 * Linear resampler that carries its position across calls, so a stream of
 * buffers resamples as one continuous signal. Used only when the browser
 * would not open the microphone context at 16 kHz.
 */
function makeResampler(ratio) {
  let consumed = 0;
  let next = 0;
  return (input) => {
    const end = consumed + input.length - 1;
    const out = new Int16Array(Math.max(0, Math.ceil((end - next) / ratio)) + 1);
    let n = 0;
    for (; next < end; next += ratio) {
      const k = Math.floor(next);
      const a = input[k - consumed];
      out[n++] = toInt16(a + (input[k + 1 - consumed] - a) * (next - k));
    }
    consumed += input.length;
    return out.subarray(0, n);
  };
}

/** A 44-byte WAV header that states its own rate, then the PCM. */
function wavFromPcm16(pcm, sampleRate) {
  const out = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(out.buffer);
  const text = (offset, s) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, pcm.byteLength, true);
  out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44);
  return out;
}

async function postAudio(form) {
  const resp = await fetch('/api/audio/clips', { method: 'POST', body: form });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `The audio could not be stored (${resp.status}).`);
  }
  return data;
}

// =============================================================================
// Uploaded files
// =============================================================================

const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;

async function uploadFile(file) {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('That file is too large to send (over 60 MB).');
  }
  if (!Offline) throw new Error('This browser cannot read audio files.');

  // Decoding against a 16 kHz context, so the browser resamples on the way
  // in and nothing holds a full-rate copy of a long song.
  const decoder = new Offline(1, 1, TARGET_RATE);
  let buffer;
  try {
    buffer = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch (_error) {
    throw new Error('This browser cannot read that audio file.');
  }
  if (buffer.duration * 1000 > MAX_FILE_MS) {
    throw new Error('That audio is too long — up to 20 minutes can be sent.');
  }
  if (buffer.duration * 1000 < 300) {
    throw new Error('That audio is too short to hear anything.');
  }
  const mono = buffer.numberOfChannels === 1
    ? buffer.getChannelData(0)
    : mixdown(buffer);
  const pcm = floatToInt16(mono);

  const form = new FormData();
  form.append('kind', 'upload');
  form.append(
    'wav',
    new Blob([wavFromPcm16(pcm, TARGET_RATE)], { type: 'audio/wav' }),
    'rendition.wav',
  );
  form.append(
    'file',
    new Blob([await file.arrayBuffer()], {
      type: file.type || 'application/octet-stream',
    }),
    file.name,
  );
  form.append('name', file.name);
  return await postAudio(form);
}

function mixdown(buffer) {
  const length = buffer.length;
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (let c = 0; c < channels.length; c++) sum += channels[c][i];
    out[i] = sum / channels.length;
  }
  return out;
}

// =============================================================================
// Holding Send to record
// The chat bar's Send button is never replaced by a microphone. While audio
// clips are enabled and something can hear one (`body.mic-available`), a
// press on Send turns the button into the microphone under the finger — at
// once over an empty box, but only once the hold counts when there is text,
// because a tap then sends — and holding it records; the recording bar takes
// over. Letting go (or Done, once locked) keeps the clip: it waits under the
// box like an attached file until the person presses Send, with or without a
// message typed beside it. Sliding left, ×, Escape, or removing the waiting
// clip throws it away. With an attachment waiting, a reply streaming or a
// live call, Send is only Send.
// =============================================================================

/** How long Send is held before it records: under this, the press was a tap. */
const HOLD_TO_RECORD_MS = 220;
/** A finger that wanders this far was not pressing the button. */
const PRESS_SLOP_PX = 12;

let rec = null;
/** What the record bar shows: null (nothing), 'holding', 'locked', 'busy'. */
let mode = null;
let hold = null;
/** A pointer down on Send, before the hold counts. */
let press = null;
/** The click that ends a recording lands on Send; it is not a Send. */
let swallowClick = false;
let clock = null;
/** finish() is already closing the microphone and shipping the clip —
 * Done again, a stale timer, or a second exit does nothing. */
let finishing = false;

/** The state in which holding Send records: nothing waiting, nothing
 * streaming, no live call, and something to hear a clip. Text in the box
 * does not rule it out — a clip can go with a typed explanation. */
function canHoldToRecord() {
  if (
    !document.body.classList.contains('mic-available') ||
    document.body.classList.contains('voice-active')
  ) return false;
  const input = document.getElementById('message-input');
  const box = input ? input.closest('.input-container') : null;
  return !!input && !input.disabled && !!box &&
    !box.querySelector('.stop-btn') &&
    !box.classList.contains('has-attachment');
}

function boxIsEmpty() {
  const input = document.getElementById('message-input');
  return !!input && input.value === '';
}

async function openMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('No microphone API', 'NotSupportedError');
  }
  // The signal is left as the microphone heard it: suppression erases the
  // dog and flattens a whisper, which is the part the person meant to send.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });
  const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
  let ctx;
  try {
    ctx = new Ctx({ sampleRate: TARGET_RATE });
  } catch (_error) {
    ctx = new Ctx();
  }
  if (ctx.state === 'suspended') await ctx.resume();

  const source = ctx.createMediaStreamSource(stream);
  // ScriptProcessor is deprecated but is what every browser still gives
  // raw samples for; the live call's recorder uses it too.
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const resample = ctx.sampleRate === TARGET_RATE
    ? floatToInt16
    : makeResampler(ctx.sampleRate / TARGET_RATE);
  const frames = [];
  let bytes = 0;
  node.onaudioprocess = (event) => {
    const pcm = resample(event.inputBuffer.getChannelData(0));
    frames.push(pcm);
    bytes += pcm.byteLength;
  };
  // A ScriptProcessor only runs while it reaches the destination; a zero
  // gain keeps the microphone out of the speakers.
  const sink = ctx.createGain();
  sink.gain.value = 0;
  source.connect(node);
  node.connect(sink);
  sink.connect(ctx.destination);
  return { stream, ctx, source, node, sink, frames, bytes: () => bytes };
}

function closeMicrophone(r) {
  // The stream stops the moment a clip ends: an open microphone blocks
  // speech recognition in Chrome on Android.
  for (const track of r.stream.getTracks()) track.stop();
  try {
    r.node.disconnect();
    r.source.disconnect();
    r.sink.disconnect();
  } catch (_error) {
    // already detached
  }
  r.ctx.close?.().catch(() => {});
}

function micError(error) {
  if (!window.isSecureContext) {
    return 'The microphone needs a secure origin — open Psycheros at localhost or https://.';
  }
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') {
    return 'Microphone access was declined — allow it in the browser\'s site settings.';
  }
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') {
    return 'No microphone was found.';
  }
  return 'The microphone could not be opened.';
}

// =============================================================================
// The record bar
// =============================================================================

function setBar(state, hint) {
  mode = state;
  const area = document.querySelector('.input-area');
  const bar = document.getElementById('record-bar');
  if (state === null) {
    if (area) area.classList.remove('is-recording');
    // Send is Send again.
    document.getElementById('send-btn')?.classList.remove('is-hold-mic');
    if (bar) {
      bar.hidden = true;
      bar.className = 'record-bar';
    }
    const time = document.getElementById('record-time');
    if (time) time.textContent = '0:00';
    return;
  }
  if (!area || !bar) return;
  area.classList.add('is-recording');
  bar.hidden = false;
  bar.className = 'record-bar is-' + state;
  if (hint !== undefined) {
    const el = document.getElementById('record-hint');
    if (el) el.textContent = hint;
  }
}

function markGesture() {
  const bar = document.getElementById('record-bar');
  if (!bar || !hold) return;
  bar.classList.toggle('is-cancel', hold.cancel);
  bar.classList.toggle('is-lock-armed', !hold.cancel && hold.lockArmed);
  const el = document.getElementById('record-hint');
  if (el) {
    el.textContent = hold.cancel
      ? 'Release to cancel'
      : hold.lockArmed
      ? 'Release to lock'
      : HINT_HOLD;
  }
}

function startClock() {
  const started = performance.now();
  clearInterval(clock);
  const tick = () => {
    const elapsed = performance.now() - started;
    const time = document.getElementById('record-time');
    if (time) time.textContent = formatDuration(elapsed);
    // The message box was rebuilt under the recording (a navigation):
    // nothing shows it any more, so it is dropped rather than left running.
    if (!document.getElementById('record-bar')) {
      finish(false);
    } else if (elapsed >= MAX_CLIP_MS) {
      finish(true);
    }
  };
  tick();
  clock = setInterval(tick, 200);
}

function stopClock() {
  clearInterval(clock);
  clock = null;
}

/**
 * Unbind a gesture the system took away — a permission prompt or a lock
 * screen swallows the finger's remaining events, and the listeners would
 * otherwise outlive the finger.
 */
function endHold() {
  if (hold?.button) release(hold.button, hold.id);
  hold = null;
}

/**
 * End the recording. `send` false discards it. The microphone closes
 * before anything is uploaded.
 */
async function finish(send) {
  if (finishing) return;
  finishing = true;
  endHold();
  try {
    const r = rec;
    rec = null;
    stopClock();
    if (r) closeMicrophone(r);
    const pcm = r && r.bytes() >= MIN_CLIP_BYTES ? collect(r) : null;
    if (!send || !pcm) {
      setBar(null);
      if (send && r) {
        toast('That was too short to hear — hold Send a little longer.');
      }
      return;
    }
    setBar('busy', 'Preparing…');
    try {
      const form = new FormData();
      form.append('kind', 'clip');
      form.append(
        'wav',
        new Blob([wavFromPcm16(pcm, TARGET_RATE)], { type: 'audio/wav' }),
        'clip.wav',
      );
      const uploaded = await postAudio(form);
      setBar(null);
      globalThis.Psycheros?.onClipReady(uploaded);
    } catch (error) {
      setBar(null);
      toast(error instanceof Error ? error.message : 'The clip could not be sent.', 'error');
    }
  } finally {
    finishing = false;
  }
}

function collect(r) {
  const out = new Uint8Array(r.bytes());
  let offset = 0;
  for (const frame of r.frames) {
    out.set(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength), offset);
    offset += frame.byteLength;
  }
  r.frames.length = 0;
  return new Int16Array(out.buffer);
}

function release(mic, pointerId) {
  mic.removeEventListener('pointermove', onMove);
  mic.removeEventListener('pointerup', onUp);
  mic.removeEventListener('pointercancel', onCancel);
  mic.removeEventListener('lostpointercapture', onLost);
  if (mic.hasPointerCapture?.(pointerId)) mic.releasePointerCapture(pointerId);
}

function onDown(event) {
  // Every gesture starts here, so a click left over from the last one is
  // a real one again.
  swallowClick = false;
  const button = event.target instanceof Element
    ? event.target.closest('#send-btn')
    : null;
  if (!button || mode || press) return;
  // The Stop button wears the same id while a reply streams.
  if (!button.classList.contains('send-btn') || !canHoldToRecord()) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  try {
    button.setPointerCapture(event.pointerId);
  } catch (_error) {
    // capture is a nicety; the gesture still works without it
  }
  press = { button, id: event.pointerId, x: event.clientX, y: event.clientY, timer: 0 };
  // Over an empty box a tap does nothing, so the button may turn at once;
  // with text a tap sends, and the arrow stays until the hold counts.
  if (boxIsEmpty()) button.classList.add('is-hold-mic');
  button.addEventListener('pointermove', onPressMove);
  button.addEventListener('pointerup', onPressEnd);
  button.addEventListener('pointercancel', onPressEnd);
  press.timer = setTimeout(() => beginHold(event.pointerId), HOLD_TO_RECORD_MS);
}

/** The press ended before it counted: Send is Send again, nothing happened. */
function endPress() {
  if (!press) return;
  const { button, id } = press;
  clearTimeout(press.timer);
  button.removeEventListener('pointermove', onPressMove);
  button.removeEventListener('pointerup', onPressEnd);
  button.removeEventListener('pointercancel', onPressEnd);
  button.classList.remove('is-hold-mic');
  if (button.hasPointerCapture?.(id)) button.releasePointerCapture(id);
  press = null;
}

function onPressMove(event) {
  if (
    press && event.pointerId === press.id &&
    Math.hypot(event.clientX - press.x, event.clientY - press.y) > PRESS_SLOP_PX
  ) endPress();
}

function onPressEnd(event) {
  if (press && event.pointerId === press.id) endPress();
}

/** Send has been held long enough: it is the microphone now. */
function beginHold(pointerId) {
  if (!press || press.id !== pointerId) return;
  const { button, x, y } = press;
  clearTimeout(press.timer);
  button.removeEventListener('pointermove', onPressMove);
  button.removeEventListener('pointerup', onPressEnd);
  button.removeEventListener('pointercancel', onPressEnd);
  press = null;
  // Something arrived in the box while the finger was down.
  if (!canHoldToRecord()) {
    button.classList.remove('is-hold-mic');
    if (button.hasPointerCapture?.(pointerId)) button.releasePointerCapture(pointerId);
    return;
  }
  swallowClick = true;
  button.classList.add('is-hold-mic');
  hold = { id: pointerId, x, y, cancel: false, lockArmed: false, button };
  button.addEventListener('pointermove', onMove);
  button.addEventListener('pointerup', onUp);
  button.addEventListener('pointercancel', onCancel);
  button.addEventListener('lostpointercapture', onLost);
  setBar('holding', 'Waiting for the microphone…');
  startRecording();
}

function startRecording() {
  openMicrophone().then((r) => {
    if (!mode) {
      // The gesture ended while the microphone was still opening — a
      // permission prompt held the finger's answer, then the release was
      // handled without a recording. Nothing to keep.
      endHold();
      closeMicrophone(r);
      return;
    }
    rec = r;
    setBar(mode, mode === 'locked' ? HINT_LOCKED : HINT_HOLD);
    markGesture();
    startClock();
  }).catch((error) => {
    endHold();
    setBar(null);
    toast(micError(error), 'error');
  });
}

function onMove(event) {
  if (!hold || event.pointerId !== hold.id) return;
  const dx = event.clientX - hold.x;
  const dy = event.clientY - hold.y;
  hold.cancel = dx < -70 && Math.abs(dx) > Math.abs(dy);
  hold.lockArmed = !hold.cancel && dy < -60 && Math.abs(dy) > Math.abs(dx);
  markGesture();
}

function onUp(event) {
  if (!hold || event.pointerId !== hold.id) return;
  const ended = hold;
  const mic = event.currentTarget;
  hold = null;
  release(mic, ended.id);
  if (!rec) {
    // Let go before the microphone arrived: nothing was recorded.
    if (ended.lockArmed) setBar('locked', HINT_LOCKED);
    else finish(false);
    return;
  }
  if (ended.cancel) finish(false);
  else if (ended.lockArmed) setBar('locked', HINT_LOCKED);
  else finish(true);
}

function onCancel(event) {
  if (!hold || event.pointerId !== hold.id) return;
  const mic = event.currentTarget;
  hold = null;
  release(mic, event.pointerId);
  finish(false);
}

function onLost(event) {
  if (!hold || event.pointerId !== hold.id) return;
  const mic = event.currentTarget;
  hold = null;
  release(mic, event.pointerId);
  finish(!!rec);
}

/** Without a pointer (keyboard on the focused Send button, box empty): Enter
 * or Space starts a recording that runs on its own; the bar's buttons and
 * Escape end it. */
function onKey(event) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const button = event.target instanceof Element
    ? event.target.closest('#send-btn')
    : null;
  // With text in the box Enter is the person's Send, not a recording.
  if (!button || mode || !boxIsEmpty() || !canHoldToRecord()) return;
  event.preventDefault();
  setBar('locked', HINT_LOCKED);
  startRecording();
}

document.addEventListener('pointerdown', onDown, { passive: false });
// Letting go at the end of a recording lands on Send as a click. It is the
// end of the hold, not a tap, so it never reaches the button.
document.addEventListener('click', (event) => {
  if (!swallowClick) return;
  swallowClick = false;
  if (!(event.target instanceof Element) || !event.target.closest('#send-btn')) return;
  event.stopPropagation();
  event.preventDefault();
}, true);
document.addEventListener('keydown', (event) => {
  if (mode && event.key === 'Escape') {
    event.preventDefault();
    finish(false);
    return;
  }
  onKey(event);
});
// A held finger opens the browser's text-selection menu on some phones.
document.addEventListener('contextmenu', (event) => {
  if (mode) event.preventDefault();
});
// The phone locked or the app switched away mid-recording: the finger's
// remaining events never come, and a held-open microphone would outlive
// the page. End the recording the way a lost pointer does — what was
// captured waits under the box, the microphone closes.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && mode !== null) {
    endHold();
    finish(!!rec);
  }
});

// =============================================================================
// Players
// The browser's own audio control cannot be recoloured to match a theme, so
// every clip's <audio> is dressed here as it arrives: a round button, a seek
// bar and the time. The <audio> itself stays inside as the source, and
// nothing plays by itself.
// =============================================================================

const PLAYER_SOURCES = 'audio.audio-clip-player, audio.attachment-audio-player';
const PLAYER_ICONS = `
  <svg class="audio-player-icon-play" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a.6.6 0 0 0 .92.5l10.4-6.5a.6.6 0 0 0 0-1L8.92 5A.6.6 0 0 0 8 5.5z"/></svg>
  <svg class="audio-player-icon-pause" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.4" height="14" rx="1.1"/><rect x="13.6" y="5" width="4.4" height="14" rx="1.1"/></svg>`;

function hasLength(audio) {
  return Number.isFinite(audio.duration) && audio.duration > 0;
}

function dressPlayer(audio) {
  if (!(audio instanceof HTMLAudioElement) || audio.dataset.dressed) return;
  audio.dataset.dressed = 'true';
  const box = document.createElement('div');
  box.className = `${audio.className} audio-player`;
  box.innerHTML = `
    <button type="button" class="audio-player-btn" aria-label="Play">${PLAYER_ICONS}</button>
    <div class="audio-player-track" role="slider" tabindex="0" aria-label="Seek" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><div class="audio-player-fill"></div></div>
    <span class="audio-player-time"></span>`;
  audio.replaceWith(box);
  audio.className = '';
  audio.removeAttribute('controls');
  box.appendChild(audio);

  const button = box.querySelector('.audio-player-btn');
  const track = box.querySelector('.audio-player-track');
  const fill = box.querySelector('.audio-player-fill');
  const time = box.querySelector('.audio-player-time');

  const paint = () => {
    const known = hasLength(audio);
    const current = known ? Math.min(audio.currentTime || 0, audio.duration) : 0;
    const playing = !audio.paused && !audio.ended;
    fill.style.width = known ? `${(current / audio.duration) * 100}%` : '0%';
    // The clock counts down what is left to hear, and at rest reads the same
    // length as the label under the player (rounded the way the server
    // rounds it).
    time.textContent = known
      ? formatDuration(
        Math.max(0, Math.round(audio.duration) - Math.round(current)) * 1000,
      )
      : '';
    track.setAttribute('aria-valuemax', known ? String(Math.round(audio.duration)) : '0');
    track.setAttribute('aria-valuenow', String(Math.round(current)));
    track.setAttribute(
      'aria-valuetext',
      known
        ? `${formatDuration(current * 1000)} of ${formatDuration(audio.duration * 1000)}`
        : '',
    );
    box.classList.toggle('is-playing', playing);
    button.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  };
  const seek = (event) => {
    if (!hasLength(audio)) return;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;
    audio.currentTime = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * audio.duration;
    paint();
  };
  let scrubbing = false;
  const stopScrub = (event) => {
    if (!scrubbing) return;
    scrubbing = false;
    if (track.hasPointerCapture?.(event.pointerId)) track.releasePointerCapture(event.pointerId);
  };

  button.addEventListener('click', () => {
    if (audio.paused || audio.ended) audio.play().catch(() => {});
    else audio.pause();
  });
  track.addEventListener('pointerdown', (event) => {
    if (!hasLength(audio)) return;
    scrubbing = true;
    try {
      track.setPointerCapture(event.pointerId);
    } catch (_error) {
      // capture is a nicety; the drag still works without it
    }
    seek(event);
  });
  track.addEventListener('pointermove', (event) => {
    if (scrubbing) seek(event);
  });
  track.addEventListener('pointerup', stopScrub);
  track.addEventListener('pointercancel', stopScrub);
  track.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (!hasLength(audio)) return;
    event.preventDefault();
    audio.currentTime = Math.min(
      audio.duration,
      Math.max(0, (audio.currentTime || 0) + (event.key === 'ArrowRight' ? 5 : -5)),
    );
    paint();
  });
  for (
    const name of ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'loadedmetadata']
  ) {
    audio.addEventListener(name, paint);
  }
  // A recording that retention has deleted, or that was never stored.
  audio.addEventListener('error', () => {
    box.classList.add('is-broken');
    time.textContent = 'Not available';
    button.disabled = true;
  });
  paint();
}

function dressPlayersWithin(node) {
  if (!(node instanceof Element)) return;
  if (node.matches(PLAYER_SOURCES)) dressPlayer(node);
  if (node.querySelector) node.querySelectorAll(PLAYER_SOURCES).forEach(dressPlayer);
}

document.querySelectorAll(PLAYER_SOURCES).forEach(dressPlayer);
// Thread bubbles arrive by swap and by stream; each player is dressed as
// it lands.
new MutationObserver((records) => {
  for (const record of records) {
    for (const node of record.addedNodes) dressPlayersWithin(node);
  }
}).observe(document.body, { childList: true, subtree: true });

globalThis.PsycherosAudio = {
  uploadFile,
  formatDuration,
  /** Discard the recording, whatever state the gesture left it in — on a
   * phone the permission prompt can take the finger away before the
   * release, leaving a holding bar nothing else can end. */
  cancelRecording() {
    if (mode !== null && !finishing) finish(false);
  },
  /** Stop the recording and keep the clip: it waits under the box for
   * Send. Works from any mode; a microphone still opening is closed. */
  finishRecording() {
    if (mode !== null && !finishing) finish(true);
  },
  isRecording() {
    return mode !== null;
  },
};
