#!/usr/bin/env node
// ContextDiet CLI — same engine as the web page (src/core.js), no dependencies.
//
//   context-diet [path] --task "fix the login session timeout" --budget 32k
//
// The Markdown bundle goes to stdout (or --out), the summary to stderr,
// so the bundle stays pipeable:  context-diet . -t "…" | pbcopy

import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeFiles, buildBundle, isIgnoredPath } from "../src/core.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(readFileSync(path.join(HERE, "..", "package.json"), "utf8")).version;
const DEFAULT_BUDGET = 32000;
const DEFAULT_MAX_FILE_SIZE = 512 * 1024;

const HELP = `context-diet ${VERSION} — pack only the code your task needs

Usage:
  context-diet [path] --task "<task>" [options]

Arguments:
  path                  Project directory to scan (default: current directory)

Options:
  -t, --task <text>     What you are working on; files are ranked against it.
                        Without a task, files pack smallest-first up to budget.
  -b, --budget <n>      Token budget: 8000, 8k, 32k, 128k, 1m (default: 32k).
                        Token counts are estimates (~4 chars/token).
  -o, --out <file>      Write the bundle to a file instead of stdout.
      --json            Print a JSON summary to stdout instead of the bundle
                        (combine with --out to also write the bundle).
      --include <glob>  Only consider files matching this glob. Repeatable.
                        Does not override secret/junk exclusions.
      --exclude <glob>  Skip files matching this glob. Repeatable.
      --max-file-size <n>
                        Skip files larger than this: bytes, 512kb, 2mb
                        (default: 512kb).
      --no-gitignore    Do not apply .gitignore rules.
  -h, --help            Show this help.
  -v, --version         Show the version.

The bundle goes to stdout and the summary to stderr, so it pipes cleanly.
Junk (node_modules, lockfiles, build output, binaries) and secret files
(.env, *.pem, id_rsa, …) are always skipped; credential-shaped strings in
kept files are redacted. Redaction is pattern-based, not a guarantee —
skim the bundle before pasting it anywhere.

Examples:
  context-diet . --task "fix the login session timeout bug" --budget 8k
  context-diet ~/code/shop -t "add rate limiting to uploads" -o bundle.md
  context-diet . -t "auth refactor" --budget 128k --json
  context-diet . -t "payment retry logic" --exclude "docs/**" | pbcopy
`;

class UsageError extends Error {}

export function parseBudget(raw) {
  const m = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(String(raw).trim().replace(/[,_]/g, ""));
  if (!m) throw new UsageError(`invalid budget "${raw}" (try 8000, 8k, 32k, 128k, 1m)`);
  const mult = m[2] ? (m[2].toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
  const value = Math.round(parseFloat(m[1]) * mult);
  if (!Number.isFinite(value) || value <= 0) {
    throw new UsageError(`invalid budget "${raw}" (must be a positive number of tokens)`);
  }
  return value;
}

export function parseSize(raw) {
  const m = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|k|m)?$/i.exec(String(raw).trim().replace(/[,_]/g, ""));
  if (!m) throw new UsageError(`invalid size "${raw}" (try 512kb, 2mb, or a byte count)`);
  const unit = (m[2] || "b").toLowerCase();
  const mult = unit.startsWith("k") ? 1024 : unit.startsWith("m") ? 1024 * 1024 : 1;
  const value = Math.round(parseFloat(m[1]) * mult);
  if (!Number.isFinite(value) || value <= 0) throw new UsageError(`invalid size "${raw}"`);
  return value;
}

