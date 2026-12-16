/**
 * Calls on iOS (OSO-1657), the checks that need no device: the experiment
 * gate (src/experiments/calls/available.ts) and the config plugin's pure
 * helpers (modules/theta-calls/app.plugin.js). Later tasks append here.
 * Plain asserts; run from mobile/:
 *
 *   node scripts/check-calls.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const Module = require("module");
const ts = require(path.resolve("node_modules/typescript"));

const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-calls-"));
process.on("exit", () => fs.rmSync(out, { recursive: true, force: true }));

/** Transpile one TS file to CommonJS and load it, with `stubs` answering named requires. */
function load(file, stubs = {}) {
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const target = path.join(out, path.basename(file).replace(/\.ts$/, ".js"));
  fs.writeFileSync(target, js);
  const orig = Module._load;
  Module._load = function (request, ...rest) {
    if (request in stubs) return stubs[request];
    return orig.call(this, request, ...rest);
  };
  delete require.cache[target];
  try {
    return require(target);
  } finally {
    Module._load = orig;
  }
}

let n = 0;
const pending = [];
function test(name, fn) {
  const done = () => {
    n++;
    console.log(`ok - ${name}`);
  };
  const r = fn();
  if (r && typeof r.then === "function") pending.push(r.then(done));
  else done();
}

const { callsAvailable, callsOn, debugToolsOn } = load("src/experiments/calls/available.ts", {
  "../../../modules/theta-calls": { default: null },
});
const me = (enabled) => ({ enabledExperiments: enabled });
const mod = (caps) => ({ callCapabilities: () => caps });

test('callsAvailable is false with a null module', () => {
  assert.strictEqual(callsAvailable(me(["calls"]), null), false);
});
test('callsAvailable is false without "calls" in enabledExperiments', () => {
  assert.strictEqual(callsAvailable(me(["news"]), mod(["calls"])), false);
  assert.strictEqual(callsAvailable(null, mod(["calls"])), false);
  assert.strictEqual(callsOn(me(undefined)), false);
});
test("callsAvailable is false when the module does not say calls", () => {
  assert.strictEqual(callsAvailable(me(["calls"]), mod([])), false);
});
test("callsAvailable is true with the module saying calls and the experiment on", () => {
  assert.strictEqual(callsAvailable(me(["calls"]), mod(["calls"])), true);
});

const API = "https://theta.example.test/api/v1";
const { sessionFor, voipBody, callRefusal } = load("src/experiments/calls/bridge.ts", {
  "../../auth/http": { API_BASE: API },
  "./available": { callsOn },
});
const signedIn = { status: "signedIn", token: "tok", me: me(["calls"]) };

test("sessionFor is null when signed out", () => {
  assert.strictEqual(sessionFor({ status: "signedOut" }, me(["calls"]), "da", true), null);
  assert.strictEqual(sessionFor({ status: "loading" }, me(["calls"]), "da", true), null);
  assert.strictEqual(sessionFor({ status: "offline" }, me(["calls"]), "da", true), null);
});
test("sessionFor is null without the calls experiment", () => {
  assert.strictEqual(sessionFor(signedIn, me(["news"]), "da", true), null);
  assert.strictEqual(sessionFor(signedIn, null, "da", true), null);
});
test("sessionFor carries API_BASE, the account locale and haptics", () => {
  assert.deepStrictEqual(sessionFor(signedIn, me(["calls"]), "en", false), { token: "tok", apiBase: API, locale: "en", haptics: false, avatar: null });
});
test("sessionFor carries the person's own large avatar (Android's camera-off self-PiP)", () => {
  const withAvatar = { ...me(["calls"]), avatar: { small: "/s.jpg", medium: "/m.jpg", large: "/l.jpg" } };
  assert.strictEqual(sessionFor(signedIn, withAvatar, "da", true).avatar, "/l.jpg");
});
test("voipBody omits bundleId when unknown", () => {
  const body = voipBody({ token: "ab12", env: "production" }, null);
  assert.deepStrictEqual(body, { kind: "voip", deviceToken: "ab12", env: "production" });
  assert.ok(!("bundleId" in body));
  assert.deepStrictEqual(voipBody({ token: "ab12", env: "production" }, "dk.theta.app.dev").bundleId, "dk.theta.app.dev");
});
test("voipBody passes env through", () => {
  assert.strictEqual(voipBody({ token: "ab12", env: "sandbox" }, "dk.theta.app").env, "sandbox");
  assert.strictEqual(voipBody({ token: "ab12", env: "production" }, "dk.theta.app").env, "production");
});

test("callRefusal reads the native rejection's code", () => {
  assert.strictEqual(callRefusal(Object.assign(new Error("ThetaCalls: alreadyInCall"), { code: "alreadyInCall" })), "alreadyInCall");
  assert.strictEqual(callRefusal(Object.assign(new Error("x"), { code: "ERR_UNKNOWN" })), null);
  assert.strictEqual(callRefusal(new Error("x")), null);
  assert.strictEqual(callRefusal(null), null);
});

