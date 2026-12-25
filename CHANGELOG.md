# Changelog

## 0.2.0 — 2026-12-25

- CLI: `bin/context-diet.js`, zero dependencies, Node ≥ 18. Ranks a local
  directory against `--task` under a `--budget` (`8k`/`32k`/`128k`/`1m`),
  bundle to stdout or `--out`, summary to stderr, `--json` for a
  machine-readable summary with per-file scores.
- `.gitignore` support in the CLI, including nested files, negation,
  directory patterns, and `**` globs. `.git/info/exclude` and global
  gitignore are not read.
- `--include` / `--exclude` globs and `--max-file-size`; secret and junk
  exclusions still apply on top of `--include`.
- Exit codes: 0 success, 1 runtime problem, 2 bad arguments.
- 7 new CLI tests (14 total). Not published to npm yet; run from a clone.

## 0.1.0 — 2026-12-25

- First release: browser tool that ranks a dropped project folder against a
  task, fits it into a token budget, redacts credential-shaped strings, and
  produces a Markdown bundle. Engine in `src/core.js`, no dependencies.
