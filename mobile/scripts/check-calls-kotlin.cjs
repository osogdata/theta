/**
 * The calls module's Kotlin Core (android/src/main/java/dk/theta/calls/core)
 * tested on the JVM in Docker: a local gate, not run in Actions. Passes
 * gradle's exit code through. From mobile/:
 *
 *   node scripts/check-calls-kotlin.cjs
 *
 * Runs as this user, mounts the module read-only and writes only to the
 * container's /tmp and ~/.cache/theta-calls-gradle: nothing lands in the repo
 * (the Swift gate once left a root-owned build dir that stopped Metro).
 */
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const mod = path.resolve("modules/theta-calls");
const cache = path.join(os.homedir(), ".cache", "theta-calls-gradle");
fs.mkdirSync(cache, { recursive: true });
const user = typeof process.getuid === "function" ? ["--user", `${process.getuid()}:${process.getgid()}`] : [];
const r = spawnSync(
  "docker",
  [
    "run", "--rm", ...user,
    "-e", "HOME=/tmp", "-e", "GRADLE_USER_HOME=/cache", "-e", "THETA_BUILD_DIR=/tmp/build",
    "-v", `${mod}:/m:ro`, "-v", `${cache}:/cache`, "-w", "/m/kotlin-tests",
    "gradle:8.14.8-jdk17",
    "gradle", "test", "--no-daemon", "--console=plain",
    "--project-cache-dir", "/tmp/gradle-project",
    "-Pkotlin.project.persistent.dir=/tmp/kotlin",
    "-Pkotlin.compiler.execution.strategy=in-process",
  ],
  { stdio: "inherit" },
);
if (r.error) console.error(`could not run docker: ${r.error.message}`);
process.exit(r.status ?? 1);
