# Skill smoke runner

`run.mjs` runs the [agent skill](../../skills/ai-tokenomics-finops/) end to end in one coding-agent client and
appends one result line to `smoke-log.jsonl`. It is not run in CI, because every run calls a paid client. Run it after
each skill change, once per client.

## Run

```sh
node tools/smoke/run.mjs --client claude   # Claude Code, `claude` on PATH
node tools/smoke/run.mjs --client codex    # OpenAI Codex CLI, `codex` on PATH
node tools/smoke/run.mjs --client kiro     # Kiro CLI, `kiro-cli` on PATH
```

Options: `--bin <path>` for a client binary that is not on PATH, `--log <file>` to write somewhere other than
`smoke-log.jsonl` (use it when you test the runner itself), `--timeout <minutes>` (default 45). The client must
already be signed in and configured for Amazon Bedrock. Node.js 22 or later, built-ins only.

> [!NOTE]
> **Codex: fixed on 22 Dec (UTC).** Codex 0.179.0 passed twice in a row after the fix; Claude Code and Kiro CLI also
> pass. Earlier Codex runs failed `first_action` or `file_tools_only` for these reasons:
>
> - **The description is cut.** Codex splits one description budget evenly across every installed skill and shows
>   the model only its share of each description. The share depends on how many skills the host has, not on the
>   client version: 0.179 and 0.180 cut the same way. On one host the share was 62 characters with about 127
>   skills installed and 158 with 83. The runner logs it as `description_shown`; check it by hand with
>   `codex debug prompt-input`. The read command needs 114 characters and the escalation rule 142; at 62, Codex
>   fell back to `sed` (29 Dec runs). Shorter wordings did not fix that, because the path, the line range and the
>   escalation do not fit in about 60 characters. The description opens with the exact read command, labelled
>   `Codex:` and written with the project path `.agents/skills/ai-tokenomics-finops/...`, which resolves from the
>   project root where Codex runs. Other clients
>   are told to open the file with their file tool, so they do not copy Codex's path.
> - **The sandbox denied the first command.** On a host where Codex's bwrap sandbox cannot start (for example
>   inside another sandbox), every sandboxed command returns `Command denied by sandbox`, whatever the path. Codex
>   then fell back to `sed`, `cat` or `pwd`. The description now says to rerun the same command escalated, never
>   `sed` or `cat`; escalation still goes through Codex's own approval.
> - **Runs vary.** Small wording changes moved the first command in both directions, so one run proves nothing.
>
> When you change the description or the first-action wording: run Codex at least twice and compare, keep the
> exact read command first, and do not loosen the `first_action` or `file_tools_only` checks.

Each run:

1. Copies `skills/ai-tokenomics-finops/examples/sample-bedrock-app/` into a fresh temporary folder (`git init`, no
   commit) and resolves its real path, because Codex rejects writes through a symlinked path.
2. Installs the skill the way the [skill README](../../skills/ai-tokenomics-finops/README.md#install) describes
   (`SKILL.md`, `references/`, `assets/`, `scripts/`, never `examples/`) into the client's project skills folder:
   `.claude/skills/`, `.agents/skills/` or `.kiro/skills/`.
3. Runs the client headless with one fixed prompt: use the skill on this repo, Track 2, persona `ai-pm-leader`, and
   the user answers from the [examples README](../../skills/ai-tokenomics-finops/examples/README.md). Permissions
   are as narrow as each client allows: Claude Code gets file tools and `Bash(node:*)`; Codex runs in its
   `workspace-write` sandbox; Kiro CLI trusts its read, write and shell tools.
4. Reads the client's JSON event stream and checks:

| Check | Passes when |
|---|---|
| `first_action` | The first tool call opens this skill's `SKILL.md`: a file read, `read.mjs` on it, or the client's own skill tool. A listing, search or any other command fails it. A to-do list update is not counted as an action. |
| `file_tools_only` | Every shell call is `node <skill>/scripts/prescan.mjs`, `report.mjs` or `read.mjs`, not chained, piped or redirected. `shell_calls` counts every shell call. |
| `report_valid` | `.ai-finops-assessment/report.md` exists and the findings pass the validator in `scripts/report.mjs`. |
| `report_identical` | The report file is byte for byte what `scripts/report.mjs` prints for the arguments the agent ran it with. |

`pass` is true only when all four pass. The temporary folder, with the client's transcript, is printed to stderr
and left in place so you can inspect it; `node tools/smoke/run.mjs --recheck <folder>` re-checks it and prints the
line without calling the client again or appending to the log.

## Log format

One JSON object per line: `date` (UTC ISO 8601), `client`, `client_version`, `skill_commit` (the checkout's commit,
with `+dirty` when the skill folder has uncommitted changes), `first_action` (short text such as
`read SKILL.md`), `shell_calls`, `checks` (the four booleans above), `pass`, `wall_seconds`, and `reason` when a run
did not pass. Codex lines also carry `description_shown`: how many characters of the skill description Codex showed
the model in that run's workspace, from `codex debug prompt-input` before the run (`null` when it could not be read). A client that is missing, fails to start, or makes no tool call is logged with
`first_action: "not started"`.

The log is public. It holds no costs, token counts, file paths, user or host names, account IDs or session IDs; keep
it that way if you extend the runner.