// The VoIP row (R7): a stub keychain and server, one fresh copy of voip.ts per test (its per-launch memory).
function voipRig({ answer = () => ({ status: 201, body: { data: { id: "row1" } } }), saved = null } = {}) {
  const store = new Map(saved ? [["theta.voip-subscription", JSON.stringify(saved)]] : []);
  const calls = [];
  const gates = [];
  const voip = load("src/experiments/calls/voip.ts", {
    "expo-secure-store": {
      getItemAsync: async (k) => store.get(k) ?? null,
      setItemAsync: async (k, v) => void store.set(k, v),
      deleteItemAsync: async (k) => void store.delete(k),
    },
    "../../auth/http": {
      apiFetch: async (path, init) => {
        calls.push(`${init.method} ${path}`);
        if (init.method === "POST") await new Promise((r) => gates.push(r));
        return init.method === "POST" ? answer() : { status: 204, body: null };
      },
    },
    "./bridge": { voipBody },
  });
  const open = async () => {
    // Lets the POST answer, once it is asked.
    while (gates.length === 0) await new Promise((r) => setImmediate(r));
    gates.shift()();
  };
  return { voip, store, calls, open };
}
const tokenEvent = { token: "pk-1", env: "production" };
const opts = (live = () => true) => ({ token: "sess", userId: 7, bundleId: "dk.theta.app", live });

test("registerVoip: a logout while the POST is on its way stores nothing and takes the row back", async () => {
  let alive = true;
  // The logout starts while the server is answering.
  const { voip, store, calls, open } = voipRig({ answer: () => ((alive = false), { status: 201, body: { data: { id: "row1" } } }) });
  await Promise.all([voip.registerVoip(tokenEvent, opts(() => alive)), open()]);
  assert.strictEqual(store.has("theta.voip-subscription"), false);
  assert.deepStrictEqual(calls, ["POST /me/push-subscriptions", "DELETE /me/push-subscriptions/row1"]);
});
test("registerVoip: nothing is asked once the session is going", async () => {
  const { voip, calls } = voipRig();
  await voip.registerVoip(tokenEvent, opts(() => false));
  assert.deepStrictEqual(calls, []);
});
test("registerVoip: a POST that did not register is tried again", async () => {
  let n = 0;
  const { voip, store, calls, open } = voipRig({ answer: () => (n++ === 0 ? { status: 0, body: null } : { status: 201, body: { data: { id: "row1" } } }) });
  await Promise.all([voip.registerVoip(tokenEvent, opts()), open()]);
  assert.strictEqual(store.has("theta.voip-subscription"), false);
  await Promise.all([voip.registerVoip(tokenEvent, opts()), open()]);
  assert.deepStrictEqual(JSON.parse(store.get("theta.voip-subscription")), { id: "row1", token: "pk-1", userId: 7 });
  assert.strictEqual(calls.length, 2);
});
test("registerVoip: once per launch even when saved, so a row the server pruned comes back; once only", async () => {
  const { voip, calls, open } = voipRig({ saved: { id: "row1", token: "pk-1", userId: 7 } });
  await Promise.all([voip.registerVoip(tokenEvent, opts()), open()]);
  assert.deepStrictEqual(calls, ["POST /me/push-subscriptions"]);
  await voip.registerVoip(tokenEvent, opts());
  assert.strictEqual(calls.length, 1, "registered on this launch already");
  // A new session (signed in again) registers again.
  await Promise.all([voip.registerVoip(tokenEvent, { ...opts(), token: "sess2" }), open()]);
  assert.strictEqual(calls.length, 2);
});

const secureStore = (getItemAsync) => ({ "expo-secure-store": { getItemAsync } });
test("a session the keychain refuses to read (locked) is unreadable, not signed out", async () => {
  const { readStoredSession } = load("src/auth/storedSession.ts", secureStore(() => Promise.reject(new Error("locked"))));
  assert.deepStrictEqual(await readStoredSession("theta.session"), { status: "unreadable" });
});
test("no stored session is none; a stored one is found", async () => {
  const none = load("src/auth/storedSession.ts", secureStore(() => Promise.resolve(null)));
  assert.deepStrictEqual(await none.readStoredSession("k"), { status: "none" });
  const found = load("src/auth/storedSession.ts", secureStore(() => Promise.resolve("tok")));
  assert.deepStrictEqual(await found.readStoredSession("k"), { status: "found", token: "tok" });
});

const { afterRead, LOCKED_RETRIES } = load("src/auth/storedSession.ts", secureStore(() => Promise.resolve(null)));
const unreadable = { status: "unreadable" };
test("a read error in the foreground signs out", () => {
  assert.strictEqual(afterRead(unreadable, { os: "ios", appState: "active", retries: 0 }), "signedOut");
  assert.strictEqual(afterRead(unreadable, { os: "android", appState: "background", retries: 0 }), "signedOut");
});
test("a read error in an iOS background launch waits, then a good read goes on signed in", () => {
  assert.strictEqual(afterRead(unreadable, { os: "ios", appState: "background", retries: 0 }), "wait");
  assert.strictEqual(afterRead({ status: "found", token: "tok" }, { os: "ios", appState: "active", retries: 1 }), "continue");
  assert.strictEqual(afterRead({ status: "none" }, { os: "ios", appState: "background", retries: 0 }), "signedOut");
});
test("past the cap a background read error signs out", () => {
  assert.strictEqual(afterRead(unreadable, { os: "ios", appState: "background", retries: LOCKED_RETRIES - 1 }), "wait");
  assert.strictEqual(afterRead(unreadable, { os: "ios", appState: "background", retries: LOCKED_RETRIES }), "signedOut");
});

