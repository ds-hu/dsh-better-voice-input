# DSH 客户端插件 / Remote / 插槽 / HTTP 路由 集成规格

> 适用范围：`@ds-hu/dsh-better-voice-input` 五个包（`core`、`service`、`cloud`、`local`、`input`）与
> 官方 DSH 0.2.2-rc.5 安装的对接面。本文是**实施规格**：每节先给结论，再给可直接粘贴的最小代码，
> 最后给证据（`文件:行号`）。与 `docs/ARCHITECTURE.md` / `docs/CONTRACTS.md` 已定设计冲突的地方，
> 在 §0.1 单列「校正建议」，由 Lead 决定是否修改契约；本文不修改任何契约文件。
>
> 事实来源（按优先级）：
> 1. 本机安装的官方源码（`src/` 随 npm 包发布，是 0.2.2-rc.5 的权威实现）；
> 2. 本机安装的官方文档（`docs/`）与各包 `README.md`；
> 3. 本机 shell 构建产物（仅用于确认浏览器静态模块表，属构建产物而非源码）。
>
> 路径简写，全文通用：
>
> - `$DSH` = `/usr/local/lib/node_modules/@deepseek-ai/dsh`（DSH 0.2.2-rc.5 安装目录）
> - `$PKG` = `$DSH/node_modules/@deepseek-ai`（官方包源码；`src/`、`lib/` 均随包发布）
> - `$DIST` = `$DSH/node_modules/@deepseek-ai/dsh-web-frontend/dist/assets/index-Ciz7DZxv.js`（shell 构建产物）
>
> 证据可信度标记：无标记 = 直接读源码确认；「未验证」= 只能从构建产物、文档描述或运行行为推断，
> 见 §F 的验证方法。

---

## 0. 结论速览

### 0.1 十二条硬结论

| # | 结论 | 对实现的影响 |
| --- | --- | --- |
| 1 | 浏览器入口必须是**手写 lazy-CJS 经典脚本**：`window.__ModuleLoader__.load({ id: <包名>, factory: (require) => plugin })`；`id` 必须等于 `package.json.name`；`factory` 只在首次 materialize 时执行一次，返回 Cordis 插件对象 `{ name?, inject?, apply(ctx) }`。 | `packages/*/lib/client.js` 直接手写，无需打包器。 |
| 2 | `factory(require)` 只能 `require` **平台静态模块表**里的东西：`react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@deepseek-ai/cordis`、`zod`、`@tanstack/react-virtual`、`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-dockkit`；**本仓库约定只用 React（+ `react-dom` 的 `createPortal`，全屏浮层需要）**。 | 控件全部本地写；不 `require` 官方 feature 包。 |
| 3 | 宿主只扫描**当前激活的 Loader 行**里声明了 `dsh.client` 的包；多包 bundle 里**没有独立行的客户端包不会被扫描**。`dsh.client.platform` 必须是 `'web'`；`exports["./client"]` 必须存在（字符串或 `{default:string}`）。 | `service`/`input` 各自必须有 `cordis.patch.yml` 行；`core` 无行无 client。 |
| 4 | 客户端插件**不能** import/require 官方 `@deepseek-ai/dsh-experimental-api-speech-to-text/remote`，也**不能**自己调 `ctx.remote.$mount()`：remote 贡献是生成产物 + 官方 ui 客户端内联的 `createTypertRemoteInfo`，不在静态表、也不是可 require 的 client 包。 | **不依赖 `ctx.remote.speech`**；语音能力走我们 service 的 Host HTTP 路由（Host 侧直接 `ctx.speechToText`），设置页/手势均可独立于官方 client UI 工作。 |
| 5 | Host 侧 `ctx.speechToText.register(provider)` 是官方 seam：`register(provider)` 返回 `() => Promise<void>` 幂等 disposer，在 `ctx.effect` 清理；`id` 重复直接 throw；provider 形状 `{ info, preparation?, transcribe }`。 | `cloud`/`local` 行 `inject: ['speechToText']`；官方 bundle 关掉时行保持 inactive（不失败）。 |
| 6 | `conversation.input.overlay` 是 `list`/`session` 插槽，注册选项 `id`(必需)/`order`/`label` + 通用 `name`/`locale`/`inject`；组件收到 session 标准 props（含 `sessionId`、`inputActions`、`useInput` 等），**没有 `locked`**；渲染位置是 composer card 内零高度的 `.overlayAnchor`，**fixed/全屏浮层必须 `createPortal` 到 `document.body`**。 | 长按检测挂在 `[data-composer-card]` 上；全屏录音层 portal。 |
| 7 | `inputActions` 精确语义：`captureInsertion(): TokenSpan{start,end,draftRev}`、`insertText(text, span): boolean`（草稿已变/提交锁定时**返回 false**，不是抛错）、`setDraft(text)` 整体替换、`submit()` 进入提交事务、`persistDraft()`、附件三件套。 | 录制开始时 capture，识别完成 insertText；false 时降级 setDraft 或展示待插入文案。 |
| 8 | `plugins.bundle.config` 是 `keyed`/`root` 插槽，`key` **必须等于根 bundle 的 npm 包名**（`@ds-hu/dsh-better-voice-input`），页面只在 bundle 详情页、位于描述与行列表之间渲染；owner props 只有 `{ view: 'summary' \| 'page', form?: ConfigPageForm }`，且当前页面分发 **`page` 时不传 `form`** → 表单必须自绘、经自己的 HTTP API 保存。 | 设置页自绘 + `GET/POST /state|config|...`。 |
| 9 | 小语言 `ctx.locale.register(NS, { zh, en })` + 注册项 `locale: NS` 自动获得 `t(key, params)`；fallback 链最终落到 `en`（内置 zh 回退 en，ja/es/fr/de/ru/pt 也回退 en）；缺失 key 再落到 key 本身。`locale/*.json` 只承载 Plugins 面板显示用的 `meta.title/description`（+ `icon`），与运行时字典是两回事。 | zh/en 双语字典在 `apply` 内 `ctx.effect` 注册；根 bundle 与每个行包各带 `locale/*.json` meta。 |
| 10 | Host 的 `ctx.webServer.register({kind:'exact'\|'prefix', path, handler})` 存在且返回 disposer，但**没有任何内建鉴权**（只做最长前缀匹配，handler 自己负责响应）。浏览器可达的 JSON API 有两条路：①（推荐）`ctx.connection.fetch.register({path:'/api/<name>', methods, requestBody:'buffered', fetch})`，内建 Host/Origin 围栏 + 浏览器 Cookie 鉴权，仅 owner Peer 可达（否则 401/403）；②（现有契约）`webServer` 前缀路由 + 自己校验 Origin/Sec-Fetch-Site 与大小上限。 | 见 §0.2 校正建议 R1。 |
| 11 | 行配置 `!!js dshHomePath('better-voice-input')` 可用：Loader 在行配置求值时以 `with (ctx) { eval(expr) }` 执行，`dshHomePath` 在 boot 时由 app-boot `ctx.provide('dshHomePath', ...)` 提供；运行时也可 `ctx.get('dshHomePath')`。纯 JS 行**不必**声明 schemastery `Config`：没有 `runtime.Config` 时 Cordis 原样返回配置。 | patch 里用 `!!js`；`core` 的 `resolveDataRoot` 兜底。 |
| 12 | 无构建客户端的可行测试：`vm.createContext` 伪造 `window.__ModuleLoader__` + 假 `require('react')` + mock `ctx`，捕获注册并直接调用 `factory(require)`；需要真实渲染时用 devDependency `jsdom` + 真实 `react`/`react-dom/client`（better-workspaces 已有先例）。**本地不跑，只进 CI**。 | `test/client-harness.mjs`。 |

### 0.2 对现有契约的校正建议（Lead 决定，本文不改契约）

| 编号 | 位置 | 现状 | 建议 | 理由/证据 |
| --- | --- | --- | --- | --- |
| R1 | `docs/CONTRACTS.md` §service `inject = ['webServer']` + 前缀路由 | 自校验 same-origin | **改用 `ctx.connection.fetch.register` 注册精确路由**（`inject = ['connection']`，7 条精确路径），保留 `webServer` 方案作为兜底 | connection 精确路由在 trust/auth 之后才进入 handler，只有 owner Peer 可达；`webServer` 路由完全裸奔。见 §D.1。 |
| R2 | `docs/ARCHITECTURE.md` §4.1 只说 `ctx.slots.register({name,id,locale}, VoiceGesture)` | 缺 `ctx.slots.inject(ownerKey, cb)` 包裹 | 按官方规则必须包在 `ctx.slots.inject('conversation.input.overlay', () => register(...))` 里，直接 register 到未声明的 slot 会 throw；owner 重挂载时自动重注册 | `$PKG/dsh-cordis-client-runner/src/client/slot-catalog.ts:72-78`（CLIENT_NOTES 第 1/2 条） |
| R3 | `docs/ARCHITECTURE.md` §4.1「renders a zero-size anchor」 | 未写清 anchor 是 slot 实现自带的 `.overlayAnchor` | 我们的组件返回 `null`（idle）或 portal 出去的浮层；不要在 composer card 里占高度 | `$PKG/dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:468`；`InputBar.module.css:136` |
| R4 | `AGENTS.md`「may only `require` baseline modules (React)」 | 措辞可能被读成禁止 `react-dom` | 明确写「React 与 `react-dom`（`createPortal` 需要）」 | 静态表包含 `react-dom`：`$DIST` 的 `qJ()` 静态表；`react` 版本 18.3.1；全屏浮层 portal 是官方插槽契约要求 |
| R5 | `docs/CONTRACTS.md` §config-store `resolveDataRoot` 兜底 `~/.dsh/better-voice-input` | `process.env.DSH_HOME` 在 Host 进程不保证存在 | Host 进程优先 `ctx.get('dshHomePath')('better-voice-input')`（或 row config 的 `dataRoot`）；库函数只接受显式 `dataRoot`，不做全局推断 | `$PKG/dsh-app-boot/src/index.ts:1243`；`$PKG/dsh-home-paths/src/index.ts:135-162` |
| R6 | `docs/ARCHITECTURE.md` §3.5 `GET /state` 轮询 | 轮询 1.5s 可用但准备进度会滞后 | 可接受（v0.1）；如需秒级进度，Host 侧对 `speechToText.follow()` 做 1 个常驻订阅缓存快照即可，不引入 SSE | `$PKG/dsh-experimental-speech-to-text/src/index.ts:97`（follow 合并中间态） |

---

## A. 浏览器插件模块格式

### A.1 加载链路（从 profile 到浏览器）

结论：

1. Host 端 `@deepseek-ai/dsh-client-modules` 枚举**当前激活的 Loader 条目**（不是 `package.json` 全量依赖），
   对每个条目找到「最近一个声明了同名 name 的 package.json」；只有 `dsh.client` 存在且
   `platform === 'web'` 才算客户端行（`resolveMeta`，`$PKG/dsh-client-modules/src/index.ts:891-919`）。
2. 客户端行必须能从 `exports` 解析出 `"./client"`，否则抛错
   `client-modules: <pkg> declares dsh.client but exports no "./client" bundle`
   （`$PKG/dsh-client-modules/src/index.ts:908`；解析实现 `:203-214`）。
