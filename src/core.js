// ContextDiet core — pure, dependency-free, runs in browser and Node.

const IGNORED_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", ".next", ".nuxt",
  "coverage", "vendor", "__pycache__", ".venv", "target", ".idea", ".vscode",
]);
const IGNORED_FILES = new Set([
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb",
  "Cargo.lock", "poetry.lock", "composer.lock", ".DS_Store",
]);
const BINARY_EXT = new Set([
  "png","jpg","jpeg","gif","webp","ico","pdf","zip","tar","gz","mp3","mp4",
  "mov","woff","woff2","ttf","otf","eot","exe","dll","so","dylib","bin","class","jar",
]);
const SECRET_FILES = /(^|\/)\.env(\..+)?$|(^|\/)(id_rsa|id_ed25519|\.npmrc|\.pypirc)$|\.(pem|key|p12|pfx)$/i;

export function isIgnoredPath(path) {
  const parts = String(path).replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.some((p) => IGNORED_DIRS.has(p))) return true;
  const name = parts[parts.length - 1] || "";
  if (IGNORED_FILES.has(name)) return true;
  if (SECRET_FILES.test(parts.join("/")) && !name.endsWith(".example")) return true;
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (BINARY_EXT.has(ext)) return true;
  if (/\.min\.(js|css)$/.test(name)) return true;
  return false;
}

/** Fast token estimate (~4 chars/token for code+prose mix). */
export function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 4));
}

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED:private-key]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED:aws-key]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, "[REDACTED:github-token]"],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED:api-key]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED:slack-token]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[REDACTED:jwt]"],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/g, "$1 [REDACTED:token]"],
  [/((?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token)\s*[:=]\s*["']?)[^\s"']{6,}/gi, "$1[REDACTED]"],
];

export function redactSecrets(text) {
  let out = String(text ?? "");
  let count = 0;
  for (const [re, replacement] of SECRET_PATTERNS) {
    out = out.replace(re, (...args) => {
      count += 1;
      return replacement.replace("$1", args[1] ?? "");
    });
  }
  return { text: out, count };
}

const STOPWORDS = new Set(
  "the a an and or to of in for with on fix add make update change bug issue please when this that it is are be".split(" "),
);

export function taskKeywords(task) {
  return [...new Set(
    String(task ?? "").toLowerCase().split(/[^a-z0-9_]+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  )];
}

const ENTRY_BONUS = /(^|\/)(index|main|app|server|cli)\.[a-z]+$/i;
const MANIFEST_BONUS = /(^|\/)(readme\.md|package\.json|pyproject\.toml|cargo\.toml|go\.mod|agents\.md|claude\.md)$/i;

export function scoreFile(file, keywords) {
  const path = String(file.path).toLowerCase();
  const content = String(file.content ?? "").toLowerCase();
  let score = 0;
  const hits = [];
  for (const kw of keywords) {
    if (path.includes(kw)) { score += 40; hits.push(kw); }
    const occurrences = content.split(kw).length - 1;
    if (occurrences > 0) { score += Math.min(30, occurrences * 6); if (!hits.includes(kw)) hits.push(kw); }
  }
  if (MANIFEST_BONUS.test(path)) score += 18;
  if (ENTRY_BONUS.test(path)) score += 10;
  if (/(^|\/)(test|tests|__tests__|spec)\//.test(path) || /\.(test|spec)\.[a-z]+$/.test(path)) score -= 8;
  return { score: Math.max(0, score), hits };
}

/**
 * Analyze files for a task under a token budget.
 * Returns ranked files with inclusion decisions plus savings stats.
 */
export function analyzeFiles(files, { task = "", budget = 32000 } = {}) {
  const keywords = taskKeywords(task);
  const kept = [];
  let ignored = 0;
  let secretsRedacted = 0;

  for (const file of files ?? []) {
    if (!file || isIgnoredPath(file.path) || typeof file.content !== "string") { ignored += 1; continue; }
    const { text, count } = redactSecrets(file.content);
    secretsRedacted += count;
    const tokens = estimateTokens(text);
    const { score, hits } = scoreFile({ path: file.path, content: text }, keywords);
    kept.push({ path: file.path, content: text, tokens, score, hits, included: false });
  }

  const ranked = [...kept].sort((a, b) => b.score - a.score || a.tokens - b.tokens);
  let used = 0;
  for (const file of ranked) {
    // Relevant files first; zero-score files only fill leftover budget if small.
    const worthIt = file.score > 0 || (keywords.length === 0);
    if (worthIt && used + file.tokens <= budget) {
      file.included = true;
      used += file.tokens;
    }
  }
  // Second pass: only when no task was given, top up with the smallest
  // remaining files so small repos pack completely. With a task, leftover
  // budget stays empty — that's the diet.
  if (keywords.length === 0) {
    for (const file of [...ranked].filter((f) => !f.included).sort((a, b) => a.tokens - b.tokens)) {
      if (used + file.tokens <= budget) { file.included = true; used += file.tokens; }
    }
  }

  const totalTokens = kept.reduce((sum, f) => sum + f.tokens, 0);
  return {
    files: ranked,
    keywords,
    ignored,
    secretsRedacted,
    budget,
    usedTokens: used,
    totalTokens,
    savedTokens: Math.max(0, totalTokens - used),
    savedPct: totalTokens ? Math.round((1 - used / totalTokens) * 100) : 0,
    includedCount: ranked.filter((f) => f.included).length,
  };
}

const LANG = { js:"javascript", mjs:"javascript", ts:"typescript", tsx:"tsx", jsx:"jsx", py:"python", rb:"ruby", go:"go", rs:"rust", java:"java", c:"c", cpp:"cpp", cs:"csharp", php:"php", sh:"bash", json:"json", yml:"yaml", yaml:"yaml", toml:"toml", md:"markdown", html:"html", css:"css", sql:"sql" };
export function languageFor(path) {
  const ext = String(path).split(".").pop()?.toLowerCase();
  return LANG[ext] ?? "";
}

export function buildBundle(analysis, task = "") {
  const selected = analysis.files.filter((f) => f.included);
  const lines = [
    "# Context bundle (ContextDiet)",
    "",
    task ? `**Task:** ${task}` : "**Task:** (not specified)",
    `**Files:** ${selected.length}/${analysis.files.length} · **Tokens:** ~${analysis.usedTokens.toLocaleString()} of ~${analysis.totalTokens.toLocaleString()} (${analysis.savedPct}% saved) · **Secrets redacted:** ${analysis.secretsRedacted}`,
    "",
    "## File tree",
    "```",
    ...selected.map((f) => f.path),
    "```",
    "",
  ];
  for (const file of selected) {
    lines.push(`## ${file.path}`, "", "```" + languageFor(file.path), file.content.replace(/```/g, "` ` `"), "```", "");
  }
  return lines.join("\n");
}
