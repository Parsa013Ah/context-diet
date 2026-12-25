import { analyzeFiles, buildBundle, isIgnoredPath } from "./core.js";

const $ = (id) => document.getElementById(id);
const state = { files: [], budget: 32000, analysis: null, overrides: new Map() };

// A small invented shop backend. The auth files are the ones the sample task
// needs; cart/marketing/reports exist to be left out. Sizes are realistic
// enough that the savings number means something.
const bulk = (topic, n) =>
  Array.from({ length: n }, (_, i) =>
    `export function ${topic}Step${i + 1}(input) {\n  // ${topic} handling, case ${i + 1}\n  return { ok: true, input };\n}`,
  ).join("\n\n");

const SAMPLE = [
  {
    path: "README.md",
    content: [
      "# ShopAPI",
      "",
      "Backend for a small store: catalog, cart, checkout, reports.",
      "",
      "Auth is cookie-based. Login creates a session that expires after",
      "30 minutes of inactivity; see `src/auth/session.js`.",
      "",
      "Run: `npm start` · Test: `npm test`",
    ].join("\n"),
  },
  {
    path: "package.json",
    content: JSON.stringify(
      {
        name: "shopapi",
        version: "1.4.0",
        type: "module",
        scripts: { start: "node src/server.js", test: "node --test" },
        dependencies: { express: "^4.19.2" },
      },
      null,
      2,
    ),
  },
  {
    path: "src/server.js",
    content: [
      "import express from 'express';",
      "import { login, logout, refresh } from './auth/login.js';",
      "import { cartRoutes } from './cart/cart.js';",
      "",
      "const app = express();",
      "app.use(express.json());",
      "app.post('/auth/login', login);",
      "app.post('/auth/logout', logout);",
      "app.post('/auth/refresh', refresh);",
      "app.use('/cart', cartRoutes);",
      "",
      "app.listen(process.env.PORT ?? 3000);",
    ].join("\n"),
  },
  {
    path: "src/auth/login.js",
    content: [
      "// Login, logout, and session refresh handlers.",
      "import { createSession, getSession, SESSION_TIMEOUT_MS } from './session.js';",
      "import { verifyPassword } from './password.js';",
      "import { findUserByEmail } from '../users.js';",
      "",
      "export async function login(req, res) {",
      "  const { email, password } = req.body ?? {};",
      "  const user = await findUserByEmail(email);",
      "  if (!user || !(await verifyPassword(password, user.passwordHash))) {",
      "    return res.status(401).json({ error: 'invalid credentials' });",
      "  }",
      "  const session = createSession(user.id);",
      "  res.cookie('sid', session.id, { httpOnly: true, sameSite: 'lax' });",
      "  res.json({ userId: user.id, expiresIn: SESSION_TIMEOUT_MS });",
      "}",
      "",
      "export function refresh(req, res) {",
      "  const session = getSession(req.cookies?.sid);",
      "  if (!session) return res.status(401).json({ error: 'no session' });",
      "  // BUG: refresh extends the cookie but never checks whether the",
      "  // session already passed its inactivity timeout, so a session",
      "  // can be refreshed forever.",
      "  res.cookie('sid', session.id, { httpOnly: true, sameSite: 'lax' });",
      "  res.json({ expiresIn: SESSION_TIMEOUT_MS });",
      "}",
      "",
      "export function logout(req, res) {",
      "  res.clearCookie('sid');",
      "  res.status(204).end();",
      "}",
    ].join("\n"),
  },
  {
    path: "src/auth/session.js",
    content: [
      "// In-memory session store. One process only; swap for Redis before",
      "// running more than one instance.",
      "import { randomBytes } from 'node:crypto';",
      "",
      "export const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 min inactivity",
      "",
      "const sessions = new Map();",
      "",
      "export function createSession(userId) {",
      "  const session = {",
      "    id: randomBytes(24).toString('base64url'),",
      "    userId,",
      "    createdAt: Date.now(),",
      "    lastSeenAt: Date.now(),",
      "  };",
      "  sessions.set(session.id, session);",
      "  return session;",
      "}",
      "",
      "export function getSession(id) {",
      "  if (!id) return null;",
      "  const session = sessions.get(id);",
      "  if (!session) return null;",
      "  if (Date.now() - session.lastSeenAt > SESSION_TIMEOUT_MS) {",
      "    sessions.delete(id);",
      "    return null;",
      "  }",
      "  session.lastSeenAt = Date.now();",
      "  return session;",
      "}",
      "",
      "export function destroySession(id) {",
      "  sessions.delete(id);",
      "}",
    ].join("\n"),
  },
  {
    path: "src/auth/password.js",
    content: [
      "import { scrypt, timingSafeEqual } from 'node:crypto';",
      "import { promisify } from 'node:util';",
      "",
      "const scryptAsync = promisify(scrypt);",
      "",
      "export async function hashPassword(password, salt) {",
      "  const derived = await scryptAsync(password, salt, 64);",
      "  return derived.toString('hex');",
      "}",
      "",
      "export async function verifyPassword(password, stored) {",
      "  const [salt, hash] = String(stored).split(':');",
      "  const candidate = await hashPassword(password ?? '', salt);",
      "  return timingSafeEqual(Buffer.from(candidate), Buffer.from(hash));",
      "}",
    ].join("\n"),
  },
  {
    path: "src/config.js",
    content: [
      "// Runtime config. Real values come from the environment in production;",
      "// the fallback below is a leftover from local development.",
      "export const config = {",
      "  port: Number(process.env.PORT ?? 3000),",
      "  sessionTimeoutMinutes: 30,",
      "  api_key: 'demo_live_secret_value_123456',",
      "};",
    ].join("\n"),
  },
  {
    path: "test/auth.test.js",
    content: [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { createSession, getSession } from '../src/auth/session.js';",
      "",
      "test('a fresh session can be read back', () => {",
      "  const s = createSession('user-1');",
      "  assert.equal(getSession(s.id)?.userId, 'user-1');",
      "});",
      "",
      "test('unknown session id returns null', () => {",
      "  assert.equal(getSession('nope'), null);",
      "});",
      "",
      "// TODO: cover the inactivity timeout — needs a fake clock.",
    ].join("\n"),
  },
  { path: "src/cart/cart.js", content: "// Cart lines, totals, discount codes.\n\n" + bulk("cart", 46) },
  { path: "src/cart/checkout.js", content: "// Checkout, payment intents, invoices.\n\n" + bulk("checkout", 52) },
  { path: "src/marketing/banner.js", content: "// Promo banners and campaign slots.\n\n" + bulk("banner", 38) },
  { path: "src/marketing/newsletter.js", content: "// Newsletter templates and sending.\n\n" + bulk("newsletter", 36) },
  { path: "src/reports/analytics.js", content: "// Nightly analytics aggregation.\n\n" + bulk("analytics", 48) },
  { path: "src/styles/theme.css", content: "/* storefront theme */\n" + ".card{border:1px solid #ddd;padding:12px}\n".repeat(140) },
  { path: "node_modules/express/index.js", content: "login session ".repeat(500) },
  { path: ".env", content: "DATABASE_URL=postgres://localhost/shop\nSESSION_SECRET=local-dev-only" },
  { path: "package-lock.json", content: '{"lockfileVersion":3}' + "x".repeat(5000) },
];

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2800);
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