3. Host 把合成好的 `WebBootGraph` 写进 `window.__DSH_BOOT__`，并在 parser-preload 脚本执行前安装
   `window.__ModuleLoader__` 门面；脚本加载时只**注册 factory**，模块体（含 CSS 注入等副作用）在首次
   materialize 时才执行（`$PKG/dsh-client-modules/README.md:43`、`:77`；
   `$DSH/docs/subsystems/web-client.md:26`）。
4. Web boot kernel 创建模块系统（带平台静态表）→ `prefetchImmediateTier()` 预取
   `immediately` 行 → 挂 vendored Cordis Loader → 逐个创建 entry（服务依赖决定激活，模块图顺序只决定
   同步 require 能否立刻 materialize）→ 全部 settled 后 `ui-renderer` hydrate 根节点。
   （`$DIST` 中 `prefetchImmediateTier` 与 `staticModules:qJ()` 调用链；`$DSH/docs/subsystems/web-client.md:24-26`）

### A.2 手写模块外壳（可直接粘贴的骨架）

约束（来自官方实现与本仓库已有插件 better-search）：

- 必须是**经典脚本**：不能出现顶层 `import`/`export`、顶层 `await`（better-search 的 smoke test 会检查
  `lib/client.js` 能被 `new vm.Script(source)` 解析且含 `window.__ModuleLoader__.load(`：
  `/workspace/projects/github/dsh-plugins/dsh-better-search/test/client-smoke.mjs:80-84`）；
- `id` 必须等于包名（smoke test 断言 `registration.id === package.json.name`，同文件 `:422`）；
- `factory` 返回 Cordis 插件对象；同一 entry 重复注册会 throw（`$PKG/dsh-client-modules/README.md:43`）；
- `require` 是同步的、只认静态表/已注册 factory；循环 require 直接 throw（factory-form CJS 拿不到半成品
  exports，`$PKG/dsh-client-modules/README.md:77`）。

```js
// packages/input/lib/client.js —— 手写 lazy-CJS 浏览器入口骨架
window.__ModuleLoader__.load({
  id: '@ds-hu/dsh-bvi-input',
  factory: (require) => {
    const React = require('react');
    const { createPortal } = require('react-dom');

    // 该工厂只在首次 materialize 时执行一次；模块级状态即“包私有”状态。
    let styles;
    const mountStyles = () => {
      if (styles) return;
      styles = document.createElement('style');
      styles.setAttribute('data-plugin', '@ds-hu/dsh-bvi-input');
      styles.textContent = `.bvi-overlay { position: fixed; inset: 0; z-index: 1200; }`;
      document.head.append(styles);
    };

    const VoiceGesture = (props) => {
      // 组件实现见 §C.1/§D 的 HTTP 调用；idle 时返回 null，不阻塞输入框。
      return null;
    };

    return {
      name: 'bvi-input',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => { mountStyles(); return () => { styles?.remove(); styles = undefined; }; }, 'bvi-input: styles');
        ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
          name: 'conversation.input.overlay',
          id: 'bvi-input',            // list 插槽必需；稳定 id 保证重挂载幂等
          order: 100,
          locale: 'better-voice-input',
        }, VoiceGesture));
      },
    };
  },
});
```

配套 `packages/input/package.json` 关键字段（完整的发布清单见 §E.1）：

```json
{
  "name": "@ds-hu/dsh-bvi-input",
  "type": "module",
  "main": "lib/index.js",
  "exports": {
    ".": "./lib/index.js",
    "./client": "./lib/client.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg",
    "./package.json": "./package.json"
  },
  "dsh": {
    "client": {
      "platform": "web",
      "inject": [
        "@deepseek-ai/dsh-client-ui-conversation",
        "@deepseek-ai/dsh-client-locale"
      ]
    }
  }
}
```

注意 `main` 的 host 半必须是**可 import 的模块**（TS 源码是 `export function apply() {}` 的 no-op，
`$PKG/dsh-experimental-client-ui-voice-input/src/index.ts:1-3`）；纯客户端包也必须有 host 行（见 A.5）。

### A.3 `dsh.client` 四个字段的精确语义

`parseDshClient` 只接受这四个字段，类型不对直接抛错（`$PKG/dsh-client-modules/src/client/manifest.ts:173-193`）：

| 字段 | 类型 | 语义 | 对本项目 |
| --- | --- | --- | --- |
| `platform` | `string`，必须 `'web'` | 非 web 不当作浏览器行（`resolveMeta` `:905`） | 固定 `'web'` |
| `inject` | `string[]`（包名） | **包名依赖边**：①保证这些行的 factory 先到达（materialize 前）；②Cordis 用同一组边组合 entry（`manifest.ts:44-51`、`:62-63`）。缺失的包名不报错，只是没有边。 | `input` 列 `@deepseek-ai/dsh-client-ui-conversation`（overlay 的声明者）与 `@deepseek-ai/dsh-client-locale`；`service` 只列 locale（设置页不依赖 conversation）。**不要**列官方 ui-voice-input（我们不用 `remote.speech`）。 |
| `external` | `string[]` | 非基线模块请求：要么是「提供该模块的包行」（`<pkg>/client` 与裸包名同义），要么是静态表名；会参与模块图排序，缺失供应商/自引用/环直接抛错（`$PKG/dsh-client-modules/src/index.ts:543-590`） | **留空**。我们只 require 静态表里的 `react`/`react-dom`。 |
| `immediately` | `boolean` | 只影响「stage-one 预取」：boot 时提前加载脚本注册 factory，不提前执行模块体（`manifest.ts:47-50`、`:129-133`） | 不需要。首次交互才注册 slot 组件，脚本体积很小。 |

`dsh.client.inject` 与插件对象里的 `inject` 是**两套**东西：

- `dsh.client.inject` = 包名/图边（Host 编排用）；
- 插件对象 `inject` = Cordis **服务名**（`slots`、`locale`、`remote` 等），不满足则插件保持 inactive
  （`$DSH/docs/cordis-api/registry.md:73-80`）。

### A.4 插件对象形状与 `apply` 约定

- 支持函数插件、类插件、`{ apply }` 对象插件；`apply(ctx, config)` 的返回值是 disposer（可以是 async），
  `ctx.effect` 里的资源在 fiber unload 时逆序清理（`$DSH/docs/cordis-api/registry.md:62-83`、
  `$DSH/docs/cordis-api/fiber.md:8-33`）。
- 官方 voice-input 客户端把 `apply` 写成 `async function apply(ctx): Promise<() => Promise<void>>` 并在
  `mountVoiceInput` 里组合 remote 与 UI 的清理（`$PKG/dsh-experimental-client-ui-voice-input/src/client/mount.ts:72-77`）——说明返回 async disposer 合法；我们**不需要** async apply，保持同步即可。
- 推荐 `inject: ['slots', 'locale']`（模块级）为硬依赖；`remote`/`remote.speech` 这类可选依赖用
  `ctx.get(name)`（返回 `undefined` 不抛错）或 `ctx.inject([...], cb)`（服务出现后才执行，消失后自动清理）
  ——官方 `pluginNavigation` 就是后者的写法（`mount.ts:30-35`）。
- 客户端 `ctx` 是受限 Context：`ctx.get/on/provide/effect` 可用（`$PKG/dsh-cordis-client-runner/src/client/providers.ts:40-50`）；
  不要假设 Host 侧任何 socket/文件 API。

### A.5 多包 bundle 里哪些包会被扫描 / 谁必须有行

结论：**只有 Loader 行**。`resolveMeta` 的入参就是 Loader entry 的模块名（`$PKG/dsh-client-modules/src/index.ts:1078`），
找不到包根（`cordis:include` 内建、子路径入口）直接返回 `null`（`:891-897`）。所以：

- `service`、`input` 必须各有自己的 `cordis.patch.yml` 行（`bvi-service`、`bvi-input`），
  它们的 `name` 指向各自包，`package.json.dsh.client` 才会被扫描；
- `cloud`、`local` 只有 Host 行，**不要**声明 `dsh.client`（否则若哪天加行会要求 `exports["./client"]`）；
- `core` 既无行也无 `dsh.client`，不会出现在浏览器；
- 官方 bundle 就是范例：`ui-voice-input` 作为独立行插入（`$PKG/dsh-experimental-voice-input-bundle/cordis.patch.yml:12-13`；全文 13 行共四个行），
  其 host 半 `export function apply() {}` 是空实现（`src/index.ts:1-3`）。

推荐 patch（与现仓库 `cordis.patch.yml` 一致，仅补注释要点）：

```yaml
- insert:
    - id: bvi-service
      name: '@ds-hu/dsh-bvi-service'
      config:
        dataRoot: !!js dshHomePath('better-voice-input')
    - id: bvi-cloud
      name: '@ds-hu/dsh-bvi-cloud'
    - id: bvi-local
      name: '@ds-hu/dsh-bvi-local'
      config:
        dataRoot: !!js dshHomePath('better-voice-input', 'models')
    - id: bvi-input
      name: '@ds-hu/dsh-bvi-input'
```

行 id 与包名解耦：id 只用于 patch 定位与 UI 显示；`name` 决定加载哪个包。行 id 也出现在
`plugins.row.config` 的 key（`<bundle>#<rowId>`）里；我们不用行级配置页（用 bundle 配置页，见 C.3）。

### A.6 能否 import 官方 remote 贡献并自己 `$mount`？——不能，也不需要

结论：**不能**，且**不要**走这条路。

证据：

1. `ctx.remote` 只暴露已 mount 的命名空间；`remote.speech` 是官方 ui 客户端 mount 出来的
   （`$PKG/dsh-experimental-client-ui-voice-input/src/client/mount.ts:72-77`：
   `const disposeRemote = await ctx.remote.$mount(contribution)`，随后
   `ctx.inject(['remote.speech', ...], registerUi)`）。
2. 那个 `contribution` 是生成产物：`dsh-experimental-api-speech-to-text` 的 `lib/typert.remote-client.d.ts`
   默认导出 `TYPERT_REMOTE`，并 import 自 `@deepseek-ai/dsh-typert-protocol`；官方客户端把
   `createTypertRemoteInfo(...)` 内联进了自己的构建产物，所以它**只有作为官方 ui client 包的一部分**才可用。
   我们的手写 client 既解析不到该模块（不在静态表），也没有 `createTypertRemoteInfo`。
   （`$PKG/dsh-experimental-api-speech-to-text/lib/typert.remote-client.d.ts:1-33`）
3. 即使强行 `dsh.client.external: ["@deepseek-ai/dsh-experimental-client-ui-voice-input/client"]` 去复用它的
   内部符号，也拿不到贡献对象——贡献是模块内部常量，不是导出。

因此本项目的**降级/解耦策略**（也是 ARCHITECTURE 已定的方向，本文确认可行）：

- **浏览器端完全不依赖 `remote.speech`**：`input` 的识别走我们 service 的 Host HTTP API，Host 侧直接调用
  `ctx.speechToText`；`service` 设置页的 provider 列表/选择/准备进度也走 HTTP 轮询。
- 这样即使官方 bundle 的 **`ui-voice-input` 行被单独关掉**（行级开关，见 C.3 的"行"概念），只要
  `speech-to-text` 行还在，我们的功能就完整可用。
- 官方 bundle 完全关闭时：Host 侧 `speechToText` 不存在，`cloud`/`local` 行 inactive；service 的
  `GET /state` 返回 `dependency.speechToText: false`，设置页与手势 UI 显示「需要启用官方实验性语音输入
  bundle」的本地化提示（本地提示 = 不依赖任何远程服务）。
