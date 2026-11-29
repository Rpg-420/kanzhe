/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
/**
 * The monorepo puts `babel-preset-expo` at the repo root (npm workspaces hoists
 * it), but that preset resolves `expo/config` relative to its own location, and
 * `expo` itself lives in apps/mobile/node_modules. Metro therefore died with
 * `Cannot find module 'expo/config'` and the app could only ever bundle from a
 * stale embedded bundle — `npm start` was broken on a clean checkout.
 *
 * Adding the app's node_modules to the module search path before the preset is
 * loaded fixes it for every entry point (expo start, expo run:android, EAS),
 * without changing the dependency graph or hoisting `expo` to the root, where it
 * would be shadowed by the web app's React 19.
 */
const path = require('path');
const Module = require('module');

const appModules = path.resolve(__dirname, 'node_modules');
process.env.NODE_PATH = [appModules, process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
Module._initPaths();

module.exports = function (api) {
  api.cache(true);
  return { presets: ['babel-preset-expo'] };
};
