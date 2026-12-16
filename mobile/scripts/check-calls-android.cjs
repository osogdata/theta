/**
 * Compiles the calls module's Android Kotlin (modules/theta-calls/android)
 * against its real dependencies (Compose BOM + compiler plugin, LiveKit,
 * expo-modules-core) in Docker: a local gate, not run in Actions. Compile
 * only, no device, no APK. Passes gradle's exit code through. From mobile/:
 *
 *   node scripts/check-calls-android.cjs
 *
 * How: rsyncs mobile/ (node_modules hardlinked, copied again after every
 * `pnpm install`) into a disposable copy at ~/.cache/theta-android-gate/work, runs `expo prebuild --platform android`
 * there and `gradlew :theta-calls:compileDebugKotlin :theta-notify:compileDebugKotlin`
 * (theta-notify hands call pushes to theta-calls, A6) in the
 * reactnativecommunity/react-native-android image (pinned by digest). The SDK (platform 36 +
 * build-tools, minSdk 24 / compileSdk 36 as the app) lives in
 * ~/.cache/theta-android-sdk, gradle's home in ~/.cache/theta-calls-gradle-android.
 * Runs as this user and writes nothing into the repo (an earlier gate left a
 * root-owned build dir that stopped Metro). First run downloads ~1 GB.
 */
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Pinned by digest (the `latest` this gate was built on, 2026-10-08): a moved tag must not change the toolchain under it.
const IMAGE = "reactnativecommunity/react-native-android@sha256:e817ea1959719c97c05adbc55348ebe21d286cec2caed1f18ad3c4b88c08cbf7";
const mobile = path.resolve(__dirname, "..");
const cache = path.join(os.homedir(), ".cache");
const work = path.join(cache, "theta-android-gate", "work");
const sdk = path.join(cache, "theta-android-sdk");
const gradleHome = path.join(cache, "theta-calls-gradle-android");
for (const d of [work, sdk, gradleHome]) fs.mkdirSync(d, { recursive: true });
const ids = typeof process.getuid === "function" ? [process.getuid(), process.getgid()] : null;
const user = ids ? ["--user", `${ids[0]}:${ids[1]}`] : [];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error) {
    console.error(`could not run ${cmd}: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const docker = (extra, cmd, capture) =>
  spawnSync(
    "docker",
    [
      "run", "--rm", ...user,
      "-e", "HOME=/tmp", "-e", "GRADLE_USER_HOME=/gh", "-e", "ANDROID_HOME=/sdk", "-e", "ANDROID_SDK_ROOT=/sdk",
      "-v", `${sdk}:/sdk`, "-v", `${gradleHome}:/gh`, "-v", `${work}:/work`, "-w", "/work/android",
      ...extra, IMAGE, ...cmd,
    ],
    capture ? { encoding: "utf8", maxBuffer: 1 << 28 } : { stdio: "inherit" },
  );

// 1. SDK: platform 36 + build-tools 36 on top of the image's licences/cmdline-tools (once).
if (!fs.existsSync(path.join(sdk, "platforms", "android-36")) || !fs.existsSync(path.join(sdk, "build-tools", "36.0.0"))) {
  console.log("installing Android SDK platform 36 + build-tools into", sdk);
  const r = docker([], [
    "bash", "-c",
    "cp -rn /opt/android/licenses /opt/android/cmdline-tools /opt/android/platform-tools /sdk/ && " +
      "yes | /sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root=/sdk 'platforms;android-36' 'build-tools;36.0.0' >/dev/null",
  ]);
  if (r.error) { console.error(`could not run docker: ${r.error.message}`); process.exit(1); }
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// Hashes of the files gradle/prebuild edit in place, in the SOURCE tree: they must not change (a hardlinked
// copy once rewrote masked-view's AndroidManifest.xml through to the shared store and broke the fingerprint).
const crypto = require("crypto");
const guarded = () => {
  const r = spawnSync("find", [path.join(mobile, "node_modules"), "-path", "*/android/*", "(", "-name", "AndroidManifest.xml", "-o", "-name", "*.gradle", "-o", "-name", "gradle.properties", ")", "-type", "f"], { encoding: "utf8", maxBuffer: 1 << 28 });
  const h = {};
  for (const f of r.stdout.split("\n").filter(Boolean).sort()) h[f] = crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  return h;
};
const before = guarded();

// 2. Disposable copy of mobile/ (node_modules hardlinked: gradle writes its build dirs into the copy only).
run("rsync", ["-a", "--delete", "--exclude", "/node_modules", "--exclude", "/android", "--exclude", "/ios", `${mobile}/`, `${work}/`]);
// The copy is made again whenever the install changed (a `pnpm install` since): the stamp is a hash of the source's
// lockfile and `.modules.yaml`, kept outside the copy (the copy's own `.modules.yaml` may be a hardlink to the source's).
const stampFile = path.join(cache, "theta-android-gate", "node_modules.sha256");
const stamp = crypto.createHash("sha256");
for (const f of ["pnpm-lock.yaml", path.join("node_modules", ".modules.yaml")]) {
  const p = path.join(mobile, f);
  stamp.update(`${f}\0${fs.existsSync(p) ? fs.readFileSync(p) : ""}\0`);
}
const installed = stamp.digest("hex");
const copied = fs.existsSync(stampFile) ? fs.readFileSync(stampFile, "utf8").trim() : "";
if (copied !== installed || !fs.existsSync(path.join(work, "node_modules", ".modules.yaml"))) {
  console.log("copying node_modules (hardlinked) for this install");
  fs.rmSync(stampFile, { force: true });
  fs.rmSync(path.join(work, "node_modules"), { recursive: true, force: true });
  run("cp", ["-al", path.join(mobile, "node_modules"), path.join(work, "node_modules")]);
  fs.writeFileSync(stampFile, `${installed}\n`);
}

// Every file gradle/prebuild may edit (anything under */android/*) becomes a real copy, never a hardlink.
run("bash", ["-c", `find node_modules -path '*/android/*' -type f -links +1 -exec cp --remove-destination --preserve=mode,timestamps -- {} {}.cp \\; -exec mv -f -- {}.cp {} \\;`], { cwd: work });
const shared = spawnSync("bash", ["-c", "find node_modules -path '*/android/*' -type f -links +1 | head -3"], { cwd: work, encoding: "utf8" }).stdout.trim();
if (shared) {
  console.error(`refusing to run: hardlinked android files remain in the copy:\n${shared}`);
  process.exit(1);
}

// 3. Prebuild the native project in the copy (clean, so config-plugin changes always apply).
run("npx", ["expo", "prebuild", "--platform", "android", "--no-install", "--clean"], {
  cwd: work,
  env: { ...process.env, APP_VARIANT: "development", CI: "1" },
  stdio: ["ignore", "ignore", "inherit"],
});

// 4. Compile the module's Kotlin, and theta-notify's (it hands call pushes over by name, A6).
const r = docker([], [
  "./gradlew", ":theta-calls:compileDebugKotlin", ":theta-notify:compileDebugKotlin", "--no-daemon", "--console=plain", "--warning-mode=none",
  "-PreactNativeArchitectures=arm64-v8a",
], true);
if (r.error) {
  console.error(`could not run docker: ${r.error.message}`);
  process.exit(1);
}
const after = guarded();
const changed = Object.keys({ ...before, ...after }).filter((f) => before[f] !== after[f]);
if (changed.length) {
  console.error(`FATAL: the run changed files in the source node_modules:\n${changed.join("\n")}`);
  process.exit(2);
}
const out = `${r.stdout}${r.stderr}`;
if (r.status === 0) {
  console.log(out.split("\n").slice(-12).join("\n"));
  console.log("theta-calls and theta-notify Android Kotlin compile");
} else {
  const lines = out.split("\n");
  const errs = lines.filter((l) => /^e: |error:|FAILED|What went wrong|Could not|Unresolved|Duplicate class/.test(l));
  console.error(lines.slice(-60).join("\n"));
  if (errs.length) console.error(`\n--- errors ---\n${errs.slice(0, 40).join("\n")}`);
}
process.exit(r.status ?? 1);
