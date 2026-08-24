/**
 * Metro has to be told about the monorepo.
 *
 * `apps/mobile` installs on its own rather than as an npm workspace, but it
 * still consumes `@landrop/shared` through a `file:` dependency, which npm
 * links. Metro must be allowed to follow that link out of the project folder
 * and to resolve modules from both node_modules trees.
 */

const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// Watch the shared package so editing it triggers a reload.
//
// The root `node_modules` has to be watched too, not just resolvable. Metro
// refuses to read a file that lives outside the project root and every watch
// folder, and `@landrop/shared` imports `zod` — which npm hoists to the
// monorepo root, outside `packages/shared`. Without this the release bundle
// fails with "Unable to resolve module zod" even though the package is right
// there in `nodeModulesPaths`.
config.watchFolders = [
  path.resolve(monorepoRoot, 'packages/shared'),
  path.resolve(monorepoRoot, 'node_modules'),
];

config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

// Without this, two copies of React can end up in the bundle.
config.resolver.disableHierarchicalLookup = true;
config.resolver.unstable_enableSymlinks = true;

module.exports = config;
