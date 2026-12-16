/**
 * The calls module's Swift Core (ios/Core) tested on Linux in Docker: a local
 * gate, not run in Actions (R14). Passes swift's exit code through. From mobile/:
 *
 *   node scripts/check-calls-swift.cjs
 */
const { spawnSync } = require("child_process");
const path = require("path");

const mod = path.resolve("modules/theta-calls");
// As this user, building in the container's /tmp: nothing lands in the repo
// (a root-owned swift-tests/.build once stopped Metro watching it).
const user = typeof process.getuid === "function" ? ["--user", `${process.getuid()}:${process.getgid()}`] : [];
const r = spawnSync(
  "docker",
  [
    "run", "--rm", ...user, "-e", "HOME=/tmp", "-v", `${mod}:/m:ro`, "-w", "/m/swift-tests",
    "swift:6.2.4-bookworm", "swift", "test", "--scratch-path", "/tmp/swift-build",
  ],
  { stdio: "inherit" },
);
process.exit(r.status ?? 1);
