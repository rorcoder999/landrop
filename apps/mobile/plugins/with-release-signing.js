/**
 * Signs release builds with LANDROP's own keystore instead of the debug key.
 *
 * This is a config plugin rather than an edit to `android/app/build.gradle`
 * because `apps/mobile/android/` is generated and gitignored — `expo prebuild
 * --clean` throws it away and writes it again, so anything hand-edited there
 * survives exactly until the next prebuild.
 *
 * Credentials come from `credentials/keystore.properties`, which is also
 * gitignored. If that file is missing the plugin leaves the template's debug
 * signing alone and says so, so a fresh clone still builds — it just produces
 * an APK you cannot ship an update to.
 */

const { withAppBuildGradle, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

const PROPERTIES = 'credentials/keystore.properties';

function readCredentials(projectRoot) {
  const file = path.join(projectRoot, PROPERTIES);
  if (!fs.existsSync(file)) return null;

  const values = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index === -1) continue;
    values[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }

  const required = [
    'LANDROP_STORE_FILE',
    'LANDROP_STORE_PASSWORD',
    'LANDROP_KEY_ALIAS',
    'LANDROP_KEY_PASSWORD',
  ];
  return required.every((key) => values[key]) ? values : null;
}

/** Gradle reads the keystore from `android/app/`, so it has to be copied in. */
const withKeystoreCopied = (config) =>
  withDangerousMod(config, [
    'android',
    (inner) => {
      const credentials = readCredentials(inner.modRequest.projectRoot);
      if (!credentials) return inner;

      const source = path.join(
        inner.modRequest.projectRoot,
        'credentials',
        credentials.LANDROP_STORE_FILE,
      );
      if (!fs.existsSync(source)) {
        console.warn(`[with-release-signing] keystore missing at ${source}`);
        return inner;
      }

      fs.copyFileSync(
        source,
        path.join(inner.modRequest.platformProjectRoot, 'app', credentials.LANDROP_STORE_FILE),
      );
      return inner;
    },
  ]);

const withSigningConfig = (config) =>
  withAppBuildGradle(config, (inner) => {
    const credentials = readCredentials(inner.modRequest.projectRoot);
    if (!credentials) {
      console.warn(
        `[with-release-signing] no ${PROPERTIES}; release builds keep the debug signing key.`,
      );
      return inner;
    }

    // Gradle string literals are single-quoted, so a quote in a generated
    // password would end the literal early. The generator avoids them, but a
    // hand-written one might not.
    const escape = (value) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

    const block = `        release {
            storeFile file('${escape(credentials.LANDROP_STORE_FILE)}')
            storePassword '${escape(credentials.LANDROP_STORE_PASSWORD)}'
            keyAlias '${escape(credentials.LANDROP_KEY_ALIAS)}'
            keyPassword '${escape(credentials.LANDROP_KEY_PASSWORD)}'
        }
`;

    let contents = inner.modResults.contents;

    if (!contents.includes("storeFile file('" + escape(credentials.LANDROP_STORE_FILE) + "')")) {
      // Add the release config alongside the template's debug one.
      contents = contents.replace(/(signingConfigs\s*\{\s*\n)/, `$1${block}`);
    }

    // Point the release build type at it. The template ships this line with a
    // comment above it explaining that you are supposed to do exactly this.
    contents = contents.replace(
      /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/,
      '$1signingConfig signingConfigs.release',
    );

    inner.modResults.contents = contents;
    return inner;
  });

module.exports = (config) => withSigningConfig(withKeystoreCopied(config));
