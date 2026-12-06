/**
 * Settings page of the better-voice-input bundle (browser half).
 *
 * A hand-authored lazy-CJS module: the Web shell evaluates this classic script, captures the
 * `window.__ModuleLoader__.load({ id, factory })` registration and calls the factory with
 * `require`. The plugin then registers the bundle's configuration page into the Plugins panel's
 * `plugins.bundle.config` slot (keyed by the root bundle package name, which is what the plugin
 * manager dispatches) and talks to the host service over the same-origin Connection routes under
 * `/api/better-voice-input`.
 *
 * Only `react` may be required: controls are written locally and styled with DSH theme tokens.
 * The whole page is self-fetching because `plugins.bundle.config` receives `{ view }` with no
 * `form`; the page's own `__bviTest` hooks exist for the Node smoke test.
 *
 * @module @ds-hu/dsh-bvi-service/lib/client
 */
window.__ModuleLoader__.load({
  id: '@ds-hu/dsh-bvi-service',
  factory: (require) => {
    const react = require('react');
    const h = react.createElement;
    const { useState, useEffect, useRef, useMemo, useCallback } = react;

    /** Locale namespace shared by the dictionaries in this file. */
    const NS = 'better-voice-input';
    /** Root bundle package name: the key of the `plugins.bundle.config` registration. */
    const BUNDLE = '@ds-hu/dsh-better-voice-input';
    /** Official bundle whose `speech-to-text` row provides `ctx.speechToText`. */
    const OFFICIAL_BUNDLE = '@deepseek-ai/dsh-experimental-voice-input-bundle';
    /** Same-origin API base served by this bundle's host row. */
    const API_BASE = '/api/better-voice-input';
    /** Poll interval while a local model is downloading/loading. */
    const POLL_MS = 1500;
    /** One browser request may not hang longer than this. */
    const REQUEST_TIMEOUT_MS = 20000;
    /** Normalized install phases that mean "work in progress". */
    const PREPARING_PHASE = 'preparing';
    /** Default keyboard shortcut, mirroring `defaultPreferences().shortcut` in core. */
    const DEFAULT_SHORTCUT = Object.freeze({ enabled: false, code: 'Space', ctrl: true, alt: false, shift: true, meta: false });
    /** `KeyboardEvent.code` values that cannot be a trigger by themselves. */
    const BARE_MODIFIER_CODES = new Set([
      'ShiftLeft',
      'ShiftRight',
      'ControlLeft',
      'ControlRight',
      'AltLeft',
      'AltRight',
      'MetaLeft',
      'MetaRight',
      'CapsLock',
      'Fn',
      'FnLock',
      'NumLock',
      'ScrollLock',
      'Symbol',
      'SymbolLock',
    ]);

    /* ================================================================ */
    /* dictionaries (zh is the default; en is the fallback)              */
    /* ================================================================ */

    const zh = {
      summary: '语音识别服务：云端 API 与本地模型设置',
      summaryState: '云端服务 {configured}/{cloud} 已配置，本地模型 {local} 个',
      loading: '正在读取服务状态…',
      retry: '重试',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      clear: '清除',
      cancel: '取消',
      errorLoad: '无法读取服务状态：{message}',
      errorAction: '操作失败：{message}',

      'dependency.title': '依赖状态',
      'dependency.ready': '官方语音识别服务已连接，可以正常使用。',
      'dependency.missing': '未检测到官方语音识别服务。请先在插件页启用官方实验性语音输入 bundle（experimental voice input）。',
      'dependency.open': '打开官方插件',
      'dependency.noProvider': '尚未注册任何识别服务。请启用本 bundle 的“更多语音识别模型 · 云端/本地”组件。',

      'selection.title': '默认服务',
      'selection.provider': '识别服务',
      'selection.language': '识别语言',
      'selection.none': '（无可选服务）',

      'language.auto': '自动检测',
      'language.zh': '中文',
      'language.en': '英语',
      'language.ja': '日语',
      'language.ko': '韩语',
      'language.yue': '粤语',
      'language.other': '{code}',

      'cloud.title': '云端识别服务',
      'cloud.hint': 'API Key 只保存在本机配置文件；识别时整段录音会上传到所选服务商。',
      'cloud.empty': '未安装云端服务组件。',
      'cloud.configured': '已配置',
      'cloud.unconfigured': '未配置',
      'cloud.secretPlaceholder': '未设置，粘贴新的 Key',
      'cloud.secretStored': '已保存 {masked}，留空则不修改',
      'cloud.clearSecret': '清除已保存的值',
      'cloud.envHint': '也可通过环境变量 {names} 提供（只读；此处保存的值优先）。',
      'cloud.docs': '接口文档',
      'cloud.useDefault': '使用默认值（{value}）',
      'cloud.required': '必填',
      'cloud.leaveBlank': '留空则使用默认值',
      'cloud.save': '保存此服务',
      'cloud.saved': '服务设置已保存',
      'cloud.selectHint': '从上面的列表选择一个服务进行配置。',
      'cloud.listHint': '选择服务后在下方配置；只有选中的服务会展开。',
      'cloud.optional': '可选',
      'cloud.optionalPlaceholder': '可选，留空即可',
      'cloud.streaming': '流式',

      'local.title': '本地识别模型',
      'local.hint': '模型文件下载到 DSH 数据目录，识别时音频不会离开本机。',
      'local.empty': '未安装本地模型组件。',
      'local.variant': '模型变体',
      'local.size': '约 {size}',
      'local.estimate': '预计磁盘 {disk}、内存 {memory}，首次准备约 {min}–{max} 分钟。',
      'local.phase.unprepared': '未下载',
      'local.phase.ready': '已就绪',
      'local.phase.standby': '已就绪（待唤醒）',
      'local.phase.waking': '唤醒中…',
      'local.phase.preparing': '准备中… {percent}%',
      'local.phase.preparingNoPercent': '准备中…',
      'local.phase.cancelled': '已取消',
      'local.phase.failed': '准备失败：{message}',
      'local.phase.unknown': '状态：{phase}',
      'local.download': '下载并准备',
      'local.retry': '重试',
      'local.cancel': '取消下载',
      'local.downloadSource': '下载源',
      'local.variantHint': '切换变体后需要重新准备模型。',
      'local.disabled': '官方语音识别服务未启用，本地模型暂不可用。',
      'local.noProvider': '本地模型组件未启用，无法执行准备。',
      'local.selectHint': '从上面的列表选择一个模型进行下载或切换。',
      'local.listHint': '选择模型后在下方查看变体、下载与进度；只有选中的模型会展开。',
      'local.streaming': '流式',
      'local.installed': '已安装',

      'preferences.title': '交互偏好',
      'preferences.releaseAction': '松手后',
      'preferences.release.insert': '插入到输入框',
      'preferences.release.send': '直接发送',
      'preferences.holdDelay': '长按触发时长（毫秒）',
      'preferences.cancelDistance': '上滑取消距离（像素）',
      'preferences.composerHintLabel': '显示“发消息或按住说话”提示',
      'preferences.hintDismissed': '首次使用提示已隐藏',
      'preferences.hintVisible': '首次使用提示将显示',
      'preferences.resetHint': '重置首次使用提示',
      'preferences.hintReset': '首次使用提示已重置',
      'preferences.save': '保存偏好',
      'preferences.saved': '偏好已保存',
      'preferences.current': '{value} 毫秒',
      'preferences.streaming': '实时显示识别文字',
      'preferences.streamingHint': '录音时在浮层实时显示累积的识别结果；所选服务不支持流式时仍使用整段识别。',
      'preferences.streamingUnsupported': '当前默认服务未声明流式能力，开启后仍会退回整段识别。',

      'shortcut.title': '快捷键',
      'shortcut.hint': '点击“录制组合键”后按下要使用的组合（按住开始说话，松开结束，Esc 取消）；设置页聚焦时不会触发输入组件。',
      'shortcut.enabled': '启用键盘快捷键',
      'shortcut.record': '录制组合键',
      'shortcut.recording': '按下组合键…（Esc 取消）',
      'shortcut.current': '当前快捷键：{label}',
      'shortcut.unset': '尚未设置',
      'shortcut.disabledHint': '快捷键未启用',
      'shortcut.clear': '清除',
      'shortcut.save': '保存快捷键',
      'shortcut.saved': '快捷键已保存',
      'shortcut.errorModifier': '不能只用修饰键，请再按一个字母、数字或 F1–F12。',
      'shortcut.errorBare': '没有 Ctrl/Alt/Meta 时只能使用 F1–F12 作为快捷键。',

      'notes.title': '说明',
      'notes.cloudAudio': '云端服务：识别时整段录音会发送到所选服务商；密钥只保存在本机。',
      'notes.localAudio': '本地模型：录音在本机进程内识别，不会上传。',
      'notes.dependency': '本插件依赖官方实验性语音输入 bundle 提供的语音识别服务，且不会重复插入官方组件。',
      'notes.storage': '设置保存在 DSH 数据目录的 better-voice-input/config.json（目录权限 0700、文件 0600）；浏览器只能看到掩码后的密钥。',
      'notes.api': '浏览器通过同源、经 Connection 鉴权的 /api/better-voice-input 接口访问宿主服务。',
      'notes.delete': '卸载本地模型：删除数据目录下 better-voice-input/models 中对应模型的目录即可。',
    };

    const en = {
      summary: 'Speech service: cloud APIs and local models',
      summaryState: 'Cloud services {configured}/{cloud} configured, {local} local model(s)',
      loading: 'Loading service state…',
      retry: 'Retry',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      clear: 'Clear',
      cancel: 'Cancel',
      errorLoad: 'Could not read the service state: {message}',
      errorAction: 'Action failed: {message}',

      'dependency.title': 'Dependency',
      'dependency.ready': 'The official speech-to-text service is connected.',
      'dependency.missing': 'The official speech-to-text service is missing. Enable the official experimental voice input bundle in Plugins first.',
      'dependency.open': 'Open the official plugin',
      'dependency.noProvider': 'No recognizer is registered yet. Enable this bundle’s “More speech models · cloud/local” components.',

      'selection.title': 'Default recognizer',
      'selection.provider': 'Recognizer',
      'selection.language': 'Language',
      'selection.none': '(no recognizer)',

      'language.auto': 'Auto-detect',
      'language.zh': 'Chinese',
      'language.en': 'English',
      'language.ja': 'Japanese',
      'language.ko': 'Korean',
      'language.yue': 'Cantonese',
      'language.other': '{code}',

      'cloud.title': 'Cloud recognizers',
      'cloud.hint': 'API keys stay in this machine’s configuration file; the whole recording is uploaded to the selected vendor when you dictate.',
      'cloud.empty': 'The cloud component is not installed.',
      'cloud.configured': 'Configured',
      'cloud.unconfigured': 'Not configured',
      'cloud.secretPlaceholder': 'Not set; paste a new key',
      'cloud.secretStored': 'Saved {masked}; leave blank to keep it',
      'cloud.clearSecret': 'Clear the saved value',
      'cloud.envHint': 'Can also be provided by {names} (read-only; saved values win).',
      'cloud.docs': 'API docs',
      'cloud.useDefault': 'Use the default ({value})',
      'cloud.required': 'Required',
      'cloud.leaveBlank': 'Leave blank to use the default',
      'cloud.save': 'Save this service',
      'cloud.saved': 'Service settings saved',
      'cloud.selectHint': 'Pick a service above to configure it.',
      'cloud.listHint': 'Pick a service, then configure it below; only the selected one expands.',
      'cloud.optional': 'Optional',
      'cloud.optionalPlaceholder': 'Optional; leave blank',
      'cloud.streaming': 'Live',

      'local.title': 'Local models',
      'local.hint': 'Models download into the DSH data directory; audio never leaves this machine.',
      'local.empty': 'The local component is not installed.',
      'local.variant': 'Model variant',
      'local.size': '~{size}',
      'local.estimate': 'About {disk} disk, {memory} memory, roughly {min}–{max} minutes to prepare the first time.',
      'local.phase.unprepared': 'Not downloaded',
      'local.phase.ready': 'Ready',
      'local.phase.standby': 'Ready (standby)',
      'local.phase.waking': 'Waking…',
      'local.phase.preparing': 'Preparing… {percent}%',
      'local.phase.preparingNoPercent': 'Preparing…',
      'local.phase.cancelled': 'Cancelled',
      'local.phase.failed': 'Preparation failed: {message}',
      'local.phase.unknown': 'State: {phase}',
      'local.download': 'Download and prepare',
      'local.retry': 'Retry',
      'local.cancel': 'Cancel download',
      'local.downloadSource': 'Download source',
      'local.variantHint': 'Switching variants requires preparing the model again.',
      'local.disabled': 'The official speech-to-text service is disabled, so local models are unavailable.',
      'local.noProvider': 'The local component is not enabled, so preparation cannot run.',
      'local.selectHint': 'Pick a model above to download it or switch variants.',
      'local.listHint': 'Pick a model, then review variants, download and progress below; only the selected one expands.',
      'local.streaming': 'Live',
      'local.installed': 'Installed',

      'preferences.title': 'Composer behaviour',
      'preferences.releaseAction': 'On release',
      'preferences.release.insert': 'Insert into the draft',
      'preferences.release.send': 'Send immediately',
      'preferences.holdDelay': 'Hold delay (ms)',
      'preferences.cancelDistance': 'Slide-up cancel distance (px)',
      'preferences.composerHintLabel': 'Show the “Message, or hold to talk” hint',
      'preferences.hintDismissed': 'The first-use hint is dismissed',
      'preferences.hintVisible': 'The first-use hint will be shown',
      'preferences.resetHint': 'Reset the first-use hint',
      'preferences.hintReset': 'First-use hint reset',
      'preferences.save': 'Save preferences',
      'preferences.saved': 'Preferences saved',
      'preferences.current': '{value} ms',
      'preferences.streaming': 'Show live recognition text',
      'preferences.streamingHint': 'While recording, show the cumulative transcript in the overlay; services without streaming still use whole-recording recognition.',
      'preferences.streamingUnsupported': 'The selected service does not declare live streaming, so whole-recording recognition is used.',

      'shortcut.title': 'Keyboard shortcut',
      'shortcut.hint': 'Click “Record shortcut”, then press the combination to use (hold to talk, release to stop, Esc cancels); it never fires while the settings page has focus.',
      'shortcut.enabled': 'Enable the keyboard shortcut',
      'shortcut.record': 'Record shortcut',
      'shortcut.recording': 'Press the combination… (Esc cancels)',
      'shortcut.current': 'Current shortcut: {label}',
      'shortcut.unset': 'Not set',
      'shortcut.disabledHint': 'Shortcut disabled',
      'shortcut.clear': 'Clear',
      'shortcut.save': 'Save shortcut',
      'shortcut.saved': 'Shortcut saved',
      'shortcut.errorModifier': 'A modifier alone cannot be a shortcut; also press a letter, digit or F1–F12.',
      'shortcut.errorBare': 'Without Ctrl/Alt/Meta only F1–F12 can be a shortcut.',

      'notes.title': 'Notes',
      'notes.cloudAudio': 'Cloud services: the whole recording is sent to the selected vendor; keys stay on this machine.',
      'notes.localAudio': 'Local models: recognition runs in a local process; nothing is uploaded.',
      'notes.dependency': 'This plugin depends on the official experimental speech-to-text service and never inserts the official rows again.',
      'notes.storage': 'Settings live in better-voice-input/config.json under the DSH data directory (directory 0700, file 0600); the browser only ever sees masked keys.',
      'notes.api': 'The browser reaches the host through the same-origin, Connection-authenticated /api/better-voice-input API.',
      'notes.delete': 'To uninstall a local model, delete its directory under better-voice-input/models in the data directory.',
    };

    /* ================================================================ */
    /* module runtime                                                    */
    /* ================================================================ */

    /** Current browser plugin context (locale lookups, official-plugin navigation). */
    let appCtx = null;
    /** Translator installed by `ctx.locale.bind(NS)`; dictionary fallback until then. */
    let translate = null;
    /** Last `/state` payload; the summary view renders from it without fetching. */
    let lastState = null;
    /** The stylesheet node this module owns. */
    let cssTag = null;
    /** Intervals/timeouts this module owns, cleared on plugin disposal. */
    const timers = new Set();
    /** Fetch controllers this module owns, aborted on plugin disposal. */
    const liveRequests = new Set();

    /**
     * @param {string} template - dictionary template.
     * @param {Record<string, unknown>} [params] - `{name}` placeholders.
     * @returns {string} interpolated text.
     */
    function interpolate(template, params) {
      let out = template;
      if (params !== undefined && params !== null) {
        for (const name of Object.keys(params)) out = out.split('{' + name + '}').join(String(params[name]));
      }
      return out;
    }

    /** @returns {'zh'|'en'} the active display language (zh is the bundle default). */
    function currentLang() {
      try {
        const locale = appCtx !== null ? appCtx.locale : null;
        const snapshot = locale !== null && locale !== undefined && typeof locale.getLocale === 'function' ? locale.getLocale() : null;
        const active = snapshot !== null && snapshot !== undefined && typeof snapshot.active === 'string' ? snapshot.active : 'zh';
        return active.toLowerCase().startsWith('en') ? 'en' : 'zh';
      } catch {
        return 'zh';
      }
    }

    /**
     * @param {string} key - dictionary key.
     * @param {Record<string, unknown>} [params] - placeholders.
     * @returns {string} translated text, falling back through en to the key itself.
     */
    function fallbackTranslate(key, params) {
      const language = currentLang();
      const active = language === 'en' ? en : zh;
      const template = Object.prototype.hasOwnProperty.call(active, key) ? active[key] : Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : key;
      return interpolate(template, params);
    }

    /**
     * @param {string} key - dictionary key.
     * @param {Record<string, unknown>} [params] - placeholders.
     * @returns {string} translated text.
     */
    function t(key, params) {
      const translator = translate;
      if (typeof translator === 'function') {
        try {
          return translator(key, params);
        } catch {
          /* fall through to the local dictionaries */
        }
      }
      return fallbackTranslate(key, params);
    }

    /**
     * @param {{ zh?: string, en?: string }} label - localized catalog label.
     * @returns {string} the label in the active language.
     */
    function localize(label) {
      if (label === null || typeof label !== 'object') return '';
      if (currentLang() === 'en') return label.en || label.zh || '';
      return label.zh || label.en || '';
    }

    /**
     * @param {string} code - provider language code.
     * @param {(key: string, params?: Record<string, unknown>) => string} translateFn - translator.
     * @returns {string} human-readable language name.
     */
    function languageLabel(code, translateFn) {
      const key = 'language.' + code;
      const translated = translateFn(key);
      return translated === key ? translateFn('language.other', { code }) : translated;
    }

    /**
     * @param {unknown} value - byte count.
     * @returns {string} human-readable byte size, or `''` when not a number.
     */
    function formatBytes(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let size = value;
      let unit = 0;
      while (size >= 1024 && unit < units.length - 1) {
        size /= 1024;
        unit += 1;
      }
      const digits = unit === 0 || size >= 10 ? 0 : 1;
      return size.toFixed(digits) + ' ' + units[unit];
    }

    /**
     * @param {unknown} estimate - local catalog setup estimate.
     * @param {(key: string, params?: Record<string, unknown>) => string} translateFn - translator.
     * @returns {string} one-line setup estimate, or `''`.
     */
    function estimateText(estimate, translateFn) {
      if (estimate === null || typeof estimate !== 'object') return '';
      const disk = formatBytes(estimate.recommendedDiskBytes);
      const memory = formatBytes(estimate.expectedMemoryBytes);
      const min = typeof estimate.minimumMinutes === 'number' ? String(estimate.minimumMinutes) : '?';
      const max = typeof estimate.maximumMinutes === 'number' ? String(estimate.maximumMinutes) : '?';
      if (disk === '' && memory === '') return '';
      return translateFn('local.estimate', { disk: disk || '—', memory: memory || '—', min, max });
    }

    /**
     * @param {{ enabled?: boolean, code?: string, ctrl?: boolean, alt?: boolean, shift?: boolean, meta?: boolean }} shortcut - draft shortcut.
     * @returns {{ enabled: boolean, code: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean }} complete, defensive copy.
     */
    function normalizeShortcut(shortcut) {
      const source = shortcut !== null && typeof shortcut === 'object' ? shortcut : {};
      return {
        enabled: source.enabled === true,
        code: typeof source.code === 'string' ? source.code : '',
        ctrl: source.ctrl === true,
        alt: source.alt === true,
        shift: source.shift === true,
        meta: source.meta === true,
      };
    }

    /**
     * @param {string} code - `KeyboardEvent.code` value.
     * @returns {string} short human label (`KeyV` → `V`, `Digit1` → `1`, `Space` stays).
     */
    function shortcutCodeLabel(code) {
      if (/^Key[A-Z]$/u.test(code)) return code.slice(3);
      if (/^Digit[0-9]$/u.test(code)) return code.slice(5);
      if (code === 'Escape') return 'Esc';
      if (code === 'Space') return 'Space';
      return code;
    }

    /**
     * @param {unknown} shortcut - candidate shortcut.
     * @returns {string} display label such as `Ctrl+Shift+Space`, or `''` when empty.
     */
    function shortcutLabel(shortcut) {
      const normalized = normalizeShortcut(shortcut);
      if (normalized.code === '') return '';
      const parts = [];
      if (normalized.ctrl) parts.push('Ctrl');
      if (normalized.alt) parts.push('Alt');
      if (normalized.shift) parts.push('Shift');
      if (normalized.meta) parts.push('Meta');
      parts.push(shortcutCodeLabel(normalized.code));
      return parts.join('+');
    }

    /**
     * Mirror the core shortcut validation so the recorder rejects bad combinations before saving.
     * @param {{ code?: string, ctrl?: boolean, alt?: boolean, shift?: boolean, meta?: boolean }} shortcut - candidate.
     * @returns {''|'modifier'|'bare'} a dictionary error key suffix, or `''` when valid.
     */
    function shortcutProblem(shortcut) {
      const normalized = normalizeShortcut(shortcut);
      if (!/^[A-Za-z0-9]{1,32}$/u.test(normalized.code)) return 'modifier';
      if (BARE_MODIFIER_CODES.has(normalized.code)) return 'modifier';
      if (!normalized.ctrl && !normalized.alt && !normalized.meta && !/^F(?:[1-9]|1[0-2])$/u.test(normalized.code)) {
        return 'bare';
      }
      return '';
    }

    /**
     * @param {any} event - React keyboard event.
     * @returns {{ enabled: boolean, code: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean }} candidate shortcut.
     */
    function shortcutFromEvent(event) {
      return {
        enabled: true,
        code: typeof event.code === 'string' ? event.code : '',
        ctrl: event.ctrlKey === true,
        alt: event.altKey === true,
        shift: event.shiftKey === true,
        meta: event.metaKey === true,
      };
    }

    /**
     * @param {{ phase?: string, progress?: number, error?: string }} install - normalized preparation state.
     * @param {(key: string, params?: Record<string, unknown>) => string} translateFn - translator.
     * @returns {string} status copy for the install state.
     */
    function phaseText(install, translateFn) {
      const phase = install !== null && typeof install === 'object' && typeof install.phase === 'string' ? install.phase : 'ready';
      if (phase === PREPARING_PHASE) {
        return typeof install.progress === 'number'
          ? translateFn('local.phase.preparing', { percent: install.progress })
          : translateFn('local.phase.preparingNoPercent');
      }
      const known = {
        unprepared: 'local.phase.unprepared',
        ready: 'local.phase.ready',
        standby: 'local.phase.standby',
        waking: 'local.phase.waking',
        cancelled: 'local.phase.cancelled',
      };
      if (Object.prototype.hasOwnProperty.call(known, phase)) return translateFn(known[phase]);
      if (phase === 'failed') return translateFn('local.phase.failed', { message: typeof install.error === 'string' && install.error !== '' ? install.error : '—' });
      return translateFn('local.phase.unknown', { phase });
    }

    /**
     * @param {{ phase?: string }} install - normalized preparation state.
     * @returns {boolean} whether preparation is in flight.
     */
    function installBusy(install) {
      return install !== null && typeof install === 'object' && install.phase === PREPARING_PHASE;
    }

    /**
     * @param {unknown} failure - thrown fetch/response value.
     * @returns {string} readable, already-translated-enough detail.
     */
    function failureText(failure) {
      if (failure !== null && typeof failure === 'object' && typeof failure.message === 'string' && failure.message !== '') {
        return failure.message;
      }
      return String(failure);
    }

    /* ================================================================ */
    /* service HTTP client                                               */
    /* ================================================================ */

    /**
     * One same-origin JSON call against the host service.
     * @param {string} path - route below `API_BASE`.
     * @param {{ method?: string, body?: unknown }} [options] - request options.
     * @returns {Promise<any>} decoded JSON payload.
     */
    async function serviceFetch(path, options) {
      const opts = options !== null && typeof options === 'object' ? options : {};
      const controller = new AbortController();
      liveRequests.add(controller);
      const timer = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          /* the controller can only abort once */
        }
      }, REQUEST_TIMEOUT_MS);
      timers.add(timer);
      try {
        const request = {
          method: typeof opts.method === 'string' ? opts.method : 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          signal: controller.signal,
        };
        if (opts.body !== undefined) {
          request.headers['content-type'] = 'application/json';
          request.body = JSON.stringify(opts.body);
        }
        const response = await fetch(API_BASE + path, request);
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload === null || payload.ok === false) {
          const message = payload !== null && typeof payload.message === 'string' ? payload.message : 'HTTP ' + response.status;
          const failure = new Error(message);
          failure.status = response.status;
          failure.code = payload !== null && typeof payload.code === 'string' ? payload.code : 'http';
          throw failure;
        }
        return payload;
      } finally {
        clearTimeout(timer);
        timers.delete(timer);
        liveRequests.delete(controller);
      }
    }

    /**
     * @param {string} path - route below `API_BASE`.
     * @param {unknown} body - JSON body.
     * @returns {Promise<any>} decoded JSON payload.
     */
    function servicePost(path, body) {
      return serviceFetch(path, { method: 'POST', body });
    }

    /* ================================================================ */
    /* stylesheet + official-plugin navigation                           */
    /* ================================================================ */

    const CSS_TEXT = [
      '.bvi-root{display:flex;flex-direction:column;gap:12px;color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);font-size:13px;line-height:1.5}',
      '.bvi-section-title{margin:0;font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.bvi-card{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-card-fill)}',
      '.bvi-card--flat{background:transparent}',
      '.bvi-card__title{margin:0;font-size:13px;font-weight:600}',
      '.bvi-row{display:flex;align-items:flex-start;gap:10px}',
      '.bvi-row--between{justify-content:space-between;align-items:center}',
      '.bvi-grow{flex:1 1 auto;min-width:0}',
      '.bvi-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.bvi-dot{width:8px;height:8px;border-radius:50%;margin-top:6px;flex:0 0 auto}',
      '.bvi-dot--ok{background:var(--dsw-alias-state-success-primary)}',
      '.bvi-dot--bad{background:var(--dsw-alias-state-error-primary)}',
      '.bvi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}',
      '.bvi-field{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.bvi-field__label{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.bvi-input,.bvi-select{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit}',
      '.bvi-input:focus,.bvi-select:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}',
      '.bvi-input-row{display:flex;gap:6px;align-items:center}',
      '.bvi-button{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border:1px solid transparent;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer}',
      '.bvi-button:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.bvi-button:disabled{opacity:.5;cursor:default}',
      '.bvi-button--ghost{background:transparent;border-color:var(--dsw-alias-border-l2)}',
      '.bvi-badge{display:inline-flex;align-items:center;padding:1px 8px;border-radius:var(--dsw-radius-xs);font-size:11px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}',
      '.bvi-badge--ok{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}',
      '.bvi-label-row{display:flex;align-items:center;gap:8px;font-weight:600}',
      '.bvi-required{color:var(--dsw-alias-state-error-primary);font-size:11px;font-weight:400}',
      '.bvi-progress{display:flex;align-items:center;gap:8px}',
      '.bvi-progress__track{flex:1 1 auto;height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}',
      '.bvi-progress__fill{height:100%;background:var(--dsw-alias-brand-primary);transition:width .2s ease}',
      '.bvi-progress__label{font-size:11px;color:var(--dsw-alias-label-secondary);min-width:40px;text-align:right}',
      '.bvi-notice{padding:8px 12px;border-radius:var(--dsw-radius-sm);font-size:12px}',
      '.bvi-notice--ok{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-success-primary)}',
      '.bvi-notice--error{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary)}',
      '.bvi-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
      '.bvi-list{display:flex;flex-direction:column;gap:10px;margin:0;padding:0;list-style:none}',
      '.bvi-range-row{display:flex;align-items:center;gap:10px}',
      '.bvi-range-row input[type="range"]{flex:1 1 auto}',
      '.bvi-range-value{min-width:72px;text-align:right;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.bvi-check{display:flex;align-items:center;gap:8px}',
      '.bvi-summary{color:var(--dsw-alias-label-secondary)}',
      '.bvi-link{color:var(--dsw-alias-brand-primary);text-decoration:none}',
      '.bvi-link:hover{text-decoration:underline}',
      '.bvi-break{word-break:break-all}',
      '.bvi-md-list{display:flex;flex-direction:column;margin:0;padding:0;list-style:none;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);overflow:hidden}',
      '.bvi-md-list > li{margin:0;padding:0;list-style:none}',
      '.bvi-md-item{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:8px 10px;border:0;border-bottom:1px solid var(--dsw-alias-border-l2);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
      '.bvi-md-list > li:last-child .bvi-md-item{border-bottom:0}',
      '.bvi-md-item:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.bvi-md-item--active{background:var(--dsw-alias-interactive-bg-hover)}',
      '.bvi-md-item__name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.bvi-md-item__chevron{flex:0 0 auto;color:var(--dsw-alias-label-secondary);font-size:14px}',
      '.bvi-badge--stream{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.bvi-optional{color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:400}',
      '.bvi-recorder{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.bvi-recorder--active{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.bvi-shortcut-label{color:var(--dsw-alias-label-primary);font-size:12px}',
      '.bvi-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px}',
    ].join('\n');

    /**
     * Inject the module stylesheet; the disposer removes it.
     * @returns {() => void} stylesheet disposer.
     */
    function mountCss() {
      if (typeof document === 'undefined' || document === null || document.head === null || document.head === undefined) {
        return () => {};
      }
      const tag = document.createElement('style');
      tag.setAttribute('data-plugin', BUNDLE);
      tag.textContent = CSS_TEXT;
      document.head.appendChild(tag);
      cssTag = tag;
      return () => {
        try {
          tag.remove();
        } catch {
          /* the shell may already have reclaimed the node */
        }
        if (cssTag === tag) cssTag = null;
      };
    }

    /** Open the official dependency's bundle page in the Plugins panel. */
    function openOfficialBundle() {
      try {
        const navigation = appCtx !== null ? appCtx.get('pluginNavigation') : undefined;
        if (navigation !== null && navigation !== undefined && typeof navigation.openBundle === 'function') {
          navigation.openBundle(OFFICIAL_BUNDLE);
        }
      } catch {
        /* navigation is optional (e.g. the Plugins panel is not composed) */
      }
    }

    /** Clear every timer and abort every in-flight request owned by this module. */
    function disposeRuntime() {
      for (const timer of timers) {
        clearTimeout(timer);
        clearInterval(timer);
      }
      timers.clear();
      for (const controller of liveRequests) {
        try {
          controller.abort();
        } catch {
          /* an aborted controller cannot fail twice */
        }
      }
      liveRequests.clear();
    }

    /* ================================================================ */
    /* hooks                                                             */
    /* ================================================================ */

    /**
     * Load `/state` once, poll while a local model prepares and expose a mutation runner.
     * @param {(key: string, params?: Record<string, unknown>) => string} translateFn - translator.
     * @returns {{ state: any, error: string, notice: any, busy: string, reload: () => Promise<void>, run: (key: string, action: () => Promise<any>, successKey?: string) => Promise<void> }} page data.
     */
    function useServiceState(translateFn) {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState(null);
      const [busy, setBusy] = useState('');
      const translateRef = useRef(translateFn);
      translateRef.current = translateFn;
      const loadRef = useRef(null);

      const applyState = useCallback((payload) => {
        if (payload === null || typeof payload !== 'object' || payload.ok === false) return;
        lastState = payload;
        setState(payload);
        setError('');
      }, []);

      const load = useCallback(
        async (quiet) => {
          try {
            applyState(await serviceFetch('/state'));
          } catch (failure) {
            if (quiet !== true) setError(translateRef.current('errorLoad', { message: failureText(failure) }));
          }
        },
        [applyState],
      );
      loadRef.current = load;

      useEffect(() => {
        void load(false);
      }, [load]);

      const preparing = state !== null && Array.isArray(state.local) && state.local.some((entry) => installBusy(entry.install));
      useEffect(() => {
        if (!preparing) return undefined;
        const timer = setInterval(() => {
          void loadRef.current(true);
        }, POLL_MS);
        timers.add(timer);
        return () => {
          clearInterval(timer);
          timers.delete(timer);
        };
      }, [preparing]);

      const run = useCallback(
        async (key, action, successKey) => {
          setBusy(key);
          setNotice(null);
          try {
            const payload = await action();
            if (payload !== null && typeof payload === 'object' && Array.isArray(payload.cloud) && Array.isArray(payload.local)) {
              applyState(payload);
            }
            setNotice({ kind: 'ok', text: translateRef.current(successKey !== undefined ? successKey : 'saved') });
          } catch (failure) {
            setNotice({ kind: 'error', text: translateRef.current('errorAction', { message: failureText(failure) }) });
          } finally {
            setBusy('');
          }
        },
        [applyState],
      );

      return { state, error, notice, busy, reload: load, run };
    }

    /* ================================================================ */
    /* sections                                                          */
    /* ================================================================ */

    /**
     * @param {{ state: any, t: Function }} props - dependency facts.
     * @returns {any} dependency card.
     */
    function DependencySection(props) {
      const { state } = props;
      const translateFn = props.t;
      const ready = Boolean(state.dependency && state.dependency.speechToText);
      return h(
        'section',
        { className: 'bvi-card', 'data-bvi': 'dependency' },
        h(
          'div',
          { className: 'bvi-row' },
          h('span', { className: 'bvi-dot ' + (ready ? 'bvi-dot--ok' : 'bvi-dot--bad'), 'aria-hidden': 'true' }),
          h(
            'div',
            { className: 'bvi-grow' },
            h('h4', { className: 'bvi-card__title' }, translateFn('dependency.title')),
            h('p', { className: 'bvi-hint' }, ready ? translateFn('dependency.ready') : translateFn('dependency.missing')),
          ),
        ),
        !ready
          ? h(
              'div',
              { className: 'bvi-actions' },
              h('button', { type: 'button', className: 'bvi-button bvi-button--ghost', onClick: () => openOfficialBundle() }, translateFn('dependency.open')),
            )
          : null,
        ready && Array.isArray(state.providers) && state.providers.length === 0
          ? h('p', { className: 'bvi-hint' }, translateFn('dependency.noProvider'))
          : null,
      );
    }

    /**
     * @param {{ state: any, t: Function, busy: string, onSelect: Function }} props - selection facts and callback.
     * @returns {any} default-recognizer card.
     */
    function SelectionSection(props) {
      const { state, busy, onSelect } = props;
      const translateFn = props.t;
      const ready = Boolean(state.dependency && state.dependency.speechToText);
      if (!ready) return null;
      const providers = Array.isArray(state.providers) ? state.providers : [];
      const selection = state.selection !== null && typeof state.selection === 'object' ? state.selection : {};
      const selectedId = typeof selection.providerId === 'string' ? selection.providerId : '';
      const selected = providers.find((provider) => provider.id === selectedId) || providers[0];
      const languages = selected !== undefined && Array.isArray(selected.languages) ? selected.languages : [];
      const language = typeof selection.language === 'string' && selection.language !== '' ? selection.language : 'auto';
      const disabled = busy !== '' || providers.length === 0;
      return h(
        'section',
        { className: 'bvi-card', 'data-bvi': 'selection' },
        h('h4', { className: 'bvi-card__title' }, translateFn('selection.title')),
        h(
          'div',
          { className: 'bvi-grid' },
          h(
            'label',
            { className: 'bvi-field' },
            h('span', { className: 'bvi-field__label' }, translateFn('selection.provider')),
            h(
              'select',
              {
                className: 'bvi-select',
                'data-bvi': 'provider-select',
                value: selected !== undefined ? selected.id : '',
                disabled,
                onChange: (event) => {
                  const providerId = event.target.value;
                  const provider = providers.find((entry) => entry.id === providerId);
                  const nextLanguage = provider !== undefined && Array.isArray(provider.languages) && provider.languages.includes(language)
                    ? language
                    : provider !== undefined && Array.isArray(provider.languages) && provider.languages.length > 0
                      ? provider.languages[0]
                      : 'auto';
                  void onSelect(providerId, nextLanguage);
                },
              },
              providers.length === 0
                ? h('option', { value: '' }, translateFn('selection.none'))
                : providers.map((provider) => h('option', { key: provider.id, value: provider.id }, provider.name)),
            ),
          ),
          h(
            'label',
            { className: 'bvi-field' },
            h('span', { className: 'bvi-field__label' }, translateFn('selection.language')),
            h(
              'select',
              {
                className: 'bvi-select',
                'data-bvi': 'language-select',
                value: language,
                disabled: disabled || languages.length === 0,
                onChange: (event) => void onSelect(selected !== undefined ? selected.id : selectedId, event.target.value),
              },
              languages.length === 0
                ? h('option', { value: 'auto' }, languageLabel('auto', translateFn))
                : languages.map((code) => h('option', { key: code, value: code }, languageLabel(code, translateFn))),
            ),
          ),
        ),
      );
    }

    /**
     * @param {{ provider: any, settings: any, t: Function, busy: string, onSave: Function }} props - one cloud vendor.
     * @returns {any} cloud provider card.
     */
    function CloudCard(props) {
      const { provider, settings, busy, onSave } = props;
      const translateFn = props.t;
      const fields = Array.isArray(provider.fields) ? provider.fields : [];
      // `settings` may be absent while the page renders a selection whose state has not loaded the
      // vendor entry yet (or in tests); memoize the empty fallback so the draft effect cannot loop.
      const savedFields = useMemo(() => {
        if (settings !== null && typeof settings === 'object' && settings.fields !== null && typeof settings.fields === 'object') {
          return settings.fields;
        }
        return {};
      }, [settings]);
      const baseDraft = useMemo(() => {
        const draft = {};
        for (const field of fields) {
          const saved = typeof savedFields[field.key] === 'string' ? savedFields[field.key] : '';
          draft[field.key] = field.type === 'secret' ? '' : saved !== '' ? saved : typeof field.default === 'string' ? field.default : '';
        }
        return draft;
      }, [fields, savedFields]);
      const [draft, setDraft] = useState(baseDraft);
      const [cleared, setCleared] = useState({});
      useEffect(() => {
        setDraft(baseDraft);
        setCleared({});
      }, [baseDraft]);
      const cardBusy = busy === 'cloud:' + provider.id;
      const envNames = [];
      for (const name of Array.isArray(provider.env) ? provider.env : []) if (!envNames.includes(name)) envNames.push(name);
      for (const field of fields) if (typeof field.env === 'string' && !envNames.includes(field.env)) envNames.push(field.env);
      const dirtyFields = fields.filter((field) => {
        const saved = typeof savedFields[field.key] === 'string' ? savedFields[field.key] : '';
        if (field.type === 'secret') return draft[field.key] !== '' || cleared[field.key] === true;
        const base = saved !== '' ? saved : typeof field.default === 'string' ? field.default : '';
        return draft[field.key] !== base;
      });
      const save = () => {
        const values = {};
        for (const field of dirtyFields) {
          if (field.type === 'secret') {
            if (cleared[field.key] === true) values[field.key] = { clear: true };
            else if (draft[field.key] !== '') values[field.key] = draft[field.key];
          } else {
            values[field.key] = draft[field.key];
          }
        }
        void onSave(provider.id, values);
      };
      return h(
        'div',
        { className: 'bvi-card', 'data-bvi': 'cloud-card', 'data-provider': provider.id },
        h(
          'div',
          { className: 'bvi-row bvi-row--between' },
          h('h5', { className: 'bvi-card__title' }, localize(provider.name)),
          h(
            'span',
            { className: 'bvi-row' },
            provider.streaming === true
              ? h('span', { className: 'bvi-badge bvi-badge--stream' }, translateFn('cloud.streaming'))
              : null,
            h(
              'span',
              { className: 'bvi-badge ' + (provider.configured ? 'bvi-badge--ok' : '') },
              provider.configured ? translateFn('cloud.configured') : translateFn('cloud.unconfigured'),
            ),
          ),
        ),
        typeof provider.docs === 'string' && provider.docs !== ''
          ? h('a', { className: 'bvi-link', href: provider.docs, target: '_blank', rel: 'noreferrer noopener' }, translateFn('cloud.docs'))
          : null,
        h(
          'div',
          { className: 'bvi-grid' },
          fields.map((field) => {
            const saved = typeof savedFields[field.key] === 'string' ? savedFields[field.key] : '';
            const label = localize(field.label) || field.key;
            const placeholder = field.type === 'secret'
              ? saved !== ''
                ? translateFn('cloud.secretStored', { masked: saved })
                : field.required
                  ? translateFn('cloud.secretPlaceholder')
                  : translateFn('cloud.optionalPlaceholder')
              : typeof field.default === 'string' && field.default !== ''
                ? translateFn('cloud.useDefault', { value: field.default })
                : translateFn('cloud.leaveBlank');
            const control = field.type === 'select' && Array.isArray(field.options) && field.options.length > 0
              ? h(
                  'select',
                  {
                    className: 'bvi-select',
                    'data-bvi': 'cloud-field',
                    'data-field': field.key,
                    value: draft[field.key],
                    disabled: cardBusy,
                    onChange: (event) => setDraft({ ...draft, [field.key]: event.target.value }),
                  },
                  typeof field.default === 'string' && field.default !== ''
                    ? h('option', { value: '' }, translateFn('cloud.useDefault', { value: field.default }))
                    : null,
                  field.options.map((option) => h('option', { key: option.value, value: option.value }, localize(option.label) || option.value)),
                )
              : h('input', {
                  className: 'bvi-input',
                  'data-bvi': 'cloud-field',
                  'data-field': field.key,
                  type: field.type === 'secret' ? 'password' : 'text',
                  value: draft[field.key],
                  placeholder,
                  disabled: cardBusy,
                  autoComplete: 'off',
                  spellCheck: false,
                  onChange: (event) => {
                    setDraft({ ...draft, [field.key]: event.target.value });
                    if (field.type === 'secret' && event.target.value !== '') setCleared({ ...cleared, [field.key]: false });
                  },
                });
            const canClear = field.type === 'secret' && (saved !== '' || cleared[field.key] === true);
            return h(
              'label',
              { className: 'bvi-field', key: field.key },
              h(
                'span',
                { className: 'bvi-field__label' },
                label,
                field.required
                  ? h('span', { className: 'bvi-required' }, ' · ' + translateFn('cloud.required'))
                  : h('span', { className: 'bvi-optional' }, ' · ' + translateFn('cloud.optional')),
              ),
              h(
                'span',
                { className: 'bvi-input-row' },
                control,
                canClear
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'bvi-button bvi-button--ghost',
                        'data-bvi': 'cloud-clear',
                        'data-field': field.key,
                        disabled: cardBusy,
                        onClick: () => {
                          setCleared({ ...cleared, [field.key]: true });
                          setDraft({ ...draft, [field.key]: '' });
                        },
                      },
                      translateFn('clear'),
                    )
                  : null,
              ),
            );
          }),
        ),
        envNames.length > 0 ? h('p', { className: 'bvi-hint bvi-break' }, translateFn('cloud.envHint', { names: envNames.join(', ') })) : null,
        h(
          'div',
          { className: 'bvi-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'bvi-button',
              'data-bvi': 'cloud-save',
              disabled: cardBusy || dirtyFields.length === 0 || Object.keys(draft).length === 0,
              onClick: save,
            },
            cardBusy ? translateFn('saving') : translateFn('save'),
          ),
        ),
      );
    }

    /**
     * @param {{ state: any, t: Function, busy: string, onSave: Function }} props - cloud section facts.
     * @returns {any} cloud section (compact list + selected detail).
     */
    function CloudSection(props) {
      const { state, busy, onSave } = props;
      const translateFn = props.t;
      const cloud = Array.isArray(state.cloud) ? state.cloud : [];
      const selection = state.selection !== null && typeof state.selection === 'object' ? state.selection : {};
      const selectionId = typeof selection.providerId === 'string' ? selection.providerId : '';
      const defaultSelected = useMemo(() => {
        if (cloud.some((provider) => provider.id === selectionId)) return selectionId;
        const configured = cloud.find((provider) => provider.configured === true);
        if (configured !== undefined) return configured.id;
        return cloud.length > 0 ? cloud[0].id : '';
      }, [cloud, selectionId]);
      const [selectedId, setSelectedId] = useState(defaultSelected);
      useEffect(() => {
        if (!cloud.some((provider) => provider.id === selectedId)) setSelectedId(defaultSelected);
      }, [cloud, selectedId, defaultSelected]);
      if (cloud.length === 0) {
        return h(
          'section',
          { className: 'bvi-card', 'data-bvi': 'cloud-list' },
          h('h4', { className: 'bvi-section-title' }, translateFn('cloud.title')),
          h('p', { className: 'bvi-hint' }, translateFn('cloud.empty')),
        );
      }
      const selected = cloud.find((provider) => provider.id === selectedId) ?? cloud[0];
      const settings = state.config !== null && typeof state.config === 'object' ? state.config[selected.id] : undefined;
      return h(
        'section',
        { 'data-bvi': 'cloud-list' },
        h('h4', { className: 'bvi-section-title' }, translateFn('cloud.title')),
        h('p', { className: 'bvi-hint' }, translateFn('cloud.listHint')),
        h(
          'ul',
          { className: 'bvi-md-list' },
          cloud.map((provider) => {
            const active = selected !== undefined && provider.id === selected.id;
            return h(
              'li',
              { key: provider.id },
              h(
                'button',
                {
                  type: 'button',
                  className: 'bvi-md-item' + (active ? ' bvi-md-item--active' : ''),
                  'data-bvi': 'cloud-item',
                  'data-provider': provider.id,
                  'aria-pressed': active ? 'true' : 'false',
                  onClick: () => setSelectedId(provider.id),
                },
                h('span', { className: 'bvi-md-item__name' }, localize(provider.name)),
                provider.streaming === true
                  ? h('span', { className: 'bvi-badge bvi-badge--stream' }, translateFn('cloud.streaming'))
                  : null,
                h(
                  'span',
                  { className: 'bvi-badge ' + (provider.configured ? 'bvi-badge--ok' : '') },
                  provider.configured ? translateFn('cloud.configured') : translateFn('cloud.unconfigured'),
                ),
                h('span', { className: 'bvi-md-item__chevron', 'aria-hidden': 'true' }, active ? '⌄' : '›'),
              ),
            );
          }),
        ),
        selected !== undefined
          ? h(CloudCard, { provider: selected, settings, t: translateFn, busy, onSave })
          : h('p', { className: 'bvi-hint' }, translateFn('cloud.selectHint')),
      );
    }

    /**
     * @param {{ model: any, t: Function, busy: string, onVariant: Function, onPrepare: Function, onCancel: Function, providerRegistered: boolean, speechReady: boolean }} props - one local model.
     * @returns {any} local model card.
     */
    function LocalCard(props) {
      const { model, busy, onVariant, onPrepare, onCancel, providerRegistered, speechReady } = props;
      const translateFn = props.t;
      const variants = Array.isArray(model.variants) ? model.variants : [];
      const install = model.install !== null && typeof model.install === 'object' ? model.install : { phase: 'unprepared' };
      const cardBusy = busy === 'local:' + model.id || install.phase === PREPARING_PHASE;
      const downloadSources = Array.isArray(model.downloadSources) ? model.downloadSources : [];
      const [downloadSource, setDownloadSource] = useState(downloadSources.length > 0 ? downloadSources[0] : '');
      useEffect(() => {
        if (downloadSources.length > 0 && !downloadSources.includes(downloadSource)) setDownloadSource(downloadSources[0]);
      }, [downloadSources, downloadSource]);
      const variant = variants.find((entry) => entry.id === model.variant);
      const estimate = estimateText(model.setupEstimate, translateFn);
      const preparing = install.phase === PREPARING_PHASE;
      const needsInstall = install.phase === 'unprepared' || install.phase === 'cancelled' || install.phase === 'failed';
      return h(
        'div',
        { className: 'bvi-card', 'data-bvi': 'local-card', 'data-provider': model.id },
        h(
          'div',
          { className: 'bvi-row bvi-row--between' },
          h('h5', { className: 'bvi-card__title' }, localize(model.name)),
          h('span', { className: 'bvi-badge ' + (install.phase === 'ready' || install.phase === 'standby' || install.phase === 'waking' ? 'bvi-badge--ok' : '') }, phaseText(install, translateFn)),
        ),
        h(
          'div',
          { className: 'bvi-grid' },
          variants.length > 0
            ? h(
                'label',
                { className: 'bvi-field' },
                h('span', { className: 'bvi-field__label' }, translateFn('local.variant')),
                h(
                  'select',
                  {
                    className: 'bvi-select',
                    'data-bvi': 'local-variant',
                    value: model.variant,
                    disabled: busy !== '' || install.phase === 'preparing',
                    onChange: (event) => void onVariant(model.id, event.target.value),
                  },
                  variants.map((entry) =>
                    h(
                      'option',
                      { key: entry.id, value: entry.id },
                      localize(entry.label) + (typeof entry.bytes === 'number' ? ' · ' + translateFn('local.size', { size: formatBytes(entry.bytes) }) : ''),
                    ),
                  ),
                ),
              )
            : null,
          downloadSources.length > 1
            ? h(
                'label',
                { className: 'bvi-field' },
                h('span', { className: 'bvi-field__label' }, translateFn('local.downloadSource')),
                h(
                  'select',
                  {
                    className: 'bvi-select',
                    'data-bvi': 'local-source',
                    value: downloadSource,
                    disabled: cardBusy,
                    onChange: (event) => setDownloadSource(event.target.value),
                  },
                  downloadSources.map((source) => h('option', { key: source, value: source }, source)),
                ),
              )
            : null,
        ),
        variant !== undefined && typeof variant.bytes === 'number' ? h('p', { className: 'bvi-hint' }, translateFn('local.size', { size: formatBytes(variant.bytes) })) : null,
        estimate !== '' ? h('p', { className: 'bvi-hint' }, estimate) : null,
        preparing && typeof install.progress === 'number'
          ? h(
              'div',
              { className: 'bvi-progress', 'data-bvi': 'local-progress' },
              h('div', { className: 'bvi-progress__track' }, h('div', { className: 'bvi-progress__fill', style: { width: install.progress + '%' } })),
              h('span', { className: 'bvi-progress__label' }, install.progress + '%'),
            )
          : null,
        h(
          'div',
          { className: 'bvi-actions' },
          preparing
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'bvi-button bvi-button--ghost',
                  'data-bvi': 'local-cancel',
                  disabled: busy !== '',
                  onClick: () => void onCancel(model.id),
                },
                translateFn('local.cancel'),
              )
            : !speechReady
              ? h('span', { className: 'bvi-hint' }, translateFn('local.disabled'))
              : needsInstall && !providerRegistered
                ? h('span', { className: 'bvi-hint' }, translateFn('local.noProvider'))
                : needsInstall
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'bvi-button',
                        'data-bvi': 'local-install',
                        disabled: busy !== '',
                        onClick: () => void onPrepare(model.id, downloadSources.length > 1 ? downloadSource : undefined),
                      },
                      install.phase === 'failed' || install.phase === 'cancelled' ? translateFn('local.retry') : translateFn('local.download'),
                    )
                  : null,
        ),
      );
    }

    /**
     * @param {{ state: any, t: Function, busy: string, onVariant: Function, onPrepare: Function, onCancel: Function }} props - local section facts.
     * @returns {any} local-model section (compact list + selected detail).
     */
    function LocalSection(props) {
      const { state, busy, onVariant, onPrepare, onCancel } = props;
      const translateFn = props.t;
      const local = Array.isArray(state.local) ? state.local : [];
      const speechReady = Boolean(state.dependency && state.dependency.speechToText);
      const selection = state.selection !== null && typeof state.selection === 'object' ? state.selection : {};
      const selectionId = typeof selection.providerId === 'string' ? selection.providerId : '';
      const defaultSelected = useMemo(() => {
        if (local.some((model) => model.id === selectionId)) return selectionId;
        const installed = local.find((model) => isInstalledPhase(model.install));
        if (installed !== undefined) return installed.id;
        return local.length > 0 ? local[0].id : '';
      }, [local, selectionId]);
      const [selectedId, setSelectedId] = useState(defaultSelected);
      useEffect(() => {
        if (!local.some((model) => model.id === selectedId)) setSelectedId(defaultSelected);
      }, [local, selectedId, defaultSelected]);
      if (local.length === 0) {
        return h(
          'section',
          { className: 'bvi-card', 'data-bvi': 'local-list' },
          h('h4', { className: 'bvi-section-title' }, translateFn('local.title')),
          h('p', { className: 'bvi-hint' }, translateFn('local.empty')),
        );
      }
      const selected = local.find((model) => model.id === selectedId) ?? local[0];
      const providers = Array.isArray(state.providers) ? state.providers : [];
      const registered = new Set(providers.map((provider) => provider.id));
      return h(
        'section',
        { 'data-bvi': 'local-list' },
        h('h4', { className: 'bvi-section-title' }, translateFn('local.title')),
        h('p', { className: 'bvi-hint' }, translateFn('local.listHint')),
        h(
          'ul',
          { className: 'bvi-md-list' },
          local.map((model) => {
            const active = selected !== undefined && model.id === selected.id;
            const install = model.install !== null && typeof model.install === 'object' ? model.install : { phase: 'unprepared' };
            return h(
              'li',
              { key: model.id },
              h(
                'button',
                {
                  type: 'button',
                  className: 'bvi-md-item' + (active ? ' bvi-md-item--active' : ''),
                  'data-bvi': 'local-item',
                  'data-provider': model.id,
                  'aria-pressed': active ? 'true' : 'false',
                  onClick: () => setSelectedId(model.id),
                },
                h('span', { className: 'bvi-md-item__name' }, localize(model.name)),
                model.streaming === true
                  ? h('span', { className: 'bvi-badge bvi-badge--stream' }, translateFn('local.streaming'))
                  : null,
                h(
                  'span',
                  { className: 'bvi-badge ' + (isInstalledPhase(install) ? 'bvi-badge--ok' : '') },
                  isInstalledPhase(install) ? translateFn('local.installed') : phaseText(install, translateFn),
                ),
                h('span', { className: 'bvi-md-item__chevron', 'aria-hidden': 'true' }, active ? '⌄' : '›'),
              ),
            );
          }),
        ),
        selected !== undefined
          ? h(LocalCard, {
              model: selected,
              t: translateFn,
              busy,
              onVariant,
              onPrepare,
              onCancel,
              providerRegistered: registered.has(selected.id),
              speechReady,
            })
          : h('p', { className: 'bvi-hint' }, translateFn('local.selectHint')),
      );
    }

    /**
     * @param {any} install - normalized install state.
     * @returns {boolean} whether the model is usable without another download.
     */
    function isInstalledPhase(install) {
      const phase = install !== null && typeof install === 'object' && typeof install.phase === 'string' ? install.phase : '';
      return phase === 'ready' || phase === 'standby' || phase === 'waking';
    }

    /**
     * @param {{ state: any, t: Function, busy: string, onSave: Function, onResetHint: Function }} props - preferences facts.
     * @returns {any} preferences card.
     */
    function PreferencesSection(props) {
      const { state, busy, onSave, onResetHint } = props;
      const translateFn = props.t;
      const preferences = state.preferences !== null && typeof state.preferences === 'object' ? state.preferences : {};
      const signature = JSON.stringify(preferences);
      const baseDraft = useMemo(
        () => ({
          releaseAction: preferences.releaseAction === 'send' ? 'send' : 'insert',
          holdDelayMs: typeof preferences.holdDelayMs === 'number' ? preferences.holdDelayMs : 280,
          cancelDistancePx: typeof preferences.cancelDistancePx === 'number' ? preferences.cancelDistancePx : 72,
          composerHint: preferences.composerHint !== false,
          streaming: preferences.streaming !== false,
        }),
        [signature],
      );
      const providers = Array.isArray(state.providers) ? state.providers : [];
      const selection = state.selection !== null && typeof state.selection === 'object' ? state.selection : {};
      const selectionId = typeof selection.providerId === 'string' ? selection.providerId : '';
      const selectedProvider =
        providers.find((provider) => provider.id === selectionId) ?? (providers.length > 0 ? providers[0] : undefined);
      const streamingSupported = selectedProvider === undefined || selectedProvider.streaming === true;
      const [draft, setDraft] = useState(baseDraft);
      useEffect(() => {
        setDraft(baseDraft);
      }, [baseDraft]);
      const cardBusy = busy === 'preferences';
      const hintBusy = busy === 'preferences:hint';
      const hintDismissed = preferences.hintDismissed === true;
      const dirty = JSON.stringify(draft) !== JSON.stringify(baseDraft);
      return h(
        'section',
        { className: 'bvi-card', 'data-bvi': 'preferences' },
        h('h4', { className: 'bvi-card__title' }, translateFn('preferences.title')),
        h(
          'div',
          { className: 'bvi-grid' },
          h(
            'label',
            { className: 'bvi-field' },
            h('span', { className: 'bvi-field__label' }, translateFn('preferences.releaseAction')),
            h(
              'select',
              {
                className: 'bvi-select',
                'data-bvi': 'preference-release',
                value: draft.releaseAction,
                disabled: cardBusy,
                onChange: (event) => setDraft({ ...draft, releaseAction: event.target.value }),
              },
              h('option', { value: 'insert' }, translateFn('preferences.release.insert')),
              h('option', { value: 'send' }, translateFn('preferences.release.send')),
            ),
          ),
          h(
            'label',
            { className: 'bvi-field' },
            h('span', { className: 'bvi-field__label' }, translateFn('preferences.holdDelay')),
            h(
              'span',
              { className: 'bvi-range-row' },
              h('input', {
                type: 'range',
                'data-bvi': 'preference-hold',
                min: 150,
                max: 1000,
                step: 10,
                value: draft.holdDelayMs,
                disabled: cardBusy,
                onChange: (event) => setDraft({ ...draft, holdDelayMs: Number(event.target.value) }),
              }),
              h('span', { className: 'bvi-range-value' }, translateFn('preferences.current', { value: draft.holdDelayMs })),
            ),
          ),
          h(
            'label',
            { className: 'bvi-field' },
            h('span', { className: 'bvi-field__label' }, translateFn('preferences.cancelDistance')),
            h(
              'span',
              { className: 'bvi-range-row' },
              h('input', {
                type: 'range',
                'data-bvi': 'preference-cancel',
                min: 40,
                max: 200,
                step: 4,
                value: draft.cancelDistancePx,
                disabled: cardBusy,
                onChange: (event) => setDraft({ ...draft, cancelDistancePx: Number(event.target.value) }),
              }),
              h('span', { className: 'bvi-range-value' }, draft.cancelDistancePx + ' px'),
            ),
          ),
        ),
        h(
          'label',
          { className: 'bvi-check' },
          h('input', {
            type: 'checkbox',
            'data-bvi': 'preference-composer-hint',
            checked: draft.composerHint,
            disabled: cardBusy,
            onChange: (event) => setDraft({ ...draft, composerHint: event.target.checked }),
          }),
          h('span', { className: 'bvi-hint' }, translateFn('preferences.composerHintLabel')),
        ),
        h(
          'label',
          { className: 'bvi-check' },
          h('input', {
            type: 'checkbox',
            'data-bvi': 'preference-streaming',
            checked: draft.streaming,
            disabled: cardBusy,
            onChange: (event) => setDraft({ ...draft, streaming: event.target.checked }),
          }),
          h('span', { className: 'bvi-hint' }, translateFn('preferences.streaming')),
        ),
        h('p', { className: 'bvi-hint' }, translateFn('preferences.streamingHint')),
        draft.streaming && !streamingSupported
          ? h('p', { className: 'bvi-hint' }, translateFn('preferences.streamingUnsupported'))
          : null,
        h(
          'div',
          { className: 'bvi-row bvi-row--between' },
          h('span', { className: 'bvi-hint' }, hintDismissed ? translateFn('preferences.hintDismissed') : translateFn('preferences.hintVisible')),
          h(
            'button',
            {
              type: 'button',
              className: 'bvi-button bvi-button--ghost',
              'data-bvi': 'preference-reset-hint',
              disabled: hintBusy || !hintDismissed,
              onClick: () => void onResetHint(),
            },
            translateFn('preferences.resetHint'),
          ),
        ),
        h(
          'div',
          { className: 'bvi-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'bvi-button',
              'data-bvi': 'preferences-save',
              disabled: cardBusy || !dirty,
              onClick: () => void onSave(draft),
            },
            cardBusy ? translateFn('saving') : translateFn('preferences.save'),
          ),
        ),
      );
    }

    /**
     * @param {{ state: any, t: Function, busy: string, onSave: Function }} props - shortcut facts and callback.
     * @returns {any} keyboard-shortcut card.
     */
    function ShortcutSection(props) {
      const { state, busy, onSave } = props;
      const translateFn = props.t;
      const preferences = state.preferences !== null && typeof state.preferences === 'object' ? state.preferences : {};
      const signature = JSON.stringify(preferences.shortcut);
      const baseShortcut = useMemo(
        () => normalizeShortcut(preferences.shortcut !== undefined ? preferences.shortcut : DEFAULT_SHORTCUT),
        [signature],
      );
      const [draft, setDraft] = useState(baseShortcut);
      const [recording, setRecording] = useState(false);
      const [error, setError] = useState('');
      useEffect(() => {
        setDraft(baseShortcut);
        setRecording(false);
        setError('');
      }, [baseShortcut]);
      const sectionBusy = busy === 'shortcut';
      const label = shortcutLabel(draft);
      const dirty = JSON.stringify(draft) !== JSON.stringify(baseShortcut);
      const stopRecording = () => {
        setRecording(false);
        setError('');
      };
      /**
       * Capture a keydown while recording: modifiers alone are previewed implicitly (the none), and
       * a complete, valid combination commits to the draft. The event is consumed so the input
       * component's global shortcut never sees the settings-page keystroke.
       * @param {any} event - React keyboard event.
       * @returns {void}
       */
      const capture = (event) => {
        if (!recording) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        const code = typeof event.code === 'string' ? event.code : '';
        if (code === 'Escape') {
          stopRecording();
          return;
        }
        if (code === '' || BARE_MODIFIER_CODES.has(code)) return;
        const candidate = shortcutFromEvent(event);
        const problem = shortcutProblem(candidate);
        if (problem === 'bare') {
          setError(translateFn('shortcut.errorBare'));
          return;
        }
        if (problem !== '') {
          setError(translateFn('shortcut.errorModifier'));
          return;
        }
        setDraft(candidate);
        setError('');
        setRecording(false);
      };
      const keyUp = (event) => {
        if (!recording) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
      };
      const save = () => {
        if (shortcutProblem(draft) !== '') {
          setError(translateFn('shortcut.errorModifier'));
          return;
        }
        void onSave({ shortcut: draft });
      };
      return h(
        'section',
        { className: 'bvi-card', 'data-bvi': 'shortcut' },
        h('h4', { className: 'bvi-card__title' }, translateFn('shortcut.title')),
        h('p', { className: 'bvi-hint' }, translateFn('shortcut.hint')),
        h(
          'label',
          { className: 'bvi-check' },
          h('input', {
            type: 'checkbox',
            'data-bvi': 'shortcut-enabled',
            checked: draft.enabled,
            disabled: sectionBusy,
            onChange: (event) => setDraft({ ...draft, enabled: event.target.checked }),
          }),
          h('span', { className: 'bvi-hint' }, translateFn('shortcut.enabled')),
        ),
        h(
          'div',
          { className: 'bvi-row bvi-row--between' },
          h(
            'span',
            { className: 'bvi-shortcut-label', 'data-bvi': 'shortcut-label' },
            label === '' ? translateFn('shortcut.unset') : translateFn('shortcut.current', { label }),
          ),
          h(
            'span',
            { className: 'bvi-recorder' },
            h(
              'button',
              {
                type: 'button',
                className: 'bvi-button bvi-button--ghost' + (recording ? ' bvi-recorder--active' : ''),
                'data-bvi': 'shortcut-record',
                'aria-pressed': recording ? 'true' : 'false',
                disabled: sectionBusy,
                onClick: () => {
                  if (recording) {
                    stopRecording();
                    return;
                  }
                  setError('');
                  setRecording(true);
                },
                onKeyDown: capture,
                onKeyUp: keyUp,
                onBlur: () => {
                  if (recording) stopRecording();
                },
              },
              recording ? translateFn('shortcut.recording') : translateFn('shortcut.record'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'bvi-button bvi-button--ghost',
                'data-bvi': 'shortcut-clear',
                disabled: sectionBusy,
                onClick: () => {
                  setDraft({ ...DEFAULT_SHORTCUT });
                  setRecording(false);
                  setError('');
                },
              },
              translateFn('shortcut.clear'),
            ),
          ),
        ),
        !draft.enabled && !recording ? h('p', { className: 'bvi-hint' }, translateFn('shortcut.disabledHint')) : null,
        error !== ''
          ? h('p', { className: 'bvi-error', role: 'alert', 'data-bvi': 'shortcut-error' }, error)
          : null,
        h(
          'div',
          { className: 'bvi-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'bvi-button',
              'data-bvi': 'shortcut-save',
              disabled: sectionBusy || !dirty,
              onClick: save,
            },
            sectionBusy ? translateFn('saving') : translateFn('shortcut.save'),
          ),
        ),
      );
    }

    /**
     * @param {{ t: Function }} props - translator.
     * @returns {any} static notes card.
     */
    function NotesSection(props) {
      const translateFn = props.t;
      return h(
        'section',
        { className: 'bvi-card bvi-card--flat', 'data-bvi': 'notes' },
        h('h4', { className: 'bvi-card__title' }, translateFn('notes.title')),
        h('p', { className: 'bvi-hint' }, translateFn('notes.dependency')),
        h('p', { className: 'bvi-hint' }, translateFn('notes.cloudAudio')),
        h('p', { className: 'bvi-hint' }, translateFn('notes.localAudio')),
        h('p', { className: 'bvi-hint' }, translateFn('notes.storage')),
        h('p', { className: 'bvi-hint' }, translateFn('notes.api')),
        h('p', { className: 'bvi-hint' }, translateFn('notes.delete')),
      );
    }

    /**
     * The page body mounted inside the Plugins panel's bundle section.
     * @param {{ t: Function }} props - translator supplied by the slot owner.
     * @returns {any} the page tree.
     */
    function SettingsBody(props) {
      const translateFn = typeof props.t === 'function' ? props.t : t;
      const { state, error, notice, busy, reload, run } = useServiceState(translateFn);

      const onSelect = useCallback(
        (providerId, language) => run('select', () => servicePost('/select', { providerId, language }), 'saved'),
        [run],
      );
      const onSaveCloud = useCallback(
        (providerId, values) => run('cloud:' + providerId, () => servicePost('/config', { providerId, values }), 'cloud.saved'),
        [run],
      );
      const onVariant = useCallback(
        (providerId, variant) => run('local:' + providerId, () => servicePost('/config', { providerId, values: { variant } }), 'saved'),
        [run],
      );
      const onPrepare = useCallback(
        (providerId, downloadSource) =>
          run(
            'local:' + providerId,
            () => servicePost('/prepare', downloadSource !== undefined ? { providerId, downloadSource } : { providerId }),
            'saved',
          ),
        [run],
      );
      const onCancel = useCallback(
        (providerId) => run('local:' + providerId, () => servicePost('/cancel-preparation', { providerId }), 'saved'),
        [run],
      );
      const onSavePreferences = useCallback(
        (patch) => run('preferences', () => servicePost('/preferences', patch), 'preferences.saved'),
        [run],
      );
      const onResetHint = useCallback(
        () => run('preferences:hint', () => servicePost('/preferences', { hintDismissed: false }), 'preferences.hintReset'),
        [run],
      );
      const onSaveShortcut = useCallback(
        (patch) => run('shortcut', () => servicePost('/preferences', patch), 'shortcut.saved'),
        [run],
      );

      if (state === null) {
        return h(
          'div',
          { className: 'bvi-root', 'data-bvi': 'settings' },
          error !== ''
            ? h(
                'section',
                { className: 'bvi-card' },
                h('p', { className: 'bvi-notice bvi-notice--error', role: 'alert', 'data-bvi': 'notice' }, error),
                h(
                  'div',
                  { className: 'bvi-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'bvi-button bvi-button--ghost',
                      'data-bvi': 'retry-load',
                      onClick: () => void reload(false),
                    },
                    translateFn('retry'),
                  ),
                ),
              )
            : h('p', { className: 'bvi-hint', role: 'status' }, translateFn('loading')),
        );
      }
      return h(
        'div',
        { className: 'bvi-root', 'data-bvi': 'settings' },
        notice !== null && notice !== undefined
          ? h(
              'div',
              { className: 'bvi-notice bvi-notice--' + (notice.kind === 'error' ? 'error' : 'ok'), role: notice.kind === 'error' ? 'alert' : 'status', 'data-bvi': 'notice' },
              notice.text,
            )
          : null,
        error !== ''
          ? h(
              'div',
              { className: 'bvi-notice bvi-notice--error', role: 'alert' },
              translateFn('errorLoad', { message: error }) + ' ',
              h('button', { type: 'button', className: 'bvi-button bvi-button--ghost', onClick: () => void reload(false) }, translateFn('retry')),
            )
          : null,
        h(DependencySection, { state, t: translateFn }),
        h(SelectionSection, { state, t: translateFn, busy, onSelect }),
        h(CloudSection, { state, t: translateFn, busy, onSave: onSaveCloud }),
        h(LocalSection, { state, t: translateFn, busy, onVariant, onPrepare, onCancel }),
        h(PreferencesSection, { state, t: translateFn, busy, onSave: onSavePreferences, onResetHint }),
        h(ShortcutSection, { state, t: translateFn, busy, onSave: onSaveShortcut }),
        h(NotesSection, { t: translateFn }),
      );
    }

    /**
     * Slot component: one sentence in the summary view, the page body in the page view.
     * @param {{ view?: 'summary'|'page', t?: Function }} props - slot owner props.
     * @returns {any} element tree.
     */
    function SettingsPage(props) {
      const translateFn = typeof props.t === 'function' ? props.t : t;
      if (props.view === 'page') return h(SettingsBody, { t: translateFn });
      if (lastState === null || lastState === undefined) return h('span', { className: 'bvi-summary' }, translateFn('summary'));
      const cloud = Array.isArray(lastState.cloud) ? lastState.cloud : [];
      const local = Array.isArray(lastState.local) ? lastState.local : [];
      const configured = cloud.filter((provider) => provider.configured === true).length;
      return h(
        'span',
        { className: 'bvi-summary' },
        translateFn('summaryState', { cloud: cloud.length, configured, local: local.length }),
      );
    }

    /* ================================================================ */
    /* plugin                                                            */
    /* ================================================================ */

    /**
     * Register the dictionaries, the stylesheet and the bundle configuration page.
     * @param {any} ctx - browser plugin context.
     * @returns {void}
     */
    function apply(ctx) {
      appCtx = ctx;
      translate = null;
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'bvi-service: dictionaries');
      try {
        if (ctx.locale !== null && ctx.locale !== undefined && typeof ctx.locale.bind === 'function') {
          const bound = ctx.locale.bind(NS);
          if (typeof bound === 'function') translate = bound;
        }
      } catch {
        /* the local dictionary fallback keeps the page readable without the locale service */
      }
      ctx.effect(() => mountCss(), 'bvi-service: styles');
      ctx.effect(() => disposeRuntime, 'bvi-service: timers and requests');
      ctx.effect(
        () =>
          ctx.slots.inject('plugins.bundle.config', () =>
            ctx.slots.register({ name: 'plugins.bundle.config', key: BUNDLE, locale: NS }, SettingsPage),
          ),
        'bvi-service: bundle configuration page',
      );
    }

    return {
      name: 'bvi-service',
      inject: ['slots', 'locale'],
      apply,
      __bviTest: {
        NS,
        BUNDLE,
        API_BASE,
        dictionaries: { zh, en },
        formatBytes,
        languageLabel,
        localize,
        phaseText,
        installBusy,
        estimateText,
        failureText,
        SettingsPage,
        SettingsBody,
        DependencySection,
        SelectionSection,
        CloudSection,
        LocalSection,
        CloudCard,
        LocalCard,
        PreferencesSection,
        ShortcutSection,
        DEFAULT_SHORTCUT,
        normalizeShortcut,
        shortcutCodeLabel,
        shortcutLabel,
        shortcutProblem,
        isInstalledPhase,
        styleText: () => CSS_TEXT,
      },
    };
  },
});