- 唯一放弃的能力：官方 client 的麦克风设备选择器（v0.1 本来就是 non-goal）、官方设置页的
  `SpeechPreparation` 卡片复用（我们自己按同样数据画）。

如果未来确实需要直连官方 remote，可选路径只有一条：在 `cordis.patch.yml` 中**不**改官方行、由我们的
client 在 `dsh.client.inject` 里列出官方 ui-voice-input 包，然后在运行时 `ctx.get('remote.speech')`；
但这会把我们的浏览器半新绑到官方客户端行的启用状态上，收益（省一次 HTTP 往返）远小于耦合成本。**不推荐。**

### A.7 客户端如何拿到所需 ctx 能力

| 需要 | 拿到方式 | 说明 |
| --- | --- | --- |
| `ctx.slots` | 模块级 `inject: ['slots']` | ui-renderer 在 boot 早期 provide |
| `ctx.locale` | 模块级 `inject: ['locale']` | 同上 |
| `ctx.get(x)` 任意服务 | 受限 Context 原生支持 | 不存在返回 `undefined` |
| 自有 HTTP API | 浏览器原生 `fetch('/api/better-voice-input/...', { credentials: 'same-origin' })` | 不依赖 `ctx.remote` |
| 打开 Plugins 面板某页 | `ctx.get('pluginNavigation')?.openBundle(pkg)` / `openList()` | 官方 `pluginNavigation` 只有 Plugin Manager 页在时可用；官方代码用 `ctx.inject(['pluginNavigation'])` + snapshot store 跟踪存在性（`mount.ts:28-35`），组件里用 `navigable ? () => openSettings() : undefined` 降级 |

---

## B. `ctx.remote.speech` 精确规格（供 Host 侧/对照，不直接使用）

> 本节完整记录，用于两件事：①Host 侧 `ctx.speechToText` 的语义对照（我们的 HTTP API 是它的薄封装）；
> ②若未来决定直连客户端 remote，可直接按本节实现。**v0.1 浏览器端不调用它。**

### B.1 前提与生命周期

- 命名空间 `speech` 由官方 `api-speech-to-text` 的 `SpeechController extends TypertRemoteService` 提供，
  构造函数里 `super(ctx, 'speechController', { namespace: 'speech' })`（`$PKG/dsh-experimental-api-speech-to-text/src/index.ts:28-37`）。
- 客户端只有在官方 ui 客户端 `$mount(contribution)` 后才有 `ctx.remote.speech`（§A.6）。
- 若官方 ui 行被关：`ctx.get('remote.speech')` 为 `undefined`；不要静态 `inject: ['remote.speech']`，否则
  我们的客户端插件会一直 inactive。

### B.2 Remote 方法签名（生成物，权威）

`$PKG/dsh-experimental-api-speech-to-text/lib/typert.remote-client.d.ts`：

```ts
interface TypertRemoteNamespace$737065656368 {
  cancelPreparation: (providerId) => Promise<RemoteResult<void>>
  catalog:           () => Promise<RemoteResult<SpeechCatalog>>
  configure:         (patch: { providerId?, language? }) => Promise<RemoteResult<void>>
  follow:            (signal?: AbortSignal) => RemoteStreamHandle<SpeechCatalog, never>
  prepare:           (providerId, options?: { downloadSource?: string }) => Promise<RemoteResult<void>>
  transcribe:        (request: { audioBase64, providerId?, language? }, signal?: AbortSignal) => Promise<RemoteResult<Transcript>>
}
```

- `configure` 的持久化落在官方 `speech-to-text` 行的 profile 配置（volatile 字段），**不是**我们自己的
  config.json；我们只需要在设置页调用它来切换 provider/language。
- `follow` 返回 `RemoteStreamHandle<SpeechCatalog, never>`：`AsyncIterable<SpeechCatalog>` + `send/end/dispose`
  （`$PKG/dsh-typert-protocol/src/types.ts:160-178`）。**直接迭代即可**，不需要 `$stream` 包装；
  `$stream` 只是官方的重连/流控封装，会给出 `RemoteStreamItem{value, accept()}`（官方用法见
  `readiness.ts:27-39`），`accept()` 是流控 token，`$stream` 才需要。手写 client 若想重连，自己用
  `AbortController` + 退避循环更简单。

### B.3 `RemoteResult` / `RemoteFailure`

```ts
type RemoteResult<T> = { ok: true, value: T } | { ok: false, error: RemoteFailure }   // $PKG/dsh-typert-protocol/src/types.ts:71-73
```

`RemoteFailure` = 按 code 判别的 union（`types.ts:44-62`）；通用码：

| code | details | 触发 |
| --- | --- | --- |
| `gateway/bad-request` | `{ issues? }` | 参数/编码不合法，owner 侧业务校验拒绝 |
| `gateway/cancelled` | `{}` | 调用方 signal 取消 / 后端取消 |
| `gateway/internal` | `{}` | 载体、分发或未分类 Host 失败 |
| `speech/invalid-audio` | `{ reason: string }` | 音频编码或体积超限（api 包在解码前预检） |
| `speech/transcription-failed` | `{ reason: string }` | provider 拒绝/抛错（含 WAV 校验失败、识别失败） |

（`$PKG/dsh-experimental-api-speech-to-text/lib/types/types.d.ts:3-13`；controller 抛出点
`src/index.ts:93` 与 `:108`）

注意 `RemoteError` 是 `Error` 子类、带 `code`/`details`；但生成方法的返回是 **result 对象**，所以调用侧
`if (!result.ok) { result.error.message }`，不要 try/catch 去接业务错误（只有装配/参数数量错误会 reject）。

### B.4 `SpeechCatalog` / `SpeechPreparationState` / `Transcript` 字段

```ts
// 目录 = 快照 + 录音上限（api 包在 snapshot 上叠加两字段）
interface SpeechCatalog extends SpeechSnapshot {
  maxAudioBytes: number          // 默认 4 * 1024 * 1024（Config 可改，min 46）
  maxDurationSeconds: number     // 默认 120（min 1）
}
interface SpeechSnapshot {
  providers: readonly SpeechProviderView[]
  selection: { providerId: SpeechProviderId; language: string }
}
interface SpeechProviderView extends SpeechProviderInfo {
  preparation: SpeechPreparationState   // 无 preparation 的 provider = { phase: 'ready' }
}
interface SpeechProviderInfo {
  id, name, location: 'host-local' | 'cloud',
  languages: readonly string[],          // 必须包含用户可能选择的语言码；官方 resolve 会校验
  setupEstimate?: { recommendedDiskBytes, expectedMemoryBytes, minimumMinutes, maximumMinutes }
  downloadSources?: readonly string[]    // 准备阶段可选的下载源（official UI 用于选择）
}
interface Transcript { text: string; audioSeconds: number; inferenceSeconds: number }

type SpeechPreparationState =
  | { phase: 'unprepared' | 'ready' | 'standby' | 'cancelled' }
  | { phase: 'downloading'; resource: string; completedBytes: number; totalBytes?: number }
  | { phase: 'checking' | 'loading' | 'waking' | 'cancelling'; startedAt: number }
  | { phase: 'failed'; message: string; download?: { resource, source, reason, code?, status? } }
  & { step?: 'check' | 'model' | 'vad' | 'verify' | 'load'; steps?: readonly SpeechPreparationStep[] }
```

（`$PKG/dsh-experimental-api-speech-to-text/lib/types/types.d.ts:15-25`；
`$PKG/dsh-experimental-speech-to-text/lib/types/types.d.ts:5-118`；默认值
`$PKG/dsh-experimental-api-speech-to-text/src/index.ts:30-33`）

`SpeechPreparation`（provider 可选实现）形状：`snapshot() / subscribe(fn) / prepare(options?) / cancel()`
（`$PKG/dsh-experimental-speech-to-text/lib/types/types.d.ts:83-95`）。

### B.5 `transcribe` 的输入校验与上限（Host 实际执行顺序）

`SpeechController.transcribe`（`$PKG/dsh-experimental-api-speech-to-text/src/index.ts:88-110`）：

1. `signal.throwIfAborted()`；
2. base64 长度 > `ceil(maxAudioBytes / 3) * 4` → `speech/invalid-audio { reason: 'encoding-or-size' }`；
3. `Buffer.from(encoded,'base64')` 再回编码，**必须与原串完全一致**（canonical base64，无 data URL 前缀）；
4. 解码字节数 ≤ `maxAudioBytes`；
5. `validateWave(audio, maxDurationSeconds)`：严格 canonical WAV——RIFF/WAVE、`fmt ` 块 16 字节、
   PCM(1)、单声道、16000 Hz、byteRate 32000、blockAlign 2、16 bit、`data` 块长度与总长精确匹配
   （`$PKG/dsh-experimental-speech-to-text/src/wave.ts` 全文件）；
6. `ctx.speechToText.resolve({audio, providerId?, language?})` → `transcribe(spec, signal)`；
7. 任何异常（除 abort 外）→ `speech/transcription-failed { reason }`；abort → `gateway/cancelled`（由载体折叠）。

对我们的意义：**浏览器端发来的音频就是这把尺子**。`core` 的 `validateWav` 必须与官方
`validateWave` 等价（容器/采样率/位深/长度），否则会被 Host 以 `speech/transcription-failed`
拒绝，且错误文本是给开发者看的 reason（UI 需自己翻译）。

### B.6 若直连（仅参考）：重连读取目录的最小实现

```js
// 仅当决定直连 remote.speech 时使用；v0.1 不采用。
function useSpeechCatalog(remote) {
  const React = require('react');
  const [state, setState] = React.useState({ catalog: null, connected: false, error: null });
  React.useEffect(() => {
    let disposed = false;
    let controller = null;
    let timer = null;
    const loop = async () => {
      controller = new AbortController();
      try {
        for await (const catalog of remote.speech.follow(controller.signal)) {
          if (disposed) return;
          setState({ catalog, connected: true, error: null });   // 直接迭代拿到的是 SpeechCatalog 本身
        }
      } catch (error) {
        if (!disposed) setState((s) => ({ ...s, connected: false, error: String(error?.message ?? error) }));
      }
      if (!disposed) timer = setTimeout(loop, 2000);
    };
    void loop();
    return () => { disposed = true; clearTimeout(timer); controller?.abort(); };
  }, [remote]);
  return state;
}
```

---

## C. 插槽（Slots）契约

通用规则（`$PKG/dsh-cordis-client-runner/src/client/slot-catalog.ts:72-78` 的 CLIENT_NOTES，逐条对应官方文档）：

1. UI 只能经 `ctx.slots.register(options, Component)` 贡献；插件对象必须声明 `inject: ['slots']`，否则席位被扣留。
2. 每次注册都要包在 `ctx.slots.inject(<ownerKey>, () => ctx.slots.register(...))` 里。**slot 只在声明它的 entry
   挂载期间存在**，向未声明的 slot 注册会 throw；owner 重挂载会自动重跑注册回调。
3. **不要传 `priority`**：浏览器半门面会自动分配，且低于所有官方条目——single/keyed 槽里这意味着
   我们的条目是最终渲染的那个（不要试图用它抢位）。