const plugin = require(path.resolve("modules/theta-calls/app.plugin.js"));
test("addBackgroundModes adds voip and audio once and keeps remote-notification", () => {
  const once = plugin.addBackgroundModes({ UIBackgroundModes: ["remote-notification"], Other: 1 });
  assert.deepStrictEqual([...once.UIBackgroundModes].sort(), ["audio", "remote-notification", "voip"]);
  assert.strictEqual(once.Other, 1);
  const twice = plugin.addBackgroundModes(once);
  assert.deepStrictEqual(twice.UIBackgroundModes, once.UIBackgroundModes);
  assert.deepStrictEqual([...plugin.addBackgroundModes({}).UIBackgroundModes].sort(), ["audio", "voip"]);
});
test("addPodSources is idempotent and puts the CDN first", () => {
  const src = "platform :ios, '16.4'\ntarget 'X' do\nend\n";
  const once = plugin.addPodSources(src);
  const lines = once.split("\n");
  assert.strictEqual(lines[0], "source 'https://cdn.cocoapods.org/'");
  assert.strictEqual(lines[1], "source 'https://github.com/livekit/podspecs.git'");
  assert.strictEqual(plugin.addPodSources(once), once);
  assert.ok(once.endsWith(src));
});
test("sentryDsn reads sentry-dsn.json, and is null without it or in the fixtures build", () => {
  const file = () => ({ dsn: "https://k@o1.ingest.example.test/2" });
  assert.strictEqual(plugin.sentryDsn({}, file), "https://k@o1.ingest.example.test/2");
  assert.strictEqual(plugin.sentryDsn({ EXPO_PUBLIC_DM_FIXTURES: "1" }, file), null);
  assert.strictEqual(plugin.sentryDsn({}, () => { throw new Error("Cannot find module"); }), null);
  assert.strictEqual(plugin.sentryDsn({}, () => ({})), null);
});
test("addSentryDsnMeta writes the DSN meta-data once, and removes it without a DSN", () => {
  const m = { manifest: { application: [{ "meta-data": [{ $: { "android:name": "other", "android:value": "x" } }] }] } };
  const once = plugin.addSentryDsnMeta(plugin.addSentryDsnMeta(m, "https://k@o1.ingest.example.test/2"), "https://k@o1.ingest.example.test/2");
  const metas = once.manifest.application[0]["meta-data"];
  assert.strictEqual(metas.filter((e) => e.$["android:name"] === plugin.SENTRY_DSN_META).length, 1);
  assert.strictEqual(metas.length, 2);
  const none = plugin.addSentryDsnMeta(once, null).manifest.application[0]["meta-data"];
  assert.deepStrictEqual(none.map((e) => e.$["android:name"]), ["other"]);
});

test("addSentryDsnPlist writes ThetaCallsSentryDSN, and removes it without a DSN", () => {
  const plist = plugin.addSentryDsnPlist({ Other: 1 }, "https://k@o1.ingest.example.test/2");
  assert.deepStrictEqual(plist, { Other: 1, ThetaCallsSentryDSN: "https://k@o1.ingest.example.test/2" });
  assert.deepStrictEqual(plugin.addSentryDsnPlist(plist, null), { Other: 1 });
});

