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
      saving: '保存中…',
      saved: '已保存',
      clear: '清除',
      errorLoad: '无法读取服务状态：{message}',
      errorAction: '操作失败：{message}',

      'tabs.label': '设置分区',
      'tabs.services': '服务',
      'tabs.models': '模型',
      'tabs.interaction': '交互',

      'dependency.title': '依赖状态',
      'dependency.ready': '官方语音识别服务已连接',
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
      'cloud.hint': '密钥只保存在本机配置；识别时录音会上传到所选服务商。',
      'cloud.empty': '未安装云端服务组件。',
      'cloud.configured': '已配置',
      'cloud.unconfigured': '未配置',
      'cloud.secretPlaceholder': '未设置，粘贴新的 Key',
      'cloud.secretStored': '已保存 {masked}，留空则不修改',
      'cloud.clearSecret': '清除已保存的值',
      'cloud.envHint': '也可通过环境变量 {names} 提供（只读；此处保存的值优先）。',
      'cloud.docs': '接口文档',
      'cloud.useDefault': '使用默认值（{value}）',
      'cloud.leaveBlank': '留空则使用默认值',
      'cloud.save': '保存此服务',
      'cloud.saved': '服务设置已保存',
      'cloud.optional': '可选',
      'cloud.optionalPlaceholder': '可选，留空即可',
      'cloud.streaming': '实时',

      'local.title': '本地识别模型',
      'local.hint': '模型下载到 DSH 数据目录，或复用本机已有目录；识别不离开本机。',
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
      'local.phase.failedShort': '失败',
      'local.phase.unknown': '状态：{phase}',
      'local.download': '下载并准备',
      'local.retry': '重试',
      'local.cancel': '取消下载',
      'local.downloadSource': '下载源',
      'local.variantHint': '切换变体后需要重新准备模型',
      'local.disabled': '官方语音识别服务未启用，本地模型暂不可用。',
      'local.noProvider': '本地模型组件未启用，无法执行准备。',
      'local.streaming': '实时',
      'local.installed': '已安装',

      'local.modelDir.open': '复用已有模型目录',
      'local.modelDir.hide': '收起',
      'local.modelDir.label': '已有模型目录',
      'local.modelDirPlaceholder': '/path/to/model-directory',
      'local.modelDirApply': '使用此目录并准备',
      'local.modelDirHint': '目录中需包含当前变体的全部文件；按内置 SHA-256 校验后原地使用，不复制文件。',
      'local.modelDirActive': '正在使用本机目录：{path}',
      'local.modelDirClear': '改回下载模型',
      'local.modelDirShort': '本机目录',
      'local.modelDirSaved': '已切换本机模型目录',
      'local.modelDirCleared': '已改回下载模型',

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
      'preferences.currentPx': '{value} px',
      'preferences.streaming': '实时显示识别文字',
      'preferences.streamingHint': '录音时在浮层显示累积的识别结果；不支持流式的服务仍整段识别。',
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
      saving: 'Saving…',
      saved: 'Saved',
      clear: 'Clear',
      errorLoad: 'Could not read the service state: {message}',
      errorAction: 'Action failed: {message}',

      'tabs.label': 'Settings sections',
      'tabs.services': 'Services',
      'tabs.models': 'Models',
      'tabs.interaction': 'Interaction',

      'dependency.title': 'Dependency',
      'dependency.ready': 'The official speech-to-text service is connected',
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
      'cloud.hint': 'Keys stay on this machine; the recording is uploaded to the selected vendor when you dictate.',
      'cloud.empty': 'The cloud component is not installed.',
      'cloud.configured': 'Configured',
      'cloud.unconfigured': 'Not configured',
      'cloud.secretPlaceholder': 'Not set; paste a new key',
      'cloud.secretStored': 'Saved {masked}; leave blank to keep it',
      'cloud.clearSecret': 'Clear the saved value',
      'cloud.envHint': 'Can also be provided by {names} (read-only; saved values win).',
      'cloud.docs': 'API docs',
      'cloud.useDefault': 'Use the default ({value})',
      'cloud.leaveBlank': 'Leave blank to use the default',
      'cloud.save': 'Save this service',
      'cloud.saved': 'Service settings saved',
      'cloud.optional': 'Optional',
      'cloud.optionalPlaceholder': 'Optional; leave blank',
      'cloud.streaming': 'Live',

      'local.title': 'Local models',
      'local.hint': 'Models download into the DSH data directory, or reuse an existing local directory; audio never leaves this machine.',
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
      'local.phase.failedShort': 'Failed',
      'local.phase.unknown': 'State: {phase}',
      'local.download': 'Download and prepare',
      'local.retry': 'Retry',
      'local.cancel': 'Cancel download',
      'local.downloadSource': 'Download source',
      'local.variantHint': 'Switching variants requires preparing the model again',
      'local.disabled': 'The official speech-to-text service is disabled, so local models are unavailable.',
      'local.noProvider': 'The local component is not enabled, so preparation cannot run.',
      'local.streaming': 'Live',
      'local.installed': 'Installed',

      'local.modelDir.open': 'Reuse an existing model directory',
      'local.modelDir.hide': 'Hide',
      'local.modelDir.label': 'Existing model directory',
      'local.modelDirPlaceholder': '/path/to/model-directory',
      'local.modelDirApply': 'Use this directory and prepare',
      'local.modelDirHint': 'The directory must contain every file of the current variant; files are verified by SHA-256 and used in place, never copied.',
      'local.modelDirActive': 'Using local directory: {path}',
      'local.modelDirClear': 'Switch back to the downloaded model',
      'local.modelDirShort': 'Local dir',
      'local.modelDirSaved': 'Switched to the local model directory',
      'local.modelDirCleared': 'Switched back to the downloaded model',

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
      'preferences.currentPx': '{value} px',
      'preferences.streaming': 'Show live recognition text',
      'preferences.streamingHint': 'Show the cumulative transcript in the overlay while recording; services without live streaming still use whole-recording recognition.',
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
      // Layout: mobile-first single column inside the Plugins panel. The host panel is often a
      // narrow column inside a wide viewport, so proportions switch on container width.
      '.bvi-root{container-type:inline-size;color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);font-size:13px;line-height:1.5;font-variant-numeric:tabular-nums}',
      '.bvi-content{display:flex;flex-direction:column;gap:24px;width:100%;max-width:640px;margin:0 auto;box-sizing:border-box}',
      '.bvi-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}',
      '.bvi-break{word-break:break-all}',
      '.bvi-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:1.5}',
      '.bvi-divider{height:1px;background:var(--dsw-alias-border-l1)}',

      // Dependency: one quiet status line when connected, a callout when the official service is missing.
      '.bvi-dependency{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.bvi-callout{display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}',
      '.bvi-status{display:flex;align-items:flex-start;gap:10px;min-width:0}',
      '.bvi-dot{flex:0 0 auto;width:6px;height:6px;border-radius:50%;margin-top:7px;background:var(--dsw-alias-label-tertiary)}',
      '.bvi-dot--ok{background:var(--dsw-alias-state-success-primary)}',
      '.bvi-dot--bad{background:var(--dsw-alias-state-error-primary)}',
      '.bvi-status__text{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;min-width:0}',
      '.bvi-status__title{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}',
      '.bvi-status__sentence{font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.bvi-callout__actions{display:flex}',
      '.bvi-callout__actions .bvi-button{width:100%}',

      // Tabs: three quiet text tabs; the active one gets a single accent underline.
      '.bvi-tabbar{position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-layer-1);border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.bvi-tabbar__inner{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));min-width:0}',
      '.bvi-tab{display:flex;align-items:center;justify-content:center;min-height:44px;padding:0 8px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;font-weight:500;cursor:pointer;box-shadow:inset 0 -2px 0 transparent;transition:color 120ms ease,box-shadow 120ms ease}',
      '.bvi-tab:hover{color:var(--dsw-alias-label-primary)}',
      '.bvi-tab[aria-selected="true"]{color:var(--dsw-alias-label-primary);box-shadow:inset 0 -2px 0 var(--dsw-alias-state-business-primary)}',
      '.bvi-tab__label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.bvi-panels{display:block;min-width:0;padding-top:24px}',
      '.bvi-panel{display:flex;flex-direction:column;gap:24px;min-width:0}',
      '.bvi-panel[hidden]{display:none}',

      // Section: heading and hint above one quiet surface. Lists keep their rows inside a single
      // hairline surface; the expanded row steps one tone up instead of drawing a second card.
      '.bvi-group{display:flex;flex-direction:column;gap:12px;min-width:0}',
      '.bvi-group__head{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.bvi-group__title{margin:0;font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary)}',
      '.bvi-fields{display:grid;grid-template-columns:1fr;gap:16px;min-width:0}',
      '.bvi-fields--2{grid-template-columns:1fr}',
      '.bvi-md-list{margin:0;padding:0;list-style:none}',
      '.bvi-rows{display:flex;flex-direction:column;margin:0;padding:0;list-style:none;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}',
      '.bvi-row-item{display:flex;flex-direction:column;min-width:0}',
      '.bvi-row-item + .bvi-row-item{border-top:1px solid var(--dsw-alias-border-l1)}',
      '.bvi-row{display:flex;align-items:center;gap:12px;width:100%;min-height:56px;box-sizing:border-box;padding:14px 16px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background-color 120ms ease}',
      '.bvi-row:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.bvi-row[aria-expanded="true"]{background:var(--dsw-alias-bg-layer-2)}',
      '.bvi-row__body{display:flex;flex-direction:column;gap:4px;flex:1 1 auto;min-width:0}',
      '.bvi-row__name{font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.bvi-row__meta{font-size:12px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.bvi-row__side{display:flex;align-items:center;gap:8px;flex:0 0 auto}',
      '.bvi-state{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;color:var(--dsw-alias-label-secondary);font-size:12px;white-space:nowrap}',
      '.bvi-state__dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}',
      '.bvi-state--ok .bvi-state__dot{background:var(--dsw-alias-state-success-primary)}',
      '.bvi-state--bad .bvi-state__dot{background:var(--dsw-alias-state-error-primary)}',
      '.bvi-chevron{flex:0 0 auto;width:16px;height:16px;color:var(--dsw-alias-label-tertiary);transition:transform 160ms ease}',
      '.bvi-row[aria-expanded="true"] .bvi-chevron{transform:rotate(180deg)}',
      '.bvi-detail{display:flex;flex-direction:column;gap:16px;padding:16px;border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',

      // Forms: one column on phones, two on wide containers; 42px controls stay touch sized.
      '.bvi-field{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.bvi-field__head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}',
      '.bvi-field__label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}',
      '.bvi-field__note{flex:0 0 auto;font-size:11px;color:var(--dsw-alias-label-tertiary)}',
      '.bvi-field__control{display:flex;align-items:center;gap:8px;min-width:0}',
      '.bvi-field__control > .bvi-input,.bvi-field__control > .bvi-select{flex:1 1 auto;min-width:0}',
      '.bvi-input,.bvi-select{width:100%;box-sizing:border-box;min-height:42px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:16px;line-height:1.3}',
      '.bvi-input::placeholder{color:var(--dsw-alias-label-tertiary)}',
      '.bvi-button{display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;min-height:40px;padding:0 16px;border:1px solid transparent;border-radius:10px;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);font:inherit;font-size:13px;font-weight:500;line-height:1.2;text-align:center;cursor:pointer;transition:background-color 120ms ease,opacity 120ms ease}',
      '.bvi-button:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}',
      '.bvi-button:disabled{opacity:.5;cursor:default}',
      '.bvi-button--ghost{background:transparent;border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}',
      '.bvi-button--ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.bvi-button--compact{min-height:42px;padding:0 12px;font-size:12px}',
      '.bvi-link{color:var(--dsw-alias-link);font-size:12px;text-decoration:none}',
      '.bvi-link:hover{text-decoration:underline}',
      '.bvi-link--button{display:inline-flex;align-items:center;padding:0;border:0;background:transparent;font:inherit;font-size:12px;color:var(--dsw-alias-link);cursor:pointer}',
      '.bvi-link--button:disabled{opacity:.5;cursor:default;text-decoration:none}',
      '.bvi-form__actions{display:flex;flex-direction:column;gap:8px}',
      '.bvi-form__actions--start{align-items:flex-start}',
      '.bvi-form__actions .bvi-button{width:100%}',
      '.bvi-form__actions .bvi-link{padding:4px 0;text-align:center}',
      '.bvi-form__actions--start .bvi-link{text-align:left}',

      // Existing-model directory: an optional, secondary source below the primary form.
      '.bvi-dir{display:flex;flex-direction:column;gap:12px;min-width:0}',
      '.bvi-dir__head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}',
      '.bvi-dir__control{display:flex;flex-direction:column;align-items:stretch;gap:8px;min-width:0}',

      // Preference sheets: one surface per group, rows separated by hairlines.
      '.bvi-sheet{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}',
      '.bvi-sheet__row{display:flex;flex-direction:column;gap:12px;padding:16px;min-width:0}',
      '.bvi-sheet__row + .bvi-sheet__row{border-top:1px solid var(--dsw-alias-border-l1)}',
      '.bvi-sheet__row--between{flex-direction:row;align-items:center;justify-content:space-between;gap:16px}',
      '.bvi-seg{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px;padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}',
      '.bvi-seg__option{display:flex;align-items:center;justify-content:center;min-height:40px;border-radius:6px;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}',
      '.bvi-seg__option--active{background:var(--dsw-alias-card-fill);color:var(--dsw-alias-label-primary);box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2)}',
      '.bvi-seg__option:focus-within{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.bvi-range{width:100%;min-height:24px;box-sizing:border-box;accent-color:var(--dsw-alias-state-business-primary)}',
      '.bvi-range__value{flex:0 0 auto;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.bvi-visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}',
      '.bvi-switch{display:flex;align-items:flex-start;gap:12px;position:relative;cursor:pointer}',
      '.bvi-switch__track{position:relative;flex:0 0 auto;width:44px;height:26px;border:1px solid var(--dsw-alias-border-l2);border-radius:13px;background:var(--dsw-alias-bg-layer-2);transition:background-color 120ms ease,border-color 120ms ease}',
      '.bvi-switch__thumb{position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-label-tertiary);transition:transform 120ms ease,background-color 120ms ease}',
      '.bvi-switch__input:checked + .bvi-switch__track{background:var(--dsw-alias-state-business-primary);border-color:var(--dsw-alias-state-business-primary)}',
      '.bvi-switch__input:checked + .bvi-switch__track .bvi-switch__thumb{transform:translateX(18px);background:var(--dsw-alias-label-on-color)}',
      '.bvi-switch__input:focus-visible + .bvi-switch__track{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.bvi-switch__input:disabled + .bvi-switch__track{opacity:.5}',
      '.bvi-switch__text{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.bvi-switch__label{font-size:13px;color:var(--dsw-alias-label-primary)}',
      '.bvi-switch__hint{font-size:12px;color:var(--dsw-alias-label-tertiary);line-height:1.5}',
      '.bvi-switch__hint--warn{color:var(--dsw-alias-state-warn-label)}',

      // Shortcut: one keycap label plus the recorder button.
      '.bvi-shortcut{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-width:0}',
      '.bvi-kbd{flex:1 1 auto;min-width:0;box-sizing:border-box;padding:6px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;font-weight:500;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.bvi-shortcut .bvi-button{flex:0 0 auto}',
      '.bvi-progress{display:flex;align-items:center;gap:12px}',
      '.bvi-progress__track{flex:1 1 auto;height:6px;border-radius:3px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}',
      '.bvi-progress__fill{width:100%;height:100%;background:var(--dsw-alias-state-business-primary);transform-origin:left center;transition:transform 160ms ease}',
      '.bvi-progress__label{flex:0 0 auto;min-width:36px;text-align:right;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.bvi-notice{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px 16px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:12px}',
      '.bvi-notice--ok{color:var(--dsw-alias-state-success-primary)}',
      '.bvi-notice--error{color:var(--dsw-alias-state-error-primary)}',
      '.bvi-notice .bvi-button{flex:0 0 auto}',

      // Notes: a collapsed <details> keeps the static explanation out of the way.
      '.bvi-notes{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:transparent;overflow:hidden}',
      '.bvi-notes__summary{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:14px 16px;font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);list-style:none;cursor:pointer}',
      '.bvi-notes__summary::-webkit-details-marker{display:none}',
      '.bvi-notes__body{display:flex;flex-direction:column;gap:8px;padding:16px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.bvi-notes[open] .bvi-chevron{transform:rotate(180deg)}',
      '.bvi-summary{color:var(--dsw-alias-label-secondary)}',

      // Focus rings on every locally built control.
      '.bvi-root button:focus-visible,.bvi-root a:focus-visible,.bvi-root input:focus-visible,.bvi-root select:focus-visible,.bvi-root summary:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));outline-offset:2px}',

      // Wide container: two-column fields, denser inputs, inline action rows.
      '@container (min-width:560px){',
      '.bvi-fields--2{grid-template-columns:repeat(2,minmax(0,1fr))}',
      '.bvi-input,.bvi-select{min-height:40px;font-size:14px}',
      '.bvi-form__actions{flex-direction:row;align-items:center;justify-content:flex-end;gap:12px}',
      '.bvi-form__actions .bvi-button{width:auto;min-width:112px}',
      '.bvi-form__actions .bvi-link{text-align:left}',
      '.bvi-form__actions--start{justify-content:flex-start}',
      '.bvi-dir__control{flex-direction:row;align-items:center}',
      '.bvi-dir__control > .bvi-input{flex:1 1 auto}',
      '}',

      '@media (prefers-reduced-motion:reduce){',
      '.bvi-root *,.bvi-root *::before,.bvi-root *::after{transition:none!important;animation:none!important}',
      '}',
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
     * @returns {any} compact dependency status row or callout.
     */
    function DependencySection(props) {
      const { state } = props;
      const translateFn = props.t;
      const ready = Boolean(state.dependency && state.dependency.speechToText);
      const title = h('span', { className: 'bvi-status__title' }, translateFn('dependency.title'));
      if (ready) {
        return h(
          'section',
          { className: 'bvi-dependency', 'data-bvi': 'dependency' },
          h(
            'div',
            { className: 'bvi-status' },
            h('span', { className: 'bvi-dot bvi-dot--ok', 'aria-hidden': 'true' }),
            h('span', { className: 'bvi-status__text' }, title, h('span', { className: 'bvi-status__sentence' }, translateFn('dependency.ready'))),
          ),
          Array.isArray(state.providers) && state.providers.length === 0
            ? h('p', { className: 'bvi-hint' }, translateFn('dependency.noProvider'))
            : null,
        );
      }
      return h(
        'section',
        { className: 'bvi-callout', 'data-bvi': 'dependency' },
        h(
          'div',
          { className: 'bvi-status' },
          h('span', { className: 'bvi-dot bvi-dot--bad', 'aria-hidden': 'true' }),
          h('span', { className: 'bvi-status__text' }, title, h('span', { className: 'bvi-status__sentence' }, translateFn('dependency.missing'))),
        ),
        h(
          'div',
          { className: 'bvi-callout__actions' },
          h('button', { type: 'button', className: 'bvi-button bvi-button--ghost', onClick: () => openOfficialBundle() }, translateFn('dependency.open')),
        ),
      );
    }

    /** @returns {any} chevron that rotates while its row is expanded. */
    function ChevronIcon() {
      return h(
        'svg',
        {
          className: 'bvi-chevron',
          width: 16,
          height: 16,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M4.5 6.5 8 10l3.5-3.5' }),
      );
    }

    /**
     * @param {{ id: string, testId: string, checked: boolean, disabled: boolean, label: string, hint?: string, warning?: string, onChange: Function }} props - switch facts.
     * @returns {any} switch built from the native checkbox plus a custom 44×26 track.
     */
    function SwitchField(props) {
      const { id, testId, checked, disabled, label, hint, warning, onChange } = props;
      const hintText = typeof hint === 'string' && hint !== '' ? h('span', { className: 'bvi-switch__hint' }, hint) : null;
      const warningText = typeof warning === 'string' && warning !== '' ? h('span', { className: 'bvi-switch__hint bvi-switch__hint--warn' }, warning) : null;
      return h(
        'label',
        { className: 'bvi-switch', htmlFor: id },
        h('input', {
          id,
          type: 'checkbox',
          className: 'bvi-visually-hidden bvi-switch__input',
          'data-bvi': testId,
          checked,
          disabled,
          onChange,
        }),
        h('span', { className: 'bvi-switch__track', 'aria-hidden': 'true' }, h('span', { className: 'bvi-switch__thumb' })),
        h('span', { className: 'bvi-switch__text' }, h('span', { className: 'bvi-switch__label' }, label), hintText, warningText),
      );
    }

    /** Settings page tabs, in display order. */
    const TABS = Object.freeze([
      Object.freeze({ id: 'services', labelKey: 'tabs.services' }),
      Object.freeze({ id: 'models', labelKey: 'tabs.models' }),
      Object.freeze({ id: 'interaction', labelKey: 'tabs.interaction' }),
    ]);

    /**
     * @param {{ active: string, onChange: Function, t: Function }} props - active tab and selector.
     * @returns {any} sticky three-segment tab bar.
     */
    function TabBar(props) {
      const { active, onChange } = props;
      const translateFn = props.t;
      const tabRefs = useRef({});
      const focusTab = (id) => {
        const node = tabRefs.current[id];
        if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus();
      };
      const onKeyDown = (event) => {
        const key = typeof event.key === 'string' ? event.key : '';
        if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        const current = TABS.findIndex((tab) => tab.id === active);
        const base = current === -1 ? 0 : current;
        const nextIndex =
          key === 'Home'
            ? 0
            : key === 'End'
              ? TABS.length - 1
              : (base + (key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length;
        const next = TABS[nextIndex];
        onChange(next.id);
        focusTab(next.id);
      };
      return h(
        'div',
        { className: 'bvi-tabbar', role: 'tablist', 'aria-label': translateFn('tabs.label'), onKeyDown },
        h(
          'div',
          { className: 'bvi-tabbar__inner' },
          TABS.map((tab) =>
            h(
              'button',
              {
                key: tab.id,
                type: 'button',
                role: 'tab',
                id: 'bvi-tab-' + tab.id,
                'aria-selected': tab.id === active ? 'true' : 'false',
                'aria-controls': 'bvi-panel-' + tab.id,
                tabIndex: tab.id === active ? 0 : -1,
                className: 'bvi-tab',
                'data-bvi': 'tab-' + tab.id,
                ref: (node) => {
                  tabRefs.current[tab.id] = node;
                },
                onClick: () => onChange(tab.id),
              },
              h('span', { className: 'bvi-tab__label' }, translateFn(tab.labelKey)),
            ),
          ),
        ),
      );
    }

    /**
     * @param {{ id: string, active: boolean, children: any }} props - panel identity and visibility.
     * @returns {any} one tab panel; inactive panels stay mounted but hidden.
     */
    function SettingsPanel(props) {
      return h(
        'section',
        {
          id: 'bvi-panel-' + props.id,
          className: 'bvi-panel',
          role: 'tabpanel',
          'aria-labelledby': 'bvi-tab-' + props.id,
          'data-bvi': 'panel-' + props.id,
          hidden: props.active ? undefined : true,
        },
        props.children,
      );
    }

    /**
     * @param {unknown} languages - provider language codes.
     * @param {(key: string, params?: Record<string, unknown>) => string} translateFn - translator.
     * @returns {string} compact translated language list for the row's secondary line.
     */
    function languageSummary(languages, translateFn) {
      const codes = Array.isArray(languages) ? languages : [];
      const labels = codes
        .slice(0, 4)
        .map((code) => languageLabel(typeof code === 'string' ? code : '', translateFn))
        .filter((label) => label !== '');
      if (codes.length > 4) labels.push('…');
      return labels.join(' · ');
    }

    /**
     * @param {{ state: any, t: Function, busy: string, onSelect: Function }} props - selection facts and callback.
     * @returns {any} default-recognizer group.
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
        { className: 'bvi-group', 'data-bvi': 'selection' },
        h('h2', { className: 'bvi-group__title' }, translateFn('selection.title')),
        h(
          'div',
          { className: 'bvi-fields bvi-fields--2' },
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
     * @returns {any} cloud provider form shown inside the expanded row.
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
        { className: 'bvi-detail', id: 'bvi-cloud-detail-' + provider.id, 'data-bvi': 'cloud-card', 'data-provider': provider.id },
        h(
          'div',
          { className: 'bvi-fields' },
          fields.map((field) => {
            const saved = typeof savedFields[field.key] === 'string' ? savedFields[field.key] : '';
            const label = localize(field.label) || field.key;
            const controlId = 'bvi-cloud-' + provider.id + '-' + field.key;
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
                    id: controlId,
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
                  id: controlId,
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
              'div',
              { className: 'bvi-field', key: field.key },
              h(
                'div',
                { className: 'bvi-field__head' },
                h('label', { className: 'bvi-field__label', htmlFor: controlId }, label),
                field.required ? null : h('span', { className: 'bvi-field__note' }, translateFn('cloud.optional')),
              ),
              h(
                'div',
                { className: 'bvi-field__control' },
                control,
                canClear
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'bvi-button bvi-button--ghost bvi-button--compact',
                        'data-bvi': 'cloud-clear',
                        'data-field': field.key,
                        'aria-label': translateFn('cloud.clearSecret'),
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
          { className: 'bvi-form__actions' },
          typeof provider.docs === 'string' && provider.docs !== ''
            ? h('a', { className: 'bvi-link', href: provider.docs, target: '_blank', rel: 'noreferrer noopener' }, translateFn('cloud.docs'))
            : null,
          h(
            'button',
            {
              type: 'button',
              className: 'bvi-button',
              'data-bvi': 'cloud-save',
              disabled: cardBusy || dirtyFields.length === 0 || Object.keys(draft).length === 0,
              onClick: save,
            },
            cardBusy ? translateFn('saving') : translateFn('cloud.save'),
          ),
        ),
      );
    }

    /**
     * @param {{ state: any, t: Function, busy: string, onSave: Function }} props - cloud section facts.
     * @returns {any} cloud section: one accordion row per provider, only the open one renders its form.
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
      const [expanded, setExpanded] = useState(true);
      useEffect(() => {
        if (!cloud.some((provider) => provider.id === selectedId)) setSelectedId(defaultSelected);
      }, [cloud, selectedId, defaultSelected]);
      if (cloud.length === 0) {
        return h(
          'section',
          { className: 'bvi-group', 'data-bvi': 'cloud-list' },
          h('h2', { className: 'bvi-group__title' }, translateFn('cloud.title')),
          h('p', { className: 'bvi-hint' }, translateFn('cloud.empty')),
        );
      }
      const selected = cloud.find((provider) => provider.id === selectedId) ?? cloud[0];
      const settings = state.config !== null && typeof state.config === 'object' ? state.config[selected.id] : undefined;
      const toggle = (providerId) => {
        if (providerId === selectedId && expanded) {
          setExpanded(false);
          return;
        }
        setSelectedId(providerId);
        setExpanded(true);
      };
      return h(
        'section',
        { className: 'bvi-group', 'data-bvi': 'cloud-list' },
        h(
          'div',
          { className: 'bvi-group__head' },
          h('h2', { className: 'bvi-group__title' }, translateFn('cloud.title')),
          h('p', { className: 'bvi-hint' }, translateFn('cloud.hint')),
        ),
        h(
          'ul',
          { className: 'bvi-md-list bvi-rows' },
          cloud.map((provider) => {
            const active = selected !== undefined && provider.id === selected.id;
            const open = active && expanded;
            const metaParts = [];
            const languages = languageSummary(provider.languages, translateFn);
            if (languages !== '') metaParts.push(languages);
            if (provider.streaming === true) metaParts.push(translateFn('cloud.streaming'));
            const meta = metaParts.join(' · ');
            return h(
              'li',
              { key: provider.id, className: 'bvi-row-item' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'bvi-row',
                  'data-bvi': 'cloud-item',
                  'data-provider': provider.id,
                  'aria-pressed': open ? 'true' : 'false',
                  'aria-expanded': open ? 'true' : 'false',
                  'aria-controls': 'bvi-cloud-detail-' + provider.id,
                  onClick: () => toggle(provider.id),
                },
                h(
                  'span',
                  { className: 'bvi-row__body' },
                  h('span', { className: 'bvi-row__name' }, localize(provider.name)),
                  meta !== '' ? h('span', { className: 'bvi-row__meta' }, meta) : null,
                ),
                h(
                  'span',
                  { className: 'bvi-row__side' },
                  h(
                    'span',
                    { className: 'bvi-state ' + (provider.configured ? 'bvi-state--ok' : '') },
                    h('span', { className: 'bvi-state__dot', 'aria-hidden': 'true' }),
                    provider.configured ? translateFn('cloud.configured') : translateFn('cloud.unconfigured'),
                  ),
                ),
                h(ChevronIcon),
              ),
              open && selected !== undefined
                ? h(CloudCard, { provider: selected, settings, t: translateFn, busy, onSave })
                : null,
            );
          }),
        ),
      );
    }

    /**
     * @param {{ model: any, t: Function, busy: string, onVariant: Function, onPrepare: Function, onCancel: Function, onImportDir: Function, onClearDir: Function, providerRegistered: boolean, speechReady: boolean }} props - one local model.
     * @returns {any} local model form shown inside the expanded row.
     */
    function LocalCard(props) {
      const { model, busy, onVariant, onPrepare, onCancel, onImportDir, onClearDir, providerRegistered, speechReady } = props;
      const translateFn = props.t;
      const variants = Array.isArray(model.variants) ? model.variants : [];
      const install = model.install !== null && typeof model.install === 'object' ? model.install : { phase: 'unprepared' };
      const cardBusy = busy === 'local:' + model.id || install.phase === PREPARING_PHASE;
      const downloadSources = Array.isArray(model.downloadSources) ? model.downloadSources : [];
      const savedDir = typeof model.modelDir === 'string' ? model.modelDir : '';
      const [downloadSource, setDownloadSource] = useState(downloadSources.length > 0 ? downloadSources[0] : '');
      const [dirOpen, setDirOpen] = useState(savedDir !== '');
      const [dirDraft, setDirDraft] = useState(savedDir);
      useEffect(() => {
        setDirDraft(savedDir);
        if (savedDir !== '') setDirOpen(true);
      }, [savedDir]);
      useEffect(() => {
        if (downloadSources.length > 0 && !downloadSources.includes(downloadSource)) setDownloadSource(downloadSources[0]);
      }, [downloadSources, downloadSource]);
      const estimate = estimateText(model.setupEstimate, translateFn);
      const preparing = install.phase === PREPARING_PHASE;
      const needsInstall = install.phase === 'unprepared' || install.phase === 'cancelled' || install.phase === 'failed';
      const dirEnabled = providerRegistered && speechReady && !cardBusy;
      const variantField = variants.length > 1
        ? h(
            'div',
            { className: 'bvi-field' },
            h('label', { className: 'bvi-field__label', htmlFor: 'bvi-local-variant-' + model.id }, translateFn('local.variant')),
            h(
              'select',
              {
                id: 'bvi-local-variant-' + model.id,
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
        : null;
      const sourceField = downloadSources.length > 1
        ? h(
            'div',
            { className: 'bvi-field' },
            h('label', { className: 'bvi-field__label', htmlFor: 'bvi-local-source-' + model.id }, translateFn('local.downloadSource')),
            h(
              'select',
              {
                id: 'bvi-local-source-' + model.id,
                className: 'bvi-select',
                'data-bvi': 'local-source',
                value: downloadSource,
                disabled: cardBusy,
                onChange: (event) => setDownloadSource(event.target.value),
              },
              downloadSources.map((source) => h('option', { key: source, value: source }, source)),
            ),
          )
        : null;
      const hintText = preparing
        ? ''
        : !speechReady
          ? translateFn('local.disabled')
          : needsInstall && !providerRegistered
            ? translateFn('local.noProvider')
            : '';
      const dirField = variants.length > 0
        ? h(
            'div',
            { className: 'bvi-dir', 'data-bvi': 'local-model-dir-block' },
            h(
              'div',
              { className: 'bvi-dir__head' },
              h('label', { className: 'bvi-field__label', htmlFor: 'bvi-local-model-dir-' + model.id }, translateFn('local.modelDir.label')),
              savedDir !== ''
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'bvi-link bvi-link--button',
                      'data-bvi': 'local-model-dir-clear',
                      disabled: cardBusy,
                      onClick: () => void onClearDir(model.id),
                    },
                    translateFn('local.modelDirClear'),
                  )
                : h(
                    'button',
                    { type: 'button', className: 'bvi-link bvi-link--button', onClick: () => setDirOpen(false) },
                    translateFn('local.modelDir.hide'),
                  ),
            ),
            h(
              'div',
              { className: 'bvi-dir__control' },
              h('input', {
                id: 'bvi-local-model-dir-' + model.id,
                className: 'bvi-input',
                type: 'text',
                'data-bvi': 'local-model-dir',
                value: dirDraft,
                placeholder: translateFn('local.modelDirPlaceholder'),
                disabled: !dirEnabled,
                autoComplete: 'off',
                spellCheck: false,
                onChange: (event) => setDirDraft(event.target.value),
              }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'bvi-button bvi-button--ghost bvi-button--compact',
                  'data-bvi': 'local-model-dir-apply',
                  disabled: !dirEnabled || dirDraft.trim() === '',
                  onClick: () => void onImportDir(model.id, dirDraft.trim()),
                },
                translateFn('local.modelDirApply'),
              ),
            ),
            h('p', { className: 'bvi-hint bvi-break' }, translateFn('local.modelDirHint')),
            savedDir !== ''
              ? h(
                  'p',
                  { className: 'bvi-hint bvi-break', 'data-bvi': 'local-model-dir-active' },
                  translateFn('local.modelDirActive', { path: savedDir }),
                )
              : null,
          )
        : null;
      const dirArea = dirField === null
        ? null
        : dirOpen || savedDir !== ''
          ? h('div', { className: 'bvi-dir' }, h('div', { className: 'bvi-divider' }), dirField)
          : h(
              'div',
              { className: 'bvi-form__actions bvi-form__actions--start' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'bvi-link bvi-link--button',
                  'data-bvi': 'local-model-dir-open',
                  disabled: !dirEnabled,
                  onClick: () => setDirOpen(true),
                },
                translateFn('local.modelDir.open'),
              ),
            );
      const action = preparing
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
        : needsInstall && providerRegistered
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
          : null;
      return h(
        'div',
        { className: 'bvi-detail', id: 'bvi-local-detail-' + model.id, 'data-bvi': 'local-card', 'data-provider': model.id },
        variantField !== null || sourceField !== null ? h('div', { className: 'bvi-fields' }, variantField, sourceField) : null,
        variants.length > 1 ? h('p', { className: 'bvi-hint' }, translateFn('local.variantHint')) : null,
        estimate !== '' ? h('p', { className: 'bvi-hint' }, estimate) : null,
        install.phase === 'failed' ? h('p', { className: 'bvi-error' }, phaseText(install, translateFn)) : null,
        preparing && typeof install.progress === 'number'
          ? h(
              'div',
              {
                className: 'bvi-progress',
                'data-bvi': 'local-progress',
                role: 'progressbar',
                'aria-valuemin': 0,
                'aria-valuemax': 100,
                'aria-valuenow': install.progress,
              },
              h('div', { className: 'bvi-progress__track' }, h('div', { className: 'bvi-progress__fill', style: { transform: 'scaleX(' + install.progress / 100 + ')' } })),
              h('span', { className: 'bvi-progress__label' }, install.progress + '%'),
            )
          : null,
        hintText !== '' ? h('p', { className: 'bvi-hint' }, hintText) : null,
        dirArea,
        action !== null ? h('div', { className: 'bvi-form__actions' }, action) : null,
      );
    }

    /**
     * @param {{ state: any, t: Function, busy: string, onVariant: Function, onPrepare: Function, onCancel: Function, onImportDir: Function, onClearDir: Function }} props - local section facts.
     * @returns {any} local-model section: one accordion row per model, only the open one renders its form.
     */
    function LocalSection(props) {
      const { state, busy, onVariant, onPrepare, onCancel, onImportDir, onClearDir } = props;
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
      const [expanded, setExpanded] = useState(true);
      useEffect(() => {
        if (!local.some((model) => model.id === selectedId)) setSelectedId(defaultSelected);
      }, [local, selectedId, defaultSelected]);
      if (local.length === 0) {
        return h(
          'section',
          { className: 'bvi-group', 'data-bvi': 'local-list' },
          h('h2', { className: 'bvi-group__title' }, translateFn('local.title')),
          h('p', { className: 'bvi-hint' }, translateFn('local.empty')),
        );
      }
      const selected = local.find((model) => model.id === selectedId) ?? local[0];
      const providers = Array.isArray(state.providers) ? state.providers : [];
      const registered = new Set(providers.map((provider) => provider.id));
      const toggle = (modelId) => {
        if (modelId === selectedId && expanded) {
          setExpanded(false);
          return;
        }
        setSelectedId(modelId);
        setExpanded(true);
      };
      return h(
        'section',
        { className: 'bvi-group', 'data-bvi': 'local-list' },
        h(
          'div',
          { className: 'bvi-group__head' },
          h('h2', { className: 'bvi-group__title' }, translateFn('local.title')),
          h('p', { className: 'bvi-hint' }, translateFn('local.hint')),
        ),
        h(
          'ul',
          { className: 'bvi-md-list bvi-rows' },
          local.map((model) => {
            const active = selected !== undefined && model.id === selected.id;
            const open = active && expanded;
            const install = model.install !== null && typeof model.install === 'object' ? model.install : { phase: 'unprepared' };
            const installed = isInstalledPhase(install);
            const variants = Array.isArray(model.variants) ? model.variants : [];
            const variant = variants.find((entry) => entry.id === model.variant);
            const metaParts = [];
            if (variant !== undefined) {
              metaParts.push(localize(variant.label));
              if (typeof variant.bytes === 'number') metaParts.push(translateFn('local.size', { size: formatBytes(variant.bytes) }));
            } else {
              const languages = languageSummary(model.languages, translateFn);
              if (languages !== '') metaParts.push(languages);
            }
            if (model.streaming === true) metaParts.push(translateFn('local.streaming'));
            if (typeof model.modelDir === 'string' && model.modelDir !== '') metaParts.push(translateFn('local.modelDirShort'));
            const meta = metaParts.filter((part) => part !== '').join(' · ');
            const failed = install.phase === 'failed';
            const statusLabel = installed
              ? translateFn('local.installed')
              : failed
                ? translateFn('local.phase.failedShort')
                : install.phase === 'cancelled'
                  ? translateFn('local.phase.cancelled')
                  : translateFn('local.phase.unprepared');
            const statusClass = installed ? 'bvi-state--ok' : failed ? 'bvi-state--bad' : '';
            return h(
              'li',
              { key: model.id, className: 'bvi-row-item' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'bvi-row',
                  'data-bvi': 'local-item',
                  'data-provider': model.id,
                  'aria-pressed': open ? 'true' : 'false',
                  'aria-expanded': open ? 'true' : 'false',
                  'aria-controls': 'bvi-local-detail-' + model.id,
                  onClick: () => toggle(model.id),
                },
                h(
                  'span',
                  { className: 'bvi-row__body' },
                  h('span', { className: 'bvi-row__name' }, localize(model.name)),
                  meta !== '' ? h('span', { className: 'bvi-row__meta' }, meta) : null,
                ),
                h(
                  'span',
                  { className: 'bvi-row__side' },
                  h(
                    'span',
                    { className: 'bvi-state ' + statusClass },
                    h('span', { className: 'bvi-state__dot', 'aria-hidden': 'true' }),
                    statusLabel,
                  ),
                ),
                h(ChevronIcon),
              ),
              open && selected !== undefined
                ? h(LocalCard, {
                    model: selected,
                    t: translateFn,
                    busy,
                    onVariant,
                    onPrepare,
                    onCancel,
                    onImportDir,
                    onClearDir,
                    providerRegistered: registered.has(selected.id),
                    speechReady,
                  })
                : null,
            );
          }),
        ),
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

    /** The two release actions, in display order. */
    const RELEASE_ACTIONS = Object.freeze([
      Object.freeze({ value: 'insert', labelKey: 'preferences.release.insert' }),
      Object.freeze({ value: 'send', labelKey: 'preferences.release.send' }),
    ]);

    /**
     * @param {{ state: any, t: Function, busy: string, onSave: Function, onResetHint: Function }} props - preferences facts.
     * @returns {any} preferences group: segmented release action, sliders, switches and save block.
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
      const warning = draft.streaming && !streamingSupported ? translateFn('preferences.streamingUnsupported') : '';
      return h(
        'section',
        { className: 'bvi-group', 'data-bvi': 'preferences' },
        h('h2', { className: 'bvi-group__title' }, translateFn('preferences.title')),
        h(
          'div',
          { className: 'bvi-sheet' },
          h(
            'div',
            { className: 'bvi-sheet__row' },
            h(
              'div',
              { className: 'bvi-field' },
              h('span', { className: 'bvi-field__label' }, translateFn('preferences.releaseAction')),
              h(
                'div',
                { className: 'bvi-seg', role: 'radiogroup', 'aria-label': translateFn('preferences.releaseAction') },
                RELEASE_ACTIONS.map((option) =>
                  h(
                    'label',
                    { key: option.value, className: 'bvi-seg__option' + (draft.releaseAction === option.value ? ' bvi-seg__option--active' : '') },
                    h('input', {
                      type: 'radio',
                      className: 'bvi-visually-hidden',
                      name: 'bvi-release-action',
                      'data-bvi': 'preference-release',
                      'data-value': option.value,
                      value: option.value,
                      checked: draft.releaseAction === option.value,
                      disabled: cardBusy,
                      onChange: () => setDraft({ ...draft, releaseAction: option.value }),
                    }),
                    h('span', null, translateFn(option.labelKey)),
                  ),
                ),
              ),
            ),
          ),
          h(
            'div',
            { className: 'bvi-sheet__row' },
            h(
              'div',
              { className: 'bvi-field' },
              h(
                'div',
                { className: 'bvi-field__head' },
                h('label', { className: 'bvi-field__label', htmlFor: 'bvi-preference-hold' }, translateFn('preferences.holdDelay')),
                h('span', { className: 'bvi-range__value' }, translateFn('preferences.current', { value: draft.holdDelayMs })),
              ),
              h('input', {
                id: 'bvi-preference-hold',
                type: 'range',
                className: 'bvi-range',
                'data-bvi': 'preference-hold',
                min: 150,
                max: 1000,
                step: 10,
                value: draft.holdDelayMs,
                disabled: cardBusy,
                onChange: (event) => setDraft({ ...draft, holdDelayMs: Number(event.target.value) }),
              }),
            ),
          ),
          h(
            'div',
            { className: 'bvi-sheet__row' },
            h(
              'div',
              { className: 'bvi-field' },
              h(
                'div',
                { className: 'bvi-field__head' },
                h('label', { className: 'bvi-field__label', htmlFor: 'bvi-preference-cancel' }, translateFn('preferences.cancelDistance')),
                h('span', { className: 'bvi-range__value' }, translateFn('preferences.currentPx', { value: draft.cancelDistancePx })),
              ),
              h('input', {
                id: 'bvi-preference-cancel',
                type: 'range',
                className: 'bvi-range',
                'data-bvi': 'preference-cancel',
                min: 40,
                max: 200,
                step: 4,
                value: draft.cancelDistancePx,
                disabled: cardBusy,
                onChange: (event) => setDraft({ ...draft, cancelDistancePx: Number(event.target.value) }),
              }),
            ),
          ),
          h(
            'div',
            { className: 'bvi-sheet__row' },
            h(SwitchField, {
              id: 'bvi-preference-composer-hint',
              testId: 'preference-composer-hint',
              checked: draft.composerHint,
              disabled: cardBusy,
              label: translateFn('preferences.composerHintLabel'),
              onChange: (event) => setDraft({ ...draft, composerHint: event.target.checked }),
            }),
          ),
          h(
            'div',
            { className: 'bvi-sheet__row' },
            h(SwitchField, {
              id: 'bvi-preference-streaming',
              testId: 'preference-streaming',
              checked: draft.streaming,
              disabled: cardBusy,
              label: translateFn('preferences.streaming'),
              hint: translateFn('preferences.streamingHint'),
              warning,
              onChange: (event) => setDraft({ ...draft, streaming: event.target.checked }),
            }),
          ),
          h(
            'div',
            { className: 'bvi-sheet__row bvi-sheet__row--between' },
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
        ),
        h(
          'div',
          { className: 'bvi-form__actions' },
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
     * @returns {any} keyboard-shortcut group.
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
       * Capture a keydown while recording: modifiers alone are ignored, and a complete, valid
       * combination commits to the draft. The event is consumed so the input component's global
       * shortcut never sees the settings-page keystroke.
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
        { className: 'bvi-group', 'data-bvi': 'shortcut' },
        h('h2', { className: 'bvi-group__title' }, translateFn('shortcut.title')),
        h('p', { className: 'bvi-hint' }, translateFn('shortcut.hint')),
        h(
          'div',
          { className: 'bvi-sheet' },
          h(
            'div',
            { className: 'bvi-sheet__row' },
            h(SwitchField, {
              id: 'bvi-shortcut-enabled',
              testId: 'shortcut-enabled',
              checked: draft.enabled,
              disabled: sectionBusy,
              label: translateFn('shortcut.enabled'),
              hint: !draft.enabled && !recording ? translateFn('shortcut.disabledHint') : '',
              onChange: (event) => setDraft({ ...draft, enabled: event.target.checked }),
            }),
          ),
          h(
            'div',
            { className: 'bvi-sheet__row bvi-shortcut' },
            h(
              'kbd',
              {
                className: 'bvi-kbd',
                'data-bvi': 'shortcut-label',
                'aria-label': label === '' ? translateFn('shortcut.unset') : translateFn('shortcut.current', { label }),
              },
              label === '' ? translateFn('shortcut.unset') : label,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'bvi-button bvi-button--ghost',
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
            error !== ''
              ? h('p', { className: 'bvi-error', role: 'alert', 'data-bvi': 'shortcut-error' }, error)
              : null,
          ),
        ),
        h(
          'div',
          { className: 'bvi-form__actions' },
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
     * @returns {any} collapsed notes section.
     */
    function NotesSection(props) {
      const translateFn = props.t;
      const paragraphs = ['notes.dependency', 'notes.cloudAudio', 'notes.localAudio', 'notes.storage', 'notes.api', 'notes.delete'];
      return h(
        'details',
        { className: 'bvi-notes', 'data-bvi': 'notes' },
        h(
          'summary',
          { className: 'bvi-notes__summary' },
          h('span', null, translateFn('notes.title')),
          h(ChevronIcon),
        ),
        h(
          'div',
          { className: 'bvi-notes__body' },
          paragraphs.map((key) => h('p', { key, className: 'bvi-hint' }, translateFn(key))),
        ),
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
      const [tab, setTab] = useState('services');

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
      const onImportDir = useCallback(
        (providerId, modelDir) => run('local:' + providerId, () => servicePost('/prepare', { providerId, modelDir }), 'local.modelDirSaved'),
        [run],
      );
      const onClearDir = useCallback(
        (providerId) => run('local:' + providerId, () => servicePost('/prepare', { providerId, modelDir: null }), 'local.modelDirCleared'),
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
          h(
            'div',
            { className: 'bvi-content' },
            error !== ''
              ? h(
                  'section',
                  { className: 'bvi-group' },
                  h('p', { className: 'bvi-notice bvi-notice--error', role: 'alert', 'data-bvi': 'notice' }, error),
                  h(
                    'div',
                    { className: 'bvi-form__actions' },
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
          ),
        );
      }
      return h(
        'div',
        { className: 'bvi-root', 'data-bvi': 'settings' },
        h(
          'div',
          { className: 'bvi-content' },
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
                error + ' ',
                h('button', { type: 'button', className: 'bvi-button bvi-button--ghost', onClick: () => void reload(false) }, translateFn('retry')),
              )
            : null,
          h(DependencySection, { state, t: translateFn }),
          h(TabBar, { active: tab, onChange: setTab, t: translateFn }),
          h(
            'div',
            { className: 'bvi-panels' },
            h(
              SettingsPanel,
              { id: 'services', active: tab === 'services' },
              h(SelectionSection, { state, t: translateFn, busy, onSelect }),
              h(CloudSection, { state, t: translateFn, busy, onSave: onSaveCloud }),
            ),
            h(
              SettingsPanel,
              { id: 'models', active: tab === 'models' },
              h(LocalSection, { state, t: translateFn, busy, onVariant, onPrepare, onCancel, onImportDir, onClearDir }),
            ),
            h(
              SettingsPanel,
              { id: 'interaction', active: tab === 'interaction' },
              h(PreferencesSection, { state, t: translateFn, busy, onSave: onSavePreferences, onResetHint }),
              h(ShortcutSection, { state, t: translateFn, busy, onSave: onSaveShortcut }),
              h(NotesSection, { t: translateFn }),
            ),
          ),
        ),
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