4. 插槽组件拿不到设计系统组件：只能 `React.createElement` + 自己注入 CSS + 用主题 CSS 变量。
5. 每个组件按 scope 收到框架 hook 席位（selector 形式，如 `useSessions(s => s.current)`）。
6. 组件**永远拿不到 `ctx`**：私有数据/回调通过注册项的 `inject` 工厂注入（`$DSH/docs/subsystems/slots.md:101,124-146`）。

### C.1 `conversation.input.overlay`（长按说话的宿主插槽）

**结论（精确规格）**

| 属性 | 值 | 证据 |
| --- | --- | --- |
| kind / scope | `list` / `session` | `$PKG/dsh-client-ui-conversation/src/client/contract/slots.ts:310`；slot-catalog `:1685-1687` |
| 注册选项 | `id` 必需（string，自有 id 表示新增一格）、`order` 可选（number，升序默认 0）、`label` 可选（string 或 thunk，owner 投影时用）；通用 `name`/`locale`/`inject` | slot-catalog `:1690-1709` |
| owner props | **无**（`ownerProps: []`） | slot-catalog `:1710` |
| session 标准 props | `sessionId`、`inputActions`、`useInput`、`useConversation`、`useChat`、`useSession`、`useProjection`、`useAccess`、`useTrajectory` + 全局 `useSessions/useWorkspaces/usePanelInfo/useRemoteAccess`… | slot-catalog `:1712-1732`；`$DSH/docs/subsystems/slots.md:95-120` |
| 声明者 | `conversation.composer.bar` 里的一个 entry（client-ui-conversation），所以 **client-ui-conversation 行必须在** | slot-catalog `:1736` |
| 现有占用者 | `client-ui-commands`（`command-popup`）、`client-ui-input-trigger`（`slash-menu`）、`client-ui-message-feedback`（`feedback-dialog`） | slot-catalog `:1737-1741` |
| DOM 位置 | composer card 内部、`data-composer-card` 元素内的 `div.overlayAnchor[data-composer-overlay]`；`.overlayAnchor{position:absolute; inset:0 0 auto; height:0}` | `$PKG/dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:462,468`；`InputBar.module.css:56,136` |
| 全屏浮层规则 | 契约原文：*"Floating entries rendered inside the resident composer card; fixed overlays must portal to the document body because the docked composer contains them."* | slot-catalog `:1688` |

**`inputActions` 精确语义**（`$PKG/dsh-client-ui-conversation/src/client/contract/input.ts:264-293`）：

| 方法 | 语义 | 关键细节 |
| --- | --- | --- |
| `captureInsertion(): TokenSpan` | 当前编辑器选区的**修订号保护副本** | `TokenSpan = {start, end, draftRev}`（`contract/draft-editor.ts:8-12`）；录制**开始**时调用 |
| `insertText(text, span): boolean` | 在捕获位置插入文本（一次 undo），不覆盖其后编辑 | 草稿已变或提交锁定编辑器 → **返回 false**（`:274-280`） |
| `setDraft(text): void` | 整体替换草稿，**移除内联引用 chip** | `:281-282`；只能作为兜底/用户确认后使用 |
| `persistDraft(): void` | 把当前语义文档写穿持久化 | `:283-284` |
| `insertQuote(text, summary?)` | 插入 Markdown 引用块 | `:266-271` |
| `addAttachments(ids)` / `removeAttachment(id)` / `pruneAttachments(ids)` | 浏览器侧附件编排；busy 阶段拒绝 | `:285-290` |
| `submit(): void` | 进入提交事务（内部含裁决/认领/默认 sink） | `:291-292`；需要先插好文案 |

**没有 `locked`**：`locked` 只出现在 `conversation.input.activity` 的 owner props（`InputControlOwnerProps`）。
overlay 组件要避免在提交阶段插入文本时，读 `useInput(s => s.phase)`：`phase ∈ 'plain' | 'adjudicating' |
'claimed' | 'submitting' | 'sending'`；`insertText` 本身会在锁定时返回 false，所以正常路径不需要额外判断。

**实现要点（结合 ARCHITECTURE §4）**

- 组件 idle 时返回 `null`，**不占高度、不拦截指针**；`overlayAnchor` 高度为 0，我们渲染任何内容都要自己定位。
- 全屏录音层用 `createPortal(layer, document.body)`（`react-dom` 在静态表里，见 §A.3/§R4），
  样式 `position: fixed; inset: 0; z-index` + safe-area padding；portal 层在关闭时立即卸载，避免挡住页面。
- 长按检测不要用全屏层：从组件自己的 DOM 节点 `ref.current.closest('[data-composer-card]')` 拿到卡片，
  在卡片上挂 **capture 阶段** `pointerdown`（`{capture: true, passive: false}`），`pointermove/up/cancel` 挂在
  `window`（用 `setPointerCapture` 或直接 window 监听均可）。卡片是 `position: relative` 的 `[data-composer-card]`
  （`InputBar.module.css:56`），我们的 anchor 作为其子节点可以稳定找到它；官方 FeedbackDialog 同样用
  `closest('[data-composer-card]')` 判定「在输入框内」（`$PKG/dsh-client-ui-message-feedback/src/client/FeedbackDialog.tsx:53`）。
- 长按命中条件建议：`event.button === 0`（鼠标）/`pointerType === 'touch'|'pen'`；起点不能是按钮/链接/输入控件：
  `event.target.closest('button, a, input, select, textarea, [role="button"], [contenteditable="false"]')`；
  起始 280ms 内位移 ≤ 8px；已有一笔进行中则忽略。
- 提交长按时：`e.preventDefault()` 抑制文本选择/长按菜单；给编辑器根加 `user-select:none; touch-action:none`
  的 class（用 `closest('[contenteditable]')` 或卡片上 `[data-composer-input]` 定位），松手/取消时移除。
  同时 `document.addEventListener('contextmenu', swat, {capture:true})` 和 `selectstart` 一次性拦截。
- 识别期间锁定 overlay（不让第二次长按进入）；滑动取消用 `pointermove` 的 `clientY` 差值（上滑为正）。
- `inputActions.insertText(text, span)` 返回 false 时：
  1. 首选 `insertText(text, inputActions.captureInsertion())` 再试一次（官方 VoiceInput 的 pending 按钮就这么做：
     `$PKG/dsh-experimental-client-ui-voice-input/src/client/VoiceInput.tsx:122,177`）；
  2. 仍失败才 `setDraft(draft + text)`（需要从 `useInput(s => s.draft)` 读当前草稿），并提示一次。
- 无障碍：overlay 用 `role="dialog"` + `aria-live="polite"` 状态行；Escape 取消；关闭后焦点回到编辑器
  （`[contenteditable]` 元素 `.focus()`），否则键盘用户会丢失位置。
- portal 语义：`createPortal` 出去的内容**在 React 事件系统里仍沿我们的组件树冒泡**（React 的 portal 语义），
  但原生 DOM 事件在 `document.body` 上冒泡。所以：①overlay 内部按钮用 React `onClick` 即可；
  ②全局的 `pointerdown/pointerup/contextmenu` 监听用 `document` capture 阶段，并在 handler 里用
  `rootRef.current?.contains(event.target)` 判定是否来自 overlay（官方 MenuView/FeedbackDialog 的
  dismiss 模式相同）；③idle 时**不要**渲染任何 fixed 层——否则它虽然视觉透明，仍可能拦截指针事件。
- 与 composer 原有交互的冲突：长按指针在阈值内**不要 `preventDefault`**（否则点击定位光标/选择文本失效）；
  只有判定为「长按成立」的那一刻才 `preventDefault` 并接管后续事件。收起时不要 `blur()` 编辑器，
  保留原焦点与草稿状态。

### C.2 其它 composer 插槽（选择依据）

| 插槽 | kind/scope | 注册选项 | owner props | 用途/判断 |
| --- | --- | --- | --- | --- |
| `conversation.input.activity` | `single`/`session` | 无（只有 `name`） | `locked`、`onActiveChange(active)`（`InputActivityOwnerProps`） | 官方麦克风按钮就在这里；**single 槽会被我们整格替换**，会顶掉官方录音控件 → 官方示例用「不冲突地共存」策略，但以我们的产品目标（长按输入框）不需要占它。除非未来要加一条工具栏麦克风，才考虑用 `activity`（需与官方共存测试）。证据 `slot-catalog.ts:1321-1352` |
| `conversation.input.left` | `list`/`session` | `id`/`order`/`label` | 无 | 工具行左侧小巧控件；可放「按住说话」提示按钮/波形开关 |
| `conversation.input.right` | `list`/`session` | `id`/`order`/`label` | 无 | 提交按钮之前；不推荐放录音入口（离主操作太近） |
| `conversation.input.dock` | `list`/`session` | `id`/`order`/`label` | 无 | 卡片上方通栏（准备进度条/依赖缺失横幅） |
| `conversation.composer.dock` | `list`/`session` | `id`/`order`/`label` | 无 | 卡片下方环境条；适合「首次使用提示/下载进度」 |
| `conversation.composer.bar` | `single`/`session-maybe` | 无 | 无 | **声明** overlay 的 owner（resident composer body）；我们只注册子插槽，不占它（占它会替换整个 composer） |

选择：v0.1 只注册 `conversation.input.overlay`（id `bvi-input`）。依赖缺失/下载进度等横幅若要做，优先
`conversation.composer.dock`（不遮挡输入）或 overlay 内部状态；设置页里已有完整状态，避免在 composer
周围堆第二个 UI。所有 list 插槽都必须给唯一 `id`，否则重挂载会重复/冲突。

### C.3 `plugins.bundle.config`（我们的设置页，keyed/root）

**结论**

- kind `keyed` / scope `root`；注册选项：`name`、**`key` 必需**（string；"the entry renders where the owner
  dispatches this exact key"），加通用 `locale`/`inject`；没有 `id`/`order`。
- 页面分发 **`{ view: 'page' }`**，key 必须是**根 bundle 的 npm 包名**：Plugin Manager 用
  `renderSlot('plugins.bundle.config', { view: 'page' }, { entryKey: pkg.name })` 渲染 bundle 页的配置段
  （`$PKG/dsh-client-ui-plugin-manager/src/client/PluginManagerPage.tsx:822`）；bundle 页只在该 bundle
  存在注册项时显示这一节，位置在描述与行列表之间（slot-catalog `:2843-2846`）。
- owner props 类型 `PluginConfigViewProps { view: 'summary'|'page'; form?: ConfigPageForm }`
  （`$PKG/dsh-client-ui-plugin-manager/src/client/slot-contract.ts:159` 附近；slot-catalog `:2856-2858`）。
  **当前实现分发 `page` 时不传 `form`**（`PluginManagerPage.tsx:822` 只传 `{view:'page'}`；行级配置
  `plugins.row.config` 才传 `form`，同文件 `:711`）。故不要依赖 `form` 做保存，自己画表单、自己存。
- `summary` view：bundle 列表/详情摘录可能用一行摘要（"renders the one-liner alone, as text or inline
  nodes"）——把它实现成一句话状态即可（"已配置 3/14 个云端服务；本地模型未安装"），不要渲染表单。
- 行级配置 `plugins.row.config` 是 keyed，key = `<bundle 包名>#<行 id>`（`rowConfigKey()`：`$PKG/dsh-client-ui-plugin-manager/src/client/config-ledger.ts:36-38`），且分发时带 `form`
  与 schema 派生表单；**我们不用它**（纯 JS 行没有 schemastery Config，也没有这个需要）。