const permNames = (m) => (m.manifest["uses-permission"] || []).map((p) => p.$["android:name"]);
const permManifest = (...names) => ({ manifest: { "uses-permission": names.map((n) => ({ $: { "android:name": n } })) } });
test("addCallPermissions adds the call permissions once and keeps the app's", () => {
  const once = plugin.addCallPermissions(permManifest("android.permission.INTERNET"));
  const names = permNames(once);
  assert.ok(names.includes("android.permission.INTERNET"));
  for (const p of plugin.CALL_PERMISSIONS) assert.strictEqual(names.filter((x) => x === p).length, 1, p);
  assert.strictEqual(plugin.CALL_PERMISSIONS.length, 11);
  assert.deepStrictEqual(permNames(plugin.addCallPermissions(once)), names);
  assert.ok(permNames(plugin.addCallPermissions({ manifest: {} })).includes("android.permission.CAMERA"));
});
test("addCallPermissions refuses MANAGE_OWN_CALLS, FOREGROUND_SERVICE_PHONE_CALL and FOREGROUND_SERVICE_DATA_SYNC", () => {
  assert.deepStrictEqual(plugin.FORBIDDEN, [
    "android.permission.MANAGE_OWN_CALLS",
    "android.permission.FOREGROUND_SERVICE_PHONE_CALL",
    "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
  ]);
  for (const f of plugin.FORBIDDEN) assert.throws(() => plugin.addCallPermissions(permManifest(f)), /theta-calls/);
});
test("addCallPermissions refuses a call permission the app blocks", () => {
  assert.throws(() => plugin.addCallPermissions(permManifest(), ["android.permission.CAMERA"]), /blocked/);
  assert.doesNotThrow(() => plugin.addCallPermissions(permManifest(), ["android.permission.READ_CONTACTS"]));
});
test("removeScreenCapture strips LiveKit's mediaProjection service and permission, once", () => {
  const svc = "io.livekit.android.room.track.screencapture.ScreenCaptureService";
  const perm = "android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION";
  const base = permManifest("android.permission.INTERNET");
  base.manifest.application = [{ $: { "android:name": ".MainApplication" }, service: [{ $: { "android:name": ".Other" } }] }];
  const once = plugin.removeScreenCapture(base);
  const twice = plugin.removeScreenCapture(JSON.parse(JSON.stringify(once)));
  for (const m of [once, twice]) {
    assert.strictEqual(m.manifest.$["xmlns:tools"], "http://schemas.android.com/tools");
    const perms = m.manifest["uses-permission"].filter((p) => p.$["android:name"] === perm);
    assert.deepStrictEqual(perms, [{ $: { "android:name": perm, "tools:node": "remove" } }]);
    const app = m.manifest.application[0];
    assert.strictEqual(app.$["android:name"], ".MainApplication");
    assert.deepStrictEqual(app.service.map((s) => [s.$["android:name"], s.$["tools:node"]]), [[".Other", undefined], [svc, "remove"]]);
    assert.ok(permNames(m).includes("android.permission.INTERNET"));
  }
  assert.ok(plugin.removeScreenCapture({ manifest: {} }).manifest.application[0].service.length === 1);
});
test("Kotlin Core imports nothing Android", () => {
  const dir = path.resolve("modules/theta-calls/android/src/main/java/dk/theta/calls/core");
  const kt = (d) =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? kt(path.join(d, e.name)) : e.name.endsWith(".kt") ? [path.join(d, e.name)] : [],
    );
  const files = kt(dir);
  assert.ok(files.length > 0, "core/ has Kotlin files");
  for (const f of files) {
    // Imports and fully-qualified uses alike.
    const bad = fs
      .readFileSync(f, "utf8")
      .split("\n")
      .filter((l) => /^\s*import\s+(io\.livekit|kotlinx\.coroutines)/.test(l) || /(^|[^\w.])androidx?\./.test(l));
    assert.deepStrictEqual(bad, [], `${path.relative(dir, f)} uses Android`);
  }
});
test("strings JSON is up to date", () => {
  // Both copies (ios/Resources and android/src/main/assets) are checked by the generator.
  const r = require("child_process").spawnSync(process.execPath, ["scripts/gen-call-strings.cjs", "--check"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const a = fs.readFileSync("modules/theta-calls/ios/Resources/CallStrings.json", "utf8");
  const b = fs.readFileSync("modules/theta-calls/android/src/main/assets/CallStrings.json", "utf8");
  assert.strictEqual(a, b, "the two CallStrings.json differ");
});

test("every native string the Swift asks for is in CallStrings.json", () => {
  const json = JSON.parse(fs.readFileSync("modules/theta-calls/ios/Resources/CallStrings.json", "utf8"));
  const swift = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? swift(path.join(dir, e.name)) : e.name.endsWith(".swift") ? [path.join(dir, e.name)] : [],
    );
  const used = new Set();
  for (const file of swift("modules/theta-calls/ios")) {
    // Every quoted key inside a `strings(…)` call, ternaries included.
    for (const call of fs.readFileSync(file, "utf8").matchAll(/strings\(([^()]*)\)/g)) {
      for (const m of call[1].matchAll(/"([A-Za-z]+)"/g)) used.add(m[1]);
    }
  }
  // The status line asks by `StatusKey.rawValue`.
  const machine = fs.readFileSync("modules/theta-calls/ios/Core/CallMachine.swift", "utf8");
  const statusCases = /enum StatusKey: String \{([^}]*)\}/.exec(machine)[1];
  for (const k of statusCases.replace(/case/g, "").split(/[\s,]+/).filter(Boolean)) used.add(k);
  assert.ok(used.size > 20, `only ${used.size} keys found`);
  for (const locale of ["da", "en", "kl"]) {
    const missing = [...used].filter((k) => !(k in json[locale]));
    assert.deepStrictEqual(missing, [], `${locale} lacks ${missing.join(", ")}`);
  }
});

test("every native string the Kotlin asks for is in CallStrings.json", () => {
  const json = JSON.parse(fs.readFileSync("modules/theta-calls/android/src/main/assets/CallStrings.json", "utf8"));
  const kt = (dir) =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? kt(path.join(dir, e.name)) : e.name.endsWith(".kt") ? [path.join(dir, e.name)] : [],
        )
      : [];
  const used = new Set();
  for (const file of kt("modules/theta-calls/android/src/main/java")) {
    for (const m of fs.readFileSync(file, "utf8").matchAll(/strings\("(\w+)"/g)) used.add(m[1]);
  }
  // The status line asks by `StatusKey.key` (endingCall is Android's, D3).
  const machine = "modules/theta-calls/android/src/main/java/dk/theta/calls/core/CallMachine.kt";
  if (fs.existsSync(machine)) {
    const body = /enum class StatusKey\(val key: String\) \{([^}]*)\}/.exec(fs.readFileSync(machine, "utf8"));
    assert.ok(body, "CallMachine.kt has no StatusKey");
    for (const m of body[1].matchAll(/\("(\w+)"\)/g)) used.add(m[1]);
  }
  for (const locale of ["da", "en", "kl"]) {
    const missing = [...used].filter((k) => !(k in json[locale]));
    assert.deepStrictEqual(missing, [], `${locale} lacks ${missing.join(", ")}`);
  }
});

