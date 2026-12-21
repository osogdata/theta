/** Run the actual flow hook with fixture callbacks, synchronous hooks and a fake transport. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const noop = () => {};
const load = (file, mocks) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(`src/settings/${file}.ts`, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, (id) => mocks[id] ?? {});
  return exports;
};
class ApiError extends Error {
  constructor(status) { super(); this.status = status; }
}
const logic = load("logic", {});
async function scenario(purpose, withName, status) {
  const calls = [], paths = [], alerts = [], successes = [];
  const offer = { words: ["Test", "Person"], token: "original" };
  const complete = (endpoint) => async (...args) => {
    calls.push([endpoint, ...args]);
    if (calls.length === 1) throw new ApiError(0); // response lost
    if (status !== 201) throw new ApiError(status);
    return { data: purpose === "name" ? offer : { nameOffer: withName ? offer : null } };
  };
  const api = {
    startMitidAppFlow: async () => ({ data: { state: "app.1.s" } }),
    completeVerifiedNameAppFlow: complete("name"), completeMitidAppFlow: complete("verify"),
    myVerification: async () => { assert.fail("account verification is not a completion receipt"); },
  };
  const hook = load("mitid", {
    "./logic": logic, "../config": { FIXTURES: true }, "../cache": { readStored: () => null, writeStored: noop },
    "../shell/routes": { MITID_RETURN: "theta://verificer", MITID_RESUME_PATH: "/indstillinger/verificering" },
    react: { useRef: (current) => ({ current }), useEffect: noop, useCallback: (f) => f, useMemo: (f) => f(), useState: () => [false, noop], useSyncExternalStore: (_, read) => read() },
    "react-native": { Alert: { alert: (...args) => alerts.push(args) }, AppState: { currentState: "active" } },
    "@sentry/react-native": { addBreadcrumb: noop, withScope: noop },
    "@tanstack/react-query": { useQueryClient: () => ({ invalidateQueries: noop }) },
    "../auth/AuthProvider": { useAuthMaybe: noop }, "../auth/http": { errorCode: () => "validationFailed" },
    "../comments/hooks": { serverMessage: () => "" }, "../i18n": { useT: () => ({}) },
    "../profile/hooks": { profileKey: noop }, "../verification/gate": { closeVerificationSheet: noop },
    "../ui/Toast": { useToast: () => () => successes.push(true) },
    "../dm/hooks": { useApi: () => api }, "../dm/transport": { ApiError },
  });
  const flow = hook.useMitidFlow({ id: 1 }, assert.fail, (path) => paths.push(path));
  await Promise.all([flow.start(undefined, purpose, withName), flow.start(undefined, purpose, withName)]);
  const args = [purpose, "fixture", "app.1.s", ...(purpose === "name" ? [] : [withName || undefined])];
  assert.deepEqual(calls, [args, args]);
  const picker = status === 201 && (purpose === "name" || withName);
  assert.deepEqual(paths, picker ? ["/indstillinger/verificering"] : []);
  assert.equal(hook.useNameOffer().offer?.token, picker ? offer.token : undefined);
  assert.equal(alerts.length, status === 201 ? 0 : 1);
  assert.equal(successes.length, status === 201 && purpose === "verify" ? 1 : 0);
}
Promise.all([201, 422, 503, 0].flatMap((status) => [scenario("name", false, status), scenario("verify", false, status), scenario("verify", true, status)]))
  .then(() => console.log("MitID completion and retries: ok"));