function currentAnalysis() {
  const task = $("taskInput").value.trim();
  const analysis = analyzeFiles(state.files, { task, budget: state.budget });
  for (const f of analysis.files) {
    if (state.overrides.has(f.path)) f.included = state.overrides.get(f.path);
  }
  analysis.usedTokens = analysis.files.filter((f) => f.included).reduce((s, f) => s + f.tokens, 0);
  analysis.includedCount = analysis.files.filter((f) => f.included).length;
  analysis.savedTokens = Math.max(0, analysis.totalTokens - analysis.usedTokens);
  analysis.savedPct = analysis.totalTokens ? Math.round((1 - analysis.usedTokens / analysis.totalTokens) * 100) : 0;
  return analysis;
}

const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n));

function render() {
  if (!state.files.length) return;
  const a = currentAnalysis();
  state.analysis = a;
  $("workspace").classList.remove("hidden");
  $("statSaved").textContent = `${a.savedPct}%`;
  $("statFiles").textContent = `${a.includedCount} of ${a.files.length}`;
  $("statSecrets").textContent = String(a.secretsRedacted);

  const pct = Math.min(100, Math.round((a.usedTokens / a.budget) * 100));
  $("gaugeFill").style.width = pct + "%";
  $("gaugeFill").classList.toggle("over", a.usedTokens > a.budget);
  $("gaugeLabel").textContent = `~${fmt(a.usedTokens)} / ${fmt(a.budget)} tokens`;
  $("gaugeNote").textContent =
    `Whole project ≈ ${fmt(a.totalTokens)} tokens. Saving ~${fmt(a.savedTokens)} (${a.savedPct}%). ` +
    `${a.ignored} junk/secret files skipped, ${a.secretsRedacted} secret${a.secretsRedacted === 1 ? "" : "s"} redacted.` +
    (a.usedTokens > a.budget ? " Over budget — uncheck something." : "");
  $("fileCount").textContent = `${a.includedCount}/${a.files.length} included`;

  const maxScore = Math.max(1, ...a.files.map((f) => f.score));
  $("fileList").innerHTML = a.files.map((f) => `
    <li class="${f.included ? "" : "excluded"}">
      <input type="checkbox" data-path="${escapeHtml(f.path)}" ${f.included ? "checked" : ""}
             aria-label="include ${escapeHtml(f.path)}" />
      <div class="fmeta">
        <div class="fpath" title="${escapeHtml(f.path)}">${escapeHtml(f.path)}</div>
        <div class="fsub">${f.score > 0
          ? `score ${f.score}${f.hits.length ? " · matched: " + escapeHtml(f.hits.join(", ")) : ""}`
          : "no task match"}</div>
      </div>
      <div class="relbar" aria-hidden="true"><i style="width:${Math.round((f.score / maxScore) * 100)}%"></i></div>
      <span class="ftok">~${fmt(f.tokens)}</span>
    </li>`).join("");
  for (const box of $("fileList").querySelectorAll("input[type=checkbox]")) {
    box.addEventListener("change", () => { state.overrides.set(box.dataset.path, box.checked); render(); });
  }
  $("bundlePreview").textContent = buildBundle(a, $("taskInput").value.trim());
}

