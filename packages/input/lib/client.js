/**
 * Better voice input — browser half.
 *
 * One long-press gesture on the composer card starts speech capture, a full-screen
 * overlay reproduces the DeepSeek App recording surface, and the transcript is written
 * back through the composer's public `inputActions`. Audio and policy come from our own
 * service component over same-origin HTTP; no Harness client package is imported.
 *
 * v0.2 adds three behaviours on top of the original batch hold-to-talk:
 * - a focused-editor / virtual-keyboard guard so a touch long-press never starts while
 *   the user is typing (the desktop mouse gesture keeps working);
 * - an optional configurable keyboard shortcut that drives the very same hold state
 *   machine (`preferences.shortcut`);
 * - live streaming transcription for providers that declare `streaming: true`: an
 *   AudioWorklet (ScriptProcessor fallback) taps the microphone, PCM16LE 16 kHz chunks
 *   are POSTed every ~200 ms, the cumulative partial is rendered above the waveform and
 *   the final line flies from the overlay into the composer before it is inserted.
 * The whole-WAV `MediaRecorder` batch path is unchanged when streaming is unavailable.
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

    /** The suggested shortcut echoed by the settings page when the user has not chosen one. */
    const DEFAULT_SHORTCUT = {
      enabled: false,
      code: 'Space',
      ctrl: true,
      alt: false,
      shift: true,
      meta: false,
    };

    /** Gesture defaults mirror the service preference defaults in the host contract. */
    const DEFAULTS = {
      releaseAction: 'insert',
      holdDelayMs: 280,
      cancelDistancePx: 72,
      hintDismissed: false,
      composerHint: true,
      streaming: true,
      shortcut: DEFAULT_SHORTCUT,
    };
    const MOVE_TOLERANCE_PX = 8;
    const CANCEL_RELEASE_RATIO = 0.6;
    const MIN_RECORDING_MS = 300;
    const STATE_TTL_MS = 4_000;
    const PREPARE_POLL_MS = 800;
    const TOAST_MS = 5_200;
    const WAVE_PITCH_PX = 22;
    const WAVE_MAX_BARS = 56;

    /** Keyboard guard: a viewport at least 25 % shorter than the window means a keyboard is up. */
    const VIRTUAL_KEYBOARD_RATIO = 0.75;

    /** Canonical streaming audio: PCM16LE, mono, 16 kHz, ~200 ms per chunk. */
    const LIVE_SAMPLE_RATE = 16_000;
    const STREAM_CHUNK_MS = 200;
    const MAX_STREAM_CHUNK_BYTES = 1024 * 1024;
    const LIVE_TEXT_MAX_CHARS = 600;
    const LIVE_WORKLET_NAME = 'bvi-live-capture';
    const LIVE_WORKLET_SOURCE = [
      'class BviLiveCaptureProcessor extends AudioWorkletProcessor {',
      '  process(inputs) {',
      '    const channel = inputs[0] && inputs[0][0];',
      '    if (channel && channel.length) this.port.postMessage(channel.slice(0));',
      '    return true;',
      '  }',
      '}',
      'registerProcessor("' + LIVE_WORKLET_NAME + '", BviLiveCaptureProcessor);',
    ].join('\n');

    /** Final-line flight into the composer (DOM only; skipped for reduced motion). */
    const FLIGHT_MS = 360;
    const FLIGHT_SCALE = 0.6;
    const FLIGHT_EASING = 'cubic-bezier(.2,.8,.2,1)';
    const FLIGHT_TIMEOUT_MS = FLIGHT_MS + 160;

    /** Keyboard codes that may end a shortcut hold and may never be a bare shortcut. */
    const MODIFIER_KEY_CODES = [
      'AltLeft', 'AltRight', 'ControlLeft', 'ControlRight',
      'MetaLeft', 'MetaRight', 'ShiftLeft', 'ShiftRight', 'OSLeft', 'OSRight',
    ];

    /* ================================================================ */
    /* dictionaries                                                      */
    /* ================================================================ */

    const zh = {
      'status.insert': '松手插入，上滑取消',
      'status.send': '松手发送，上滑取消',
      'status.insertKeyboard': '松开按键插入，按 Esc 取消',
      'status.sendKeyboard': '松开按键发送，按 Esc 取消',
      'status.streaming': '实时识别中…',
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
      'feedback.streamFallback': '实时识别已中断，本轮改用整段识别。',
      'feedback.keyboardGuard': '键盘打开时长按不会录音，请先收起键盘再按住说话。',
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
      'status.insertKeyboard': 'Release to insert · Esc to cancel',
      'status.sendKeyboard': 'Release to send · Esc to cancel',
      'status.streaming': 'Listening live…',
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
      'feedback.streamFallback': 'Live recognition stopped; the whole take is being transcribed instead.',
      'feedback.keyboardGuard': 'Long-press stays quiet while the keyboard is open. Close it, then hold to talk.',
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

    /* ================================================================ */
    /* preferences + optional keyboard shortcut                          */
    /* ================================================================ */

    /**
     * A shortcut is exactly `{ enabled, code, ctrl, alt, shift, meta }` where `code` is a
     * `KeyboardEvent.code` of 1–32 alphanumerics, never a bare modifier, and the combination
     * carries ctrl/alt/meta (or is a function key) so a plain letter can never hijack typing.
     * This tolerant normalizer mirrors the host's strict `sanitizePreferences` reader.
     * @param {any} value - the `preferences.shortcut` value from `/state`.
     * @returns {{enabled: boolean, code: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean}} normalized shortcut.
     */
    function normalizeShortcut(value) {
      if (!value || typeof value !== 'object') return { ...DEFAULT_SHORTCUT };
      const rawCode = typeof value.code === 'string' ? value.code : '';
      const validCode = /^[A-Za-z0-9]{1,32}$/u.test(rawCode) && !MODIFIER_KEY_CODES.includes(rawCode);
      if (!validCode) return { ...DEFAULT_SHORTCUT };
      const modifiers = {
        ctrl: value.ctrl === true,
        alt: value.alt === true,
        shift: value.shift === true,
        meta: value.meta === true,
      };
      return {
        enabled: value.enabled === true && shortcutComboAllowed(rawCode, modifiers),
        code: rawCode,
        ...modifiers,
      };
    }

    /** @returns {boolean} whether a code+modifier combination may ever be saved as a shortcut. */
    function shortcutComboAllowed(code, modifiers) {
      if (typeof code !== 'string' || !/^[A-Za-z0-9]{1,32}$/u.test(code)) return false;
      if (MODIFIER_KEY_CODES.includes(code)) return false;
      if (modifiers.ctrl || modifiers.alt || modifiers.meta) return true;
      return /^F([1-9]|1[0-2])$/u.test(code);
    }

    /**
     * Compare one keyboard event against a normalized shortcut. Repeats and IME composition
     * events never match; modifiers are compared exactly so `Ctrl+Shift+Space` is not
     * triggered by `Ctrl+Space`.
     * @param {any} event - a `KeyboardEvent`.
     * @param {any} shortcut - normalized shortcut.
     * @returns {boolean} whether this event is the configured shortcut.
     */
    function matchesShortcut(event, shortcut) {
      if (!event || !shortcut || shortcut.enabled !== true) return false;
      if (event.repeat === true || event.isComposing === true) return false;
      if (typeof event.code !== 'string' || event.code !== shortcut.code) return false;
      if (Boolean(event.ctrlKey) !== shortcut.ctrl) return false;
      if (Boolean(event.altKey) !== shortcut.alt) return false;
      if (Boolean(event.shiftKey) !== shortcut.shift) return false;
      if (Boolean(event.metaKey) !== shortcut.meta) return false;
      return true;
    }

    /** @returns {boolean} whether a key code is a modifier key (used to end a shortcut hold). */
    function isModifierCode(code) {
      return typeof code === 'string' && MODIFIER_KEY_CODES.includes(code);
    }

    /**
     * Shortcut events only fire while focus sits on the composer editor, the composer card
     * itself or the document body — settings forms and other inputs keep typing normally.
     * @param {{hasComposer: boolean, activeIsComposer: boolean, activeIsCard: boolean, activeIsBody: boolean}} input - focus facts.
     * @returns {boolean} whether the shortcut may start a hold.
     */
    function shortcutAllowed(input) {
      if (!input || input.hasComposer !== true) return false;
      return input.activeIsComposer === true || input.activeIsCard === true || input.activeIsBody === true;
    }

    /**
     * Normalize the service preferences document (tolerant reads; each invalid field falls
     * back to its default). v0.2 adds `composerHint`, `streaming` and `shortcut`.
     * @param {any} state - the `/state` payload.
     * @returns {typeof DEFAULTS} normalized preferences.
     */
    function readPreferences(state) {
      const preferences = state && typeof state === 'object' && state.preferences && typeof state.preferences === 'object' ? state.preferences : {};
      return {
        releaseAction: preferences.releaseAction === 'send' ? 'send' : 'insert',
        holdDelayMs: clampInteger(preferences.holdDelayMs, 150, 1000, DEFAULTS.holdDelayMs),
        cancelDistancePx: clampInteger(preferences.cancelDistancePx, 40, 200, DEFAULTS.cancelDistancePx),
        hintDismissed: preferences.hintDismissed === true,
        composerHint: preferences.composerHint !== false,
        streaming: preferences.streaming !== false,
        shortcut: normalizeShortcut(preferences.shortcut),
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

    /* ================================================================ */
    /* trigger guards + capture mode selection                           */
    /* ================================================================ */

    /**
     * @param {number|undefined} viewportHeight - `visualViewport.height`.
     * @param {number|undefined} windowHeight - `innerHeight`.
     * @returns {boolean} whether the visual viewport shrank enough to be a software keyboard.
     */
    function isVirtualKeyboardOpen(viewportHeight, windowHeight) {
      if (!Number.isFinite(viewportHeight) || !Number.isFinite(windowHeight)) return false;
      if (viewportHeight <= 0 || windowHeight <= 0) return false;
      return viewportHeight < windowHeight * VIRTUAL_KEYBOARD_RATIO;
    }

    /**
     * Touch and pen long-presses never start while the composer editor owns focus or the
     * virtual keyboard is open: the keyboard would be pushed away mid-gesture and the
     * overlay would move the user's cursor. The desktop mouse keeps the gesture.
     * @param {{pointerType?: string, editorFocused?: boolean, keyboardOpen?: boolean}} input - guard facts.
     * @returns {boolean} whether the pointer hold may start.
     */
    function shouldStartPointerHold(input) {
      const pointerType = input && typeof input.pointerType === 'string' && input.pointerType !== '' ? input.pointerType : 'mouse';
      if (pointerType === 'mouse') return true;
      if (input && input.editorFocused === true) return false;
      if (input && input.keyboardOpen === true) return false;
      return true;
    }

    /**
     * Per-recording capture mode. Streaming only when the preference is on, the selected
     * provider declares `streaming: true` in `/state` and live PCM capture is available.
     * @param {{preferences?: any, state?: any, liveSupported?: boolean}} input - selection facts.
     * @returns {'stream'|'batch'} capture mode for the next take.
     */
    function captureModeFor(input) {
      const preferences = input && input.preferences && typeof input.preferences === 'object' ? input.preferences : {};
      if (preferences.streaming !== true) return 'batch';
      if (input && input.liveSupported === false) return 'batch';
      const state = input ? input.state : undefined;
      const providerId = state && state.selection && typeof state.selection.providerId === 'string' ? state.selection.providerId : undefined;
      const provider = state && Array.isArray(state.providers) ? state.providers.find((entry) => entry && entry.id === providerId) : undefined;
      return provider && provider.streaming === true ? 'stream' : 'batch';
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

    /* ================================================================ */
    /* PCM / WAV helpers                                                 */
    /* ================================================================ */

    /** @returns {number} the canonical PCM16 value of a float sample in [-1, 1]. */
    function sampleToInt16(sample) {
      const value = clamp(sample, -1, 1);
      return Math.round(value * (value < 0 ? 32768 : 32767));
    }

    /** Write the canonical 44-byte mono PCM16 RIFF header. */
    function writeWavHeader(bytes, dataBytes, sampleRate) {
      const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 16000;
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
      view.setUint32(40, dataBytes, true);
    }

    /**
     * Encode mono float samples as a canonical 16 kHz PCM16 WAV.
     * @param {Float32Array} samples - mono samples in [-1, 1].
     * @param {number} sampleRate - sample rate of `samples` (must already be 16000 for uploads).
     * @returns {Uint8Array} complete little-endian WAV bytes.
     */
    function encodeWav(samples, sampleRate) {
      const bytes = new Uint8Array(44 + samples.length * 2);
      writeWavHeader(bytes, samples.length * 2, sampleRate);
      const view = new DataView(bytes.buffer);
      for (let index = 0; index < samples.length; index += 1) {
        view.setInt16(44 + index * 2, sampleToInt16(samples[index]), true);
      }
      return bytes;
    }

    /**
     * Wrap already-16 kHz PCM16LE bytes in a canonical WAV container (batch fallback after
     * a broken live stream keeps the take without re-resampling).
     * @param {Uint8Array} pcm - PCM16LE mono 16 kHz bytes.
     * @returns {Uint8Array} complete little-endian WAV bytes.
     */
    function encodeWavFromPcm16(pcm) {
      const samples = pcm && typeof pcm.byteLength === 'number' ? pcm : new Uint8Array(0);
      const bytes = new Uint8Array(44 + samples.byteLength);
      writeWavHeader(bytes, samples.byteLength, LIVE_SAMPLE_RATE);
      bytes.set(samples, 44);
      return bytes;
    }

    /**
     * Linear-interpolation resampler used by the live streaming path (the batch path keeps
     * using OfflineAudioContext, which is already exact for whole recordings).
     * @param {ArrayLike<number>} samples - input mono samples.
     * @param {number} fromRate - input sample rate.
     * @param {number} toRate - output sample rate.
     * @returns {Float32Array} resampled mono samples.
     */
    function resampleFloat32(samples, fromRate, toRate) {
      const input = samples && Number.isFinite(samples.length) ? samples : new Float32Array(0);
      const from = Number.isFinite(fromRate) && fromRate > 0 ? fromRate : LIVE_SAMPLE_RATE;
      const to = Number.isFinite(toRate) && toRate > 0 ? toRate : LIVE_SAMPLE_RATE;
      if (input.length === 0) return new Float32Array(0);
      const ratio = from / to;
      const length = Math.max(1, Math.round(input.length / ratio));
      const output = new Float32Array(length);
      for (let index = 0; index < length; index += 1) {
        const position = index * ratio;
        const low = Math.floor(position);
        const fraction = position - low;
        const a = input[Math.min(low, input.length - 1)];
        const b = input[Math.min(low + 1, input.length - 1)];
        output[index] = a + (b - a) * fraction;
      }
      return output;
    }

    /** @returns {Float32Array} samples downsampled to the 16 kHz streaming rate. */
    function downsampleTo16k(samples, sampleRate) {
      return resampleFloat32(samples, sampleRate, LIVE_SAMPLE_RATE);
    }

    /** @returns {Uint8Array} PCM16LE bytes for float samples in [-1, 1]. */
    function floatToPcm16(samples) {
      const input = samples && Number.isFinite(samples.length) ? samples : new Float32Array(0);
      const bytes = new Uint8Array(input.length * 2);
      const view = new DataView(bytes.buffer);
      for (let index = 0; index < input.length; index += 1) {
        view.setInt16(index * 2, sampleToInt16(input[index]), true);
      }
      return bytes;
    }

    /** @returns {Float32Array} mono float samples decoded from PCM16LE bytes. */
    function pcm16ToFloat32(pcm) {
      const bytes = pcm && typeof pcm.byteLength === 'number' ? pcm : new Uint8Array(0);
      const length = Math.floor(bytes.byteLength / 2);
      const output = new Float32Array(length);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let index = 0; index < length; index += 1) {
        const sample = view.getInt16(index * 2, true);
        output[index] = sample < 0 ? sample / 32768 : sample / 32767;
      }
      return output;
    }

    /** Concatenate byte parts, optionally trusting a precomputed total length. */
    function concatBytes(parts, totalLength) {
      const list = Array.isArray(parts) ? parts : [];
      let length = Number.isFinite(totalLength) ? Math.max(0, Math.floor(totalLength)) : 0;
      if (!Number.isFinite(totalLength)) {
        for (const part of list) length += part && typeof part.byteLength === 'number' ? part.byteLength : 0;
      }
      const output = new Uint8Array(length);
      let offset = 0;
      for (const part of list) {
        if (!part || part.byteLength === 0 || offset >= length) continue;
        const view = part instanceof Uint8Array ? part : new Uint8Array(part);
        output.set(view.subarray(0, Math.max(0, length - offset)), offset);
        offset += view.byteLength;
      }
      return output;
    }

    /**
     * Take at most `maxBytes` whole PCM16 frames off the front of a stream buffer. Keeping
     * the cut on an even byte keeps every chunk a valid PCM16LE payload.
     * @param {Uint8Array} buffer - pending PCM16LE bytes.
     * @param {number} [maxBytes] - hard chunk ceiling (defaults to the service's 1 MiB cap).
     * @returns {{chunk: Uint8Array, rest: Uint8Array}} one chunk and the remaining bytes.
     */
    function splitStreamingChunk(buffer, maxBytes) {
      const source = buffer && typeof buffer.subarray === 'function' ? buffer : new Uint8Array(0);
      const limit = Number.isFinite(maxBytes) && maxBytes >= 2 ? Math.floor(maxBytes / 2) * 2 : MAX_STREAM_CHUNK_BYTES;
      if (source.byteLength < 2) return { chunk: new Uint8Array(0), rest: new Uint8Array(source) };
      const size = Math.min(source.byteLength, limit);
      const even = size % 2 === 0 ? size : size - 1;
      if (even < 2) return { chunk: new Uint8Array(0), rest: new Uint8Array(source) };
      return { chunk: source.subarray(0, even), rest: source.subarray(even) };
    }

    /**
     * Keep the live overlay line small: the newest {@link LIVE_TEXT_MAX_CHARS} characters of
     * the cumulative partial (the overlay itself clamps to three visual lines).
     * @param {string} text - cumulative partial.
     * @returns {string} the display text.
     */
    function trimLiveText(text) {
      const value = typeof text === 'string' ? text : '';
      if (value.length <= LIVE_TEXT_MAX_CHARS) return value;
      return '…' + value.slice(value.length - LIVE_TEXT_MAX_CHARS);
    }

    /* ================================================================ */
    /* final-line flight animation (pure planning)                       */
    /* ================================================================ */

    /** @returns {{left: number, top: number, width: number, height: number}|null} a usable viewport rect. */
    function usableRect(rect) {
      if (!rect || typeof rect !== 'object') return null;
      const left = Number(rect.left);
      const top = Number(rect.top);
      const width = Number(rect.width);
      const height = Number(rect.height);
      if (!Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
      if (width <= 0 || height <= 0) return null;
      return { left, top, width, height };
    }

    /**
     * Plan the DOM-only flight of the final transcript from the overlay line to the composer
     * target. A `null` plan means "insert immediately": reduced motion, empty text or a
     * missing rect all skip the animation.
     * @param {{text?: string, from?: any, to?: any, reducedMotion?: boolean}} input - flight facts.
     * @returns {{text: string, left: number, top: number, width: number, height: number, dx: number, dy: number, scale: number, durationMs: number, easing: string, transform: string, opacity: number}|null} plan.
     */
    function planFlight(input) {
      const source = input && typeof input === 'object' ? input : {};
      const text = typeof source.text === 'string' ? source.text.trim() : '';
      if (text === '' || source.reducedMotion === true) return null;
      const from = usableRect(source.from);
      const to = usableRect(source.to);
      if (!from || !to) return null;
      const dx = Math.round((to.left + to.width / 2) - (from.left + from.width / 2));
      const dy = Math.round((to.top + to.height / 2) - (from.top + from.height / 2));
      return {
        text,
        left: from.left,
        top: from.top,
        width: from.width,
        height: from.height,
        dx,
        dy,
        scale: FLIGHT_SCALE,
        durationMs: FLIGHT_MS,
        easing: FLIGHT_EASING,
        transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + FLIGHT_SCALE + ')',
        opacity: 0,
      };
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

    /** @returns {'permission'|'deviceMissing'|'unavailable'} localized kind of a media failure. */
    function classifyMediaError(failure) {
      if (failure instanceof DOMException) {
        if (failure.name === 'NotAllowedError' || failure.name === 'SecurityError') return 'permission';
        if (failure.name === 'NotFoundError' || failure.name === 'OverconstrainedError') return 'deviceMissing';
      }
      return 'unavailable';
    }

    /** @returns {any} the platform AudioContext constructor, if any. */
    function audioContextConstructor() {
      if (typeof window === 'undefined') return null;
      if (typeof window.AudioContext === 'function') return window.AudioContext;
      if (typeof window.webkitAudioContext === 'function') return window.webkitAudioContext;
      return null;
    }

    /**
     * @returns {boolean} whether live PCM capture (AudioWorklet or ScriptProcessor) can run
     *   in this browser. Authored as a pure capability check so the capture mode decision is
     *   testable without a microphone.
     */
    function liveCaptureSupported() {
      if (typeof window === 'undefined') return false;
      const hasWorklet = typeof window.AudioWorkletNode === 'function';
      const hasProcessor = typeof window.ScriptProcessorNode === 'function';
      if (!hasWorklet && !hasProcessor) return false;
      if (typeof window.AudioContext !== 'function' && typeof window.webkitAudioContext !== 'function') return false;
      const devices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
      return Boolean(devices && typeof devices.getUserMedia === 'function');
    }

    /**
     * One microphone acquisition: MediaRecorder for the payload, an AnalyserNode for
     * the live waveform, and an OfflineAudioContext to resample to 16 kHz mono WAV.
     * The batch path is unchanged from v0.1; streaming uses {@link LivePcmCapture}.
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
          throw new CaptureError(classifyMediaError(failure));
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

    /**
     * Live PCM capture for the streaming path: the same microphone acquisition and analyser
     * meter as {@link MicrophoneCapture}, but Float32 frames flow to `onFrames` instead of into
     * a MediaRecorder. AudioWorklet first (inline blob module), ScriptProcessor fallback.
     */
    class LivePcmCapture {
      constructor() {
        this.stream = undefined;
        this.context = undefined;
        this.analyser = undefined;
        this.worklet = undefined;
        this.processor = undefined;
        this.mute = undefined;
        this.source = undefined;
        this.samples = new Float32Array(256);
        this.stopped = false;
        this.disposal = undefined;
        this.onInterrupted = undefined;
        this.onFrames = undefined;
        this.usingWorklet = false;
      }

      /**
       * Acquire the microphone and start producing Float32 frames.
       * @param {() => void} onInterrupted - fired when the device disappears mid-capture.
       * @param {(samples: Float32Array, sampleRate: number) => void} onFrames - frame sink.
       * @returns {Promise<void>} resolves once frames are flowing.
       */
      async start(onInterrupted, onFrames) {
        const Context = audioContextConstructor();
        const devices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
        if (!Context || !devices || typeof devices.getUserMedia !== 'function') throw new CaptureError('unavailable');
        this.onInterrupted = onInterrupted;
        this.onFrames = onFrames;
        let stream;
        try {
          stream = await devices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false,
          });
        } catch (failure) {
          throw new CaptureError(classifyMediaError(failure));
        }
        if (this.stopped) {
          stream.getTracks().forEach((track) => track.stop());
          throw new CaptureError('cancelled');
        }
        this.stream = stream;
        try {
          this.context = new Context();
          if (this.context.state === 'suspended') await this.context.resume();
          this.analyser = this.context.createAnalyser();
          this.analyser.fftSize = this.samples.length;
          this.source = this.context.createMediaStreamSource(stream);
          this.source.connect(this.analyser);
          this.mute = this.context.createGain();
          this.mute.gain.value = 0;
          this.mute.connect(this.context.destination);
          for (const track of stream.getTracks()) {
            track.addEventListener('ended', () => {
              if (!this.stopped) this.onInterrupted?.();
            });
          }
          const emit = (frames) => {
            if (this.stopped || !this.onFrames || !frames) return;
            this.onFrames(frames, this.context ? this.context.sampleRate : LIVE_SAMPLE_RATE);
          };
          const canWorklet = typeof window !== 'undefined'
            && typeof window.AudioWorkletNode === 'function'
            && this.context.audioWorklet
            && typeof this.context.audioWorklet.addModule === 'function'
            && typeof Blob !== 'undefined'
            && typeof URL !== 'undefined'
            && typeof URL.createObjectURL === 'function';
          if (canWorklet) {
            try {
              const objectUrl = URL.createObjectURL(new Blob([LIVE_WORKLET_SOURCE], { type: 'application/javascript' }));
              try {
                await this.context.audioWorklet.addModule(objectUrl);
              } finally {
                URL.revokeObjectURL(objectUrl);
              }
              this.worklet = new window.AudioWorkletNode(this.context, LIVE_WORKLET_NAME);
              this.worklet.port.onmessage = (event) => {
                const frames = event && event.data;
                if (frames && typeof frames.length === 'number') emit(frames);
              };
              this.source.connect(this.worklet);
              this.worklet.connect(this.mute);
              this.usingWorklet = true;
            } catch {
              /* insecure context or a rejected worklet module: reuse the ScriptProcessor below */
            }
          }
          const canProcessor = typeof window !== 'undefined' && typeof window.ScriptProcessorNode === 'function';
          if (!this.usingWorklet && canProcessor) {
            this.processor = this.context.createScriptProcessor(4096, 1, 1);
            this.processor.onaudioprocess = (event) => {
              const channel = event && event.inputBuffer ? event.inputBuffer.getChannelData(0) : null;
              if (channel) emit(new Float32Array(channel));
            };
            this.source.connect(this.processor);
            this.processor.connect(this.mute);
          }
          if (!this.usingWorklet && !this.processor) throw new CaptureError('unavailable');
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

      /** @returns {Promise<void>} stop and release the microphone (no payload is built here). */
      async stop() {
        await this.dispose();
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
          if (this.worklet) {
            this.worklet.port.onmessage = null;
            this.worklet.disconnect();
          }
        } catch {
          /* disconnecting an interrupted node is harmless */
        }
        try {
          if (this.processor) {
            this.processor.onaudioprocess = null;
            this.processor.disconnect();
          }
        } catch {
          /* disconnecting an interrupted node is harmless */
        }
        try { if (this.source) this.source.disconnect(); } catch { /* optional */ }
        try { if (this.analyser) this.analyser.disconnect(); } catch { /* optional */ }
        try { if (this.mute) this.mute.disconnect(); } catch { /* optional */ }
        this.stream?.getTracks().forEach((track) => track.stop());
        this.stream = undefined;
        this.analyser = undefined;
        this.worklet = undefined;
        this.processor = undefined;
        this.mute = undefined;
        this.source = undefined;
        this.onFrames = undefined;
        const context = this.context;
        this.context = undefined;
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

    /** @returns {Promise<any>} decoded JSON of a service mutation; throws {@link ServiceError} on failure. */
    async function serviceJson(fetchImpl, path, init) {
      const response = await fetchImpl(API_BASE + path, init);
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || payload.ok === false) {
        const detail = payload && typeof payload.message === 'string' ? payload.message : 'HTTP ' + response.status;
        const error = new ServiceError(payload && typeof payload.code === 'string' ? payload.code : 'http', detail);
        error.status = response.status;
        throw error;
      }
      return payload;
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
        return serviceJson(fetch, path, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body ?? {}),
          signal,
        });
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
        return serviceJson(fetch, '/transcribe' + query, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'audio/wav', accept: 'application/json' },
          body: wav,
          signal,
        });
      },
    };

    /**
     * One live streaming relay session owned by the browser. The overlay runtime drives the
     * ~200 ms cadence through {@link flush}; chunks never overlap (a second flush while one is
     * in flight reuses the same promise), partials are cumulative and every request carries the
     * caller's abort signal. `fetchImpl` is injectable so the HTTP contract is unit-testable.
     */
    class StreamingSession {
      constructor(options) {
        const settings = options && typeof options === 'object' ? options : {};
        const providedFetch = typeof settings.fetchImpl === 'function' ? settings.fetchImpl : null;
        this.fetchImpl = providedFetch || ((url, init) => fetch(url, init));
        this.providerId = typeof settings.providerId === 'string' && settings.providerId !== '' ? settings.providerId : undefined;
        this.language = typeof settings.language === 'string' && settings.language !== '' ? settings.language : undefined;
        this.signal = settings.signal;
        this.onPartial = typeof settings.onPartial === 'function' ? settings.onPartial : undefined;
        this.maxChunkBytes = Number.isFinite(settings.maxChunkBytes) && settings.maxChunkBytes >= 2 ? settings.maxChunkBytes : MAX_STREAM_CHUNK_BYTES;
        this.sessionId = null;
        this.sampleRate = null;
        this.pending = new Uint8Array(0);
        this.opening = null;
        this.flushing = null;
        this.failed = false;
        this.cancelled = false;
        this.finished = false;
        this.bytesSent = 0;
        this.lastPartial = '';
        this.lastError = null;
      }

      /** @returns {number} bytes captured but not yet accepted by `/stream/chunk`. */
      get pendingBytes() {
        return this.pending.length;
      }

      /** @returns {Promise<any>} open the relay session once; later calls share the same promise. */
      start() {
        if (this.opening === null) this.opening = this.open();
        return this.opening;
      }

      /** @returns {Promise<any>} the actual `/stream/start` request. */
      async open() {
        const body = {};
        if (this.providerId) body.providerId = this.providerId;
        if (this.language) body.language = this.language;
        const payload = await serviceJson(this.fetchImpl, '/stream/start', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
          signal: this.signal,
        });
        if (!payload || typeof payload.sessionId !== 'string' || payload.sessionId === '') {
          throw new ServiceError('invalid-session', 'The streaming service returned no session id');
        }
        this.sessionId = payload.sessionId;
        this.sampleRate = Number.isFinite(payload.sampleRate) ? payload.sampleRate : null;
        return payload;
      }

      /**
       * Buffer one PCM16LE chunk for the next flush. Buffering starts as soon as capture
       * starts, so audio spoken while `/stream/start` is still opening (a cold local model can
       * take a moment to wake) is not lost: once the session id arrives, `flush()` sends it.
       */
      enqueuePcm(pcm) {
        if (this.failed || this.cancelled || this.finished) return;
        if (!pcm || pcm.byteLength < 2) return;
        this.pending = concatBytes([this.pending, pcm]);
      }

      /**
       * Send at most one queued chunk (the runtime calls this every ~200 ms). Never runs two
       * requests at once: calls made while a chunk is in flight share that request, and newly
       * buffered bytes wait for the next tick (or for `finish`).
       * @returns {Promise<string|null>} the partial after this chunk, or null when nothing was sent.
       */
      flush() {
        if (this.flushing) return this.flushing;
        if (!this.sessionId || this.failed || this.cancelled || this.finished) return Promise.resolve(null);
        if (this.pending.length < 2) return Promise.resolve(null);
        const split = splitStreamingChunk(this.pending, this.maxChunkBytes);
        if (split.chunk.length < 2) return Promise.resolve(null);
        this.pending = new Uint8Array(split.rest);
        const chunk = new Uint8Array(split.chunk);
        this.flushing = (async () => {
          try {
            const payload = await serviceJson(this.fetchImpl, '/stream/chunk?session=' + encodeURIComponent(this.sessionId), {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/octet-stream', accept: 'application/json' },
              body: chunk,
              signal: this.signal,
            });
            this.bytesSent += chunk.byteLength;
            const partial = payload && typeof payload.partial === 'string' ? payload.partial : this.lastPartial;
            this.lastPartial = partial;
            if (this.onPartial) {
              try {
                this.onPartial(partial);
              } catch {
                /* a broken listener must not break the relay */
              }
            }
            return partial;
          } catch (failure) {
            this.failed = true;
            this.lastError = failure;
            throw failure;
          } finally {
            this.flushing = null;
          }
        })();
        return this.flushing;
      }

      /** @returns {Promise<void>} keep flushing until the buffer is empty. */
      async flushAll() {
        while (!this.failed && !this.cancelled && this.pending.length >= 2) {
          await this.flush();
        }
      }

      /**
       * Flush the tail and close the relay session.
       * @returns {Promise<any>} the final `{ text, audioSeconds, inferenceSeconds }` payload.
       */
      async finish() {
        if (this.cancelled) throw new ServiceError('cancelled', 'The streaming session was cancelled');
        // A fast release can reach finish() while `/stream/start` is still in flight; waiting
        // here keeps the whole take (including the buffered pre-start audio) in the relay.
        if (this.opening !== null) await this.opening;
        await this.flushAll();
        if (this.failed) throw this.lastError || new ServiceError('stream-failed', 'The streaming session failed');
        if (this.finished) return { ok: true, text: this.lastPartial };
        if (!this.sessionId) throw new ServiceError('not-started', 'The streaming session was not started');
        const payload = await serviceJson(this.fetchImpl, '/stream/finish?session=' + encodeURIComponent(this.sessionId), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          signal: this.signal,
        });
        this.finished = true;
        return payload;
      }

      /** Abort and dispose the relay session (idempotent, best effort). */
      async cancel() {
        if (this.cancelled) return;
        this.cancelled = true;
        this.pending = new Uint8Array(0);
        // Cancelling while `/stream/start` is in flight must still close the host session.
        if (this.opening !== null) {
          try {
            await this.opening;
          } catch {
            return;
          }
        }
        const sessionId = this.sessionId;
        if (!sessionId || this.finished) return;
        try {
          await serviceJson(this.fetchImpl, '/stream/cancel?session=' + encodeURIComponent(sessionId), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          });
        } catch {
          /* the host expires abandoned sessions on its own */
        }
      }
    }

    /* ================================================================ */
    /* overlay + toast rendering                                         */
    /* ================================================================ */

    /** @returns {string} the overlay sub-state used for styling. */
    function overlayState(phase, armed) {
      if (phase === 'preparing') return 'preparing';
      if (phase === 'transcribing') return 'transcribing';
      if (phase === 'settling') return 'settling';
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
      const { phase, armed, progress, statusText, liveText, live, getLevel, onCancel, cancelLabel } = props;
      const state = overlayState(phase, armed);
      const showLive = Boolean(liveText) && (state === 'recording' || state === 'cancel');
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
        h('div', { className: 'bvi-live', 'data-visible': showLive ? 'true' : 'false', 'aria-hidden': 'true' },
          showLive ? h('div', { className: 'bvi-live__text' }, liveText) : null),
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

    /** @returns {boolean} whether the platform asks for reduced motion. */
    function prefersReducedMotion() {
      try {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
        const query = window.matchMedia('(prefers-reduced-motion: reduce)');
        return Boolean(query && query.matches === true);
      } catch {
        return false;
      }
    }

    /**
     * One runtime owns every effect of one composer occurrence: gesture listeners, keyboard
     * shortcut, capture (batch or live PCM), HTTP, timers, the final-line flight and the
     * placeholder hint. React only re-renders the overlay and toast; the waveform updates
     * through DOM refs and live partials re-render through `setView`.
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
        preferences: readPreferences(null),
        limits: readLimits(null),
        useStreaming: false,
        guardHintShown: false,
        releaseAnchorRect: null,
      };
      let hold = holdStart();
      let holdTimer = 0;
      let capture = null;
      let live = null;
      let streamSession = null;
      let streamTimer = 0;
      let streamBroken = false;
      let recordParts = [];
      let recordBytes = 0;
      let recordLimit = 0;
      let abort = null;
      let preparePoll = 0;
      let maxTimer = 0;
      let toastTimer = 0;
      let guardTimer = 0;
      let guardCandidate = false;
      let keyHeld = false;
      let shortcutCode = '';
      let liveText = '';
      let flightCancel = null;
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
        liveText = '';
        controller.releaseAnchorRect = null;
        safeSetView({ visible: false, phase: 'idle', armed: false, progress: null, action: 'insert', statusText: '', cancelLabel: '', hint: '', liveText: '', onCancel: undefined });
      }

      /** Merge a new live partial into the overlay without rebuilding the whole view. */
      function setLiveText(value) {
        const text = trimLiveText(value);
        if (text === liveText || controller.disposed) return;
        liveText = text;
        try {
          setView((previous) => ({ ...(previous && typeof previous === 'object' ? previous : {}), liveText }));
        } catch {
          /* a stale React setter while unmounting is harmless */
        }
      }

      function recordingStatusText() {
        const send = controller.preferences.releaseAction === 'send';
        if (controller.pointerType === 'keyboard') return t(send ? 'status.sendKeyboard' : 'status.insertKeyboard');
        return t(send ? 'status.send' : 'status.insert');
      }

      function overlayFor(phase, armed, progress) {
        const prefs = controller.preferences;
        let statusText = '';
        if (phase === 'cancel' || armed) statusText = t('status.cancel');
        else if (phase === 'recording') statusText = recordingStatusText();
        else if (phase === 'preparing') statusText = t('status.preparing');
        else if (phase === 'transcribing') statusText = t('status.transcribing');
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
          liveText,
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

      function editorFocused() {
        const element = editor();
        return Boolean(element && typeof document !== 'undefined' && document.activeElement === element);
      }

      function keyboardOpen() {
        const viewport = typeof window !== 'undefined' ? window.visualViewport : undefined;
        const viewportHeight = viewport && Number.isFinite(viewport.height) ? viewport.height : undefined;
        const windowHeight = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : undefined;
        return isVirtualKeyboardOpen(viewportHeight, windowHeight);
      }

      function shortcutTargetFlags() {
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        const element = editor();
        const card = controller.card;
        const body = typeof document !== 'undefined' ? document.body : null;
        const root = typeof document !== 'undefined' ? document.documentElement : null;
        return {
          hasComposer: Boolean(card),
          activeIsComposer: Boolean(active && element && (active === element || (typeof element.contains === 'function' && element.contains(active)))),
          activeIsCard: Boolean(active && card && active === card),
          activeIsBody: !active || active === body || Boolean(root && active === root),
        };
      }

      function triggerActive() {
        return pointerDown || keyHeld;
      }

      function setHolding(on) {
        if (!controller.card) return;
        controller.card.classList.toggle(HOLD_CLASS, on);
      }

      function clearTimers() {
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
        if (maxTimer) { clearTimeout(maxTimer); maxTimer = 0; }
        if (preparePoll) { clearTimeout(preparePoll); preparePoll = 0; }
        if (streamTimer) { clearInterval(streamTimer); streamTimer = 0; }
        if (guardTimer) { clearTimeout(guardTimer); guardTimer = 0; }
      }

      function abortInFlight() {
        if (abort) { abort.abort(); abort = null; }
      }

      function disposeCapture() {
        const current = capture;
        capture = null;
        if (current) void current.dispose().catch(() => undefined);
      }

      function disposeLive() {
        const current = live;
        live = null;
        if (current) void current.dispose().catch(() => undefined);
      }

      function cancelFlight() {
        const cancel = flightCancel;
        flightCancel = null;
        if (typeof cancel === 'function') cancel();
      }

      /** Release every live-streaming resource (session first so `/stream/cancel` is not aborted). */
      function resetStreamingTake() {
        if (streamTimer) { clearInterval(streamTimer); streamTimer = 0; }
        const session = streamSession;
        streamSession = null;
        if (session) void session.cancel().catch(() => undefined);
        disposeLive();
        recordParts = [];
        recordBytes = 0;
        recordLimit = 0;
        streamBroken = false;
        controller.useStreaming = false;
      }

      function clearGuardHint() {
        guardCandidate = false;
        if (guardTimer) { clearTimeout(guardTimer); guardTimer = 0; }
      }

      /** Show the one-time keyboard guard hint when a touch long-press is deliberately ignored. */
      function scheduleGuardHint() {
        if (controller.guardHintShown || guardCandidate || controller.disposed) return;
        guardCandidate = true;
        guardTimer = setTimeout(() => {
          guardTimer = 0;
          if (!guardCandidate || controller.disposed) return;
          guardCandidate = false;
          controller.guardHintShown = true;
          showToast(t('feedback.keyboardGuard'));
        }, controller.preferences.holdDelayMs);
      }

      /** @returns {Promise<void>} cancel the current operation without transcribing. */
      async function cancelCurrent(options) {
        const silent = Boolean(options && options.silent);
        controller.generation += 1;
        if (typeof controller.disposePrepare === 'function') {
          controller.disposePrepare();
          controller.disposePrepare = undefined;
        }
        resetStreamingTake();
        abortInFlight();
        clearTimers();
        disposeCapture();
        cancelFlight();
        clearGuardHint();
        keyHeld = false;
        pointerDown = false;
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
          showToast(t('feedback.noProvider'), 'error');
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

      /** @returns {string} the localized microphone failure sentence. */
      function microphoneFailureMessage(kind, failure) {
        if (kind === 'permission') return t('feedback.permission');
        if (kind === 'deviceMissing') return t('feedback.deviceMissing');
        return t('feedback.microphone', { message: failure && failure.message ? failure.message : String(failure) });
      }

      async function startBatchCapture() {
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
          if (failure && failure.kind === 'cancelled') return false;
          const kind = failure && failure.kind ? failure.kind : 'unavailable';
          showToast(microphoneFailureMessage(kind, failure), 'error');
          return false;
        }
        return true;
      }

      async function startStreamingCapture() {
        const captureInstance = new LivePcmCapture();
        live = captureInstance;
        try {
          await captureInstance.start(
            () => {
              showToast(t('feedback.recordingFailed', { message: 'device interrupted' }), 'error');
              void cancelCurrent({ silent: true });
            },
            handleLiveFrames,
          );
        } catch (failure) {
          busy = false;
          resetStreamingTake();
          setHolding(false);
          releaseView();
          if (failure && failure.kind === 'cancelled') return false;
          const kind = failure && failure.kind ? failure.kind : 'unavailable';
          showToast(microphoneFailureMessage(kind, failure), 'error');
          return false;
        }
        recordParts = [];
        recordBytes = 0;
        recordLimit = controller.limits.maxAudioBytes;
        streamBroken = false;
        abort = new AbortController();
        const state = service.stateCache;
        const providerId = state && state.selection ? state.selection.providerId : undefined;
        const language = state && state.selection && typeof state.selection.language === 'string' ? state.selection.language : 'auto';
        const session = new StreamingSession({
          providerId: typeof providerId === 'string' ? providerId : undefined,
          language,
          signal: abort.signal,
          onPartial: handleStreamingPartial,
        });
        streamSession = session;
        try {
          await session.start();
        } catch (failure) {
          if (streamSession === session) streamSession = null;
          streamBroken = true;
          if (isAbort(failure) || controller.disposed) return true;
          showToast(t('feedback.streamFallback'));
          return true;
        }
        // A release/cancel may land while the session was opening; the finish/cancel path
        // already owns the teardown, so do not start pumping a relay nobody is listening to.
        if (controller.disposed || controller.finishing || streamSession !== session) return true;
        setLiveText(t('status.streaming'));
        streamTimer = setInterval(() => { void pumpStreamChunk(); }, STREAM_CHUNK_MS);
        return true;
      }

      /** Convert one worklet block to 16 kHz PCM16, keep it for the batch fallback and relay it. */
      function handleLiveFrames(samples, sampleRate) {
        if (controller.disposed || !live) return;
        const pcm = floatToPcm16(downsampleTo16k(samples, sampleRate));
        if (pcm.byteLength === 0) return;
        if (recordLimit <= 0 || recordBytes + pcm.byteLength <= recordLimit) {
          recordParts.push(pcm);
          recordBytes += pcm.byteLength;
        }
        if (streamSession && !streamBroken) streamSession.enqueuePcm(pcm);
      }

      function handleStreamingPartial(partial) {
        if (controller.disposed || !streamSession) return;
        const text = typeof partial === 'string' ? partial : '';
        if (text === '') return;
        setLiveText(text);
      }

      async function pumpStreamChunk() {
        const session = streamSession;
        if (!session || streamBroken || controller.disposed) return;
        try {
          await session.flush();
        } catch (failure) {
          handleStreamFailure(failure);
        }
      }

      /** A broken relay keeps the recording: the take is transcribed as one WAV at release. */
      function handleStreamFailure(failure) {
        if (streamBroken || controller.disposed) return;
        streamBroken = true;
        if (streamTimer) { clearInterval(streamTimer); streamTimer = 0; }
        const session = streamSession;
        streamSession = null;
        if (session) void session.cancel().catch(() => undefined);
        setLiveText('');
        if (!isAbort(failure)) showToast(t('feedback.streamFallback'));
      }

      /** @returns {Promise<string>} transcribe the locally kept PCM16 as one canonical WAV. */
      async function transcribeRecordedPcm() {
        const pcm = concatBytes(recordParts, recordBytes);
        if (pcm.byteLength < 2) throw new ServiceError('empty-audio', 'No audio was captured');
        const wav = encodeWavFromPcm16(pcm);
        if (wav.byteLength > controller.limits.maxAudioBytes) throw new ServiceError('too-large', 'Recording too large');
        const state = service.stateCache;
        const language = state && state.selection && typeof state.selection.language === 'string' ? state.selection.language : 'auto';
        const payload = await service.transcribe(wav, abort ? abort.signal : undefined, language);
        return typeof payload.text === 'string' ? payload.text.trim() : '';
      }

      async function startRecording(useStreaming) {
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
        const started = useStreaming === true ? await startStreamingCapture() : await startBatchCapture();
        if (!started) return;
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
        const streamingMode = controller.useStreaming === true;
        if (!streamingMode && !capture) {
          busy = false;
          releaseView();
          return;
        }
        if (streamingMode && !live) {
          busy = false;
          releaseView();
          return;
        }
        controller.finishing = true;
        const generation = controller.generation;
        const inputActions = propsRef.current && propsRef.current.inputActions;
        const span = controller.span;
        const startedAt = controller.recordingStartedAt;
        // Snapshot where the live line sits before the overlay switches to `transcribing`;
        // the flight clone must start from the text the user was just reading.
        controller.releaseAnchorRect = overlayAnchorRect();
        setHolding(false);
        clearTimers();
        if (streamingMode) {
          await finishStreamingTake(generation, startedAt, inputActions, span);
          return;
        }
        await finishBatchTake(generation, startedAt, inputActions, span);
      }

      async function finishBatchTake(generation, startedAt, inputActions, span) {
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
        if (controller.disposed || generation !== controller.generation) return;
        const text = typeof payload.text === 'string' ? payload.text.trim() : '';
        if (text === '') {
          busy = false;
          controller.finishing = false;
          releaseView();
          showToast(t('feedback.empty'));
          return;
        }
        await deliverTranscript(text, generation, inputActions, span, false);
      }

      async function finishStreamingTake(generation, startedAt, inputActions, span) {
        const session = streamSession;
        if (now() - startedAt < MIN_RECORDING_MS) {
          resetStreamingTake();
          busy = false;
          controller.finishing = false;
          releaseView();
          showToast(t('feedback.tooShort'));
          return;
        }
        overlayFor('transcribing', false, 0);
        // Cut the microphone now: the relay only needs the frames captured during the hold.
        disposeLive();
        let text;
        try {
          if (session && !streamBroken) {
            const payload = await session.finish();
            text = typeof payload.text === 'string' ? payload.text.trim() : '';
          } else {
            text = await transcribeRecordedPcm();
          }
        } catch (failure) {
          if (isAbort(failure) || controller.disposed || generation !== controller.generation) {
            resetStreamingTake();
            if (controller.disposed || generation !== controller.generation) return;
            busy = false;
            controller.finishing = false;
            releaseView();
            return;
          }
          try {
            text = await transcribeRecordedPcm();
          } catch (fallbackFailure) {
            resetStreamingTake();
            busy = false;
            controller.finishing = false;
            releaseView();
            const code = fallbackFailure && fallbackFailure.code;
            if (code === 'too-large') showToast(t('feedback.tooLarge'), 'error');
            else if (code === 'empty-audio') showToast(t('feedback.tooShort'));
            else showToast(t('feedback.failed', { message: fallbackFailure && fallbackFailure.message ? fallbackFailure.message : String(fallbackFailure) }), 'error');
            return;
          }
        } finally {
          abort = null;
        }
        resetStreamingTake();
        if (controller.disposed || generation !== controller.generation) return;
        if (typeof text !== 'string' || text === '') {
          busy = false;
          controller.finishing = false;
          releaseView();
          showToast(t('feedback.empty'));
          return;
        }
        await deliverTranscript(text, generation, inputActions, span, true);
      }

      async function deliverTranscript(text, generation, inputActions, span, withFlight) {
        if (generation !== controller.generation) return;
        if (withFlight) {
          const plan = planFlight({
            text,
            from: controller.releaseAnchorRect || overlayAnchorRect(),
            to: composerTargetRect(),
            reducedMotion: prefersReducedMotion(),
          });
          if (plan) {
            overlayFor('settling', false, 0);
            const completed = await playFlight(plan);
            if (!completed || controller.disposed || generation !== controller.generation) return;
          }
        }
        busy = false;
        controller.finishing = false;
        releaseView();
        if (generation !== controller.generation) return;
        const inserted = tryInsert(inputActions, text, span);
        if (inserted === 'failed') {
          showToast(t('feedback.conflict'), 'error');
          return;
        }
        if (controller.preferences.releaseAction === 'send') {
          await new Promise((resolve) => setTimeout(resolve, 0));
          try {
            if (inputActions && typeof inputActions.submit === 'function') inputActions.submit();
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

      function overlayAnchorRect() {
        if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null;
        const selectors = ['.bvi-overlay .bvi-live__text', '.bvi-overlay .bvi-live', '.bvi-overlay .bvi-status'];
        for (const selector of selectors) {
          let element;
          try {
            element = document.querySelector(selector);
          } catch {
            element = null;
          }
          if (!element || typeof element.getBoundingClientRect !== 'function') continue;
          const rect = usableRect(element.getBoundingClientRect());
          if (rect) return rect;
        }
        return null;
      }

      function composerTargetRect() {
        const element = editor() || controller.card;
        if (!element || typeof element.getBoundingClientRect !== 'function') return null;
        return usableRect(element.getBoundingClientRect());
      }

      /** Pin the final-line clone over the overlay and transform it onto the composer target. */
      function playFlight(plan) {
        return new Promise((resolve) => {
          if (!plan || controller.disposed || typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
            resolve(false);
            return;
          }
          let node;
          try {
            node = document.createElement('div');
          } catch {
            resolve(false);
            return;
          }
          node.className = 'bvi-flight';
          if (typeof node.setAttribute === 'function') node.setAttribute('aria-hidden', 'true');
          node.textContent = plan.text;
          node.style.position = 'fixed';
          node.style.left = plan.left + 'px';
          node.style.top = plan.top + 'px';
          node.style.width = plan.width + 'px';
          node.style.opacity = '1';
          let settled = false;
          let timer = 0;
          const settle = (completed) => {
            if (settled) return;
            settled = true;
            if (timer) { clearTimeout(timer); timer = 0; }
            flightCancel = null;
            try {
              if (typeof node.remove === 'function') node.remove();
              else if (node.parentNode && typeof node.parentNode.removeChild === 'function') node.parentNode.removeChild(node);
            } catch {
              /* the clone may already be detached */
            }
            resolve(completed);
          };
          const cancel = () => settle(false);
          flightCancel = cancel;
          try {
            document.body.appendChild(node);
          } catch {
            settle(false);
            return;
          }
          try { void node.offsetHeight; } catch { /* forcing a reflow is only a transition hint */ }
          node.style.transition = 'transform ' + plan.durationMs + 'ms ' + plan.easing + ', opacity ' + plan.durationMs + 'ms ' + plan.easing;
          node.style.transform = plan.transform;
          node.style.opacity = String(plan.opacity);
          if (typeof node.addEventListener === 'function') {
            node.addEventListener('transitionend', () => settle(true), { once: true });
          }
          timer = setTimeout(() => settle(true), FLIGHT_TIMEOUT_MS);
        });
      }

      async function beginHoldAttempt() {
        if (busy || controller.disposed) return;
        const state = await service.state(false);
        if (controller.disposed) return;
        if (!triggerActive() || (hold.phase !== 'pressing' && hold.phase !== 'recording')) return;
        if (!state) {
          hold = holdStart();
          keyHeld = false;
          showToast(t('feedback.unavailable'), 'error');
          return;
        }
        controller.preferences = readPreferences(state);
        controller.limits = readLimits(state);
        controller.useStreaming = captureModeFor({
          preferences: controller.preferences,
          state,
          liveSupported: liveCaptureSupported(),
        }) === 'stream';
        if (state.dependency && state.dependency.speechToText === false) {
          hold = holdStart();
          keyHeld = false;
          showToast(t('feedback.missingDependency'), 'error');
          return;
        }
        const ready = await ensureReady(state);
        if (!ready || controller.disposed) return;
        if (!triggerActive()) {
          busy = false;
          setHolding(false);
          releaseView();
          return;
        }
        await startRecording(controller.useStreaming);
      }

      /* ---------------- gesture + shortcut listeners ---------------- */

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
        const pointerType = typeof event.pointerType === 'string' && event.pointerType !== '' ? event.pointerType : 'mouse';
        if (!shouldStartPointerHold({ pointerType, editorFocused: editorFocused(), keyboardOpen: keyboardOpen() })) {
          scheduleGuardHint();
          return;
        }
        clearGuardHint();
        const pressed = holdStep(hold, { type: 'press', pointerId: event.pointerId, x: event.clientX, y: event.clientY }, controller.preferences);
        if (pressed.action === 'ignore') return;
        hold = pressed.state;
        pointerDown = true;
        controller.pointerType = pointerType;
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
        if (guardCandidate) {
          clearGuardHint();
          return;
        }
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
        if (guardCandidate) {
          clearGuardHint();
          return;
        }
        if (event.pointerId !== undefined && hold.pointerId !== null && event.pointerId !== hold.pointerId) return;
        pointerDown = false;
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
        const next = holdStep(hold, { type: 'release' });
        hold = next.state;
        if (next.action === 'finish') {
          stopRequested = true;
          if ((capture || live) && busy) void finish();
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
        clearGuardHint();
        pointerDown = false;
        const next = holdStep(hold, { type: 'cancel' });
        hold = next.state;
        if (next.action === 'cancel') void cancelCurrent({ silent: true });
        else setHolding(false);
      }

      function onKeyDown(event) {
        if (isEscape(event)) {
          if (keyHeld || (hold.phase === 'pressing' && holdTimer)) {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            keyHeld = false;
            if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
            const next = holdStep(hold, { type: 'cancel' });
            hold = next.state;
            if (next.action === 'cancel') {
              void cancelCurrent();
              showToast(t('feedback.cancelled'));
            } else {
              setHolding(false);
            }
            return;
          }
          if (hold.phase === 'recording' || hold.phase === 'cancel' || busy) {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            void cancelCurrent({ silent: true });
            showToast(t('feedback.cancelled'));
          }
          return;
        }
        if (matchesShortcut(event, controller.preferences.shortcut) !== true) return;
        if (shortcutAllowed(shortcutTargetFlags()) !== true) return;
        if (hold.phase !== 'idle' || busy || holdTimer) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        const pressed = holdStep(hold, { type: 'press', pointerId: 0, x: 0, y: 0 }, controller.preferences);
        if (pressed.action === 'ignore') return;
        hold = pressed.state;
        keyHeld = true;
        shortcutCode = event.code;
        controller.pointerType = 'keyboard';
        holdTimer = setTimeout(() => {
          holdTimer = 0;
          if (!keyHeld) return;
          const next = holdStep(hold, { type: 'hold' });
          hold = next.state;
          if (next.action === 'start') {
            setHolding(true);
            void beginHoldAttempt();
          }
        }, controller.preferences.holdDelayMs);
      }

      function onKeyUp(event) {
        if (!keyHeld) return;
        const code = typeof event.code === 'string' ? event.code : '';
        if (code !== shortcutCode && !isModifierCode(code)) return;
        keyHeld = false;
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
        const next = holdStep(hold, { type: 'release' });
        hold = next.state;
        if (next.action === 'finish') {
          stopRequested = true;
          if ((capture || live) && busy) void finish();
          return;
        }
        if (next.action === 'cancel') {
          void cancelCurrent({ silent: true });
          return;
        }
        if (next.action === 'abort') setHolding(false);
      }

      function onDocumentHidden() {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && (hold.phase === 'recording' || hold.phase === 'cancel')) {
          void cancelCurrent({ silent: true });
        }
      }

      function onWindowBlur() {
        if (hold.phase === 'recording' || hold.phase === 'cancel') {
          void cancelCurrent({ silent: true });
          return;
        }
        if (hold.phase === 'pressing') {
          keyHeld = false;
          pointerDown = false;
          if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
          clearGuardHint();
          hold = holdStart();
          setHolding(false);
        }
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
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('keyup', onKeyUp, true);
        document.addEventListener('visibilitychange', onDocumentHidden);
        controller.hintObserver = new MutationObserver(() => refreshHint());
        controller.hintObserver.observe(card, { childList: true, subtree: true, characterData: true });
        void service.state(false).then((state) => {
          if (controller.disposed) return;
          if (state) {
            controller.preferences = readPreferences(state);
            controller.limits = readLimits(state);
          }
          hintText = t('composerHint');
          refreshHint();
        });
      }

      function dispose() {
        if (controller.disposed) return;
        controller.disposed = true;
        resetStreamingTake();
        abortInFlight();
        cancelFlight();
        disposeCapture();
        clearTimers();
        clearGuardHint();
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
        document.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('keyup', onKeyUp, true);
        document.removeEventListener('visibilitychange', onDocumentHidden);
        if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
        releaseView();
      }

      return {
        attach,
        dispose,
        getLevel: () => (live ? live.amplitude() : capture ? capture.amplitude() : 0),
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
      const [view, setView] = useState({ visible: false, phase: 'idle', armed: false, progress: null, action: 'insert', statusText: '', cancelLabel: '', hint: '', liveText: '', onCancel: undefined });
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
            liveText: view.liveText,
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
      '.bvi-live{position:absolute;left:50%;top:48.5%;transform:translate(-50%,-50%);display:flex;align-items:flex-end;justify-content:center;width:min(86vw,980px);max-height:4.2em;overflow:hidden;pointer-events:none;opacity:0;transition:opacity 180ms ease}',
      '.bvi-live[data-visible="true"]{opacity:1}',
      '.bvi-live__text{color:#e8f2ff;font-size:clamp(16px,2.2vw,28px);line-height:1.4;letter-spacing:.02em;text-align:center;white-space:pre-wrap;word-break:break-word;text-shadow:0 0 16px rgba(120,180,255,.5),0 0 4px rgba(210,235,255,.4)}',
      '.bvi-overlay[data-state="cancel"] .bvi-live__text{color:#ffd9dc;text-shadow:0 0 16px rgba(255,90,100,.45)}',
      '.bvi-wave{position:absolute;left:50%;top:61.5%;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;gap:9px;height:48px;width:min(72vw,900px);mask-image:linear-gradient(90deg,transparent 0%,#000 9%,#000 91%,transparent 100%);-webkit-mask-image:linear-gradient(90deg,transparent 0%,#000 9%,#000 91%,transparent 100%)}',
      '.bvi-wave[data-live="false"]{opacity:.9}',
      '.bvi-bar{display:block;width:4px;height:12px;border-radius:2px;background:#dde8ff;box-shadow:0 0 9px rgba(160,205,255,.85);transition:height 90ms linear,background 160ms ease,box-shadow 160ms ease;flex:0 0 auto}',
      '.bvi-overlay[data-state="cancel"] .bvi-bar{background:#e06770;box-shadow:0 0 9px rgba(255,95,105,.75)}',
      '.bvi-overlay[data-state="preparing"] .bvi-wave,.bvi-overlay[data-state="transcribing"] .bvi-wave{opacity:.55}',
      '.bvi-overlay[data-state="transcribing"] .bvi-bar{animation:bvi-pulse 1.15s ease-in-out infinite}',
      '.bvi-overlay[data-state="transcribing"] .bvi-bar:nth-child(3n){animation-delay:.18s}',
      '.bvi-overlay[data-state="transcribing"] .bvi-bar:nth-child(3n+1){animation-delay:.36s}',
      '.bvi-overlay[data-state="settling"] .bvi-status,.bvi-overlay[data-state="settling"] .bvi-live,.bvi-overlay[data-state="settling"] .bvi-wave{opacity:0}',
      '.bvi-flight{position:fixed;z-index:9002;pointer-events:none;transform-origin:50% 50%;color:#eaf3ff;font-size:clamp(17px,2.6vw,32px);line-height:1.4;letter-spacing:.02em;text-align:center;white-space:pre-wrap;word-break:break-word;text-shadow:0 0 18px rgba(120,180,255,.55),0 0 5px rgba(210,235,255,.45);transition:transform 360ms cubic-bezier(.2,.8,.2,1),opacity 360ms cubic-bezier(.2,.8,.2,1);will-change:transform,opacity}',
      '@keyframes bvi-pulse{0%,100%{opacity:.5}50%{opacity:1}}',
      '.bvi-progress{position:absolute;left:50%;top:calc(38% + 46px);transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:8px;width:min(360px,64vw)}',
      '.bvi-progress__track{width:100%;height:3px;border-radius:2px;background:rgba(207,230,255,.22);overflow:hidden}',
      '.bvi-progress__fill{height:100%;border-radius:2px;background:#cfe6ff;transition:width 300ms ease}',
      '.bvi-progress__label{color:rgba(207,230,255,.82);font-size:12px;letter-spacing:.08em}',
      '.bvi-cancel{position:absolute;left:50%;bottom:12vh;transform:translateX(-50%);pointer-events:auto;appearance:none;border:1px solid rgba(207,230,255,.28);background:rgba(8,18,38,.28);color:rgba(207,230,255,.9);font-size:13px;letter-spacing:.06em;padding:7px 16px;border-radius:999px;cursor:pointer;backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}',
      '.bvi-overlay[data-state="cancel"] .bvi-cancel{border-color:rgba(255,160,165,.35);color:rgba(255,205,208,.92)}',
      '.bvi-toast{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 108px);transform:translateX(-50%);z-index:9001;pointer-events:none;max-width:min(520px,86vw);padding:10px 16px;border-radius:12px;background:var(--dsw-alias-bg-layer-2,#242426);color:var(--dsw-alias-label-primary,#f2f2f2);border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));box-shadow:0 10px 30px rgba(0,0,0,.35);font-size:13px;line-height:1.5;text-align:center}',
      '.bvi-toast[data-tone="error"]{border-color:var(--dsw-alias-state-error-primary,#e5484d);color:var(--dsw-alias-label-primary,#f2f2f2)}',
      '@media (max-width:520px){.bvi-wave{gap:6px;width:84vw}.bvi-bar{width:3px}.bvi-status{letter-spacing:.1em}.bvi-cancel{bottom:14vh}.bvi-live{width:90vw;top:48%}.bvi-live__text{font-size:15px}}',
      '@media (prefers-reduced-motion:reduce){.bvi-overlay__blue,.bvi-overlay__red,.bvi-status,.bvi-bar{transition:none}.bvi-overlay[data-state="transcribing"] .bvi-bar{animation:none}.bvi-live,.bvi-flight{transition:none}}',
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
      // gesture state machine
      holdStart,
      holdStep,
      // presentation helpers
      barCountFor,
      barHeight,
      encodeWav,
      encodeWavFromPcm16,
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
      setTestRuntime(ctx) { appCtx = ctx; },
      HoldToTalkOverlay,
      createRuntime,
      // v0.2: trigger guards, shortcut, streaming capture/session, flight animation
      DEFAULT_SHORTCUT,
      normalizeShortcut,
      shortcutComboAllowed,
      matchesShortcut,
      shortcutAllowed,
      isModifierCode,
      isVirtualKeyboardOpen,
      shouldStartPointerHold,
      captureModeFor,
      liveCaptureSupported,
      resampleFloat32,
      downsampleTo16k,
      floatToPcm16,
      pcm16ToFloat32,
      concatBytes,
      splitStreamingChunk,
      trimLiveText,
      usableRect,
      planFlight,
      prefersReducedMotion,
      StreamingSession,
      LIVE_SAMPLE_RATE,
      STREAM_CHUNK_MS,
      MAX_STREAM_CHUNK_BYTES,
      LIVE_TEXT_MAX_CHARS,
      FLIGHT_MS,
      FLIGHT_SCALE,
      FLIGHT_EASING,
    };
    return module.exports;
  },
});
