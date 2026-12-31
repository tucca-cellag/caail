---
name: caail-install
description: Set up CAAIL for whichever agent is running: query it immediately with nothing installed, or install it into Claude Science (GitHub import), Claude Code (plugin marketplace), Cursor, Windsurf, or any assistant that can fetch a URL so it persists across sessions. Use when the user asks to use, set up or install CAAIL, or says "install CAAIL for me".
---

# Set up CAAIL

The Cellular Agriculture AI Library: a curated map of the AI and machine-learning work in
cellular agriculture. Papers classified by AI method against research area, plus the
software, databases and per-species datasets the field uses.

Everything is static JSON served over HTTPS from GitHub. **There is no account, no
authentication and no server to run.** CAAIL sets no rate limit of its own, and GitHub's
own limits apply. The fastest way to use CAAIL is therefore to fetch it, and installing is
only about not having to paste a URL again next time.

Two ways in. Take the first unless the user asked for the second.

## Use it now, with nothing installed

Fetch the manifest and answer from it. Nothing is written anywhere and nothing outlives the
conversation:

<https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/index.json>

It carries the corpus date, every endpoint, and counts each labelled with the population it
counted. Every endpoint under it is a plain GET returning JSON.

For which endpoint answers which question, read the query guide:

<https://raw.githubusercontent.com/tucca-cellag/caail/main/plugin/skills/caail/SKILL.md>

That is the whole zero-install path. Stop here unless the reader wants CAAIL available in
future sessions without pasting a URL.

## Keep it for future sessions

Installing changes nothing about how CAAIL works: it adds no dependency, no service and no
credential. It only puts the query guide where the agent will load it again next time.

## Step 1: work out which client you are in

Do not ask the user to tell you. Determine it, then confirm what you are about to do.

| Signal | Client | Path |
| --- | --- | --- |
| You are running inside Claude Science | **Claude Science** | Path D |
| `claude` CLI is on PATH, or you are Claude Code | **Claude Code** | Path A |
| Cursor, Windsurf, Cline, Zed or similar IDE agent | **IDE agent** | Path B |
| Browser assistant with no shell | **No shell** | Path C |

**Check Claude Science first, and note it is the one row with no shell test.** Every other
row here is settled by looking at the machine. This one is settled by knowing what you are:
if you are running inside Claude Science you have been told so in your own context, and if
you are not certain that you are, then you are not. Inventing a probe would be worse than
saying that plainly, so this row says it.

**If you are in Claude Science, do not run the `claude --version` test below.** It is not a
safe no-op there. Claude Science has a shell and a filesystem, so the test can succeed, and
a success routes you to Path A, whose two commands then run the Claude Code CLI happily and
install into Claude Code's plugin config: a product Claude Science never reads. You would
report a successful install of something that is not there. Falling through to Path B is
the same failure with a project rules file instead.

Otherwise, if a shell is available, `claude --version` settles Path A. If it fails or the
command does not exist, you are not in Claude Code — go to Path B.

## Path A — Claude Code (plugin marketplace)

Two commands. Run them, then report what each printed:

```bash
claude plugin marketplace add tucca-cellag/caail
claude plugin install caail@caail
```

`marketplace add` may report that the marketplace is already present. That is not an
error; continue to `install`.

Verify with `claude plugin list` and confirm `caail` appears. The plugin adds one short
skill to the context of every session.

## Path B — IDE agents (Cursor, Windsurf, Cline, …)

These do not implement Claude Code's plugin marketplace, so the two commands above will
fail. Install the skill file instead.

1. Fetch <https://raw.githubusercontent.com/tucca-cellag/caail/main/plugin/skills/caail/SKILL.md>
2. Work out where the client loads project rules from: `.cursor/rules/caail.md` for
   Cursor, `.windsurfrules` for Windsurf, `AGENTS.md` or `CLAUDE.md` for agents that read
   those. If you are unsure which the client uses, ask rather than guess: writing to the
   wrong file leaves the user believing CAAIL is installed when it is not.
