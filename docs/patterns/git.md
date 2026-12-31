# Git access

## A git wrapper that never throws

**Problem.** A scan covers many repos, and one repo's failure (no remote to fetch, a missing ref, git too old for an option) mustn't end the run for the rest.

**Solution.** Every git call goes through `git()` in `src/git.js`, which returns `{ ok, stdout, error }` and throws only when git can't be started at all. Each call site decides what a failure means for its repo. Most push a warning onto that repo's `warnings` (printed to stderr and kept in the JSON), saying what happened and what the tool did instead: "skipped: git log failed (…)", "git fetch failed (…) – scanned the local copy as it is". A few fall back without one where `docs/specs/v1.md` says so: a failed co-author `.mailmap` lookup counts trailers as written, and a failed `git remote get-url origin` gives no owner-match warning. Output too large for Node to hold as one string comes back as a failed call too, rather than an exception, and so does a git that exits without reading its input (EPIPE), as one too old for an option does when the input is large.

**Anti-pattern.** `execFileSync`, which throws on a non-zero exit, or throwing from a call site. Either way one broken repo ends the whole scan.

## Finding each repo from its own folder

**Problem.** Git finds its repo from the environment before the working directory. Hooks in a linked worktree get absolute `GIT_DIR` and `GIT_INDEX_FILE`, and tools such as vcsh and yadm set `GIT_DIR`, so a scan started there reads that one repo for every path. Where the environment doesn't decide, git walks up from the folder, so a broken `.git` folder inside another repo reads the outer repo under the inner folder's name.

**Solution.** `git()` runs git with `repoFreeEnv()`, which drops `git rev-parse --local-env-vars` apart from its config variables (`GIT_CONFIG_COUNT`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG`). Those carry config set on purpose, such as `safe.directory` in a container. It also sets `GIT_CEILING_DIRECTORIES` to the repo folder's parent, so git looks for the repo in that folder only. Neither costs a process.

**Anti-pattern.** Spreading `process.env` into a git spawn. The test fixtures spawn git too and start from `repoFreeEnv()` for the same reason: under a hook, they would otherwise write commits and config into the real repo.

**When to use.** Any code that spawns git, in `src/` or the tests.

## Batching inside the process budget

**Problem.** The per-repo git budget in `.claude/CLAUDE.md` allows no process per commit, but merge PRs need their branch tips' authors and messages, and every changed path needs its linguist attributes.

**Solution.** Collect the inputs from the one `git log` pass, then make a single call that takes them all: `git log --no-walk=unsorted --stdin` for second parents, `git check-attr -z --stdin` for paths and `git check-mailmap --stdin` for emails and `Name <email>` identities (`mapIdentities` in `src/scan.js`). Pass the inputs on stdin, not as arguments, so a long list can't exceed the command-line limit and a value starting with `-` isn't read as an option. Read machine output in a form newlines can't break: NUL-separated, or `%x1e` before each record and `%x1f` between fields. The main log uses `-z` with those separators (`LOG_FORMAT`) and the branch-tip call the separators alone (`TIP_FORMAT`), so messages and paths containing spaces or newlines can't break parsing. Under `-z --numstat` a rename shows an empty path, followed by the old and new paths as their own tokens.

**When to use.** Any new per-commit or per-path information: add a field to `LOG_FORMAT` or batch one stdin call, never loop over commits.

**Checking the count.** `git()` captures git's stderr, so run the CLI with `GIT_TRACE=<absolute file>` and count the `trace: built-in: git <command>` lines in that file per scanned repo. A setup call that runs only under a condition (`git remote get-url origin`) needs one repo that meets it and one that doesn't. To show a change removes a conditional call, trace the same fixture through the base commit's CLI as well (`git archive -o <file> <base> bin src package.json`, unpacked outside the repo). A trace without the call proves nothing until the base's trace on that fixture shows it.