// The Swift Core tests Android keeps. Never ported: ApsEnvironmentTests (iOS only), RingDecisionTests (Android's own
// rules), AudioPolicyTests (AudioRoute), GeometryTests (PipGeometry), CallLayoutTests (the Android CallLayout).
// A Swift test not ported goes in SKIP with its reason. The list grows with the tasks.
const PORTED = [
  "ConstantsTests", "ModelsTests", "CallApiTests", "CallStringsTests", "DirectoryTests",
  "CallMachineTests", "EffectApiTests", "FormatTests", "AutoHideTests", "StatsSummaryTests",
  "GridLayoutTests", "BannerQueueTests",
];
const SKIP = {
  CallMachineTests: {
    endCauses: "iOS's endCause (calls telemetry); drop this skip once Android's CallMachineTest has endCauses",
  },
  GeometryTests: "Android's PiP math is PipGeometry; the shared types are trivial",
  GridLayoutTests: {
    avatarSizeThresholds: "Android's tile avatar is one size, GridLayout.AVATAR_SIZE (112 dp, spec §7.3)",
    crossFadePivotsAtTwentyPercent: "iOS's pivot; Android's cross-fade is linear in the drag (SheetMotionTest, appendix §3.2)",
    releaseSnaps: "Android's sheet snaps by M3's thresholds, 56 dp and 125 dp/s (appendix §3.2)",
    heightIsHalfTheScreenUpToTwoThirds: "Android's list is at least 66 % of the screen (appendix §3.2)",
  },
};
test("ported Swift Core tests all have a Kotlin twin", () => {
  const swiftDir = "modules/theta-calls/swift-tests/Tests/ThetaCallsCoreTests";
  const ktDir = "modules/theta-calls/kotlin-tests/src/test/kotlin/dk/theta/calls/core";
  for (const name of PORTED) {
    const swift = fs.readFileSync(path.join(swiftDir, `${name}.swift`), "utf8");
    const twin = path.join(ktDir, `${name.replace(/Tests$/, "Test")}.kt`);
    assert.ok(fs.existsSync(twin), `${name} has no Kotlin twin ${path.basename(twin)}`);
    const kotlin = fs.readFileSync(twin, "utf8");
    const skipped = SKIP[name] || {};
    for (const m of swift.matchAll(/func test(\w+)/g)) {
      const fn = m[1][0].toLowerCase() + m[1].slice(1);
      if (fn in skipped) continue;
      assert.ok(new RegExp(`fun ${fn}\\(`).test(kotlin), `${name}: no fun ${fn}( in the Kotlin twin`);
    }
  }
});