function loadFiles(files, label, { scroll = true } = {}) {
  state.files = files;
  state.overrides.clear();
  render();
  if (state.analysis) {
    toast(`${label}: ${state.analysis.includedCount} of ${state.analysis.files.length} files kept, ` +
          `${state.analysis.savedPct}% of tokens saved.`);
  }
  if (scroll) $("workspace").scrollIntoView({ behavior: "smooth", block: "start" });
}

const MAX_FILE_BYTES = 512_000;

async function readFileList(fileList) {
  const out = [];
  for (const file of fileList) {
    const path = file.webkitRelativePath || file.name;
    if (isIgnoredPath(path) || file.size > MAX_FILE_BYTES) { out.push({ path, content: null }); continue; }
    try { out.push({ path, content: await file.text() }); } catch { /* unreadable file: skip */ }
  }
  return out;
}

async function traverseEntry(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((res) => entry.file(res, () => res(null)));
    if (file) out.push({ file, path: prefix + entry.name });
  } else if (entry.isDirectory) {
    if (isIgnoredPath(prefix + entry.name + "/x.js")) return;
    const reader = entry.createReader();
    // readEntries returns at most ~100 entries per call; loop until empty.
    for (;;) {
      const batch = await new Promise((res) => reader.readEntries(res, () => res([])));
      if (!batch.length) break;
      for (const child of batch) await traverseEntry(child, prefix + entry.name + "/", out);
    }
  }
}

$("demoBtn").addEventListener("click", () => loadFiles(SAMPLE, "Sample project"));
$("demoBtn2").addEventListener("click", () => loadFiles(SAMPLE, "Sample project"));
$("taskInput").addEventListener("input", () => { state.overrides.clear(); render(); });
$("budgetSeg").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-budget]");
  if (!btn) return;
  state.budget = Number(btn.dataset.budget);
  for (const b of $("budgetSeg").children) b.classList.toggle("active", b === btn);
  state.overrides.clear();
  render();
});
$("folderInput").addEventListener("change", async (e) => loadFiles(await readFileList(e.target.files), "Project loaded"));
$("filesInput").addEventListener("change", async (e) => loadFiles(await readFileList(e.target.files), "Files loaded"));

const dz = $("dropzone");
for (const ev of ["dragover", "dragenter"]) dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("over"); });
for (const ev of ["dragleave", "drop"]) dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("over"); });
dz.addEventListener("drop", async (e) => {
  const items = [...(e.dataTransfer?.items ?? [])];
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) {
    const collected = [];
    for (const entry of entries) await traverseEntry(entry, "", collected);
    const files = [];
    for (const { file, path } of collected) {
      if (isIgnoredPath(path) || file.size > MAX_FILE_BYTES) { files.push({ path, content: null }); continue; }
      files.push({ path, content: await file.text() });
    }
    loadFiles(files, "Project loaded");
  } else if (e.dataTransfer?.files?.length) {
    loadFiles(await readFileList(e.dataTransfer.files), "Files loaded");
  }
});

$("copyBtn").addEventListener("click", async () => {
  if (!state.analysis) return;
  try {
    await navigator.clipboard.writeText(buildBundle(state.analysis, $("taskInput").value.trim()));
    toast("Bundle copied. Paste it into your coding agent.");
  } catch {
    toast("Copy failed — select the bundle text and copy it manually.");
  }
});
$("downloadBtn").addEventListener("click", () => {
  if (!state.analysis) return;
  const blob = new Blob([buildBundle(state.analysis, $("taskInput").value.trim())], { type: "text/markdown" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "context-bundle.md" });
  a.click();
  URL.revokeObjectURL(a.href);
});

// Load the sample up front so the numbers at the top are real, not placeholders.
loadFiles(SAMPLE, "Sample project", { scroll: false });
window.scrollTo(0, 0);
