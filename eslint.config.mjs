// ESLint (flat config) for the Kanzhe monorepo.
//
// Scope, deliberately: this is a *net under the existing care*, not a style
// reformat. It runs the non-type-checked recommended set (fast, no project
// service) plus react-hooks — the rule class that catches the real bug family
// here (stale closures / dependency arrays in the player and page effects).
//
// It is intentionally lenient where the codebase is knowingly deliberate:
//   • `err: any` in catch blocks is idiomatic here (why(err)/message extraction),
//     so no-explicit-any stays off.
//   • unused rest siblings (`const { passwordHash: _p, ...user }`) are used in
//     the backup path, hence ignoreRestSiblings.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import nextPlugin from '@next/eslint-plugin-next';
import globals from 'globals';

export default tseslint.config(
  // Global ignores MUST be a config object containing only `ignores` (flat-config
  // rule) or they scope to that object's `files` instead of the whole repo.
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/.turbo/**',
      '**/.expo/**',
      '**/build/**',
      // Gradle sometimes writes to a custom build root (build-j8, build-release):
      // generated bundle/sourcemap files inside it are not project source.
      'apps/mobile/android/app/build*/**',
      'apps/desktop/src-tauri/target/**',
      '**/*.d.ts',
      '**/*.tsbuildinfo',
      'apps/api/prisma/generated/**',
      // Vendored upstream detector (MIT code / CC BY 4.0 rules), kept verbatim
      // with its notices under scripts/unslop/ — do not reformat or gate it.
      'scripts/unslop/**',
      '**/.agents/**',
      '**/.opencode/**',
      // Agent scratch probes (gitignored, throwaway): ad-hoc browser/ingest
      // scripts are written here mid-investigation and are not project source,
      // so they must not be able to fail the repo-wide lint gate.
      '**/.scratch/**',
      // Standalone approved HTML/JS design prototype (not shipped source).
      'prototype/**',
    ],
  },

  // Next's build check asks ESLint for the resolved config of the config file
  // and package.json, not a TS file, so the plugin is registered globally to be
  // discoverable there. The rule stays off: <img> is load-bearing here (remote
  // artwork through <Image> would need a remotePatterns allowlist for every
  // source, and the proxy route exists).
  {
    plugins: { '@next/next': nextPlugin },
    rules: { '@next/next/no-img-element': 'off' },
  },

  // ── shared TS/TSX rules ────────────────────────────────────────────────
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    // Existing `eslint-disable` comments target rules we intentionally keep off
    // (e.g. @next/next/no-img-element); don't nag about them being unused.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.es2021 },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // The dependency-array warnings are the point of adding the plugin, but
      // they are advisory here — the code already hand-manages several refs.
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      // Deliberate: `catch (err: any)` + why()/message extraction is the house style.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/ban-ts-comment': 'off',
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-case-declarations': 'off',
      'preserve-caught-error': 'off',
    },
  },

  // ── server + scripts: Node globals ─────────────────────────────────────
  {
    files: ['apps/api/**/*.ts', 'apps/api/scripts/**/*.ts'],
    languageOptions: { globals: { ...globals.node, ...globals.es2021 } },
  },

  // The archive uploader is a CommonJS entrypoint copied to standalone worker
  // hosts, and the static music catalogue is a browser script with one global
  // assignment. Keep their runtime globals explicit without weakening the rest.
  {
    files: ['scripts/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.es2021 } },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      'no-empty': ['warn', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['tools/music-catalog/site/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.es2021 } },
  },

  // ── config / build files (.mjs/.cjs) run under Node ────────────────────
  {
    files: ['**/*.{mjs,cjs}', 'eslint.config.mjs'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      // A .cjs file IS CommonJS: `require()` is the only module system it has,
      // so the ES-module rule is noise there (the TS sources stay gated).
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  // ── the service worker: SW/DOM globals, plain JS ───────────────────────
  {
    files: ['apps/web/public/**/*.js'],
    languageOptions: {
      globals: { ...globals.serviceworker, ...globals.browser },
    },
  },
);
