/**
 * Builds the release APK: check the toolchain, prebuild, then Gradle.
 *
 * The one non-obvious thing this does is run Gradle with `TEMP`/`TMP` pointed
 * somewhere other than the user's default temp directory.
 *
 * On Windows, `Selector.open()` builds its wakeup pipe out of an AF_UNIX socket
 * created in the temp directory. On some machines that directory rejects the
 * bind with EINVAL — `%LOCALAPPDATA%\Temp` is the observed offender, apparently
 * because a filter driver sits on it. Gradle opens a Selector to talk to its
 * own daemon, so the build dies before the first task with:
 *
 *     java.io.IOException: Unable to establish loopback connection
 *
 * Redirecting the temp directory fixes it, and is inert on machines that were
 * never affected — so it is done unconditionally rather than probed for.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobile = dirname(dirname(fileURLToPath(import.meta.url)));
const windows = process.platform === 'win32';

/**
 * Inherit stdio so Gradle's progress is the user's progress.
 *
 * `shell` is opt-in per call rather than "on for Windows": npx and gradlew are
 * batch files and need a shell, but routing an .exe through cmd re-splits its
 * path on spaces, and node's own path is under "C:\Program Files".
 */
function run(command, args, { shell = false, ...options } = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    cwd: mobile,
    shell,
    ...options,
  });
  if (result.error) {
    console.error(`\nCould not run ${command}: ${result.error.message}\n`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/* 1. Fail early, and say what is missing. */
run(process.execPath, [join(mobile, 'scripts', 'check-android-env.mjs')]);

/* 2. Regenerate the native project. Signing is reapplied by the config plugin. */
console.log('\n> expo prebuild --platform android\n');
run('npx', ['expo', 'prebuild', '--platform', 'android'], { shell: windows });

/**
 * 3. A directory the JVM can put an AF_UNIX socket in — and whose path has no
 * space in it.
 *
 * The no-space requirement is not about the environment variable, which handles
 * spaces fine. It is that parts of the Android toolchain interpolate the temp
 * path into command lines without quoting it. On Windows the 8.3 short name
 * sidesteps that; if short names are disabled, fall back to a directory that
 * cannot contain a space by construction.
 */
function spaceFreeDir(preferred) {
  mkdirSync(preferred, { recursive: true });
  if (!preferred.includes(' ')) return preferred;

  if (windows) {
    const quoted = preferred.replace(/'/g, "''");
    const probe = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${quoted}').ShortPath`,
      ],
      { encoding: 'utf8' },
    );
    const short = probe.stdout?.trim();
    if (short && !short.includes(' ')) return short;
  }

  const fallback = join(process.env.SystemDrive ?? 'C:', 'landrop-build-tmp');
  mkdirSync(fallback, { recursive: true });
  return fallback;
}

const socketTmp = spaceFreeDir(join(homedir(), '.gradle', 'tmp'));

const sdk =
  process.env.ANDROID_HOME ??
  process.env.ANDROID_SDK_ROOT ??
  (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : '');

/**
 * 4. A CMake new enough that its bundled ninja is long-path aware.
 *
 * react-native-reanimated builds object files into a path that embeds the
 * absolute path of each source file, mangled — roughly 350 characters for a
 * checkout a few directories deep. Windows' `LongPathsEnabled` registry setting
 * is not sufficient on its own: a process also has to declare itself long-path
 * aware in its manifest, and the ninja shipped with Android's CMake 3.22.1
 * (built in 2021) does not. Its failure is a bare
 *
 *     ninja: error: mkdir(…): No such file or directory
 *
 * which says nothing about path length. Newer Android CMake packages ship a
 * ninja that does declare it. reanimated reads `CMAKE_VERSION` from the
 * environment, defaulting to 3.22.1, so pointing it at the newest installed
 * package is enough — nothing needs patching inside node_modules.
 */
function newestCmake() {
  const dir = join(sdk, 'cmake');
  if (!existsSync(dir)) return null;

  const parse = (name) => name.split('.').map(Number);
  const usable = readdirSync(dir)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .filter((name) => {
      const [major, minor] = parse(name);
      // 3.31 is the oldest Android CMake observed to carry a long-path ninja.
      return major > 3 || (major === 3 && minor >= 31);
    })
    .sort((a, b) => {
      const [x, y] = [parse(a), parse(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    });

  return usable.at(-1) ?? null;
}

const android = join(mobile, 'android');
// Absolute and quoted: the wrapper goes through a shell, and this path contains
// a space on any machine whose user folder does.
const gradlew = `"${join(android, windows ? 'gradlew.bat' : 'gradlew')}"`;

const cmake = newestCmake();
if (cmake) console.log(`Using CMake ${cmake} for modules that build C++.`);

/**
 * The temp-directory fix has to reach every JVM in the build: the launcher, the
 * daemon it forks, and the tool processes the daemon forks.
 *
 * Two routes were tried and rejected. `org.gradle.jvmargs` does not work —
 * Gradle extracts `-D` arguments from that value and forwards only a fixed
 * whitelist (`file.encoding`, `user.language`, …) onto the daemon's command
 * line, so the property is silently dropped and the daemon dies as before.
 * `JAVA_TOOL_OPTIONS` does reach every JVM, but the JVM announces it with a
 * "Picked up JAVA_TOOL_OPTIONS" line on stderr, and AGP runs tools whose output
 * it parses — prefab among them — so that turns one broken build into a
 * different broken build.
 *
 * Redirecting `TEMP`/`TMP` fixes it at the source: the JVM derives the AF_UNIX
 * socket directory from them, child processes inherit them, and nothing is
 * printed. It also moves AGP's own scratch files off the offending directory.
 */
const environment = {
  ...process.env,
  ANDROID_HOME: sdk,
  ANDROID_SDK_ROOT: sdk,
  TEMP: socketTmp,
  TMP: socketTmp,
  ...(cmake ? { CMAKE_VERSION: cmake } : {}),
};

// A daemon left over from an earlier run inherited the old environment and
// would be reused: `TEMP` is not part of what Gradle matches daemons on, so a
// stale one keeps failing to answer and takes the build down with it.
spawnSync(gradlew, ['--stop'], { cwd: android, shell: true, env: environment, stdio: 'ignore' });

/**
 * Real phones are ARM. Building x86 and x86_64 as well roughly doubles the APK
 * — every native library ships four times — and the only thing that gains is an
 * emulator, which is not what a sideloaded release APK is for.
 *
 * Set LANDROP_ABIS to override, e.g. to include an emulator ABI:
 *   LANDROP_ABIS=arm64-v8a,x86_64 npm run build:apk
 */
const abis = process.env.LANDROP_ABIS ?? 'arm64-v8a,armeabi-v7a';

console.log(`\n> gradlew assembleRelease  (ABIs: ${abis})\n`);
run(
  gradlew,
  ['assembleRelease', '--console=plain', `"-PreactNativeArchitectures=${abis}"`],
  { cwd: android, shell: true, env: environment },
);

const apk = join(android, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
if (existsSync(apk)) {
  const { size } = statSync(apk);
  console.log(`\nAPK  ${apk}`);
  console.log(`     ${(size / 1024 / 1024).toFixed(1)} MB\n`);
} else {
  console.error('\nGradle reported success but no APK is at the expected path.\n');
  process.exit(1);
}
