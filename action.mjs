import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  appendFileSync,
  writeFileSync,
  realpathSync,
  lstatSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, resolve, relative, isAbsolute, sep } from "node:path";
import { randomUUID } from "node:crypto";

const env = process.env;
const image =
  "ghcr.io/nexusfox88/flashboard@sha256:0a4ec43117342c22da6e8b7813b5934fc13e7cec07058247c0878f226734b29d";
const mode = env.INPUT_MODE ?? "validate";
const cases = [];
let affected = [],
  note = "",
  stage = "configuration";
const check = (id, ok, reason = "") => cases.push({ id, ok, reason });
function ensure(value) {
  if (!value) throw new Error("Check configuration");
}
function label(value, fallback = "check") {
  return typeof value === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,140}$/.test(value)
    ? value
    : fallback;
}
function mount(path, to) {
  ensure(!/[,\r\n]/.test(path));
  return ["--mount", "type=bind,src=" + path + ",dst=" + to + ",readonly"];
}
function docker(args, command, allowFailed = false) {
  const name = "fb-check-" + randomUUID();
  const result = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--name",
      name,
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      ...args,
      image,
      "node",
      ...command,
    ],
    {
      encoding: "utf8",
      timeout: 240000,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.error || result.signal)
    spawnSync("docker", ["rm", "-f", name], {
      stdio: "ignore",
      timeout: 10000,
    });
  ensure(
    !result.error &&
      (result.status === 0 || (allowFailed && [1, 2].includes(result.status))),
  );
  const body = JSON.parse(result.stdout);
  if (allowFailed) ensure(body.exitCode === result.status);
  return body;
}
function run() {
  ensure(["refund", "validate", "plan", "test"].includes(mode));
  if (mode === "refund") {
    const field = env.INPUT_CANDIDATE ?? "net";
    ensure(["pending", "net"].includes(field));
    stage = "synthetic-refund";
    const result = docker(
      [
        "--network",
        "none",
        ...mount(
          fileURLToPath(new URL("./refund", import.meta.url)),
          "/app/examples/metric-review",
        ),
      ],
      ["examples/metric-review/run.mjs", field],
    );
    ensure(
      result.cases.length === 13 &&
        Number.isFinite(+result.observed) &&
        +result.expected === 1130,
    );
    for (const item of result.cases)
      check(label(item.id), item.ok === true, "Synthetic ledger mismatch");
    note =
      "Synthetic orders only. Alpha revenue expected $1,130, observed $" +
      Number(result.observed).toLocaleString("en-US") +
      ". Charts checked: " +
      result.impact.map((v) => label(v)).join(", ") +
      ".";
    return;
  }
  const workspace = realpathSync(env.GITHUB_WORKSPACE || process.cwd());
  const project = env.INPUT_PROJECT ?? "analytics";
  ensure(project.length > 0 && !isAbsolute(project));
  const root = resolve(workspace, project);
  const rel = relative(workspace, root);
  ensure(
    rel &&
      !rel.startsWith(".." + sep) &&
      rel !== ".." &&
      realpathSync(root) === root &&
      lstatSync(root).isDirectory(),
  );
  const args = [
    ...mount(root, "/work/analytics"),
    "--user",
    process.getuid() + ":" + process.getgid(),
  ];
  const cli = "packages/cli/dist/index.js";
  stage = "validate";
  const valid = docker(
    [...args, "--network", "none"],
    [cli, "validate", "/work/analytics"],
  );
  ensure(valid.valid === true && valid.assets > 0);
  check("project.dependencies", true);
  note = valid.assets + " assets validated offline. No database queried.";
  if (mode === "validate") return;
  stage = "service-configuration";
  const url = new URL(env.FLASHBOARD_URL);
  ensure(
    (url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/",
  );
  args.push("--network", "host", "-e", "FLASHBOARD_URL");
  if (mode === "plan") {
    const target = env.INPUT_ENVIRONMENT ?? "test";
    ensure(/^[a-z0-9][a-z0-9_-]{0,79}$/.test(target) && env.FLASHBOARD_TOKEN);
    stage = "plan";
    const plan = docker(
      [...args, "-e", "FLASHBOARD_TOKEN"],
      [cli, "plan", target, "/work/analytics"],
    );
    ensure(
      plan.readOnly === true &&
        Array.isArray(plan.affected) &&
        Array.isArray(plan.proposedDeletes),
    );
    affected = plan.affected.map((a) => label(a, "asset"));
    check(
      "plan.no-deletions",
      plan.proposedDeletes.length === 0,
      "Review proposed deletions separately",
    );
    note =
      plan.modified.length +
      " modified, " +
      plan.added.length +
      " added, " +
      plan.proposedDeletes.length +
      " proposed deletions. Downstream assets: " +
      (affected.join(", ") || "none") +
      ". No changes applied.";
    return;
  }
  const context = env.FLASHBOARD_TEST_CONTEXT;
  ensure(context && isAbsolute(context) && realpathSync(context) === context);
  const st = lstatSync(context);
  ensure(
    st.isFile() &&
      st.uid === process.getuid() &&
      (st.mode & 0o077) === 0 &&
      st.size <= 1048576 &&
      relative(workspace, context).startsWith(".." + sep),
  );
  stage = "viewer-tests";
  const report = docker(
    [
      ...args,
      ...mount(context, "/private/viewers.json"),
      "-e",
      "FLASHBOARD_TEST_CONTEXT=/private/viewers.json",
    ],
    [cli, "test", "/work/analytics"],
    true,
  );
  ensure(
    Number.isInteger(report.passed) &&
      report.passed >= 0 &&
      Array.isArray(report.failures) &&
      report.passed + report.failures.length > 0 &&
      report.passed + report.failures.length <= 100 &&
      (report.exitCode === 0) === (report.failures.length === 0),
  );
  for (let i = 0; i < report.passed; i++) check("viewer." + (i + 1), true);
  for (const failure of report.failures)
    check(
      label(failure.id),
      false,
      label(failure.reason, "CHECK_FAILED") +
        " at " +
        label(failure.path, "assertion"),
    );
  note = "Viewer assertions. Expected and actual private values are omitted.";
}
try {
  run();
} catch {
  check(
    stage,
    false,
    "Unable to complete " +
      stage +
      ". Check Docker, the project and required inputs.",
  );
  note = "Incomplete checks block this run. No raw service response is logged.";
}
const failed = cases.filter((c) => !c.ok);
const passed = cases.length - failed.length;
const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), "flashboard-"));
const junit = join(dir, "results.xml");
const xml = cases
  .map(
    (c) =>
      '<testcase classname="FlashBoard" name="' +
      c.id +
      '">' +
      (c.ok ? "" : '<failure message="' + c.reason + '"/>') +
      "</testcase>",
  )
  .join("\n");
writeFileSync(
  junit,
  '<testsuite name="FlashBoard" tests="' +
    cases.length +
    '" failures="' +
    failed.length +
    '">\n' +
    xml +
    "\n</testsuite>\n",
  { mode: 0o600 },
);
if (env.GITHUB_OUTPUT)
  appendFileSync(
    env.GITHUB_OUTPUT,
    "passed=" +
      passed +
      "\nfailed=" +
      failed.length +
      "\naffected=" +
      affected.length +
      "\njunit=" +
      junit +
      "\n",
  );
const summary = [
  "### FlashBoard Analytics Checks",
  "",
  passed + " passed · " + failed.length + " failed or unavailable",
  "",
  note,
  "",
  ...failed.map((c) => "- `" + c.id + "` — " + c.reason),
  "",
].join("\n");
if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
console.log(summary);
if (failed.length) process.exitCode = 1;