/** Convert a glob (**, *, ?, [class]) to a RegExp matched against a whole path. */
export function globToRegex(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") { re += "(?:.*/)?"; i += 2; }
        else { re += ".*"; i += 1; }
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end === -1) re += "\\[";
      else { re += glob.slice(i, end + 1).replace("[!", "[^"); i = end; }
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** Match a user glob against a repo-relative path (no slash = basename match). */
function matchGlob(glob, relPath) {
  const g = glob.replace(/^\.\//, "");
  if (g.endsWith("/")) return relPath.startsWith(g) || relPath.includes(`/${g}`);
  if (!g.includes("/")) return globToRegex(g).test(path.posix.basename(relPath));
  return globToRegex(g).test(relPath);
}

// --- .gitignore (basic, dependency-free) -------------------------------------
// Supports comments, negation, directory-only patterns, anchored patterns
// (leading or embedded slash), ** / * / ? globs, and nested .gitignore files.
// Known limits: a negation cannot resurrect files inside an excluded
// directory (same as git), and .git/info/exclude / global gitignore are
// not read.

function parseGitignore(text, base) {
  const rules = [];
  for (let line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    let negate = false;
    if (line.startsWith("\\#") || line.startsWith("\\!")) line = line.slice(1);
    else if (line.startsWith("!")) { negate = true; line = line.slice(1); }
    line = line.trimEnd();
    if (!line) continue;
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    if (!line) continue;
    rules.push({ base, negate, dirOnly, anchored, regex: globToRegex(line) });
  }
  return rules;
}

function gitignoreDecision(rules, relPath, isDir) {
  let ignored = false;
  for (const rule of rules) {
    let rel = relPath;
    if (rule.base) {
      if (!relPath.startsWith(rule.base + "/")) continue;
      rel = relPath.slice(rule.base.length + 1);
    }
    const segments = rel.split("/");
    let matched = false;
    if (rule.anchored) {
      // Match the path itself or any parent directory of it.
      for (let n = segments.length; n >= 1 && !matched; n--) {
        const candidate = segments.slice(0, n).join("/");
        const candidateIsDir = n < segments.length || isDir;
        if (rule.dirOnly && !candidateIsDir) continue;
        matched = rule.regex.test(candidate);
      }
    } else {
      for (let n = 0; n < segments.length && !matched; n++) {
        const segmentIsDir = n < segments.length - 1 || isDir;
        if (rule.dirOnly && !segmentIsDir) continue;
        matched = rule.regex.test(segments[n]);
      }
    }
    if (matched) ignored = !rule.negate;
  }
  return ignored;
}

// --- argument parsing ---------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    root: ".", task: "", budget: DEFAULT_BUDGET, out: null, json: false,
    include: [], exclude: [], maxFileSize: DEFAULT_MAX_FILE_SIZE, gitignore: true,
  };
  const positional = [];
  const valueFlags = new Map([
    ["--task", "task"], ["-t", "task"],
    ["--budget", "budget"], ["-b", "budget"],
    ["--out", "out"], ["-o", "out"],
    ["--include", "include"], ["--exclude", "exclude"],
    ["--max-file-size", "maxFileSize"],
  ]);

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inlineValue = null;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq !== -1) { inlineValue = arg.slice(eq + 1); arg = arg.slice(0, eq); }

    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--version" || arg === "-v") return { version: true };
    if (arg === "--json") { opts.json = true; continue; }
    if (arg === "--no-gitignore") { opts.gitignore = false; continue; }

    if (valueFlags.has(arg)) {
      const value = inlineValue ?? argv[++i];
      if (value === undefined || (inlineValue === null && value.startsWith("--"))) {
        throw new UsageError(`${arg} needs a value`);
      }
      const key = valueFlags.get(arg);
      if (key === "include" || key === "exclude") opts[key].push(value);
      else if (key === "budget") opts.budget = parseBudget(value);
      else if (key === "maxFileSize") opts.maxFileSize = parseSize(value);
      else opts[key] = value;
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") throw new UsageError(`unknown option "${arg}" (try --help)`);
    positional.push(arg);
  }
  if (positional.length > 1) {
    throw new UsageError(`expected at most one path, got ${positional.length}: ${positional.join(", ")}`);
  }
  if (positional.length === 1) opts.root = positional[0];
  return opts;
}

// --- directory walk -----------------------------------------------------------

