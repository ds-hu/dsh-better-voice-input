import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

/**
 * Lint every authored source. The browser entries in `packages/<feature>/lib/client.js` are
 * hand-authored lazy-CJS modules: they run inside the Web shell's module loader,
 * not under Node, so they get browser globals and their own wrapper declares
 * `module`/`exports`/`require` locally.
 */
export default defineConfig([
  {
    ignores: ['node_modules/**', 'coverage/**', '*.tgz'],
  },
  js.configs.recommended,
  {
    files: ['eslint.config.js', 'scripts/**/*.mjs', 'packages/*/lib/**/*.js', 'test/**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.nodeBuiltin,
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_',
      }],
    },
  },
  {
    files: ['packages/*/lib/client.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: globals.browser,
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_',
      }],
    },
  },
]);