- 页面外壳（标题/面包屑/返回）由 Plugin Manager 提供，我们的组件负责内容区；不要画整页背景、不要再套
  modal。官方模板 `VoicePreparation` 就是纯内容组件（`$PKG/dsh-experimental-client-ui-voice-input/src/client/PreparationCard.tsx:132-165`）。

**注册骨架（可直接粘贴）**

```js
// packages/service/lib/client.js（factory 内）
const NS = 'better-voice-input';

const SettingsPage = ({ view }) => {
  // view === 'page' 渲染完整设置；'summary' 渲染一句话。
  // 数据来自自有 HTTP API：见 §D.1。组件内可用 useState/useEffect。
  return view === 'summary'
    ? React.createElement('span', null, summaryText)
    : React.createElement(SettingsBody, null);
};

return {
  name: 'bvi-service',
  inject: ['slots', 'locale'],
  apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'bvi-service: locale');
    ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
      name: 'plugins.bundle.config',
      key: '@ds-hu/dsh-better-voice-input',   // 必须等于根 bundle 包名
      locale: NS,
      inject: () => ({
        api: createServiceApi(NS),            // 闭包持有 fetch 封装
        openOfficialBundle: () => ctx.get('pluginNavigation')?.openBundle('@deepseek-ai/dsh-experimental-voice-input-bundle'),
      }),
    }, SettingsPage));
  },
};
```

`inject` 工厂在 `apply` 世界里执行，可闭包持有服务/回调；返回的对象作为组件 props 的 `InjectFace` 传入
（`$DSH/docs/subsystems/slots.md:124-146`）。`openBundle` 的官方用法见
`$PKG/dsh-experimental-client-ui-voice-input/src/client/mount.ts:37`。

### C.4 locale：注册、t 函数、meta 文件

**运行时字典（组件文案）**

```js
const NS = 'better-voice-input';
const zh = { 'overlay.recording': '松手插入，上滑取消', 'overlay.hint': '按住说话', /* … */ };
const en = { 'overlay.recording': 'Release to insert, slide up to cancel', 'overlay.hint': 'Hold to talk', /* … */ };

ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'bvi: locale');   // 注册项 locale: NS 后组件收到 t
// 组件里：const { t } = props; t('overlay.hint'); t('failed', { message });  // 占位符 {message}
```

规则与证据：

- `ctx.locale.register(ns, dicts)` 对象字典形式；`t(key, params?)` 替换 `{name}`；缺失 key 沿 fallback 链，
  最终落在内置 `en` 字典、再落到 `common` 命名空间、最后返回 key 本身
  （`$PKG/dsh-client-locale/src/client/index.ts` 的 `translate`/`fallbackChain`；内置语言表 `:119-123`，
  `ja/es/fr/de/ru/pt` 注册时 `fallback: 'en'`，同文件 `:584`）。
- 注册项 `locale: NS` 才会合成 `t` 席位；类型上是 `PropsLocale<typeof NS>`
  （`$PKG/dsh-client-ui-renderer/src/client/registry.ts:98,108,290-297`；`$DSH/docs/subsystems/slots.md:95,120`）。
- **只注册 zh/en 足够**：其他内置语言回退 en；若想更完整可选配 ja/es/fr/de/ru/pt（与官方一致）。
- 字典 key 风格照官方 `locales.ts`（`voice-input` 命名空间、扁平 key、组件统一 `t('…')`）：
  `$PKG/dsh-experimental-client-ui-voice-input/src/client/locales.ts`（`NS` 第 4 行，zh 第 7 行起，en 第 111 行起）。

**静态 meta 文件（Plugins 面板显示）**

- 根 bundle 与**每个行包**各自提供 `locale/zh.json`、`locale/en.json`：
  `{"meta":{"title":"…","description":"…"}}`（可选 `detail`）；Plugin Manager 用它们显示 bundle 卡片、
  bundle 详情页标题、行标题（`$PKG/dsh-client-ui-plugin-manager/src/client/presentation.ts:124,140`；
  类型 `PluginLocalizedMeta` 的 `title/description` 是 `LocalizedText`：
  `$PKG/dsh-package-manifest/src/types.ts:44-56`）。
- `package.json` 里必须有 `"./locale/*.json"` export 才能被读取；图标用顶层 `"icon": "./icon.svg"` +
  `"./icon": "./icon.svg"` export，`files` 带上（官方 bundle 范例：`$PKG/dsh-experimental-voice-input-bundle/package.json`）。
  官方 bundle 的 `locale/zh.json` 就只有一个 `meta.title/description`。

### C.5 主题 token 与「不 import 官方 UI 组件」

- 硬规则：**不要 `require('@deepseek-ai/dsh-client-ui-primitives')`**（即使它在静态表里）。
  官方文档明确：feature 包不得运行时 import/re-export 另一个 feature 包的值；`dsh.client.external`
  不得用来绕过；设计系统组件只服务官方插件。
  （`$DIST` 静态表含 primitives；`$DSH/docs/subsystems/web-client.md:90-93`；
  `$PKG/dsh-agent-preset/skills/dsh-doc/references/practices.md:35`）
- 颜色只用主题变量（两套 color scheme 自动适配）：
  `--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1/2`、`--dsw-alias-bg-overlay`、`--dsw-alias-card-fill`、
  `--dsw-alias-label-primary/secondary/tertiary`、`--dsw-alias-border-l1/l2/l3`、
  `--dsw-alias-brand-primary`、`--dsw-alias-button-primary-fill`、`--dsw-alias-interactive-bg-hover`、
  `--dsw-alias-state-error-primary`、`--dsw-alias-state-success-primary`
  （亮色块 `$PKG/dsh-client-ui-theme/src/styles/design-platform.css:177-320`，暗色块 `:329-470`）。
- 圆角 `--dsw-radius-xs/sm/md/lg/xl/panel`（4/8/12/16/20/28px）、字体 `--dsw-font-family`
  （`base.css:9` 附近、`:18-23`）；阴影 `--dsw-elevation-stroke/prominent/soft`
  （`gradient-shadow-text.css:33-39`）。
- CSS 注入方式（手写 client）：模块级创建一个 `<style data-plugin="<包名>">` 标签。
  **`data-plugin` 属性是卸载归属标记**：client-modules 在 entry 拆除/HMR/换代码时按这个属性移除样式
  （`$PKG/dsh-client-modules/src/client/entry-lifecycle.ts:23-27`，调用点 `entries.ts:149,197`、
  `system.ts:319,444,468`）；`system.ts:60-86` 的「自动认领」只覆盖 **materialize 期间**新增的未标记 style，
  在 `apply` 阶段创建的标签不在其列——所以必须自己写 `data-plugin`（或同时 `ctx.effect` 清理）。
  better-search 的 `mountCss()` 就是先例（`dsh-better-search/lib/client.js`）。
- CSS class 命名加前缀（`bvi-*`）避免与官方/其他插件风格冲突；overlay z-index 与 composer 菜单区分
  （官方 command popup 用 100 量级，浮层建议 1000+；全屏录音层用 portal 后不会和 composer 的 overflow 打架）。

---

## D. Host 侧

### D.1 浏览器可达的 HTTP API：两条路与鉴权

**结论**：`ctx.webServer.register` 存在且当前版本 API 未变；但**没有任何内建鉴权**。推荐用 connection 的
精确 Fetch 路由（内建 auth，官方 feature 都用它），`webServer` 前缀路由作为「契约已定时的兼容方案」。

**方案 ①（推荐）：`ctx.connection.fetch.register` 精确路由**

- 类型（`$PKG/dsh-client-connection/src/rpc.ts:153-176`）：`{ path, methods, requestBody: 'buffered'|'streaming', fetch(request: Request): Promise<Response> }`，
  `register` 返回 `() => Promise<void>` 清理函数。
- 语义：`path` 必须是 **`/api/<segment>` 形式**（`assertFetchRoute` 用 `endpointFromPath('/api', path)`
  校验，段字符集 `[A-Za-z0-9_$.-]`；`$PKG/dsh-client-connection/src/rpc-host.ts:400-415`）；
  请求先经过物理载体的 trust/auth，只有 **owner Peer** 能进 handler，其他主体 403
  （`rpc.ts:160-165`；`rpc-host.ts:215-230`）；**路径是精确匹配**（无前缀语义），所以每个端点单独注册。
- 浏览器侧直接 `fetch('/api/better-voice-input/state', { credentials: 'same-origin' })`；Cookie 由 Web 宿主
  自动带上；Host/Origin 围栏、401/403、body 上限（默认 300 MiB，`http-bridge.ts:15`）、streaming 模式
  （无聚合上限）都由 connection 处理。
- 实际官方用法可抄：`$PKG/dsh-client-file-upload/src/index.ts:80-87`（POST streaming 上传）、
  `$PKG/dsh-client-ui-deliverables/src/present-open.ts:21-38`（GET JSON，`/api/changes.summary` 等）、
  `$PKG/dsh-session-log-export/src/index.ts:89-110`。

```js
// packages/service/lib/index.js —— 推荐形态：connection 精确路由 + ctx.effect 清理
export const name = 'bvi-service';
export const inject = ['connection'];   // speechToText 可选，用 ctx.get / 动态 inject

export function apply(ctx, config) {
  const api = createApi({ ctx, dataRoot: config.dataRoot });   // 纯函数处理器，便于 vm/单元测试

  const route = (path, methods, handler) => ctx.effect(
    () => ctx.connection.fetch.register({
      path: `/api/better-voice-input/${path}`,
      methods,
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          return Response.json(await handler(request), { headers: { 'cache-control': 'no-store' } });
        } catch (error) {
          const status = error?.status ?? 500;
          return Response.json({ ok: false, code: error?.code ?? 'internal', message: String(error?.message ?? error) }, { status });
        }
      },
    }),
    `bvi-service: ${path}`,
  );

  route('state', ['GET'], () => api.state());
  route('config', ['POST'], (request) => api.saveConfig(request));
  route('select', ['POST'], (request) => api.select(request));
  route('prepare', ['POST'], (request) => api.prepare(request));
  route('cancel-preparation', ['POST'], (request) => api.cancelPreparation(request));
  route('transcribe', ['POST'], (request) => api.transcribe(request));   // JSON base64 WAV
  route('preferences', ['POST'], (request) => api.savePreferences(request));
}
```

注意：

- `Response.json` 的 `status` 用 4xx/5xx 表达业务失败；浏览器端 `if (!res.ok) throw`。
- `transcribe` 的 JSON 体积：4 MiB WAV → base64 ≈ 5.6 MB，`buffered` 模式（上限 300 MiB）完全够；
  若想改为 `streaming`（例如未来支持更长音频），注意该模式**没有聚合上限**，需要自己限制。
- 音频完全不上传桌面/远程：`fetch` 是同源；connection 的 owner Peer 判定保证第三方页面无法调用。

**方案 ②（`docs/CONTRACTS.md` 现状）：`ctx.webServer.register` 前缀路由 + 自校验**