async function collectFiles(root, opts) {
  const files = [];
  const skipped = { junkOrSecret: 0, gitignore: 0, tooLarge: 0, binary: 0, symlink: 0, filtered: 0 };

  async function walk(dir, rel, rules) {
    let localRules = rules;
    if (opts.gitignore) {
      const giPath = path.join(dir, ".gitignore");
      if (existsSync(giPath)) {
        try { localRules = [...rules, ...parseGitignore(await readFile(giPath, "utf8"), rel)]; }
        catch { /* unreadable .gitignore: proceed without it */ }
      }
    }
    const entries = (await readdir(dir, { withFileTypes: true }))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const absPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) { skipped.symlink += 1; continue; }
      if (entry.isDirectory()) {
        if (isIgnoredPath(relPath + "/x")) { skipped.junkOrSecret += 1; continue; }
        if (opts.gitignore && gitignoreDecision(localRules, relPath, true)) {
          skipped.gitignore += 1; continue;
        }
        await walk(absPath, relPath, localRules);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isIgnoredPath(relPath)) { skipped.junkOrSecret += 1; continue; }
      if (opts.gitignore && gitignoreDecision(localRules, relPath, false)) {
        skipped.gitignore += 1; continue;
      }
      if (opts.include.length && !opts.include.some((g) => matchGlob(g, relPath))) {
        skipped.filtered += 1; continue;
      }
      if (opts.exclude.some((g) => matchGlob(g, relPath))) { skipped.filtered += 1; continue; }
      const info = await stat(absPath);
      if (info.size > opts.maxFileSize) { skipped.tooLarge += 1; continue; }
      const buf = await readFile(absPath);
      if (buf.subarray(0, 8192).includes(0)) { skipped.binary += 1; continue; }
      files.push({ path: relPath, content: buf.toString("utf8") });
    }
  }

  await walk(root, "", []);
  return { files, skipped };
}

// --- main ---------------------------------------------------------------------

function fmt(n) { return n.toLocaleString("en-US"); }

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) { process.stdout.write(HELP); return 0; }
  if (opts.version) { process.stdout.write(`context-diet ${VERSION}\n`); return 0; }

  const root = path.resolve(opts.root);
  let rootStat;
  try { rootStat = await stat(root); }
  catch { throw new Error(`path does not exist: ${opts.root}`); }
  if (!rootStat.isDirectory()) throw new Error(`not a directory: ${opts.root}`);

  const { files, skipped } = await collectFiles(root, opts);
  if (files.length === 0) {
    throw new Error(`no readable text files under ${opts.root} ` +
      "(everything was junk, secret, gitignored, binary, oversize, or filtered out)");
  }

  const analysis = analyzeFiles(files, { task: opts.task, budget: opts.budget });
  if (analysis.includedCount === 0) {
    throw new Error(
      `no file fit the budget of ${fmt(opts.budget)} tokens` +
      (opts.task ? ` for task "${opts.task}"` : "") +
      " — raise --budget or broaden the task",
    );
  }
  const bundle = buildBundle(analysis, opts.task);
  const skippedTotal = Object.values(skipped).reduce((a, b) => a + b, 0);

  if (opts.out) await writeFile(opts.out, bundle, "utf8");

  if (opts.json) {
    const summary = {
      tool: "context-diet",
      version: VERSION,
      root,
      task: opts.task || null,
      budget: opts.budget,
      filesConsidered: analysis.files.length,
      filesIncluded: analysis.includedCount,
      usedTokens: analysis.usedTokens,
      totalTokens: analysis.totalTokens,
      savedTokens: analysis.savedTokens,
      savedPct: analysis.savedPct,
      secretsRedacted: analysis.secretsRedacted,
      skipped,
      out: opts.out ? path.resolve(opts.out) : null,
      files: analysis.files.map((f) => ({
        path: f.path, tokens: f.tokens, score: f.score, hits: f.hits, included: f.included,
      })),
    };
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    return 0;
  }

  if (!opts.out) process.stdout.write(bundle.endsWith("\n") ? bundle : bundle + "\n");
  process.stderr.write(
    `context-diet: ${analysis.includedCount}/${analysis.files.length} files, ` +
    `~${fmt(analysis.usedTokens)} tokens (budget ${fmt(opts.budget)}; ` +
    `whole project ~${fmt(analysis.totalTokens)}; ${analysis.savedPct}% saved), ` +
    `${analysis.secretsRedacted} secret${analysis.secretsRedacted === 1 ? "" : "s"} redacted` +
    (skippedTotal ? `, ${skippedTotal} skipped` : "") +
    (opts.out ? `\nwrote ${opts.out}` : "") + "\n",
  );
  return 0;
}

const invokedDirectly = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      process.stderr.write(`context-diet: ${err.message}\n`);
      process.exitCode = err instanceof UsageError ? 2 : 1;
    },
  );
}
