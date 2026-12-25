import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeFiles, buildBundle, estimateTokens, isIgnoredPath, redactSecrets, scoreFile, taskKeywords } from "../src/core.js";

test("estimateTokens is monotonic and sane", () => {
  assert.equal(estimateTokens(""), 0);
  assert.ok(estimateTokens("x".repeat(400)) >= 100);
  assert.ok(estimateTokens("hello world, this is code();") > 3);
});

test("isIgnoredPath drops junk, secrets and binaries", () => {
  for (const p of ["node_modules/react/index.js", ".git/config", ".env", "config/.env.local",
    "package-lock.json", "logo.png", "dist/app.js", "certs/server.pem", "app.min.js"]) {
    assert.equal(isIgnoredPath(p), true, p);
  }
  for (const p of ["src/auth.js", ".env.example", "README.md", "src/index.ts"]) {
    assert.equal(isIgnoredPath(p), false, p);
  }
});

test("redactSecrets removes common secret shapes", () => {
  const input = [
    "const k = 'ghp_1234567890abcdefghij1234';",
    "api_key = 'supersecretvalue123'",
    "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
    "aws = AKIAIOSFODNN7EXAMPLE",
  ].join("\n");
  const { text, count } = redactSecrets(input);
  assert.ok(count >= 4, `count=${count}`);
  assert.ok(!text.includes("supersecretvalue123"));
  assert.ok(!text.includes("ghp_1234"));
  assert.ok(text.includes("[REDACTED"));
});

test("relevant files outscore irrelevant ones", () => {
  const kw = taskKeywords("fix the login session timeout bug");
  const auth = scoreFile({ path: "src/auth/login.js", content: "login session timeout handling ".repeat(5) }, kw);
  const css = scoreFile({ path: "src/styles/footer.css", content: ".footer { color: red; }" }, kw);
  assert.ok(auth.score > css.score);
  assert.ok(auth.hits.includes("login"));
});

test("budget selection picks relevant files and respects the cap", () => {
  const files = [
    { path: "src/auth/login.js", content: "// login session timeout\n" + "code();\n".repeat(40) },
    { path: "src/auth/session.js", content: "// session expiry for login\n" + "code();\n".repeat(40) },
    { path: "src/marketing/banner.js", content: "// promo banner\n" + "x".repeat(4000) },
    { path: "src/marketing/newsletter.js", content: "// newsletter\n" + "y".repeat(4000) },
    { path: "node_modules/junk/index.js", content: "login session ".repeat(100) },
    { path: ".env", content: "SECRET=login" },
  ];
  const a = analyzeFiles(files, { task: "fix login session timeout", budget: 400 });
  assert.ok(a.usedTokens <= 400, `used=${a.usedTokens}`);
  const included = a.files.filter((f) => f.included).map((f) => f.path);
  assert.ok(included.includes("src/auth/login.js"));
  assert.ok(!included.some((p) => p.includes("marketing")));
  assert.equal(a.ignored, 2);
  assert.ok(a.savedPct > 50, `savedPct=${a.savedPct}`);
});

test("small repo with no task packs completely", () => {
  const a = analyzeFiles(
    [{ path: "a.js", content: "export const a = 1;" }, { path: "b.js", content: "export const b = 2;" }],
    { task: "", budget: 8000 },
  );
  assert.equal(a.includedCount, 2);
});

test("bundle contains redacted content, never the secret", () => {
  const files = [{ path: "src/config.js", content: "export const api_key = 'live_secret_value_999'; // login config" }];
  const a = analyzeFiles(files, { task: "login config", budget: 8000 });
  const bundle = buildBundle(a, "login config");
  assert.ok(bundle.includes("src/config.js"));
  assert.ok(!bundle.includes("live_secret_value_999"));
  assert.ok(bundle.includes("[REDACTED"));
  assert.equal(a.secretsRedacted, 1);
});
