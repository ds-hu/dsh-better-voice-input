/**
 * Better voice input — browser half.
 *
 * One long-press gesture on the composer card starts speech capture, a full-screen
 * overlay reproduces the DeepSeek App recording surface, and the transcript is written
 * back through the composer's public `inputActions`. Audio and policy come from our own
 * service component over same-origin HTTP; no Harness client package is imported.
 */
window.__ModuleLoader__.load({
  id: '@ds-hu/dsh-bvi-input',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const react = require('react');
    const reactDom = require('react-dom');
    const { useCallback, useEffect, useRef, useState } = react;
    const h = react.createElement;
    const createPortal = reactDom.createPortal;

    const NS = 'betterVoiceInput';
    const API_BASE = '/api/better-voice-input';
    const CSS_ID = '@ds-hu/dsh-bvi-input';
    const OVERLAY_CLASS = 'bvi-overlay';
    const HOLD_CLASS = 'bvi-holding';
    const HINT_ATTR = 'data-bvi-hint';

    /** Gesture defaults mirror the service preference defaults in the host contract. */
    const DEFAULTS = {
      releaseAction: 'insert',
      holdDelayMs: 280,
      cancelDistancePx: 72,
      hintDismissed: false,
    };
    const MOVE_TOLERANCE_PX = 8;
    const CANCEL_RELEASE_RATIO = 0.6;
    const MIN_RECORDING_MS = 300;
    const STATE_TTL_MS = 4_000;
    const PREPARE_POLL_MS = 800;
    const TOAST_MS = 5_200;
    const WAVE_PITCH_PX = 22;
    const WAVE_MAX_BARS = 56;

    /* ================================================================ */
    /* dictionaries                                                      */
    /* ================================================================ */

    const zh = {
      'status.insert': '松手插入，上滑取消',
      'status.send': '松手发送，上滑取消',
      'status.cancel': '松手取消',
      'status.preparing': '正在准备模型…',
      'status.transcribing': '正在转写…',
      'status.tooShort': '说话时间太短',
      'preparing.hint': '首次使用需要下载，本轮结束后会自动开始识别',
      'preparing.percent': '已完成 {percent}%',
      'cancelPrepare': '取消准备',
      'cancelTranscribe': '取消转写',
      'composerHint': '发消息或按住说话',
      'feedback.unavailable': '语音服务不可用：请确认「更好的语音输入」插件已启用。',
      'feedback.missingDependency': '语音转写尚未就绪：请先启用官方「语音输入」插件。',
      'feedback.noProvider': '尚未选择语音识别服务：请到插件设置里选择。',
      'feedback.empty': '没有识别到内容，请再说一次。',
      'feedback.tooLarge': '录音太长了，请缩短后重试。',
      'feedback.tooShort': '说话时间太短，请按住多说一会儿。',
      'feedback.failed': '转写失败：{message}',
      'feedback.conflict': '草稿已更新，识别结果没有插入。',
      'feedback.permission': '麦克风权限被拒绝：请在浏览器地址栏允许后重试。',
      'feedback.deviceMissing': '没有找到可用的麦克风。',
      'feedback.microphone': '无法使用麦克风：{message}',
      'feedback.prepareFailed': '模型准备失败：{message}',
      'feedback.cancelled': '已取消。',
      'feedback.ready': '本地模型已就绪，现在可以按住输入框说话。',
      'feedback.preparing': '本地模型正在准备，请稍候…',
      'feedback.recordingFailed': '录音失败：{message}',
    };

    const en = {
      'status.insert': 'Release to insert · slide up to cancel',
      'status.send': 'Release to send · slide up to cancel',
      'status.cancel': 'Release to cancel',
      'status.preparing': 'Preparing model…',
      'status.transcribing': 'Transcribing…',
      'status.tooShort': 'Too short',
      'preparing.hint': 'The first run downloads the model; recognition starts afterwards',
      'preparing.percent': '{percent}% complete',
      'cancelPrepare': 'Cancel preparation',
      'cancelTranscribe': 'Cancel transcription',
      'composerHint': 'Message, or hold to talk',
      'feedback.unavailable': 'Voice service unavailable: enable the “Better voice input” plugin.',
      'feedback.missingDependency': 'Speech-to-text is offline: enable the official Voice input plugin first.',
      'feedback.noProvider': 'No speech service selected yet: choose one in the plugin settings.',
      'feedback.empty': 'No speech detected. Please try again.',
      'feedback.tooLarge': 'The recording is too long. Please shorten it and retry.',
      'feedback.tooShort': 'Recording too short. Hold and speak a little longer.',
      'feedback.failed': 'Transcription failed: {message}',
      'feedback.conflict': 'The draft changed, so the transcript was not inserted.',
      'feedback.permission': 'Microphone permission denied. Allow it in the address bar and retry.',
      'feedback.deviceMissing': 'No microphone was found.',
      'feedback.microphone': 'The microphone is unavailable: {message}',
      'feedback.prepareFailed': 'Model preparation failed: {message}',
      'feedback.cancelled': 'Cancelled.',
      'feedback.ready': 'The local model is ready. Hold the composer to talk.',
      'feedback.preparing': 'The local model is still preparing…',
      'feedback.recordingFailed': 'Recording failed: {message}',
    };

    /* ================================================================ */
    /* small utilities                                                   */
    /* ================================================================ */

    function clamp(value, min, max) {
      if (!Number.isFinite(value)) return min;
      if (value < min) return min;
      if (value > max) return max;
      return value;
    }

    function isAbort(failure) {
      return Boolean(failure && (failure.name === 'AbortError' || failure.code === 20));
    }

    function now() {
      return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
    }

    function clampInteger(value, min, max, fallback) {
      return Number.isInteger(value) ? clamp(value, min, max) : fallback;
    }

    /** @returns {typeof DEFAULTS} normalized preferences from the service state. */
    function readPreferences(state) {
      const preferences = state && typeof state === 'object' && state.preferences && typeof state.preferences === 'object' ? state.preferences : {};
      return {
        releaseAction: preferences.releaseAction === 'send' ? 'send' : 'insert',
        holdDelayMs: clampInteger(preferences.holdDelayMs, 150, 1000, DEFAULTS.holdDelayMs),
        cancelDistancePx: clampInteger(preferences.cancelDistancePx, 40, 200, DEFAULTS.cancelDistancePx),
        hintDismissed: preferences.hintDismissed === true,
      };
    }

    /** @returns {{maxAudioBytes: number, maxDurationSeconds: number}} service limits with safe fallbacks. */
    function readLimits(state) {
      const limits = state && typeof state === 'object' && state.limits && typeof state.limits === 'object' ? state.limits : {};
      return {
        maxAudioBytes: clampInteger(limits.maxAudioBytes, 64 * 1024, 16 * 1024 * 1024, 4 * 1024 * 1024),
        maxDurationSeconds: clampInteger(limits.maxDurationSeconds, 5, 600, 120),
      };
    }

    /**
     * Hold-gesture state machine. Pure so the gesture rules are unit-testable without
     * a browser: `event.time` is only carried for diagnostics, callers own the timer.
     *
     * Phases: idle -> pressing -> recording <-> cancel -> (finished | cancelled)
     */
    function holdStart() {
      return { phase: 'idle', pointerId: null, startX: 0, startY: 0, armed: false };
    }

    /**
     * Advance the gesture state.
     * @param {ReturnType<typeof holdStart>} state - current state.
     * @param {{ type: string, pointerId?: number, x?: number, y?: number }} event - input event.
     * @param {{ cancelDistancePx: number, moveTolerancePx?: number }} options - thresholds.
     * @returns {{ state: ReturnType<typeof holdStart>, action: string }} next state and side effect.
     */
    function holdStep(state, event, options) {
      const tolerance = options && Number.isFinite(options.moveTolerancePx) ? options.moveTolerancePx : MOVE_TOLERANCE_PX;
      const cancelDistance = options && Number.isFinite(options.cancelDistancePx) ? options.cancelDistancePx : DEFAULTS.cancelDistancePx;
      const next = { ...state };
      switch (event.type) {
        case 'press': {
          if (state.phase !== 'idle') return { state, action: 'ignore' };
          return { state: { phase: 'pressing', pointerId: event.pointerId, startX: event.x, startY: event.y, armed: false }, action: 'none' };
        }
        case 'hold': {
          if (state.phase !== 'pressing') return { state, action: 'ignore' };
          return { state: { ...state, phase: 'recording', armed: false }, action: 'start' };
        }
        case 'move': {
          if (state.phase === 'pressing') {
            const moved = Math.hypot(event.x - state.startX, event.y - state.startY);
            if (moved > tolerance) return { state: holdStart(), action: 'abort' };
            return { state, action: 'none' };
          }
          if (state.phase === 'recording' || state.phase === 'cancel') {
            const risen = state.startY - event.y;
            if (state.phase === 'recording' && risen >= cancelDistance) return { state: { ...state, phase: 'cancel', armed: true }, action: 'arm' };
            if (state.phase === 'cancel' && risen < cancelDistance * CANCEL_RELEASE_RATIO) return { state: { ...state, phase: 'recording', armed: false }, action: 'disarm' };
            return { state, action: 'none' };
          }
          return { state, action: 'ignore' };
        }
        case 'release': {
          if (state.phase === 'recording') return { state: holdStart(), action: 'finish' };
          if (state.phase === 'cancel') return { state: holdStart(), action: 'cancel' };
          if (state.phase === 'pressing') return { state: holdStart(), action: 'abort' };
          return { state, action: 'ignore' };
        }
        case 'cancel': {
          if (state.phase === 'recording' || state.phase === 'cancel') return { state: holdStart(), action: 'cancel' };
          if (state.phase === 'pressing') return { state: holdStart(), action: 'abort' };
          return { state, action: 'ignore' };
        }
        default:
          return { state, action: 'ignore' };
      }
    }

    /** @returns {boolean} whether the keyboard event should cancel the current overlay. */
    function isEscape(event) {
      return Boolean(event && event.key === 'Escape');
    }

    /** @returns {number} waveform bar count for a viewport width. */
    function barCountFor(viewportWidth) {
      const width = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1024;
      return clampInteger(Math.round(width / WAVE_PITCH_PX), 16, WAVE_MAX_BARS, 40);
    }

    /** @returns {number} bar height in px for one level sample. */
    function barHeight(level) {
      const safe = Number.isFinite(level) ? clamp(level, 0, 1) : 0;
      return Math.round(6 + safe * 34);
    }

    /**
     * Encode mono float samples as a canonical 16 kHz PCM16 WAV.
     * @param {Float32Array} samples - mono samples in [-1, 1].
     * @param {number} sampleRate - sample rate of `samples` (must already be 16000 for uploads).
     * @returns {Uint8Array} complete little-endian WAV bytes.
     */
    function encodeWav(samples, sampleRate) {
      const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 16000;
      const bytes = new Uint8Array(44 + samples.length * 2);
      const view = new DataView(bytes.buffer);
      const text = (at, value) => {
        for (let index = 0; index < value.length; index += 1) bytes[at + index] = value.charCodeAt(index);
      };
      text(0, 'RIFF');
      view.setUint32(4, bytes.length - 8, true);
      text(8, 'WAVE');
      text(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, rate, true);
      view.setUint32(28, rate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      text(36, 'data');
      view.setUint32(40, samples.length * 2, true);
      for (let index = 0; index < samples.length; index += 1) {
        const sample = clamp(samples[index], -1, 1);
        view.setInt16(44 + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
      }
      return bytes;
    }

    /* ================================================================ */
    /* microphone capture                                                */
    /* ================================================================ */

    /** Capture failures whose kind is localized by the caller. */
    class CaptureError extends Error {
      constructor(kind) {
        super(kind);
        this.name = 'CaptureError';
        this.kind = kind;
      }
    }

    /**
     * One microphone acquisition: MediaRecorder for the payload, an AnalyserNode for
     * the live waveform, and an OfflineAudioContext to resample to 16 kHz mono WAV.
     */
    class MicrophoneCapture {
      constructor() {
        this.stream = undefined;
        this.recorder = undefined;
        this.context = undefined;
        this.analyser = undefined;
        this.chunks = [];
        this.samples = new Float32Array(256);
        this.stopped = false;
        this.disposal = undefined;
        this.onInterrupted = undefined;
      }

      /**
       * Acquire the microphone and start recording.
       * @param {() => void} onInterrupted - fired when the device disappears mid-capture.
       * @returns {Promise<void>} resolves once frames are flowing.
       */
      async start(onInterrupted) {
        if (typeof MediaRecorder === 'undefined') throw new CaptureError('unavailable');
        const devices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
        if (!devices || typeof devices.getUserMedia !== 'function') throw new CaptureError('unavailable');
        this.onInterrupted = onInterrupted;
        let stream;
        try {
          stream = await devices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false,
          });
        } catch (failure) {
          if (failure instanceof DOMException) {
            if (failure.name === 'NotAllowedError' || failure.name === 'SecurityError') throw new CaptureError('permission');
            if (failure.name === 'NotFoundError' || failure.name === 'OverconstrainedError') throw new CaptureError('deviceMissing');
          }
          throw new CaptureError('unavailable');
        }
        if (this.stopped) {
          stream.getTracks().forEach((track) => track.stop());
          throw new CaptureError('cancelled');
        }
        this.stream = stream;
        try {
          this.context = new AudioContext();
          if (this.context.state === 'suspended') await this.context.resume();
          this.analyser = this.context.createAnalyser();
          this.analyser.fftSize = this.samples.length;
          this.context.createMediaStreamSource(stream).connect(this.analyser);
          for (const track of stream.getTracks()) {
            track.addEventListener('ended', () => {
              if (!this.stopped) this.onInterrupted?.();
            });
          }
          this.recorder = new MediaRecorder(stream);
          this.recorder.ondataavailable = (event) => {
            if (!this.stopped && event.data && event.data.size > 0) this.chunks.push(event.data);
          };
          this.recorder.onerror = () => {
            if (!this.stopped) this.onInterrupted?.();
          };
          this.recorder.start();
        } catch (failure) {
          await this.dispose();
          if (failure instanceof CaptureError) throw failure;
          throw new CaptureError('unavailable');
        }
      }

      /** @returns {number} current RMS level in [0, 1]. */
      amplitude() {
        if (!this.analyser) return 0;
        this.analyser.getFloatTimeDomainData(this.samples);
        let sum = 0;
        for (const sample of this.samples) sum += sample * sample;
        return Math.min(1, Math.sqrt(sum / this.samples.length) * 4);
      }

      /**
       * Stop capture and return canonical 16 kHz mono PCM16 WAV bytes.
       * @param {number} maxDurationSeconds - hard truncation limit.
       * @returns {Promise<Uint8Array>} the complete WAV payload.
       */
      async stop(maxDurationSeconds) {
        const recorder = this.recorder;
        const context = this.context;
        if (!recorder || !context || recorder.state !== 'recording') {
          await this.dispose();
          throw new CaptureError('empty');
        }
        try {
          await new Promise((resolve, reject) => {
            recorder.onstop = () => resolve();
            recorder.onerror = () => reject(new CaptureError('empty'));
            recorder.stop();
          });
          this.stream?.getTracks().forEach((track) => track.stop());
          const blob = new Blob(this.chunks, { type: recorder.mimeType });
          if (blob.size === 0) throw new CaptureError('empty');
          const decoded = await context.decodeAudioData(await blob.arrayBuffer());
          const seconds = Math.max(0.05, Math.min(decoded.duration, maxDurationSeconds));
          const frames = Math.max(1, Math.floor(seconds * 16000));
          const offline = new OfflineAudioContext(1, frames, 16000);
          const source = offline.createBufferSource();
          source.buffer = decoded;
          source.connect(offline.destination);
          source.start();
          const rendered = await offline.startRendering();
          return encodeWav(rendered.getChannelData(0), 16000);
        } finally {
          await this.dispose();
        }
      }

      /** @returns {Promise<void>} idempotent resource release. */
      dispose() {
        if (!this.disposal) {
          this.disposal = this.release();
        }
        return this.disposal;
      }

      async release() {
        this.stopped = true;
        try {
          if (this.recorder && this.recorder.state === 'recording') this.recorder.stop();
        } catch {
          /* a stopped recorder is already silent */
        }
        this.stream?.getTracks().forEach((track) => track.stop());
        this.stream = undefined;
        this.analyser = undefined;
        const context = this.context;
        this.context = undefined;
        this.chunks = [];
        try {
          if (context && context.state !== 'closed') await context.close();
        } catch {
          /* closing an already interrupted context is harmless */
        }
      }
    }

    /* ================================================================ */
    /* service HTTP client                                               */
    /* ================================================================ */

    class ServiceError extends Error {
      constructor(code, message) {
        super(message || code);
        this.name = 'ServiceError';
        this.code = code;
      }
    }

    /** Service request helper shared by the overlay runtime; no credentials are needed. */
    const service = {
      stateCache: null,
      stateAt: 0,
      pending: null,
      inflight: null,

      /** @returns {Promise<any|null>} a fresh-enough `/state` payload, or null when unreachable. */
      async state(force) {
        const fresh = this.stateCache !== null && now() - this.stateAt < STATE_TTL_MS;
        if (fresh && !force) return this.stateCache;
        if (this.inflight) return this.inflight;
        this.inflight = (async () => {
          try {
            const response = await fetch(API_BASE + '/state', { credentials: 'same-origin', headers: { accept: 'application/json' } });
            if (!response.ok) return null;
            const payload = await response.json();
            this.stateCache = payload;
            this.stateAt = now();
            return payload;
          } catch {
            return null;
          } finally {
            this.inflight = null;
          }
        })();
        return this.inflight;
      },

      /** @returns {Promise<any>} decoded JSON of a mutation. */
      async post(path, body, signal) {
        const response = await fetch(API_BASE + path, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body ?? {}),
          signal,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload || payload.ok === false) {
          const detail = payload && typeof payload.message === 'string' ? payload.message : `HTTP ${response.status}`;
          throw new ServiceError(payload && typeof payload.code === 'string' ? payload.code : 'http', detail);
        }
        return payload;
      },

      /**
       * Send one WAV payload for recognition.
       * @param {Uint8Array} wav - canonical WAV bytes.
       * @param {AbortSignal} signal - caller cancellation.
       * @param {string} language - selected recognition language.
       * @returns {Promise<any>} decoded transcript response.
       */
      async transcribe(wav, signal, language) {
        const query = language ? '?language=' + encodeURIComponent(language) : '';
        const response = await fetch(API_BASE + '/transcribe' + query, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'audio/wav', accept: 'application/json' },
          body: wav,
          signal,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload || payload.ok === false) {
          const detail = payload && typeof payload.message === 'string' ? payload.message : `HTTP ${response.status}`;
          throw new ServiceError(payload && typeof payload.code === 'string' ? payload.code : 'http', detail);
        }
        return payload;
      },
    };

    /* ================================================================ */
    /* overlay + toast rendering                                         */
    /* ================================================================ */

    /** @returns {string} the overlay sub-state used for styling. */
    function overlayState(phase, armed) {
      if (phase === 'preparing') return 'preparing';
      if (phase === 'transcribing') return 'transcribing';
      if (phase === 'cancel' || armed) return 'cancel';
      return 'recording';
    }

    function Waveform(props) {
      const { live, getLevel } = props;
      const barsRef = useRef([]);
      const historyRef = useRef(new Float32Array(WAVE_MAX_BARS));
      const [count, setCount] = useState(() => barCountFor(typeof innerWidth === 'number' ? innerWidth : 1024));

      useEffect(() => {
        const onResize = () => setCount(barCountFor(typeof innerWidth === 'number' ? innerWidth : 1024));
        window.addEventListener('resize', onResize, { passive: true });
        return () => window.removeEventListener('resize', onResize);
      }, []);

      useEffect(() => {
        if (!live) {
          for (let index = 0; index < barsRef.current.length; index += 1) {
            const element = barsRef.current[index];
            if (element) element.style.height = barHeight(0.06 + (index % 5) * 0.03) + 'px';
          }
          return undefined;
        }
        let frame = 0;
        const step = () => {
          const level = typeof getLevel === 'function' ? clamp(getLevel(), 0, 1) * 9 : 0;
          const history = historyRef.current;
          for (let index = history.length - 1; index > 0; index -= 1) history[index] = history[index - 1];
          history[0] = level;
          const visible = Math.min(count, history.length);
          for (let index = 0; index < barsRef.current.length; index += 1) {
            const element = barsRef.current[index];
            if (!element) continue;
            const sample = index < visible ? history[Math.floor(index * (history.length / Math.max(1, count)))] : 0;
            element.style.height = barHeight(Math.min(1, sample * 1.2)) + 'px';
          }
          frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
      }, [live, count, getLevel]);

      const bars = [];
      for (let index = 0; index < count; index += 1) {
        bars.push(h('span', {
          key: index,
          className: 'bvi-bar',
          ref: (element) => { barsRef.current[index] = element; },
        }));
      }
      return h('div', { className: 'bvi-wave', 'data-live': live ? 'true' : 'false', 'aria-hidden': 'true' }, bars);
    }

    function Overlay(props) {
      const { phase, armed, progress, statusText, live, getLevel, onCancel, cancelLabel } = props;
      const state = overlayState(phase, armed);
      const layer = h('div', { className: OVERLAY_CLASS, 'data-state': state, role: 'dialog', 'aria-modal': 'true', 'aria-live': 'polite', 'aria-label': statusText },
        h('div', { className: 'bvi-overlay__blue', 'aria-hidden': 'true' }),
        h('div', { className: 'bvi-overlay__red', 'aria-hidden': 'true' }),
        h('div', { className: 'bvi-overlay__vignette', 'aria-hidden': 'true' }),
        h('div', { className: 'bvi-status' }, statusText),
        phase === 'preparing'
          ? h('div', { className: 'bvi-progress', 'aria-hidden': 'true' },
            h('div', { className: 'bvi-progress__track' }, h('div', { className: 'bvi-progress__fill', style: { width: (progress ?? 0) + '%' } })),
            typeof progress === 'number' ? h('div', { className: 'bvi-progress__label' }, progress + '%') : null)
          : null,
        h(Waveform, { live, getLevel }),
        onCancel
          ? h('button', { type: 'button', className: 'bvi-cancel', onClick: onCancel }, cancelLabel)
          : null);
      return createPortal(layer, document.body);
    }

    function ToastLayer(props) {
      const { toast } = props;
      if (!toast) return null;
      return createPortal(
        h('div', { className: 'bvi-toast', 'data-tone': toast.tone || 'info', role: 'status', 'aria-live': 'polite' }, toast.text),
        document.body,
      );
    }

    /* ================================================================ */
    /* composer glue                                                     */
    /* ================================================================ */

    /**
     * One runtime owns every effect of one composer occurrence: gesture listeners,
     * capture, HTTP, timers and the placeholder hint. React only re-renders the
     * overlay and toast; the waveform updates through DOM refs.
     */
    function createRuntime(deps) {
      const { propsRef, setView, setToast } = deps;
      const controller = {
        card: null,
        anchor: null,
        hintObserver: null,
        placeholderOriginal: null,
        disposed: false,
        finishing: false,
        generation: 0,
        pointerType: 'mouse',
        span: undefined,
        recordingStartedAt: 0,
        preferences: { ...DEFAULTS },
        limits: readLimits(null),
      };
      let hold = holdStart();
      let holdTimer = 0;
      let capture = null;
      let abort = null;
      let preparePoll = 0;
      let maxTimer = 0;
      let toastTimer = 0;
      let busy = false;
      let pointerDown = false;
      let stopRequested = false;
      let hintText = '';

      const translate = () => (propsRef.current && typeof propsRef.current.t === 'function' ? propsRef.current.t : (key) => key);
      const t = (key, params) => {
        let text = String(translate()(key));
        if (params) {
          for (const name of Object.keys(params)) text = text.split('{' + name + '}').join(String(params[name]));
        }
        if (text === key) text = String((zh[key] ?? en[key] ?? key));
        return text;
      };

      function safeSetView(next) {
        if (!controller.disposed) setView(next);
      }

      function showToast(text, tone) {
        if (controller.disposed) return;
        if (toastTimer) clearTimeout(toastTimer);
        setToast({ text, tone: tone || 'info', at: Date.now() });
        toastTimer = setTimeout(() => {
          toastTimer = 0;
          setToast(null);
        }, TOAST_MS);
      }

      function releaseView() {
        safeSetView({ visible: false, phase: 'idle', armed: false, progress: null, action: 'insert', statusText: '', cancelLabel: '' });
      }

      function overlayFor(phase, armed, progress) {
        const prefs = controller.preferences;
        const statusText = phase === 'cancel' || armed
          ? t('status.cancel')
          : phase === 'recording'
            ? t(prefs.releaseAction === 'send' ? 'status.send' : 'status.insert')
            : phase === 'preparing' ? t('status.preparing')
              : phase === 'transcribing' ? t('status.transcribing')
                : '';
        const cancelLabel = phase === 'preparing' ? t('cancelPrepare') : phase === 'transcribing' ? t('cancelTranscribe') : '';
        safeSetView({
          visible: true,
          phase: phase === 'cancel' ? 'cancel' : phase,
          armed: Boolean(armed),
          progress: typeof progress === 'number' ? Math.round(progress) : null,
          action: prefs.releaseAction,
          statusText,
          cancelLabel,
          hint: phase === 'preparing' ? t('preparing.hint') : '',
          onCancel: phase === 'preparing' || phase === 'transcribing' ? cancelCurrent : undefined,
        });
      }

      function editor() {
        return controller.card ? controller.card.querySelector('[data-composer-input]') : null;
      }

      function focusEditor() {
        const element = editor();
        if (element && typeof element.focus === 'function') {
          try {
            element.focus({ preventScroll: true });
          } catch {
            /* focusing is best effort */
          }
        }
      }

      function setHolding(on) {
        if (!controller.card) return;
        controller.card.classList.toggle(HOLD_CLASS, on);
      }

      function clearTimers() {
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
        if (maxTimer) { clearTimeout(maxTimer); maxTimer = 0; }
        if (preparePoll) { clearTimeout(preparePoll); preparePoll = 0; }
      }

      function abortInFlight() {
        if (abort) { abort.abort(); abort = null; }
      }

      function disposeCapture() {
        const current = capture;
        capture = null;
        if (current) void current.dispose().catch(() => undefined);
      }

      /** @returns {Promise<void>} cancel the current operation without transcribing. */
      async function cancelCurrent(options) {
        const silent = Boolean(options && options.silent);
        controller.generation += 1;
        if (typeof controller.disposePrepare === 'function') {
          controller.disposePrepare();
          controller.disposePrepare = undefined;
        }
        abortInFlight();
        clearTimers();
        disposeCapture();
        busy = false;
        controller.finishing = false;
        stopRequested = false;
        hold = holdStart();
        setHolding(false);
        releaseView();
        if (!silent) {
          const state = service.stateCache;
          const providerId = state && state.selection ? state.selection.providerId : undefined;
          if (state && providerId && state.local && Array.isArray(state.local)) {
            const local = state.local.find((entry) => entry.id === providerId);
            if (local && local.install && local.install.phase === 'preparing') {
              void service.post('/cancel-preparation', { providerId }).catch(() => undefined);
            }
          }
        }
      }

      /** @returns {Promise<boolean>} whether the selected provider can recognize right now. */
      async function ensureReady(state) {
        const providerId = state && state.selection ? state.selection.providerId : undefined;
        const provider = state && Array.isArray(state.providers) ? state.providers.find((entry) => entry.id === providerId) : undefined;
        if (!provider) {
          const errorProvider = t('feedback.noProvider');
          showToast(errorProvider, 'error');
          return false;
        }
        const phase = provider.preparation && typeof provider.preparation.phase === 'string' ? provider.preparation.phase : 'ready';
        if (phase === 'ready' || phase === 'standby' || phase === 'waking') return true;
        if (phase === 'preparing') {
          showToast(t('feedback.preparing'));
          return false;
        }
        busy = true;
        overlayFor('preparing', false, 0);
        try {
          await service.post('/prepare', { providerId });
        } catch (failure) {
          busy = false;
          releaseView();
          showToast(t('feedback.prepareFailed', { message: failure && failure.message ? failure.message : String(failure) }), 'error');
          return false;
        }
        return await new Promise((resolve) => {
          const poll = async () => {
            preparePoll = 0;
            const latest = await service.state(true);
            const current = latest && Array.isArray(latest.providers) ? latest.providers.find((entry) => entry.id === providerId) : undefined;
            const currentPhase = current && current.preparation ? current.preparation.phase : 'ready';
            const progress = current && current.preparation && Number.isFinite(current.preparation.progress) ? current.preparation.progress : 0;
            if (currentPhase === 'ready' || currentPhase === 'standby' || currentPhase === 'waking') {
              busy = false;
              releaseView();
              showToast(t('feedback.ready'));
              resolve(true);
              return;
            }
            if (currentPhase === 'failed' || currentPhase === 'cancelled') {
              busy = false;
              releaseView();
              showToast(t('feedback.prepareFailed', { message: (current.preparation && current.preparation.error) || currentPhase }), 'error');
              resolve(false);
              return;
            }
            overlayFor('preparing', false, progress);
            preparePoll = setTimeout(() => { void poll(); }, PREPARE_POLL_MS);
          };
          void poll();
          controller.disposePrepare = () => {
            clearTimeout(preparePoll);
            preparePoll = 0;
            busy = false;
            resolve(false);
          };
        });
      }

      function startMaxTimer() {
        if (maxTimer) clearTimeout(maxTimer);
        const seconds = controller.limits.maxDurationSeconds;
        maxTimer = setTimeout(() => {
          maxTimer = 0;
          if (hold.phase === 'recording' || hold.phase === 'cancel') void finish();
        }, Math.max(1000, seconds * 1000));
      }

      async function startRecording(state) {
        if (busy || controller.disposed) return;
        const inputActions = propsRef.current && propsRef.current.inputActions;
        const span = inputActions && typeof inputActions.captureInsertion === 'function' ? inputActions.captureInsertion() : undefined;
        controller.span = span;
        controller.recordingStartedAt = now();
        busy = true;
        stopRequested = false;
        setHolding(true);
        try { editor()?.blur?.(); } catch { /* optional */ }
        overlayFor('recording', false, 0);
        capture = new MicrophoneCapture();
        try {
          await capture.start(() => {
            showToast(t('feedback.recordingFailed', { message: 'device interrupted' }), 'error');
            void cancelCurrent({ silent: true });
          });
        } catch (failure) {
          busy = false;
          disposeCapture();
          setHolding(false);
          releaseView();
          const kind = failure && failure.kind ? failure.kind : 'unavailable';
          const message = kind === 'permission' ? t('feedback.permission') : kind === 'deviceMissing' ? t('feedback.deviceMissing') : t('feedback.microphone', { message: failure && failure.message ? failure.message : String(failure) });
          showToast(message, 'error');
          return;
        }
        if (stopRequested) {
          stopRequested = false;
          if (now() - controller.recordingStartedAt < MIN_RECORDING_MS) {
            void cancelCurrent({ silent: true });
            showToast(t('feedback.tooShort'));
            return;
          }
          void finish();
          return;
        }
        if (controller.disposed || (hold.phase !== 'recording' && hold.phase !== 'cancel')) {
          void cancelCurrent({ silent: true });
          return;
        }
        startMaxTimer();
        overlayFor(hold.phase === 'cancel' ? 'cancel' : 'recording', hold.phase === 'cancel', 0);
      }

      async function finish() {
        if (controller.finishing) return;
        if (!capture) {
          busy = false;
          releaseView();
          return;
        }
        controller.finishing = true;
        const generation = controller.generation;
        const inputActions = propsRef.current && propsRef.current.inputActions;
        const span = controller.span;
        const startedAt = controller.recordingStartedAt;
        setHolding(false);
        clearTimers();
        abort = new AbortController();
        overlayFor('transcribing', false, 0);
        let bytes;
        try {
          bytes = await capture.stop(controller.limits.maxDurationSeconds);
        } catch (failure) {
          busy = false;
          controller.finishing = false;
          disposeCapture();
          releaseView();
          const kind = failure && failure.kind ? failure.kind : 'unknown';
          if (kind === 'cancelled') return;
          showToast(t('feedback.recordingFailed', { message: failure && failure.message ? failure.message : String(failure) }), 'error');
          return;
        }
        disposeCapture();
        if (controller.disposed || generation !== controller.generation) return;
        if (!bytes || bytes.byteLength <= 44) {
          busy = false;
          controller.finishing = false;
          releaseView();
          showToast(t('feedback.tooShort'));
          return;
        }
        if (bytes.byteLength > controller.limits.maxAudioBytes) {
          busy = false;
          controller.finishing = false;
          releaseView();
          showToast(t('feedback.tooLarge'), 'error');
          return;
        }
        if (now() - startedAt < MIN_RECORDING_MS) {
          busy = false;
          controller.finishing = false;
          releaseView();
          showToast(t('feedback.tooShort'));
          return;
        }
        let payload;
        try {
          const state = service.stateCache;
          const language = state && state.selection && typeof state.selection.language === 'string' ? state.selection.language : 'auto';
          payload = await service.transcribe(bytes, abort.signal, language);
        } catch (failure) {
          busy = false;
          controller.finishing = false;
          releaseView();
          if (isAbort(failure)) return;
          showToast(t('feedback.failed', { message: failure && failure.message ? failure.message : String(failure) }), 'error');
          return;
        } finally {
          abort = null;
        }
        const text = typeof payload.text === 'string' ? payload.text.trim() : '';
        if (text === '') {
          busy = false;
          controller.finishing = false;
          releaseView();
          showToast(t('feedback.empty'));
          return;
        }
        const action = controller.preferences.releaseAction;
        busy = false;
        controller.finishing = false;
        releaseView();
        if (generation !== controller.generation) return;
        const inserted = tryInsert(inputActions, text, span);
        if (inserted === 'failed') {
          showToast(t('feedback.conflict'), 'error');
          return;
        }
        if (action === 'send') {
          await new Promise((resolve) => setTimeout(resolve, 0));
          try {
            inputActions && typeof inputActions.submit === 'function' && inputActions.submit();
          } catch (failure) {
            showToast(t('feedback.failed', { message: failure && failure.message ? failure.message : String(failure) }), 'error');
          }
        }
        // Touch users expect the keyboard to stay hidden, like the App; a missed
        // insertion is a hard error, so mouse/keyboard users get the caret back.
        if (controller.pointerType !== 'touch') focusEditor();
      }

      /**
       * Insert the transcript through the public input actions.
       * @returns {'inserted'|'fallback'|'failed'} outcome used for the follow-up behavior.
       */
      function tryInsert(inputActions, text, span) {
        if (!inputActions || typeof inputActions.insertText !== 'function') return 'failed';
        try {
          if (span !== undefined && inputActions.insertText(text, span)) return 'inserted';
          const fresh = typeof inputActions.captureInsertion === 'function' ? inputActions.captureInsertion() : undefined;
          if (fresh !== undefined && inputActions.insertText(text, fresh)) return 'inserted';
        } catch {
          /* fall through to the whole-draft fallback */
        }
        const draft = propsRef.current && typeof propsRef.current.getDraft === 'function' ? propsRef.current.getDraft() : '';
        try {
          if (typeof inputActions.setDraft === 'function') {
            inputActions.setDraft((draft ? draft + ' ' : '') + text);
            return 'fallback';
          }
        } catch {
          /* a rejected fallback is reported to the user */
        }
        return 'failed';
      }

      async function beginHoldAttempt() {
        if (busy || controller.disposed) return;
        const state = await service.state(false);
        if (controller.disposed) return;
        if (!pointerDown || (hold.phase !== 'pressing' && hold.phase !== 'recording')) return;
        if (!state) {
          showToast(t('feedback.unavailable'), 'error');
          hold = holdStart();
          return;
        }
        controller.preferences = readPreferences(state);
        controller.limits = readLimits(state);
        if (state.dependency && state.dependency.speechToText === false) {
          hold = holdStart();
          showToast(t('feedback.missingDependency'), 'error');
          return;
        }
        const ready = await ensureReady(state);
        if (!ready || controller.disposed) return;
        if (!pointerDown) {
          busy = false;
          releaseView();
          return;
        }
        await startRecording(state);
      }

      /* ---------------- gesture listeners ---------------- */

      function onPointerDown(event) {
        if (controller.disposed || busy) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const target = event.target;
        if (!target || typeof target.closest !== 'function') return;
        const card = controller.card;
        if (!card || !card.contains(target)) return;
        if (!target.closest('[data-input-scroll]')) return;
        if (target.closest('button, a, input, select, textarea, [role="button"], [contenteditable="false"]')) return;
        if (typeof window !== 'undefined' && window.getSelection && String(window.getSelection() || '').length > 0) return;
        const props = propsRef.current;
        if (props && typeof props.getPhase === 'function' && props.getPhase() !== 'plain') return;
        const pressed = holdStep(hold, { type: 'press', pointerId: event.pointerId, x: event.clientX, y: event.clientY }, controller.preferences);
        if (pressed.action === 'ignore') return;
        hold = pressed.state;
        pointerDown = true;
        controller.pointerType = event.pointerType || 'mouse';
        if (holdTimer) clearTimeout(holdTimer);
        holdTimer = setTimeout(() => {
          holdTimer = 0;
          if (!pointerDown) return;
          const next = holdStep(hold, { type: 'hold' });
          hold = next.state;
          if (next.action === 'start') {
            setHolding(true);
            if (controller.card && typeof controller.card.setPointerCapture === 'function') {
              try { controller.card.setPointerCapture(event.pointerId); } catch { /* capture is an optimization */ }
            }
            void beginHoldAttempt();
          }
        }, controller.preferences.holdDelayMs);
      }

      function onPointerMove(event) {
        if (event.pointerId !== undefined && hold.pointerId !== null && event.pointerId !== hold.pointerId) return;
        const options = { cancelDistancePx: controller.preferences.cancelDistancePx, moveTolerancePx: MOVE_TOLERANCE_PX };
        const next = holdStep(hold, { type: 'move', x: event.clientX, y: event.clientY }, options);
        if (next.action === 'abort') {
          pointerDown = false;
          if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
          setHolding(false);
        }
        hold = next.state;
        if (next.action === 'arm' || next.action === 'disarm') {
          const phase = hold.phase === 'cancel' ? 'cancel' : 'recording';
          overlayFor(phase, hold.phase === 'cancel', 0);
          setHolding(true);
          try { event.preventDefault(); } catch { /* passive listeners cannot prevent */ }
        }
        if ((hold.phase === 'recording' || hold.phase === 'cancel') && event.cancelable) {
          try { event.preventDefault(); } catch { /* selection is already prevented by the CSS class */ }
        }
      }

      function onPointerUp(event) {
        if (event.pointerId !== undefined && hold.pointerId !== null && event.pointerId !== hold.pointerId) return;
        pointerDown = false;
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
        const next = holdStep(hold, { type: 'release' });
        hold = next.state;
        if (next.action === 'finish') {
          stopRequested = true;
          if (capture && busy) void finish();
          return;
        }
        if (next.action === 'cancel') {
          void cancelCurrent({ silent: true });
          return;
        }
        if (next.action === 'abort') {
          setHolding(false);
        }
      }

      function onPointerCancel() {
        pointerDown = false;
        const next = holdStep(hold, { type: 'cancel' });
        hold = next.state;
        if (next.action === 'cancel') void cancelCurrent({ silent: true });
        else setHolding(false);
      }

      function onKeyDown(event) {
        if (!isEscape(event)) return;
        if (hold.phase === 'recording' || hold.phase === 'cancel' || busy) {
          event.preventDefault();
          void cancelCurrent({ silent: true });
          showToast(t('feedback.cancelled'));
        }
      }

      function onDocumentHidden() {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && (hold.phase === 'recording' || hold.phase === 'cancel')) {
          void cancelCurrent({ silent: true });
        }
      }

      function onWindowBlur() {
        if (hold.phase === 'recording' || hold.phase === 'cancel') void cancelCurrent({ silent: true });
      }

      function onContextMenu(event) {
        if (hold.phase === 'pressing' || hold.phase === 'recording' || hold.phase === 'cancel') event.preventDefault();
      }

      /* ---------------- placeholder hint ---------------- */

      function setPlaceholderHint(text) {
        if (!controller.card) return;
        const placeholder = controller.card.querySelector('[data-composer-placeholder]');
        if (!placeholder) return;
        if (controller.placeholderOriginal === null) controller.placeholderOriginal = placeholder.textContent;
        if (placeholder.textContent !== text) placeholder.textContent = text;
        placeholder.setAttribute(HINT_ATTR, 'true');
      }

      function restorePlaceholderHint() {
        if (!controller.card) return;
        const placeholder = controller.card.querySelector('[data-composer-placeholder]');
        if (!placeholder) return;
        if (placeholder.hasAttribute(HINT_ATTR) && controller.placeholderOriginal !== null) {
          placeholder.textContent = controller.placeholderOriginal;
          placeholder.removeAttribute(HINT_ATTR);
        }
        controller.placeholderOriginal = null;
      }

      function refreshHint() {
        if (!controller.card) return;
        const enabled = Boolean(controller.preferences && controller.preferences.composerHint !== false);
        const text = hintText || t('composerHint');
        if (enabled) setPlaceholderHint(text);
        else restorePlaceholderHint();
      }

      /* ---------------- lifecycle ---------------- */

      function attach(anchor) {
        controller.anchor = anchor;
        const card = anchor && typeof anchor.closest === 'function' ? anchor.closest('[data-composer-card]') : null;
        if (!card) return;
        controller.card = card;
        card.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
        card.addEventListener('contextmenu', onContextMenu, { capture: true, passive: false });
        window.addEventListener('pointermove', onPointerMove, { capture: true, passive: false });
        window.addEventListener('pointerup', onPointerUp, { capture: true, passive: true });
        window.addEventListener('pointercancel', onPointerCancel, { capture: true, passive: true });
        window.addEventListener('blur', onWindowBlur);
        window.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('visibilitychange', onDocumentHidden);
        controller.hintObserver = new MutationObserver(() => refreshHint());
        controller.hintObserver.observe(card, { childList: true, subtree: true, characterData: true });
        void service.state(false).then((state) => {
          if (controller.disposed) return;
          if (state) {
            controller.preferences = { ...readPreferences(state), composerHint: state.preferences ? state.preferences.composerHint !== false : true };
            controller.limits = readLimits(state);
          }
          hintText = t('composerHint');
          refreshHint();
        });
      }

      function dispose() {
        if (controller.disposed) return;
        controller.disposed = true;
        clearTimers();
        abortInFlight();
        disposeCapture();
        setHolding(false);
        restorePlaceholderHint();
        if (controller.hintObserver) controller.hintObserver.disconnect();
        const card = controller.card;
        if (card) {
          card.removeEventListener('pointerdown', onPointerDown, { capture: true });
          card.removeEventListener('contextmenu', onContextMenu, { capture: true });
        }
        window.removeEventListener('pointermove', onPointerMove, { capture: true });
        window.removeEventListener('pointerup', onPointerUp, { capture: true });
        window.removeEventListener('pointercancel', onPointerCancel, { capture: true });
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('visibilitychange', onDocumentHidden);
        if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
        releaseView();
      }

      return {
        attach,
        dispose,
        getLevel: () => (capture ? capture.amplitude() : 0),
      };
    }

    /* ================================================================ */
    /* React component                                                   */
    /* ================================================================ */

    function HoldToTalkOverlay(props) {
      const anchorRef = useRef(null);
      const propsRef = useRef(null);
      const inputActionsRef = useRef(props.inputActions);
      inputActionsRef.current = props.inputActions;
      const runtimeRef = useRef(null);
      const [view, setView] = useState({ visible: false, phase: 'idle', armed: false, progress: null, action: 'insert', statusText: '', cancelLabel: '', hint: '', onCancel: undefined });
      const [toast, setToast] = useState(null);

      const useInput = props.useInput;
      const draft = useInput ? useInput((state) => state.draft) : '';
      const phase = useInput ? useInput((state) => state.phase) : 'plain';
      const draftRef = useRef(draft);
      draftRef.current = draft;
      const phaseRef = useRef(phase);
      phaseRef.current = phase;

      const getDraft = useCallback(() => draftRef.current, []);
      const getPhase = useCallback(() => phaseRef.current, []);
      propsRef.current = { ...props, getDraft, getPhase };

      useEffect(() => {
        const runtime = createRuntime({ propsRef, setView, setToast });
        runtimeRef.current = runtime;
        runtime.attach(anchorRef.current);
        return () => {
          runtimeRef.current = null;
          runtime.dispose();
        };
      }, []);

      const live = view.phase === 'recording' || view.phase === 'cancel';
      return h(react.Fragment, null,
        h('span', { ref: anchorRef, className: 'bvi-anchor', 'aria-hidden': 'true' }),
        view.visible
          ? h(Overlay, {
            phase: view.phase,
            armed: view.armed,
            progress: view.progress,
            statusText: view.statusText,
            live,
            getLevel: () => (runtimeRef.current ? runtimeRef.current.getLevel() : 0),
            onCancel: view.onCancel,
            cancelLabel: view.cancelLabel,
          })
          : null,
        h(ToastLayer, { toast }));
    }

    /* ================================================================ */
    /* styles                                                            */
    /* ================================================================ */

    const CSS = [
      '.bvi-anchor{display:block;position:absolute;inset:0 auto auto 0;width:0;height:0;overflow:hidden;pointer-events:none}',
      '[data-composer-card].bvi-holding,[data-composer-card].bvi-holding [data-input-scroll],[data-composer-card].bvi-holding [contenteditable]{user-select:none!important;-webkit-user-select:none!important;-webkit-touch-callout:none!important}',
      '[data-composer-card].bvi-holding{cursor:default}',
      '.bvi-overlay{position:fixed;inset:0;z-index:9000;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;overflow:hidden;touch-action:none;pointer-events:none;font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif)}',
      '.bvi-overlay__blue,.bvi-overlay__red,.bvi-overlay__vignette{position:absolute;inset:0;pointer-events:none;transition:opacity 160ms ease}',
      '.bvi-overlay__blue{background:linear-gradient(180deg,#0f1112 0%,#0c141d 8%,#0b223d 18%,#04376a 29%,#004992 38%,#005ec0 50%,#0066d3 60%,#0169dc 70%,#006bda 82%,#006bd8 100%)}',
      '.bvi-overlay__blue::after{content:"";position:absolute;inset:0;background:radial-gradient(ellipse 68% 42% at 50% 74%,rgba(0,116,235,.55) 0%,rgba(0,116,235,0) 70%)}',
      '.bvi-overlay__red{background:linear-gradient(180deg,#0f0f0f 0%,#0f0f0f 12%,#151011 20%,#1d1314 30%,#391b1a 45%,#602728 61%,#772d31 70%,#873235 80%,#903538 90%,#953535 100%);opacity:0}',
      '.bvi-overlay__red::after{content:"";position:absolute;inset:0;background:radial-gradient(ellipse 62% 40% at 50% 76%,rgba(190,45,50,.45) 0%,rgba(190,45,50,0) 72%)}',
      '.bvi-overlay__vignette{background:radial-gradient(ellipse 78% 70% at 50% 50%,rgba(0,0,0,0) 42%,rgba(0,0,0,.34) 100%);transition:opacity 160ms ease}',
      '.bvi-overlay[data-state="cancel"] .bvi-overlay__blue{opacity:0}',
      '.bvi-overlay[data-state="cancel"] .bvi-overlay__red{opacity:1}',
      '.bvi-status{position:absolute;left:50%;top:38%;transform:translate(-50%,-50%);margin:0;padding:0 4vw;max-width:92vw;color:#cfe6ff;font-size:clamp(21px,3.1vw,40px);font-weight:400;letter-spacing:.14em;line-height:1.4;text-align:center;white-space:nowrap;font-family:"Songti SC","Noto Serif SC","Source Han Serif SC","STSong",serif;text-shadow:0 0 22px rgba(120,180,255,.55),0 0 5px rgba(210,235,255,.45);transition:color 160ms ease,text-shadow 160ms ease}',
      '.bvi-overlay[data-state="cancel"] .bvi-status{color:#d4525e;text-shadow:0 0 22px rgba(255,80,90,.42),0 0 5px rgba(255,150,155,.35)}',
      '.bvi-wave{position:absolute;left:50%;top:61.5%;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;gap:9px;height:48px;width:min(72vw,900px);mask-image:linear-gradient(90deg,transparent 0%,#000 9%,#000 91%,transparent 100%);-webkit-mask-image:linear-gradient(90deg,transparent 0%,#000 9%,#000 91%,transparent 100%)}',
      '.bvi-wave[data-live="false"]{opacity:.9}',
      '.bvi-bar{display:block;width:4px;height:12px;border-radius:2px;background:#dde8ff;box-shadow:0 0 9px rgba(160,205,255,.85);transition:height 90ms linear,background 160ms ease,box-shadow 160ms ease;flex:0 0 auto}',
      '.bvi-overlay[data-state="cancel"] .bvi-bar{background:#e06770;box-shadow:0 0 9px rgba(255,95,105,.75)}',
      '.bvi-overlay[data-state="preparing"] .bvi-wave,.bvi-overlay[data-state="transcribing"] .bvi-wave{opacity:.55}',
      '.bvi-overlay[data-state="transcribing"] .bvi-bar{animation:bvi-pulse 1.15s ease-in-out infinite}',
      '.bvi-overlay[data-state="transcribing"] .bvi-bar:nth-child(3n){animation-delay:.18s}',
      '.bvi-overlay[data-state="transcribing"] .bvi-bar:nth-child(3n+1){animation-delay:.36s}',
      '@keyframes bvi-pulse{0%,100%{opacity:.5}50%{opacity:1}}',
      '.bvi-progress{position:absolute;left:50%;top:calc(38% + 46px);transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:8px;width:min(360px,64vw)}',
      '.bvi-progress__track{width:100%;height:3px;border-radius:2px;background:rgba(207,230,255,.22);overflow:hidden}',
      '.bvi-progress__fill{height:100%;border-radius:2px;background:#cfe6ff;transition:width 300ms ease}',
      '.bvi-progress__label{color:rgba(207,230,255,.82);font-size:12px;letter-spacing:.08em}',
      '.bvi-cancel{position:absolute;left:50%;bottom:12vh;transform:translateX(-50%);pointer-events:auto;appearance:none;border:1px solid rgba(207,230,255,.28);background:rgba(8,18,38,.28);color:rgba(207,230,255,.9);font-size:13px;letter-spacing:.06em;padding:7px 16px;border-radius:999px;cursor:pointer;backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}',
      '.bvi-overlay[data-state="cancel"] .bvi-cancel{border-color:rgba(255,160,165,.35);color:rgba(255,205,208,.92)}',
      '.bvi-toast{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 108px);transform:translateX(-50%);z-index:9001;pointer-events:none;max-width:min(520px,86vw);padding:10px 16px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#242426);color:var(--dsw-alias-label-primary,#f2f2f2);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));box-shadow:0 10px 30px rgba(0,0,0,.35);font-size:13px;line-height:1.5;text-align:center}',
      '.bvi-toast[data-tone="error"]{border-color:var(--dsw-alias-state-error-primary,#e5484d);color:var(--dsw-alias-label-primary,#f2f2f2)}',
      '@media (max-width:520px){.bvi-wave{gap:6px;width:84vw}.bvi-bar{width:3px}.bvi-status{letter-spacing:.1em}.bvi-cancel{bottom:14vh}}',
      '@media (prefers-reduced-motion:reduce){.bvi-overlay__blue,.bvi-overlay__red,.bvi-status,.bvi-bar{transition:none}.bvi-overlay[data-state="transcribing"] .bvi-bar{animation:none}}',
    ].join('\n');

    function mountCss() {
      const existing = document.getElementById(CSS_ID);
      if (existing) existing.remove();
      const style = document.createElement('style');
      style.id = CSS_ID;
      style.setAttribute('data-plugin', '@ds-hu/dsh-bvi-input');
      style.textContent = CSS;
      document.head.appendChild(style);
      return () => style.remove();
    }

    /* ================================================================ */
    /* plugin                                                            */
    /* ================================================================ */

    let appCtx = null;
    let translate = (key) => key;

    function currentLang() {
      try {
        const locale = appCtx && appCtx.locale;
        const snapshot = locale && typeof locale.getLocale === 'function' ? locale.getLocale() : undefined;
        const active = snapshot && typeof snapshot.active === 'string' ? snapshot.active : undefined;
        if (active !== undefined && active.toLowerCase().startsWith('en')) return 'en';
      } catch {
        /* fall back to the project default */
      }
      return 'zh';
    }

    function apply(ctx) {
      appCtx = ctx;
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'better-voice-input: dictionaries');
      if (ctx.locale && typeof ctx.locale.bind === 'function') translate = ctx.locale.bind(NS);
      ctx.effect(() => mountCss(), 'better-voice-input: stylesheet');
      ctx.effect(() => ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
        name: 'conversation.input.overlay',
        id: 'bvi-input',
        locale: NS,
      }, HoldToTalkOverlay)), 'better-voice-input: composer hold-to-talk');
    }

    exports.name = 'better-voice-input';
    exports.inject = ['slots', 'locale'];
    exports.apply = apply;
    exports.__bviTest = {
      holdStart,
      holdStep,
      barCountFor,
      barHeight,
      encodeWav,
      readPreferences,
      readLimits,
      overlayState,
      isEscape,
      clampInteger,
      DEFAULTS,
      API_BASE,
      NS,
      zh,
      en,
      currentLang,
      setTestRuntime(ctx) { appCtx = ctx; translate = ctx && ctx.locale && ctx.locale.bind ? ctx.locale.bind(NS) : (key) => key; },
      HoldToTalkOverlay,
      createRuntime,
    };
    return module.exports;
  },
});
