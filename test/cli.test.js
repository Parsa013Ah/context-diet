import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "context-diet.js");
let root;

function run(args, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", cwd });
}

before(() => {
  root = mkdtempSync(path.join(tmpdir(), "context-diet-fixture-"));
  const write = (rel, content) => {
    mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    writeFileSync(path.join(root, rel), content);
  };
  write("package.json", JSON.stringify({ name: "shop", version: "1.0.0" }, null, 2));
  write("src/auth/login.js",
    "// login handler: checks credentials, creates a session\n" +
    "export function login(user, password) { return createSession(user); }\n".repeat(6));
  write("src/auth/session.js",
    "// session store with a timeout bug: expiry is never refreshed on activity\n" +
    "export const SESSION_TIMEOUT_MS = 15 * 60 * 1000;\n".repeat(6));
  write("src/config.js",
    "export const api_key = 'live_secret_value_999';\nexport const sessionCookie = 'sid';\n");
  write("src/marketing/banner.js", "// promo banner rotation\n" + "export const banner = 'sale';\n".repeat(60));
  write("src/marketing/newsletter.js", "// newsletter signup\n" + "export const news = true;\n".repeat(60));
  write("generated/client.js", "// generated login session client, gitignored\n" + "x();\n".repeat(50));
  write("node_modules/junk/index.js", "login session timeout ".repeat(100));
  write(".env", "SECRET=login-session");
  write(".gitignore", "generated/\n*.log\n");
  write("debug.log", "login session timeout\n".repeat(20));
});

after(() => rmSync(root, { recursive: true, force: true }));

test("cli --help and --version", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);
  assert.match(help.stdout, /--budget/);
  const version = run(["--version"]);
  assert.equal(version.status, 0);
  assert.match(version.stdout, /^context-diet \d+\.\d+\.\d+/);
});

test("cli ranks auth files first, redacts secrets, summary on stderr", () => {
  const r = run([root, "--task", "fix the login session timeout bug", "--budget", "8k"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /# Context bundle \(ContextDiet\)/);
  assert.match(r.stdout, /src\/auth\/login\.js/);
  assert.match(r.stdout, /src\/auth\/session\.js/);
  assert.ok(!r.stdout.includes("live_secret_value_999"), "secret leaked into bundle");
  assert.ok(!r.stdout.includes("src/marketing/banner.js"), "irrelevant file packed");
  assert.ok(!r.stdout.includes("generated/client.js"), "gitignored file packed");
  assert.ok(!r.stdout.includes("debug.log"), "gitignored log packed");
  assert.ok(!r.stdout.includes("node_modules"), "junk packed");
  // Summary must not pollute the pipeable bundle.
  assert.match(r.stderr, /context-diet: \d+\/\d+ files, ~[\d,]+ tokens/);
  assert.match(r.stderr, /1 secret redacted/);
  assert.ok(!r.stderr.includes("# Context bundle"));
});

test("cli --json summary shape and budget parsing", () => {
  const r = run([root, "-t", "login session timeout", "-b", "400", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.equal(summary.tool, "context-diet");
  assert.equal(summary.budget, 400);
  assert.ok(summary.usedTokens <= 400, `used=${summary.usedTokens}`);
  assert.ok(summary.filesIncluded >= 1);
  assert.equal(summary.secretsRedacted, 1);
  assert.ok(Array.isArray(summary.files));
  const login = summary.files.find((f) => f.path === "src/auth/login.js");
  assert.ok(login && login.included, "login.js should be included");
  assert.ok(summary.skipped.gitignore >= 1);
  assert.ok(summary.skipped.junkOrSecret >= 1);

  const big = run([root, "-t", "login", "-b", "1m", "--json"]);
  assert.equal(JSON.parse(big.stdout).budget, 1_000_000);
});

test("cli --out writes the bundle and keeps stdout clean", () => {
  const out = path.join(root, "bundle-out.md");
  const r = run([root, "-t", "login session", "-o", out]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.ok(existsSync(out));
  const bundle = readFileSync(out, "utf8");
  assert.match(bundle, /src\/auth\/session\.js/);
  assert.match(r.stderr, /wrote /);
  rmSync(out);
});

test("cli --include and --exclude globs filter the pool", () => {
  const included = run([root, "-t", "login session", "--include", "src/auth/**", "--json"]);
  assert.equal(included.status, 0, included.stderr);
  const incSummary = JSON.parse(included.stdout);
  assert.ok(incSummary.files.every((f) => f.path.startsWith("src/auth/")));

  const excluded = run([root, "-t", "login session", "--exclude", "**/session.js", "--json"]);
  assert.equal(excluded.status, 0, excluded.stderr);
  const excSummary = JSON.parse(excluded.stdout);
  assert.ok(!excSummary.files.some((f) => f.path.endsWith("session.js")));
});

test("cli --no-gitignore lets gitignored files back in", () => {
  const r = run([root, "-t", "generated login session client", "--no-gitignore", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const summary = JSON.parse(r.stdout);
  assert.ok(summary.files.some((f) => f.path === "generated/client.js"));
});

test("cli errors: missing path, bad budget, unknown flag", () => {
  const missing = run([path.join(root, "does-not-exist"), "-t", "x"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /does not exist/);

  const badBudget = run([root, "-t", "login", "-b", "lots"]);
  assert.equal(badBudget.status, 2);
  assert.match(badBudget.stderr, /invalid budget/);

  const unknown = run([root, "--frobnicate"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown option/);

  const noValue = run([root, "--task"]);
  assert.equal(noValue.status, 2);
  assert.match(noValue.stderr, /needs a value/);
});
