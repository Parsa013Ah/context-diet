# ContextDiet

**Send your coding agent the files the task needs, not the whole repo.**

Live demo: https://context-diet.parsaah13.workers.dev — runs entirely in your
browser. No account, no upload, no server. There is also a CLI (below) that
runs the same engine on a local directory.

Whole-repo packers (Repomix, Gitingest, and friends) concatenate everything
that isn't gitignored. For a small project that's fine. For a large one, a
one-line fix still ships the cart, the reports, and the marketing templates,
and you pay for all of it in tokens — or it doesn't fit the context window
at all.

ContextDiet starts from the task instead:

1. Describe the task ("fix the login session timeout bug").
2. Pick a token budget (8k / 32k / 128k).
3. Drop in the project folder.

It scores every file against the task, keeps what fits in the budget, redacts
anything that looks like a credential, and produces a Markdown bundle you can
paste into Claude Code, Codex, Cursor, or any other coding agent.

On the built-in sample project (a small shop backend, task: fix the login
session timeout), the whole project is ~8.2k tokens; the bundle keeps 7 of 14
files at ~0.9k tokens — about 89% less — and redacts one leftover API key in
`src/config.js`. Your mileage will vary; the page shows the numbers for your
own project before you copy anything.

## What it does, exactly

- **Skips junk before scoring:** `node_modules` and other dependency/build
  folders, lockfiles, binaries, minified files, and secret files (`.env`,
  `*.pem`, `*.key`, `id_rsa`, `.npmrc`, …).
- **Redacts credential-shaped strings:** API keys, GitHub/Slack/AWS tokens,
  JWTs, bearer tokens, private keys, and `api_key = …`-style assignments are
  replaced with `[REDACTED]` markers and counted in the UI.
- **Ranks by task relevance:** task keywords match file paths first (worth
  the most), then content frequency. Manifests (`package.json`,
  `pyproject.toml`, `README.md`, …) and entry points get a small boost; test
  files a small penalty.
- **Respects a hard budget:** files are added highest-score first until the
  next one wouldn't fit. Files with no task match are left out even if budget
  remains. You can override any file with a checkbox; forcing files in can
  exceed the budget, and the gauge says so.
- **Outputs plain Markdown:** task line, file tree, then each file in a fenced
  block with its language tag. Copy to clipboard or download as `.md`.

## CLI

Same engine, no browser. Node ≥ 18, zero dependencies. It is not on npm
yet, so run it from a clone (`npm link` inside one puts a `context-diet`
command on your PATH):

```bash
git clone https://github.com/Parsa013Ah/context-diet.git
cd context-diet
node bin/context-diet.js ~/code/shop --task "fix the login session timeout bug" --budget 8k
```

The bundle goes to stdout and a one-line summary to stderr, so it pipes:
`context-diet . -t "payment retry logic" | pbcopy`. Options:

- `--task/-t` — what you are working on; files are ranked against it
- `--budget/-b` — `8000`, `8k`, `32k`, `128k`, `1m` (default `32k`)
- `--out/-o file` — write the bundle to a file instead of stdout
- `--json` — machine-readable summary (per-file scores included) on stdout
- `--include glob` / `--exclude glob` — filter the pool, repeatable;
  `--include` never overrides the secret/junk exclusions
- `--max-file-size` — skip larger files (`512kb` default, `2mb`, byte count)
- `--no-gitignore` — ignore `.gitignore` rules (applied by default, including
  nested ones; negation, directory patterns, and `**` globs work, but
  `.git/info/exclude` and global gitignore are not read)

Real run, on this repo itself (task: "add a CLI that reads a directory and
respects gitignore", budget `8k`): 7 of 13 files kept, ~7.4k of ~17.9k
tokens (59% saved). It kept the CLI, its tests, and the README — and left out the
web UI. It also missed `src/core.js` on a different task ("secret
redaction"), because the code says "redact", not "redaction". That is the
keyword-ranking limitation below, happening to its own author.

Exit codes: `0` success, `1` runtime problem (missing path, nothing fit the
budget), `2` bad arguments. `--help` has the full reference.

## Limitations

Read these before trusting it:

- **Ranking is keyword matching, not understanding.** If your task says
  "timeout" and the code calls it "expiry", that file scores lower than it
  should. The checkboxes exist because the ranking will sometimes be wrong.
- **Token counts are estimates** (~4 characters per token), not a real
  tokenizer. Treat the budget as approximate and leave headroom.
- **Redaction is pattern-based.** It catches common credential shapes; it is
  not a guarantee. Skim the bundle before pasting it anywhere.
- **Files over 512 KB are skipped** in the browser; the CLI default is the
  same and can be raised with `--max-file-size`. A single huge file that
  matters will not be outlined or truncated — it is simply absent.
- **Small repo? Pack it all.** If everything fits comfortably, a whole-repo
  packer is simpler and probably better. This tool earns its keep when the
  repo is much bigger than the task.

## Run it locally

No dependencies, no build step. Node ≥ 18 for the bundled static server and
tests:

```bash
git clone https://github.com/Parsa013Ah/context-diet.git
cd context-diet
npm start        # http://localhost:4173
npm test         # 14 tests: ranking/redaction engine + CLI end to end
```

Or serve the folder with any static host. `index.html`, `styles.css`, and
`src/` are the whole app.

## How it works

The engine is a single dependency-free module, [`src/core.js`](src/core.js),
shared by the browser UI ([`src/app.js`](src/app.js)) and the Node test suite:

- `isIgnoredPath` — junk, binary, and secret-file exclusion
- `redactSecrets` — credential-pattern scrubbing with a count
- `scoreFile` — task-keyword scoring (path > content, manifest/entry boosts)
- `analyzeFiles` — ranking plus greedy budget fill
- `buildBundle` — Markdown rendering

## Roadmap

- [x] CLI (`context-diet --task "..." --budget 32k`) sharing the same core
- [ ] Publish the CLI to npm so `npx context-diet` works without a clone
- [ ] Import-graph boost: files imported by top-ranked files rank higher
- [ ] Outline mode: signatures only for large files that don't fit
- [ ] Optional real tokenizers (cl100k / o200k) instead of the estimate
- [ ] MCP server so an agent can request a bundle itself

## Contributing

Issues and PRs welcome — especially ranking misses: a task description plus
the file that should have ranked higher is the most useful bug report. The
core is intentionally tiny and dependency-free; please keep it that way, and
run `npm test` before submitting.

## License

[MIT](LICENSE)
