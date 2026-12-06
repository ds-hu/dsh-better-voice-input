# dsh-better-voice-input — repository guide

A DeepSeek Harness (DSH) plugin bundle: 21 speech-recognition models on top of the official
experimental speech-to-text seam, plus a DeepSeek-App-style hold-to-talk composer for the Web GUI.
Published to GitHub (`ds-hu/dsh-better-voice-input`) and npm (`@ds-hu/*`) from GitHub Actions.

## Global rules (from ~/.dsh/AGENTS.md, they win over anything here)

1. **CI-first verification.** This is an open-source project: do **not** run builds, tests,
   lint, e2e, browsers, or screenshots on the local machine. Push to GitHub and let
   `.github/workflows/ci.yml` run them; read results with `gh run view`. Local one-shot
   `node -e` probes and source reading for development are fine; nothing that CI can do.
2. **Clean up temporary files** you create; no scratch files committed.
3. **Stay inside this workspace.** Never edit files outside this repository (the only exception:
   the running DSH profile must be changed through `plugin_manager`, never by hand-editing
   `$DSH_HOME` or `~/.dsh`).
4. **Decouple by reason to change**, not by execution order. Prefer an explicit stable contract
   over a shared helper that keeps growing flags.
5. **Quality over speed.** Long is fine; cut scope only with the user's agreement.

## What this repo is

- Root package `@ds-hu/dsh-better-voice-input` is the bundle (no build step, no TS).
- `packages/core` is a shared **library** (`@ds-hu/dsh-bvi-core`): no row, no client entry.
- `packages/service` (`@ds-hu/dsh-bvi-service`) is a row + client entry: config store, HTTP
  API, and the bundle's own settings page in the Plugins panel.
- `packages/cloud` (`@ds-hu/dsh-bvi-cloud`) and `packages/local` (`@ds-hu/dsh-bvi-local`) are
  host-only rows that register speech providers into the official `ctx.speechToText` service.
- `packages/input` (`@ds-hu/dsh-bvi-input`) is the browser hold-to-talk component.
- `cordis.patch.yml` inserts the four rows.

Hard dependency: the official experimental voice input bundle must be enabled; its
`speech-to-text` row provides the registry. Our bundle never re-inserts official rows.

## Code conventions

- Plain ESM JavaScript with JSDoc types. Node >= 20.19. No TypeScript, no bundler, no build.
- Browser entries are hand-authored lazy-CJS modules:
  `window.__ModuleLoader__.load({ id: '<package>', factory: (require) => { ... return plugin } })`.
  They may only `require` baseline modules (React). They must not import Harness client
  packages (no `@deepseek-ai/dsh-client-ui-primitives`); controls are written locally with
  theme tokens.
- Register every resource inside `apply()` with `ctx.effect`/`ctx.on` and return its cleanup.
- Host code never imports `@deepseek-ai/*` modules; it only talks to named ctx services.
- All user-visible text goes through the client locale dictionaries (zh + en).
- Data written under `$DSH_HOME/better-voice-input/` (config + models). Secrets never leave
  the host except masked, and the HTTP API validates same-origin + sizes.
- Keep tests in `test/*.test.mjs` (`node --test`), no test framework dependencies beyond
  `node:test`. `test/run.js` is not used; CI runs `npm run check`.
