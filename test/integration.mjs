import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  realpathSync,
  mkdirSync,
  renameSync,
  chmodSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const dir = realpathSync(mkdtempSync(join(tmpdir(), "fb-action-")));
const workspace = join(dir, "checkout");
mkdirSync(workspace);
const image = readFileSync("action.mjs", "utf8").match(
  /ghcr\.io\/nexusfox88\/flashboard@sha256:[a-f0-9]+/,
)[0];
const name = "proof-" + randomUUID();
const read = (p) => readFileSync(p, "utf8");
function check(mode, expected, extra = {}) {
  const summary = join(dir, "summary" + randomUUID()),
    output = summary + ".outputs";
  const env = {
    ...process.env,
    GITHUB_WORKSPACE: workspace,
    RUNNER_TEMP: dir,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: output,
    INPUT_MODE: mode,
    ...extra,
  };
  const run = spawnSync(process.execPath, ["action.mjs"], {
    encoding: "utf8",
    env,
  });
  const data = read(summary);
  assert.equal(run.status, expected, data);
  const junit = read(read(output).match(/^junit=(.*)$/m)[1]);
  for (const secret of [extra.FLASHBOARD_TOKEN, "hidden-test-value"])
    if (secret)
      assert.ok(
        ![data, junit, run.stderr, run.stdout].some((v) => v.includes(secret)),
      );
  assert.match(junit, /^<testsuite /);
  assert.equal(
    (junit.match(/<failure /g) ?? []).length,
    Number(read(output).match(/^failed=(\d+)/m)[1]),
  );
  console.log(mode, data.split("\n")[2]);
  return data;
}
try {
  check("refund", 1, { INPUT_CANDIDATE: "pending" });
  check("refund", 0);
  check("refund", 1, { INPUT_CANDIDATE: "net\ninvalid" });
  check("validate", 1, { INPUT_PROJECT: "../outside" });
  execFileSync("docker", [
    "run",
    "-d",
    "--network",
    "host",
    "--name",
    name,
    "--user",
    process.getuid() + ":" + process.getgid(),
    "-v",
    dir + ":/proof",
    "-v",
    process.cwd() + "/test:/app/tests:ro",
    image,
    "node",
    "tests/service.mjs",
  ]);
  const ready = join(dir, "ready.json");
  for (let i = 0; i < 100 && !existsSync(ready); i++) {
    await sleep(200);
    if (
      i % 10 === 0 &&
      execFileSync(
        "docker",
        ["inspect", "--format", "{{.State.Running}}", name],
        { encoding: "utf8" },
      ).trim() !== "true"
    )
      break;
  }
  assert.ok(existsSync(ready), "Fixture failed to start");
  const { baseUrl, token } = JSON.parse(read(ready));
  const project = join(workspace, "analytics");
  renameSync(join(dir, "analytics"), project);
  symlinkSync(project, join(workspace, "alias"));
  check("validate", 1, { INPUT_PROJECT: "alias" });
  check("validate", 0);
  const two = join(project, "dashboard.two.json");
  const updated = read(two);
  writeFileSync(two, read(join(dir, "original.json")));
  const plan = check("plan", 0, {
    FLASHBOARD_URL: baseUrl,
    FLASHBOARD_TOKEN: token,
  });
  assert.match(plan, /dashboard.two/);
  writeFileSync(two, updated);
  const viewer = {
    FLASHBOARD_URL: baseUrl,
    FLASHBOARD_TEST_CONTEXT: join(dir, "private-context.json"),
  };
  check("test", 1, {
    ...viewer,
    FLASHBOARD_TEST_CONTEXT: join(workspace, "missing"),
  });
  chmodSync(viewer.FLASHBOARD_TEST_CONTEXT, 0o644);
  check("test", 1, viewer);
  chmodSync(viewer.FLASHBOARD_TEST_CONTEXT, 0o600);
  assert.match(check("test", 0, viewer), /3 passed/);
  const path = join(project, "acceptance.json");
  const suite = JSON.parse(read(path));
  suite.cases[1].otherExpected = "0";
  writeFileSync(path, JSON.stringify(suite));
  assert.match(check("test", 1, viewer), /same-id/);
  writeFileSync(path, JSON.stringify({ version: 1, cases: [] }));
  check("test", 1, viewer);
  writeFileSync(join(project, "dataset.sales.json"), "hidden-test-value");
  check("validate", 1);
} finally {
  spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  rmSync(dir, { recursive: true, force: true });
}