```js
// 仅当维持 CONTRACTS §service 现状时使用
export const inject = ['webServer'];

export function apply(ctx, config) {
  const api = createApi({ ctx, dataRoot: config.dataRoot });

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/better-voice-input/api',
    handler: (req, res) => {
      // 1) 目标：仅允许同源浏览器请求。Origin 缺失（同源 GET/导航）时看 Sec-Fetch-Site。
      const origin = req.headers.origin;
      const host = req.headers.host;
      const sameOrigin = origin === undefined
        ? (req.headers['sec-fetch-site'] ?? 'same-origin') === 'same-origin'
        : (() => { try { return new URL(origin).host === host; } catch { return false; } })();
      if (!sameOrigin) { res.writeHead(403); res.end('forbidden'); return; }
      // 2) 方法 + JSON content-type + 体积；3) 自己组织 JSON 响应。
      // 4) 请求体读取：自行累计并限制上限（例如 8 MiB），超限 413。
      void routeApi(api, req, res);
    },
  }), 'bvi-service: api route');
}
```

风险与证据：`webServer.register` 只做 exact → 最长前缀 → fallback 的路由匹配，**无任何鉴权**
（`$PKG/dsh-host-webserver/src/index.ts:445-453`、`match()` 注释 `:654-666`）；官方安全模式是
`ctx.connection.requestRejection(req)`（Host/Origin 围栏 + 浏览器 auth，返回 `401`/`403`/`undefined`；
`$PKG/dsh-client-connection/src/rpc-host.ts` 的 `admit/requestRejection`；`$PKG/dsh-host-open-in-app/src/index.ts`
是完整的「先拒后处理」范例）。即使用方案 ②，也建议在 handler 首行调用
`const rejection = ctx.connection.requestRejection(req); if (rejection) { 拒 }`，而不是自写 Origin 比较
——better-search 的 `assertSameOrigin` 只是较弱的先例（`dsh-better-search/lib/http.js`）。

**桌面端（未验证）**：静态桌面页由 shell 自带的 carrier 分发 shared Fetch handler，`webServer` 的 HTTP
路由不一定可达；connection.fetch 是 carrier 中立的，理论上两端都行。v0.1 目标 Web GUI，先在 Web 验证。

### D.2 Host 注册 Provider 到官方 `ctx.speechToText`

服务定义（`$PKG/dsh-experimental-speech-to-text/src/index.ts:35-71`）：

- `register(provider)`：`id` 重复直接 throw（不会覆盖）；返回**幂等 disposer**（`() => Promise<void>`），
  清理时 abort 该 provider 的 lifetime 并 join 在途请求。
- 服务 destroy 时自动移除所有 provider。
- `follow(caller: AbortSignal)` 产完整快照（慢读合并中间态）；`snapshot()` 一次读；
  `configure(patch)` 写 profile 配置；`prepare/cancelPreparation` 转发给 provider 的 preparation；
  `resolve(request)` 按显式 providerId/language → 配置默认值（`defaultProvider` 必填、`language` 默认 `auto`）
  → `transcribe`。

Provider 形状（`$PKG/dsh-experimental-speech-to-text/lib/types/types.d.ts:96-118`）：

```ts
interface SpeechProvider {
  info: SpeechProviderInfo           // id/name/location/languages(/setupEstimate/downloadSources)
  preparation?: {                    // local 模型才需要
    snapshot(): SpeechPreparationState
    subscribe(listener: () => void): () => void
    prepare(options?: { downloadSource?: string }): void
    cancel(): Promise<void>
  }
  transcribe(input: { audio: Uint8Array; language: string }, signal: AbortSignal): Promise<Transcript>
}
```

官方 SenseVoice 的注册范式（`$PKG/dsh-experimental-speech-to-text-sensevoice/src/index.ts:13,27-40`）：
`inject = ['speechToText','subprocess']`；`ctx.effect(() => { const unregister = ctx.speechToText.register({...});
worker.inspect(); return async () => { const removing = unregister(); await worker.dispose(); await removing } })`。
**先 register 再启动资源，清理时先摘注册再停资源**（保证 in-flight 请求先被拒绝）。

可直接粘贴的注册代码（cloud / local 共用形态）：

```js
// packages/cloud/lib/index.js —— 14 个云 provider 的注册骨架
export const name = 'bvi-cloud';
export const inject = ['speechToText'];

export function apply(ctx, config) {
  const log = ctx.logger('bvi-cloud');
  const store = createConfigStore({ ctx, dataRoot: config?.dataRoot });
  const unsubscribers = [];

  for (const descriptor of CLOUD_PROVIDERS) {
    const provider = createCloudProvider(descriptor, { readSettings: () => store.readProvider(descriptor.id) });
    unsubscribers.push(ctx.effect(() => {
      const unregister = ctx.speechToText.register(provider);
      log.info('registered speech provider %s', provider.info.id);
      return async () => {
        await unregister();
        log.info('unregistered speech provider %s', provider.info.id);
      };
    }, `bvi-cloud: ${descriptor.id}`));
  }

  // 可选：把 config 变更事件接到 provider 缓存清理；不需要重注册。
}
```

要点：

- `transcribe` 内**必须**尊重 `signal`（fetch/子进程都要接）；抛错文本会一路到 UI（官方 remote 会
  `speech/transcription-failed { reason }`），所以：不含密钥、控制长度、按语言由 UI 翻译的 code 更好。
- `audioSeconds` 用 `input.audio` 里 WAV `data` 块字节数 / 32000 计算；`inferenceSeconds` 用
  `performance.now()` 差值 / 1000；识别为空返回 `text: ''`（官方语义允许，UI 应提示"没听清"）。
- `info.languages` 必须是该供应商真实支持的语言码集合，**并包含 `'auto'`（若支持自动检测）**；
  官方 `resolve()` 会校验（`$PKG/dsh-experimental-speech-to-text/src/index.ts:144-151,180-196`），错误文本恰为
  `Speech provider is unavailable: <id>` / `Speech provider <id> does not support language: <lang>`。
- 选择持久化：`configure(patch)` 需要 `ctx.get('settings')` 与 profile 行 entry（`ctx.fiber.entry.options.id`），
  否则抛 `Speech selection requires the settings service and a profile entry`（`src/index.ts:134-142`）。
  我们的 `/select` 应先把这些转成结构化错误码（`provider-unavailable` / `language-unsupported` /
  `settings-unavailable`），不要把英文长句直接抛给 UI。
- `id` 约定：`bvi-cloud-<vendor>` / `bvi-local-<family>`（与 CONTRACTS 一致）；`name` 用用户语言可读名
  （官方 `SpeechProviderInfo.name` 是单字符串，不是 LocalizedText——设置页显示需要中文时由我们自己的
  catalog `name.zh` 提供，provider 注册用 `name.zh` 或英文均可，建议中文）。
- local 的 `preparation.prepare()` 不要返回 Promise；进度通过 `snapshot()/subscribe()` 驱动
  （官方 `preparation.prepare` 是 `void`）。

### D.3 `ctx.effect` / `ctx.logger` / `dshHomePath` / 配置落盘