test("call tones are up to date (both platforms)", () => {
  const r = require("child_process").spawnSync(process.execPath, ["scripts/gen-call-tones.cjs", "--check"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  // Android plays the ringback split at its loop point (A23), and busy and end as on iOS.
  for (const f of ["ringback_intro.flac", "ringback_loop.flac", "busy.wav", "end.wav"]) {
    assert.ok(fs.existsSync(path.join("modules/theta-calls/android/src/main/res/raw", f)), `res/raw/${f} is missing`);
  }
  const ios = (f) => fs.readFileSync(path.join("modules/theta-calls/ios/Resources/Sounds", f));
  const android = (f) => fs.readFileSync(path.join("modules/theta-calls/android/src/main/res/raw", f));
  assert.ok(ios("busy.wav").equals(android("busy.wav")) && ios("end.wav").equals(android("end.wav")), "busy and end differ between the platforms");
});

test("call icons are up to date (both platforms)", () => {
  const r = require("child_process").spawnSync(process.execPath, ["scripts/gen-call-icons.cjs", "--check"], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test("every call icon the Swift draws is in CallIcons.json", () => {
  // An unknown name is only an assertionFailure at run time (CallIcons.image), so it is caught here.
  const icons = JSON.parse(fs.readFileSync("modules/theta-calls/ios/Resources/CallIcons.json", "utf8"));
  const dir = "modules/theta-calls/ios/UI";
  const used = new Set();
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".swift"))) {
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      if (!/CallIcons\.image\(|CallButton\(icon:|\.setIcon\(|button\(strings\(/.test(line)) continue;
      for (const m of line.replace(/strings\("[^"]*"\)|== "[^"]*"/g, "").matchAll(/"([a-z_]+)"/g)) used.add(m[1]);
    }
  }
  assert.ok(used.size > 10, `found only ${[...used].join(", ")}`);
  assert.deepStrictEqual([...used].filter((n) => !(n in icons)), []);
  assert.strictEqual(fs.readdirSync(dir).some((f) => /systemName:/.test(fs.readFileSync(path.join(dir, f), "utf8"))), false, "an SF Symbol is back in the call UI");
});

test("gen-call-tones --check writes nothing on either platform", () => {
  // A copy of the script with no module beside it: everything is stale, and nothing is made.
  const root = fs.mkdtempSync(path.join(out, "tones-"));
  fs.mkdirSync(path.join(root, "scripts"));
  fs.copyFileSync("scripts/gen-call-tones.cjs", path.join(root, "scripts/gen-call-tones.cjs"));
  const r = require("child_process").spawnSync(process.execPath, [path.join(root, "scripts/gen-call-tones.cjs"), "--check"], { encoding: "utf8" });
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /stale call tones/);
  assert.match(r.stderr, /android/, "the Android tones are checked too");
  assert.strictEqual(fs.existsSync(path.join(root, "modules")), false);
});

test("CallsSwitch shows the debug row only with debugTools", () => {
  // `debugTools` is true only in a debug APK (A3): the spike's Kill process (T3), never Force stop.
  assert.strictEqual(debugToolsOn(null), false);
  assert.strictEqual(debugToolsOn({}), false);
  assert.strictEqual(debugToolsOn({ debugTools: false }), false);
  assert.strictEqual(debugToolsOn({ debugTools: true }), true);
  const src = fs.readFileSync("src/experiments/calls/CallsSwitch.tsx", "utf8");
  assert.match(src, /debugToolsOn\(\)\s*&&\s*\(?\s*<ButtonRow[^>]*label="Debug: dræb processen"[^\n]*ThetaCalls\?\.debugKill\?\.\(\)/s);
});

// ---- Task 7: the RN touch points (call items, the header, the inbox line, buildRows) ----
const { default: callsMessages } = load("src/i18n/messages/calls.ts", { "../core": { defineMessages: (m) => m } });
const T = callsMessages.da;
const { callItemText, callPreview, joinedNames } = load("src/experiments/calls/callItemText.ts", {});
const direct = (o) => ({ id: 1, kind: "direct", media: "audio", state: "ended", endReason: "completed", createdBy: 7, participantCount: 0, joined: false, ...o });
const group = (o) => direct({ kind: "group", media: "video", state: "active", endReason: null, ...o });
const line = (call, viewer = 7, names = [], starter = "Anna") => callItemText(call, viewer, T, names, starter);
const L = (text, emphasis, action) => ({ text, emphasis, action });

test("callItemText: completed, mine and theirs", () => {
  assert.deepStrictEqual(line(direct({})), L("Udgående taleopkald", false, "callAgain"));
  assert.deepStrictEqual(line(direct({ createdBy: 8, media: "video" })), L("Indgående videoopkald", false, "callBack"));
});
test("callItemText: declined, mine is unanswered, theirs is you declined", () => {
  assert.deepStrictEqual(line(direct({ endReason: "declined" })), L("Ubesvaret taleopkald", true, "callAgain"));
  assert.deepStrictEqual(line(direct({ endReason: "declined", createdBy: 8 })), L("Du afviste et taleopkald", false, "callBack"));
});
test("callItemText: cancelled, mine is outgoing, theirs is missed", () => {
  assert.deepStrictEqual(line(direct({ endReason: "cancelled" })), L("Udgående taleopkald", false, "callAgain"));
  assert.deepStrictEqual(line(direct({ endReason: "cancelled", createdBy: 8 })), L("Mistet taleopkald", true, "callBack"));
});
test("callItemText: missed, busy, unanswered and failed read alike", () => {
  for (const endReason of ["missed", "busy", "unanswered", "failed"]) {
    assert.deepStrictEqual(line(direct({ endReason })), L("Ubesvaret taleopkald", true, "callAgain"), endReason);
    assert.deepStrictEqual(line(direct({ endReason, createdBy: 8, media: "video" })), L("Mistet videoopkald", true, "callBack"), endReason);
  }
});
test("callItemText: an ended group call has no button", () => {
  assert.deepStrictEqual(line(group({ state: "ended", endReason: "completed" })), L("Gruppeopkaldet er slut", false, null));
});
test("callItemText: a live group call lists who is in it, join or return", () => {
  assert.deepStrictEqual(line(group({ participantCount: 2 }), 7, ["Anna", "Bo"]), L("Anna og Bo er i opkaldet", false, "join"));
  assert.deepStrictEqual(line(group({ participantCount: 3, joined: true }), 7, ["A", "B", "C"]), L("A, B og C er i opkaldet", false, "return"));
});
test("callItemText: a group call with no names yet shows the starter's line, never an empty list", () => {
  assert.deepStrictEqual(line(group({ participantCount: 2 })), L("Du startede et opkald", false, "join"));
  assert.deepStrictEqual(line(group({ participantCount: 2, createdBy: 8 }), 7, [], "Anna"), L("Anna startede et opkald", false, "join"));
  assert.deepStrictEqual(line(group({ participantCount: 0, createdBy: 7 })), L("Anna startede et opkald", false, "join"));
});

test("joinedNames: only who joined (GET /calls/:id), the starter first, an unknown person as Ukendt", () => {
  const people = { 8: "Anna", 9: "Bo", 10: "Cai" };
  const nameOf = (id) => people[id] ?? "";
  const parts = [
    { userId: 9, state: "joined" },
    { userId: 10, state: "ringing" },
    { userId: 8, state: "joined" },
    { userId: 11, state: "joined" },
    { userId: 12, state: "left" },
  ];
  assert.deepStrictEqual(joinedNames(parts, 8, nameOf, "Ukendt"), ["Anna", "Bo", "Ukendt"]);
  assert.deepStrictEqual(joinedNames(undefined, 8, nameOf, "Ukendt"), []);
  assert.deepStrictEqual(joinedNames([{ userId: "9", state: "joined" }], null, nameOf, "Ukendt"), ["Bo"]);
});
test("callPreview: the callee's missed call and the caller's own unanswered one", () => {
  assert.strictEqual(callPreview(false, T), "📞 Mistet opkald");
  assert.strictEqual(callPreview(true, T), "📞 Ubesvaret opkald");
});

const conv = (o = {}) => ({ id: 5, isGroup: false, state: "accepted", activeCall: null, can: { call: true }, ...o });
const on = (enabled) => load("src/experiments/calls/headerState.ts", { "./available": { callsAvailable: () => enabled } }).headerState;
const live = (callId, conversationId) => ({ callId, conversationId, state: "active" });
const gcall = (o) => ({ id: 9, kind: "group", media: "video", participantCount: 2, startedBy: 8, joined: false, ...o });

test("headerState: none without calls", () => {
  assert.deepStrictEqual(on(false)(conv(), null, null), { kind: "none", disabled: null });
});
test("headerState: oneToOne voice then video", () => {
  assert.deepStrictEqual(on(true)(conv(), null, null), { kind: "oneToOne", disabled: null });
  assert.strictEqual(on(true)(conv({ isGroup: true }), null, null).kind, "group");
});
test("headerState: a group with an activeCall is joinPill", () => {
  assert.deepStrictEqual(on(true)(conv({ isGroup: true, activeCall: gcall({}) }), null, null), { kind: "joinPill", disabled: null });
});
test("headerState: joined, or this phone's own call, is returnPill", () => {
  assert.strictEqual(on(true)(conv({ isGroup: true, activeCall: gcall({ joined: true }) }), live(9, 5), null).kind, "returnPill");
  assert.strictEqual(on(true)(conv({ isGroup: true, activeCall: gcall({}) }), live(9, 5), null).kind, "returnPill");
});
test("headerState: in a call elsewhere disables with alreadyInCall; this thread's own call does not", () => {
  assert.strictEqual(on(true)(conv(), live(1, 6), null).disabled, "alreadyInCall");
  assert.strictEqual(on(true)(conv({ isGroup: true }), live(1, 6), null).disabled, "alreadyInCall");
  assert.strictEqual(on(true)(conv(), live(1, 5), null).disabled, null);
});
test("headerState: a conversation not accepted is notAccepted", () => {
  assert.strictEqual(on(true)(conv({ state: "pending", can: { call: false } }), null, null).disabled, "notAccepted");
});
test("headerState: !can.call otherwise is cannotCall", () => {
  assert.strictEqual(on(true)(conv({ can: { call: false } }), null, null).disabled, "cannotCall");
});

// Real messages for calls, anything else answers "x".
const stubTranslate = { translate: (m, l) => (m && m.da ? m[l] : new Proxy({}, { get: () => () => "x" })) };
const format = load("src/dm/format.ts", {
  "../i18n/core": stubTranslate,
  "../i18n/messages/common": { __esModule: true, default: {} },
  "../i18n/messages/dm": { __esModule: true, default: {} },
  "../i18n/messages/time": { __esModule: true, default: {} },
  "../i18n/messages/calls": { __esModule: true, default: callsMessages },
  "../experiments/calls/callItemText": { callPreview },
});
const msg = (id, o = {}) => ({ id, kind: "regular", createdAt: "2026-12-01T10:00:00Z", isMine: false, author: { id: 8 }, importedAuthorName: null, call: null, post: null, ...o });
const callMsg = msg(2, { kind: "system", actionCode: "call_missed", call: direct({ endReason: "missed", createdBy: 8 }) });
const rowKinds = (calls) => format.buildRows([msg(1), callMsg], { isGroup: false, lastReadId: null, locale: "da", calls }).map((r) => r.kind);
test("buildRows keeps the system row when calls is false", () => {
  assert.deepStrictEqual(rowKinds(false), ["time", "message", "system"]);
  assert.deepStrictEqual(rowKinds(undefined), ["time", "message", "system"]);
});
test("buildRows makes a call row when calls is true", () => {
  assert.deepStrictEqual(rowKinds(true), ["time", "message", "call"]);
});
test("buildRows: a system message without a call stays a system row with calls on", () => {
  const left = msg(3, { kind: "system", actionCode: "user_left" });
  assert.strictEqual(format.buildRows([left], { isGroup: false, lastReadId: null, locale: "da", calls: true })[1].kind, "system");
});
test("systemLine: call_missed reads the preview with calls, the generic line without", () => {
  const m = { actionCode: "call_missed", actionText: null, author: { name: "Anna" } };
  assert.strictEqual(format.systemLine(m, "da", { calls: true, mine: false }), "📞 Mistet opkald");
  assert.strictEqual(format.systemLine(m, "da", { calls: true, mine: true }), "📞 Ubesvaret opkald");
  assert.strictEqual(format.systemLine(m, "da", { calls: false, mine: false }), "x");
  assert.strictEqual(format.systemLine(m, "da"), "x");
});

// F13, Android: the inbox card (A11).
const health = load("src/experiments/calls/callHealth.ts", {
  "expo-secure-store": {},
  "../../auth/AuthProvider": {},
  "../../../modules/theta-calls": { default: null },
  "./available": { callsAvailable },
});
const DAY = 24 * 60 * 60 * 1000;
const healthMod = (problem) => ({ ...mod(["calls"]), callHealth: () => problem });
test("healthCardState: hidden when the module has no callHealth (iOS)", () => {
  assert.deepStrictEqual(health.healthCardState(mod(["calls"]), me(["calls"]), null, 0), { show: false });
  assert.deepStrictEqual(health.healthCardState(null, me(["calls"]), null, 0), { show: false });
});
test("healthCardState: hidden without a problem", () => {
  assert.deepStrictEqual(health.healthCardState(healthMod(null), me(["calls"]), null, 0), { show: false });
  assert.deepStrictEqual(health.healthCardState(healthMod("fullScreenIntent"), me([]), null, 0), { show: false });
});
test("healthCardState: hidden for three days after Ikke nu", () => {
  const at = 1_000_000;
  assert.deepStrictEqual(health.healthCardState(healthMod("notifications"), me(["calls"]), at, at + 3 * DAY - 1), { show: false });
  assert.deepStrictEqual(health.healthCardState(healthMod("notifications"), me(["calls"]), at, at + 3 * DAY), { show: true, problem: "notifications" });
});
test("healthCardState: shows the full-screen problem", () => {
  assert.deepStrictEqual(health.healthCardState(healthMod("fullScreenIntent"), me(["calls"]), null, 0), { show: true, problem: "fullScreenIntent" });
});

// After a call (calls telemetry, 1.0.14): which ended call the feedback sheet asks about, and the POST body.
const fb = load("src/experiments/calls/feedback.ts");
/** A native side holding `calls` in turn, each handed out once (`takeEndedCall` forgets it). */
const endedMod = (...calls) => ({ takeEndedCall: () => calls.shift() ?? null });
const ended = (callId, seconds = 60) => ({ callId, media: "audio", seconds, endedAt: 1_000_000 });
test("nextFeedbackCall: nothing without takeEndedCall (web, a build from before 1.0.14)", () => {
  assert.strictEqual(fb.nextFeedbackCall(null, new Set()), null);
  assert.strictEqual(fb.nextFeedbackCall(undefined, new Set()), null);
  assert.strictEqual(fb.nextFeedbackCall(mod(["calls"]), new Set()), null);
});
test("nextFeedbackCall: null from the native side is no call", () => {
  assert.strictEqual(fb.nextFeedbackCall(endedMod(), new Set()), null);
});
test("nextFeedbackCall: takes a call once", () => {
  const seen = new Set();
  const m = endedMod(ended(7));
  assert.deepStrictEqual(fb.nextFeedbackCall(m, seen), ended(7));
  assert.strictEqual(fb.nextFeedbackCall(m, seen), null);
});
test("nextFeedbackCall: a call the native side hands out twice is asked about once", () => {
  const seen = new Set();
  assert.deepStrictEqual(fb.nextFeedbackCall(endedMod(ended(7)), seen), ended(7));
  assert.strictEqual(fb.nextFeedbackCall(endedMod(ended(7)), seen), null);
});
test("nextFeedbackCall: never for a call shorter than 10 seconds", () => {
  assert.strictEqual(fb.nextFeedbackCall(endedMod(ended(8, 9)), new Set()), null);
  assert.deepStrictEqual(fb.nextFeedbackCall(endedMod(ended(9, 10)), new Set()), ended(9, 10));
});
test("nextFeedbackCall: a throwing native side is no call", () => {
  const m = { takeEndedCall: () => { throw new Error("gone"); } };
  assert.strictEqual(fb.nextFeedbackCall(m, new Set()), null);
});
test("feedbackBody: Godt sends no reasons and no comment", () => {
  assert.deepStrictEqual(fb.feedbackBody("good"), { rating: "good", reasons: [], comment: null });
  assert.deepStrictEqual(fb.feedbackBody("good", ["audio"], "hm"), { rating: "good", reasons: [], comment: null });
});
test("feedbackBody: Dårligt sends its reasons once each, in order, and a trimmed comment", () => {
  assert.deepStrictEqual(fb.feedbackBody("bad", new Set(["other", "audio"]), "  hakkede  "), { rating: "bad", reasons: ["audio", "other"], comment: "hakkede" });
  assert.deepStrictEqual(fb.feedbackBody("bad", ["video", "video"], "   "), { rating: "bad", reasons: ["video"], comment: null });
  assert.deepStrictEqual(fb.feedbackBody("bad"), { rating: "bad", reasons: [], comment: null });
});
test("feedbackBody: the comment is cut to the server's 1000 characters", () => {
  assert.strictEqual(fb.feedbackBody("bad", [], "a".repeat(1500)).comment.length, 1000);
});

Promise.all(pending).then(
  () => console.log(`${n} checks passed`),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
