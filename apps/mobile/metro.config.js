/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

// This app keeps its own Metro server root below. Expo's workspace-root
// auto-detection makes the debug entry rewrite use the monorepo root and then
// duplicates the app path; disabling it keeps debug entry and release bundling
// both relative to the app folder.
process.env.EXPO_NO_METRO_WORKSPACE_ROOT ??= '1';

const config = getDefaultConfig(projectRoot);

// Metro loads asset plugins with a plain CommonJS `require()` from its own
// install at the repo root, so Expo's bare `expo-asset/tools/hashAssetFiles`
// only resolves when npm happens to hoist expo-asset there. In a clean CI
// workspace it is nested under apps/mobile/node_modules and release bundling
// dies with MODULE_NOT_FOUND. Pin it to the app-resolved absolute path.
const assetPlugin = require.resolve('expo-asset/tools/hashAssetFiles', { paths: [projectRoot] });
config.transformer.assetPlugins = (config.transformer.assetPlugins || []).map((plugin) =>
  plugin === 'expo-asset/tools/hashAssetFiles' ? assetPlugin : plugin,
);

config.server = {
  ...config.server,
  unstable_serverRoot: projectRoot,
};
config.maxWorkers = 2;
config.watchFolders = [
  path.resolve(workspaceRoot, 'packages'),
];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];
config.resolver.disableHierarchicalLookup = true;
config.resolver.extraNodeModules = {
  react: path.resolve(projectRoot, 'node_modules/react'),
  'react-native': path.resolve(projectRoot, 'node_modules/react-native'),
};

module.exports = config;