| 主题 | 结论 | 证据 |
| --- | --- | --- |
| `ctx.effect(execute, label?)` | `execute` 立即执行；返回单 disposer、Promise<disposer>、或（async）iterable 的多个 disposer；fiber 卸载时逆序清理；重复调用 disposer 是 no-op；fiber 已销毁时 throw `INACTIVE_EFFECT`。资源注册统一放这里。 | `$DSH/docs/cordis-api/fiber.md:8-33` |
| `ctx.logger` | `ctx.logger('name')` 返回命名 logger；`log.info/warn/error/debug`，支持 printf 占位。 | `$DSH/docs/cordis-api/context.md:131-138` |
| `ctx.get(name, strict?)` | 不带 inject 要求读服务；默认 `strict=true` 只返回提供 fiber 当前 active 的实现；未提供返回 `undefined`。**可选依赖用它**，不要放进静态 `inject`（否则整行 inactive）。 | `$DSH/docs/cordis-api/context.md:237-257` |
| `dshHomePath` | app-boot 在加载插件树前 `ctx.provide('dshHomePath', dshHomePath)`，所以行配置 `!!js` 与运行时 `ctx.get('dshHomePath')` 都能用。签名 `dshHomePath(...segments)`；home 来自 `DSH_HOME`/默认 `~/.dsh`（`$PKG/dsh-home-paths/src/index.ts:135-162`）。 | `$PKG/dsh-app-boot/src/index.ts:1238-1247` |
| `!!js` 求值 | Loader 把配置里的 `!!js` 表达式在**行配置求值阶段**用 `new Function('ctx','expr', 'with (ctx) { return eval(expr) }')` 执行；可用 boot 注入的 `dshHomePath`。 | `$PKG/cordis-plugin-loader/src/config/utils.ts:1-22` |
| 配置 schema | **不必须**。Cordis `resolveConfig(runtime, config)`：`if (!runtime.Config) return config`（原样返回）。纯 JS 行可直接 `apply(ctx, config)` 读行 config；没有 schema 时 Plugins 行详情页不会生成表单（我们也不依赖）。 | `$PKG/cordis/src/fiber.ts:50-62` |
| 敏感配置落盘 | `<dataRoot>/config.json`：目录 `0700`、文件 `0600`；写 `.config.json.<pid>.<rand>.tmp`（同目录）→ `rename`；读-改-写进程内串行；损坏文件抛错不静默重写。官方有 `@deepseek-ai/dsh-atomic-write`（`writeFileAtomic(...,{mode:0o600})` + `withFileLock`），但**本仓库禁止 Host import 官方包**（§D.4），用 `node:fs` 手写同语义（~20 行）。 | 官方库用法：`$PKG/dsh-atomic-write/README.md:30-57`；本仓库策略：`AGENTS.md`「Host code never imports @deepseek-ai/*」 |
| 运行时路径 | 服务行从行 config 拿 `dataRoot`；测试注入显式临时目录；库函数不读 `process.env.DSH_HOME`（Host 进程不保证有）。 | 与 `docs/CONTRACTS.md` `resolveDataRoot` 一致，见 §R5 |

存储实现要点（`core/config-store.js`）：

1. `mkdir(dataRoot, { recursive: true, mode: 0o700 })`；
2. 读：`readFile` → JSON.parse；ENOENT → `defaultConfig()`；其他错误 → `ConfigError`（保留原文件）；
3. 写：`writeFile(tmp, JSON.stringify(next), { mode: 0o600 })` → `chmod(tmp, 0o600)`（防 umask）→ `rename(tmp, file)`
   →（可选）`chmod(file, 0o600)`；`.tmp` 命名含 pid+随机数，避免并发互踩；失败时删除 tmp；
4. 进程内用一条 Promise 链串行化 `updateConfig`（同进程并发写安全）；跨进程并发不处理（单 Host 假设）。

### D.4 为什么 profile 插件不要 import `@deepseek-ai/*`

结论：**Host 代码只通过命名 ctx 服务交互，绝不 `import '@deepseek-ai/...'`。** 理由按重要性：

1. **不是依赖契约**：官方包不在 profile 的 `package.json`/`node_modules` 里（本机 profile
   `/root/.dsh/profiles/web/node_modules/@deepseek-ai/` 只有 `cosmokit`、`schemastery`）。第三方插件若
   import 官方运行时包，靠的是 app-boot 的 runtime resolution 拦截层「把安装目录的包借给 profile 插件」，
   这是为 **cordis 单实例** 与缺失 peer 设计的机制（`$PKG/dsh-app-boot/src/profile.ts:81-84` 注释；
   `$PKG/dsh-app-boot/src/profile-resolution/resolver.ts:825-830` 安装拦截器），不是第三方 API 契约。
2. **版本耦合**：官方 bundle 自己用**精确版本** pin 子包（`"@deepseek-ai/dsh-experimental-speech-to-text": "0.2.2-rc.5"`，
   `$PKG/dsh-experimental-voice-input-bundle/package.json`），而运行时是 rc 预发布、接口可能变。
   我们 import 官方包就必须跟着每个 rc 改依赖与代码。
3. **官方明确不建议**：feature 包不得运行时 import/re-export 另一个 feature 包的值；`dsh.client.external`
   不能用来绕过（`$DSH/docs/subsystems/web-client.md:90-93`；`practices.md:35` 直接点名
   `dsh-client-ui-primitives`）。
4. **插件清单规则**：启用 shipped 插件的 bundle「resolves from the dsh installation, so the bundle declares no
   dependencies on them」（`$PKG/dsh-agent-preset/skills/dsh-doc/references/plugin-development.md:13`）——
   我们与官方包的关系是**同名服务协作**，不是 npm 依赖。

允许的耦合面（全部是命名服务/协议，不是模块路径）：
`ctx.speechToText`（Host，官方 experimental speech-to-text 提供）、`ctx.connection.fetch`、
`ctx.webServer`（备选）、`ctx.locale`/`ctx.slots`/`ctx.get('pluginNavigation')`（Client，官方基础服务）、
以及 `/api` 与 `conversation.input.overlay`、`plugins.bundle.config` 这些**契约字符串**。

### D.5 版本与兼容性声明

- 运行时 0.2.2-rc.5；`engines.dsh: ">=0.2.2-rc.5 <0.3.0"` 合法：`evaluatePluginCompatibility` 用
  `semver.satisfies(runtime, range, { includePrerelease: true })`（`$PKG/dsh-app-boot/src/plugin-compatibility.ts:51-53`），
  预发布版本参与匹配；`engines.dsh` 存在时**单独决定**兼容性，忽略 `@deepseek-ai/dsh*` peer
  （同文件 `:55-74`）。仓库根/子包沿用 better-workspaces 的 `engines.dsh` 即可。
- 0.2.2-rc.5 安装包声明 `engines.node >= 24.9.0`（`$DSH/package.json`），但实际 CLI 可在 Node 22 运行、
  官方 CI 矩阵也是 20/22。我们保持 `>=20.19.0` 与现有仓库一致；**注意**：若 `dsh` 主体真的对 Node 版本硬校验，
  用户运行时必须是 Node ≥ 24.9（「未验证」：本机 `node` 是 v22.22.1，但未确认 `dsh` 进程实际用哪个解释器）。
  这不影响我们包的声明（声明 Node ≥20.19 更宽松、不会被误判不兼容）。
- `dsh.manifestVersion`、`engines.dsh` 等是**声明式**的：安装器/Loader 默认不强制，由 Plugin Manager /
  应用启动的兼容性提示与豁免机制执行（`$PKG/dsh-package-manifest/README.md`；`$PKG/dsh-app-boot/src/plugin-compatibility.ts`）。
  不要在插件里自己做 dsh 版本探测。

---

## E. 发布与工程

> 本仓库的 `.github/workflows/ci.yml`、`release.yml`、根 `package.json` 已按 better-workspaces 风格就位；
> 本节只记录「为什么这样写」与仍需注意的点，便于 review。

### E.1 根 bundle 清单（npm workspaces + dsh.bundle.patch）

结论：

- 根包是**唯一 bundle**：`dsh.bundle.patch: "./cordis.patch.yml"`；`workspaces: ["packages/*"]`；
  `dependencies` 精确 pin 五个子包同版本（npm workspaces 本地 link，发布时从 registry 解析）；
  根包自己**不需要** `main`/`exports .` 运行时入口（它不是 Loader 行），但保留 `main` 也无害；
  必须导出 `./locale/*.json`，`icon` 顶层字段 + `./icon` export、`files` 带上。
- 子包各自 `main: lib/index.js`（Host 半），有 client 的再加 `"./client"`、`dsh.client`；
  每个子包都带 `locale/*.json` + `icon.svg`（行标题/描述/图标，显示清单要求：
  `$PKG/dsh-agent-preset/skills/dsh-doc/references/plugin-development.md:19`）。
- `publishConfig.access: "public"`（scoped 包必须公开访问）；`files` 是白名单，手写 JS 也要列全
  （`lib`、`locale/*.json`、`icon.svg`、`cordis.patch.yml`（仅根）、README/LICENSE/NOTICE）。
- 官方 bundle 的可对照写法：`$PKG/dsh-experimental-voice-input-bundle/package.json`（`dsh.bundle.patch`、
  `exports["./cordis.patch.yml"]`、`exports["./locale/*.json"]`、`icon`、`files`）。

```json
// 根 package.json 关键部分（与现有仓库一致）
{
  "name": "@ds-hu/dsh-better-voice-input",
  "version": "0.1.0",
  "type": "module",
  "publishConfig": { "access": "public" },
  "icon": "./icon.svg",
  "workspaces": ["packages/*"],
  "main": "lib/index.js",
  "exports": {
    ".": "./lib/index.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg",
    "./package.json": "./package.json"
  },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "engines": { "node": ">=20.19.0", "dsh": ">=0.2.2-rc.5 <0.3.0" },
  "dependencies": {
    "@ds-hu/dsh-bvi-core": "0.1.0",
    "@ds-hu/dsh-bvi-service": "0.1.0",
    "@ds-hu/dsh-bvi-cloud": "0.1.0",
    "@ds-hu/dsh-bvi-local": "0.1.0",
    "@ds-hu/dsh-bvi-input": "0.1.0"
  },
  "files": ["lib/index.js", "cordis.patch.yml", "locale/*.json", "icon.svg", "docs", "README.md", "README.zh-CN.md", "LICENSE", "NOTICE"]
}
```

安装链路（供排查）：用户把 bundle 装进 profile → 根 `package.json.dependencies` 把五个子包装进
`profiles/web/node_modules` → `dsh.profile.bundles` 追加根包名 → 启动时按 breadth-first 合成 bundle patch →
行 `name` 用 Node 解析从 profile node_modules 加载（子包都是根包的依赖，所以必然可解析）。
官方文档的 profile 组合说明：`$PKG/dsh-app-boot/README.md`（profile composition 一节）。

### E.2 CI

现状（`.github/workflows/ci.yml`）：`push main` / `pull_request` / `workflow_dispatch`；Node 20/22 矩阵；
`npm ci` + `npm run check`（lint + `node --test`）。对本仓库足够：

- 本仓库**没有构建步骤**，CI 不需要 `build:client`；客户端 JS 以源码形式进仓库并随 npm 发布
  （与 better-workspaces「client bundles are CI artifacts」不同——我们的手写 client 是源码）。
- 如果以后加 jsdom + 真实 React 的渲染测试：devDependencies 加 `react@18.3.1`、`react-dom@18.3.1`、
  `jsdom`，在 `node --test` 里 import；CI 无需特殊步骤（better-workspaces `test/client-react.mjs` 先例：
  `/workspace/projects/github/dsh-plugins/dsh-better-workspaces/test/client-react.mjs:14-26`，设置
  `globalThis.IS_REACT_ACT_ENVIRONMENT = true` 后用 `react-dom/client` 的 `createRoot` 驱动）。
- Node 20 与 22 都要过：避免用 Node 24 才有的 API（`node --test` 的 glob 参数行为在 20/22 有差异，
  用 `node --test test/*.test.mjs` 显式列表，`package.json` 现有 `"test": "node --test"` 依赖默认发现规则，
  20/22 一致，可保留）。

### E.3 Release

现状（`.github/workflows/release.yml`）：`push tags v*`；`permissions: contents: write, id-token: write`；
`npm ci` + `npm run check`；按 `core service cloud local input` 顺序 `(cd packages/<pkg> && npm publish --access public --provenance)`；
然后根 bundle；最后 `gh release create`。要点：

- `NPM_TOKEN` 必须是 **npm Automation token**（2FA 环境下 automation 类型才能非交互发布），且有
  `@ds-hu` scope 的 publish 权限；`NODE_AUTH_TOKEN` 环境变量名配合 `setup-node` 的 `registry-url`。
- `--provenance` 需要 `id-token: write` 与公开仓库（本仓库满足）；发布成功后可看到 npm 上的 provenance 徽标。
- **依赖顺序**：core 必须首个；`service/cloud/local` 依赖 core；`input` 无内部依赖；根 bundle 最后
  （根包 `publish` 本身不解析/安装 dependencies，但用户安装时才解析；仍必须按序发布，避免发布成功后用户
  安装到缺失子包的窗口期）。
- 同一版本**不能重复 publish**：tag 重跑会在第一个已存在版本处失败（设计如此，宁可失败不静默）。
- 版本一致性：tag 名即 release 名；六个 package.json version 必须同步（可在 CI 加一步校验
  `node scripts/check-versions.mjs`，可选）。
- `files` 白名单决定 npm 包内容：发布前用 `npm pack --dry-run` 校验（CI 之外手动；或加
  `test/package.test.mjs` 断言 files 包含 client.js/locale/icon）。现有 better-workspaces 的
  `test/package.mjs` 是先例。

### E.4 无构建客户端测试策略

结论：用 `vm` 沙箱模拟 `window.__ModuleLoader__`，直接执行 `lib/client.js`，捕获注册对象，再对
`factory(require)` 的返回值做契约断言；需要真实渲染时再加 jsdom + 真实 React。**全部只在 CI 跑。**

最小 harness（`test/client-harness.mjs`，约 30 行，可被各包复用）：

```js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function createReact() {
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children } });
  return {
    createElement,
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useLayoutEffect: () => {},
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    Fragment: Symbol('Fragment'),
  };
}

/** 执行一个手写 client.js，返回 { registration, plugin, ctx }（ctx 是可控 mock）。 */
export async function loadClient(sourcePath, { packageName, services = {} } = {}) {
  const source = fs.readFileSync(sourcePath, 'utf8');
  let registration;
  const sandbox = { console, setTimeout, clearTimeout, document: makeFakeDocument(), window: {} };
  sandbox.window.__ModuleLoader__ = { load: (value) => { registration = value; } };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: sourcePath });
  assert.equal(registration.id, packageName, 'loader id must equal package name');
  const react = createReact();
  const plugin = registration.factory((specifier) => {
    if (specifier === 'react') return react;
    if (specifier === 'react-dom') return { createPortal: (node) => node };
    throw new Error(`unexpected require in client bundle: ${specifier}`);
  });
  const registered = [];
  const effects = [];
  const ctx = {
    effect: (fn) => { effects.push(fn); const d = fn(); if (typeof d === 'function') return d; return () => {}; },
    locale: { register: (...args) => { registered.push(['locale', ...args]); return () => {}; }, bind: () => (k) => k },
    slots: {
      inject: (key, cb) => { cb(); return () => {}; },
      register: (options, Component) => { registered.push(['slot', options, Component]); return () => {}; },
    },
    get: (name) => services[name],
    ...services,
  };
  await plugin.apply?.(ctx, {});   // 手写 apply 是同步的；async apply（官方 ui 客户端那种）也能等
  return { registration, plugin, ctx, registered, effects };
}

