/**
 * Checks the Android toolchain before Gradle gets a chance to fail obscurely.
 *
 * Every requirement here was one this project actually hit. The NDK and CMake
 * entries in particular: `react-native-reanimated` compiles its own C++, so a
 * machine with a perfectly good SDK and no NDK gets forty seconds into the
 * build before dying in a CMake configure step that never names the NDK.
 *
 * Exits non-zero with a list of what to install, and the command to install it.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobile = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * The NDK version is the template's to choose, not this script's.
 *
 * `android/build.gradle` sets `ndkVersion` on the root project and every
 * library module — including react-native-reanimated, which is the one that
 * actually compiles C++ — reads it from there. Hardcoding a guess here means
 * the check passes against a version nothing in the build asks for. Read it
 * when the native project exists; fall back to Expo SDK 52's default when it
 * has not been prebuilt yet.
 */
function expectedNdk() {
  const gradle = join(mobile, 'android', 'build.gradle');
  if (existsSync(gradle)) {
    const found = readFileSync(gradle, 'utf8').match(/ndkVersion\s*=\s*["']([\d.]+)["']/);
    if (found) return found[1];
  }
  return '26.1.10909125';
}

const NDK = expectedNdk();
const CMAKE = '3.22.1';
const PLATFORM = 'android-35';
const BUILD_TOOLS = '35.0.0';

const sdk =
  process.env.ANDROID_HOME ??
  process.env.ANDROID_SDK_ROOT ??
  (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : null);

const problems = [];

if (!process.env.JAVA_HOME) {
  problems.push({
    what: 'A JDK (JAVA_HOME is not set)',
    fix: 'Install JDK 17 or newer, or point JAVA_HOME at Android Studio\'s bundled JBR.',
  });
}

if (!sdk || !existsSync(sdk)) {
  problems.push({
    what: `An Android SDK (looked in ${sdk ?? 'ANDROID_HOME'})`,
    fix: 'Install it via Android Studio, then set ANDROID_HOME.',
  });
} else {
  /** Directory-per-version layout: platforms/, ndk/, cmake/, build-tools/. */
  const has = (dir, version) => {
    const path = join(sdk, dir);
    return existsSync(path) && readdirSync(path).includes(version);
  };

  const wanted = [
    ['platforms', PLATFORM, `platforms;${PLATFORM}`],
    ['build-tools', BUILD_TOOLS, `build-tools;${BUILD_TOOLS}`],
    ['ndk', NDK, `ndk;${NDK}`],
    ['cmake', CMAKE, `cmake;${CMAKE}`],
  ];

  const missing = wanted.filter(([dir, version]) => !has(dir, version));

  if (missing.length > 0) {
    const packages = missing.map(([, , id]) => `"${id}"`).join(' ');
    problems.push({
      what: `SDK packages: ${missing.map(([, version]) => version).join(', ')}`,
      fix: `sdkmanager ${packages}`,
    });
  }
}

if (problems.length > 0) {
  console.error('\nThe Android build cannot start yet:\n');
  for (const { what, fix } of problems) {
    console.error(`  missing  ${what}`);
    console.error(`  fix      ${fix}\n`);
  }
  console.error(
    'sdkmanager lives in <SDK>/cmdline-tools/latest/bin. If that directory does not\n' +
      'exist, install "Android SDK Command-line Tools" from Android Studio\'s SDK Manager.\n',
  );
  process.exit(1);
}

console.log(
  `Android toolchain OK — SDK ${sdk}, platform ${PLATFORM}, NDK ${NDK}, CMake ${CMAKE}.`,
);
