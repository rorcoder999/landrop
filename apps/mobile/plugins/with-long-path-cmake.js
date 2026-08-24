/**
 * Points the app module at a CMake whose bundled ninja can write long paths.
 *
 * Windows only, and only a problem because of how CMake names object files: it
 * mangles each source file's *absolute* path into the output path, so a source
 * at
 *
 *     …/node_modules/react-native-safe-area-context/common/cpp/react/renderer/
 *       components/safeareacontext/RNCSafeAreaViewShadowNode.cpp
 *
 * lands at an object path around 350 characters. Setting `LongPathsEnabled` in
 * the registry is necessary but not sufficient — a process must also declare
 * itself long-path aware in its manifest, and the ninja shipped with Android's
 * CMake 3.22.1 (AGP 8's default) does not. Newer Android CMake packages ship
 * one that does.
 *
 * react-native-reanimated reads `CMAKE_VERSION` from the environment, so the
 * build script covers that module. The app module takes AGP's default instead,
 * which is what this sets.
 *
 * If no new-enough CMake is installed, the plugin leaves the build alone and
 * says what to install. It does not fail the prebuild: a macOS or Linux
 * checkout has no reason to care, and neither does a Windows checkout living
 * close enough to the drive root.
 */

const { withAppBuildGradle } = require('expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

/** The oldest Android CMake observed to carry a long-path-aware ninja. */
const MINIMUM = [3, 31, 0];

function newestUsableCmake() {
  const sdk =
    process.env.ANDROID_HOME ??
    process.env.ANDROID_SDK_ROOT ??
    (process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')
      : null);

  if (!sdk) return null;
  const dir = path.join(sdk, 'cmake');
  if (!fs.existsSync(dir)) return null;

  const parse = (name) => name.split('.').map(Number);
  const atLeast = (version, floor) => {
    for (let i = 0; i < 3; i++) {
      if ((version[i] ?? 0) !== floor[i]) return (version[i] ?? 0) > floor[i];
    }
    return true;
  };

  const usable = fs
    .readdirSync(dir)
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .filter((name) => atLeast(parse(name), MINIMUM))
    .sort((a, b) => {
      const [x, y] = [parse(a), parse(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    });

  return usable.at(-1) ?? null;
}

module.exports = (config) =>
  withAppBuildGradle(config, (inner) => {
    if (process.platform !== 'win32') return inner;

    const version = newestUsableCmake();
    if (!version) {
      console.warn(
        '[with-long-path-cmake] No Android CMake >= 3.31 installed. If the C++ build fails\n' +
          '  with "Filename longer than 260 characters", install one:\n' +
          '    sdkmanager "cmake;3.31.6"',
      );
      return inner;
    }

    if (inner.modResults.contents.includes('externalNativeBuild')) return inner;

    // Inserted into the app's `android { }` block, which the template opens
    // with `android {` on its own line.
    inner.modResults.contents = inner.modResults.contents.replace(
      /^android\s*\{\s*$/m,
      `android {
    externalNativeBuild {
        cmake {
            // Windows: AGP's default CMake ships a ninja that is not long-path
            // aware, and this project's object paths exceed 260 characters.
            version "${version}"
        }
    }
`,
    );

    return inner;
  });