function makeFakeDocument() {
  const head = { append() {}, };
  return { createElement: () => ({ setAttribute() {}, textContent: '', remove() {} }), head, querySelectorAll: () => [] };
}
```

断言建议（每个包 `test/*.test.mjs`）：

1. 语法/形态：`new vm.Script(source)` 不抛；含 `window.__ModuleLoader__.load(`；不含顶层 `import`/`export`
   语句（正则粗查足够，配合 `vm.Script` 语法即报错）；`registration.id === package.json.name`。
2. `require` 白名单：factory 的 require 回调只允许 `react`/`react-dom`（record 所有 specifier，断言集合）。
3. 注册契约：`service` 断言注册了 `plugins.bundle.config` 且 `options.key === 根 bundle 包名`、`locale` 命名空间正确；
   `input` 断言注册了 `conversation.input.overlay` 且 `options.id === 'bvi-input'`、`options.name` 正确、
   **没有** `priority` 字段（官方规则禁止）。
4. 行为：把 `inputActions` 做成 mock（`captureInsertion: () => ({start,end,draftRev})`、
   `insertText: (text, span) => (span.draftRev === currentRev)`、`setDraft` 记录、`submit` 记录），
   用真实 `apply` 后取出组件，模拟 pointer 事件（jsdom 或手写 dispatch）驱动状态机：
   长按 <280ms 不触发；>280ms 触发录音；上滑超过阈值 → cancel；松手 → insertText 被调用一次。
5. HTTP：`createApi`/`createServiceApi` 用注入的 `fetchImpl`/fake `IncomingMessage` 单测，
   不启动真实端口（CONTRACTS §Testing seams 已定）。
6. 真实渲染（可选一步）：jsdom + `react@18.3.1` + `react-dom/client`，apply 所有 client bundle 后
   `createRoot(container).render`，断言 DOM 文本/aria；这是唯一能发现 hooks 违规与 CSS 变量拼写错误的方式。
   better-workspaces 用它跑全 bundle：`/workspace/projects/github/dsh-plugins/dsh-better-workspaces/test/client-react.mjs`。

本地禁止跑测试（`AGENTS.md` 全局规则 1）：写完 push，读 `gh run view` / `gh run view --log-failed`。

---

## F. 未验证清单与验证方法

| # | 未验证项 | 影响 | 验证方法（CI/本地一次性探针） |
| --- | --- | --- | --- |
| 1 | 桌面端（Electron/静态页）是否能到达 `webServer` 前缀路由，或只会分发 connection 的 shared fetch | 只影响桌面；Web 目标不受影响 | 桌面版打开 DevTools，`fetch('/api/better-voice-input/state')` 看 404/200；或读 shell 桌面 carrier 源码（本机未安装） |
| 2 | `plugins.bundle.config` 的 `summary` view 实际由谁、在何处分发（bundle 列表行？） | 只影响摘要文案显示；`page` 已确认 | 真机打开 Plugins 页，读 DOM `[data-slot]` 归属；或装好后 `cordis_inspect` 客户端插槽树（有 inspection 工具时） |
| 3 | `conversation.input.overlay` 的 `.overlayAnchor` 在真实页面上的 `pointer-events`/层叠顺序（是否会挡住编辑器点击） | 影响长按检测实现细节 | 真机：把组件渲染成 1px 红块，检查点击穿透；或读 InputBar 完整 CSS（已确认 anchor 高 0，内容自身决定） |
| 4 | `ctx.get('remote.speech')` 在官方 ui 行启用时的确切可见时机（是否总是晚于我们 apply） | 我们不用它，仅当未来直连才有影响 | 真机在 apply 里打 log，与 ui-voice-input apply 顺序对照 |
| 5 | 根 bundle 包名 vs `plugins.bundle.config` key 必须一致（源码如此；未来 DSH 迭代可能放宽为支持子包 key） | 若改名需同步 | 升级 DSH 后读 `PluginManagerPage.tsx` 对应行；真机验证设置页出现 |
| 6 | connection 精确路由的 `method` 集合是否支持 `OPTIONS`（CORS 预检由浏览器对同源请求跳过，不需要） | 无（同源无需预检） | 不需要 |
| 7 | Node 20 上 `node --test` 默认发现规则是否与 22 一致 | CI 矩阵会暴露 | CI |
| 8 | `npm` 对根包发布时 dependencies 尚未发布的处理 | 发布顺序错会失败 | 首次 release 时观察；顺序已按 core→…→root |
| 9 | 非 Web/无 `settings` 服务的宿主里 `speechToText.configure()` 必然失败（官方要求 settings + profile entry） | 只影响非 Web 场景；Web 已满足 | 在 headless profile 里调一次 `configure`，读抛错文案（`src/index.ts:134-142`） |
| 10 | `dsh.manifestVersion` 是否需要（本仓库未声明） | 无 | `$PKG/dsh-package-manifest/README.md` 说明是可选声明 |

---

## G. 落地映射（谁实现什么，按本规格）

| 包/文件 | 本规格的落点 |
| --- | --- |
| `packages/core/lib/config-store.js` | §D.3 目录 0700/文件 0600、临时文件+rename、JSON 版本号、maskSecret |
| `packages/core/lib/wav.js` | §B.5 与官方 `validateWave` 等价的 canonical WAV 校验；WAV↔PCM、重采样、编码 |
| `packages/core/lib/http.js` | 云供应商 fetch 封装（超时/错误码），不涉及 DSH 集成 |
| `packages/cloud/lib/index.js` | §D.2 注册 14 个 provider（`inject: ['speechToText']` + `ctx.effect`） |
| `packages/local/lib/index.js` | §D.2 + `preparation` 实现（snapshot/subscribe/prepare/cancel，phase 状态机） |
| `packages/service/lib/index.js` | §D.1 推荐 `connection.fetch` 精确路由（或 §R1 前的 webServer 方案）；`GET /state`、`POST /config|select|prepare|cancel-preparation|transcribe|preferences`；`inject: ['connection']` + 可选 `ctx.get('speechToText')` |
| `packages/service/lib/client.js` | §C.3 `plugins.bundle.config` keyed 注册 + §C.4 locale + §C.5 自绘控件/主题 token；轮询 `GET /state`；`ctx.get('pluginNavigation')` 打开官方 bundle 页 |
| `packages/input/lib/client.js` | §A.2 模块外壳 + §C.1 overlay 注册/长按/全屏 portal + §C.4 locale + §4.4/4.5 音频与结果处理；HTTP 只调 service |
| `packages/input/lib/index.js` | no-op Host 半（`export function apply() {}`），只为让行可加载 |
| `test/client-harness.mjs` + `test/*.test.mjs` | §E.4 vm harness + 契约断言（key/id/locale/actions） |
| `cordis.patch.yml` | §A.5 四行；`dataRoot` 用 `!!js dshHomePath(...)` |
| 根 `package.json` / `.github/workflows/*` | §E.1–E.3（已就位，按 §E.3 核对 release 顺序与 NPM_TOKEN） |

---

## 附录 A. 关键文件索引（本机安装）

| 主题 | 路径 |
| --- | --- |
| 客户端模块系统（Host） | `$PKG/dsh-client-modules/src/index.ts`、`src/client/manifest.ts`、`src/client/system.ts` |
| 客户端模块系统（文档） | `$DSH/docs/subsystems/client-modules.md`、`$DSH/docs/subsystems/web-client.md` |
| 客户端静态模块表 | `$DIST`（`qJ()` 返回 11 个键） |
| 动态客户端插件（inspect 用，非同物） | `$PKG/dsh-cordis-client-runner/src/client/slot-catalog.ts`（**插槽契约数据**） |
| 插槽文档 | `$DSH/docs/subsystems/slots.md` |
| conversation 插槽实现 | `$PKG/dsh-client-ui-conversation/src/client/contract/slots.ts`、`contract/input.ts`、`skeleton/InputBar.tsx` |
| plugin manager 插槽 | `$PKG/dsh-client-ui-plugin-manager/src/client/slot-contract.ts`、`PluginManagerPage.tsx`、`config-ledger.ts` |
| 主题 token | `$PKG/dsh-client-ui-theme/src/styles/design-platform.css`、`base.css`、`gradient-shadow-text.css` |
| Locale | `$PKG/dsh-client-locale/src/client/index.ts` |
| Remote / Typert | `$PKG/dsh-typert-protocol/src/types.ts`、`$PKG/dsh-api-gateway/src/client/index.ts` |
| speech Remote（生成） | `$PKG/dsh-experimental-api-speech-to-text/lib/typert.remote-client.d.ts`、`src/index.ts` |
| speech Host 服务 | `$PKG/dsh-experimental-speech-to-text/src/index.ts`、`src/types.ts`、`src/wave.ts` |
| 官方语音 UI（模板） | `$PKG/dsh-experimental-client-ui-voice-input/src/client/{index,mount,readiness,VoiceInput,PreparationCard,audio}.ts(x)` |
| 官方 bundle patch | `$PKG/dsh-experimental-voice-input-bundle/cordis.patch.yml`、`package.json` |
| 安全 HTTP 先例 | `$PKG/dsh-host-open-in-app/src/index.ts`、`$PKG/dsh-client-connection/src/rpc-host.ts` |
| 发布参考实现 | `/workspace/projects/github/dsh-plugins/dsh-better-workspaces/{package.json,.github/workflows/*,test/client-*.mjs}` |
| 无构建客户端先例 | `/workspace/projects/github/dsh-plugins/dsh-better-search/{package.json,lib/client.js,lib/index.js,test/client-smoke.mjs}` |

## 附录 B. 可直接复用的官方代码位置速查

| 想抄什么 | 看哪里 |
| --- | --- |
| 客户端插件对象 + `ctx.inject` + slot 注册 + locale + bundle 设置页 | `$PKG/dsh-experimental-client-ui-voice-input/src/client/mount.ts:19-77` |
| `SpeechCatalog` 流读取（`$stream` 语义/重连分类） | 同包 `src/client/readiness.ts:20-40` |
| 录制→WAV→base64→insertText 的完整交互 | 同包 `src/client/VoiceInput.tsx:108-152,177` |
| 准备进度卡片（`SpeechPreparationState` 渲染） | 同包 `src/client/PreparationCard.tsx` |
| 浏览器录音 + 重采样 + WAV 编码 | 同包 `src/client/audio.ts:13-38,40+` |
| provider 注册 + 资源清理 + `!!js` dataRoot | `$PKG/dsh-experimental-speech-to-text-sensevoice/src/index.ts` |
| 官方 bundle patch（四行 + 依赖 pin） | `$PKG/dsh-experimental-voice-input-bundle/cordis.patch.yml` |
| 安全 HTTP 路由（trust/auth → handler → JSON） | `$PKG/dsh-host-open-in-app/src/index.ts` |
| connection 精确 Fetch 路由（GET/POST/streaming） | `$PKG/dsh-client-ui-deliverables/src/present-open.ts:21-38`、`$PKG/dsh-client-file-upload/src/index.ts:80-87` |
| 无构建 client vm harness | `/workspace/projects/github/dsh-plugins/dsh-better-search/test/client-smoke.mjs:262-355` |
| jsdom + 真实 React 渲染测试 | `/workspace/projects/github/dsh-plugins/dsh-better-workspaces/test/client-react.mjs:1-60` |