3. **Name the file you intend to write and get the user's agreement before writing it.**
   Every one of these paths lives in the user's own repository, and `AGENTS.md` and
   `CLAUDE.md` in particular are usually tracked, shared with collaborators, and already
   full of instructions they wrote themselves. Appending to one is a change to their
   project, not a step in your install. Ask first rather than writing and reporting after.
4. Append; never overwrite. Then say exactly what you added and to which file.

## Path C — no shell (browser assistants)

Nothing can be installed from inside the conversation. Tell the user plainly:

- **claude.ai** — download the skill file and upload it under
  Settings → Customize → Skills → Add → Upload skill. The web app installs skills by
  file upload, not by URL.
- **Anything else** — CAAIL can still be used for the current conversation by fetching
  the skill directly. It will not carry over to a new chat.

## Path D — Claude Science (import from GitHub)

**You cannot do this one yourself.** It is a settings action in the Claude Science UI, so
your job is to tell the user exactly where to go and what to expect, then confirm with
Step 2 once they say it is done.

> Settings → Skills → Add skill → Import from GitHub
>
> Paste `tucca-cellag/caail`, press **Preview**, then **Import**.

Four things to tell them, because none is visible in that dialog:

- **It imports more than the query skill.** `caail` answers questions from the library;
  `caail-contribute` offers to suggest a resource back when the library does not hold it.
  Preview lists both with a checkbox each, so either can be unticked. They are separate
  marketplace entries precisely so that taking the second one is its own choice.
- **It pins to the commit you import and never updates itself.** There is a
  *Check for updates* button and no background refresh. This matters more for CAAIL than
  for a static skill, because the query guide restates corpus counts that move.
- **Skills attach per agent.** The import attaches to the default agent. If they also use
  the Reviewer, it needs attaching by hand under *Attach to agent*, and a reviewer without
  CAAIL cannot check a cell-ag claim against the library.
- **It is gated.** Beta, macOS or Linux, on a Pro, Max, Team or Enterprise plan. On Team
  and Enterprise an administrator can disable custom skills outright, in which case this
  path is unavailable and the zero-install route above is the answer.

Preview names the path it resolved: it should read **marketplace manifest**, which is what
limits the import to CAAIL's public skills. If it ever says otherwise, stop and report it
rather than importing.

No count is written here on purpose, and the button's own label is the reason: it reads
"Import N skills" for whatever the marketplace currently carries, so a number typed here
would one day contradict the dialog the reader is looking at. Read it off the screen.

## Step 2: confirm it works

Ask your agent something only CAAIL's corpus can answer, not general knowledge:

> Which AI methods has CAAIL indexed for scaffolding, and which method cells are empty?

A correct answer names specific method rows and reports the empty ones with the scope
caveat attached. An answer that lists plausible-sounding papers without citing reference
ids means the skill did not load.

## Rules

- **CAAIL is beta; placements are being re-verified.** The inventory, topic tags and
  per-item metadata are solid, and a method × area placement is a substantive claim about
  the paper; report it as one. Re-verification against full texts can still change a
  placement. Where one is off it is typically a closely related cell rather than a paper
  that does not belong, though re-verification has taken some papers out of the matrix.
  Cite the paper itself. `matrix.json` carries the beta status as `status` and the placement
  caveat as `placementNote`.
  Empty cells instead carry `scope`, and that caveat is much stronger: absence in CAAIL is
  not evidence that no such work exists.
- **Never claim an install succeeded without verifying it.** Run the check in Step 2, or
  say explicitly that you could not verify.
- **Do not modify a config file you did not read first, and do not write to a tracked one
  without asking.** Several of these paths are shared with the user's own rules and are
  committed to their repository, so an unprompted edit lands in their next diff.
- The endpoint URLs in this guide are on `raw.githubusercontent.com`, not on the CAAIL
  site, which serves the same files. Code execution commonly defaults to allowing package
  managers only, which covers GitHub but not the site, and on Team and Enterprise plans
  only an organisation owner can widen that.
