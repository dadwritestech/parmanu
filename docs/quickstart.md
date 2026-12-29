# Quickstart

## Start a chat

Run `anu` in your project directory. parmanu treats the directory you start it in as the project: it reads, edits and
runs commands there.

```
cd my-project
parmanu
```

Type a message and press Enter. parmanu works on it as one turn: it reads files, edits them, checks its work, and
streams its answer. When the turn ends, type a follow-up. The follow-up goes into the same conversation, so parmanu
remembers what it already did.

When you leave, parmanu prints the last answer and the session's run id. `/resume <run id>` in a later chat picks it
up again.

## Keys

| Key | What it does |
|---|---|
| Enter | send the message |
| Shift+Enter | new line |
| Esc | stop the running turn (kills the commands it started) |
| Ctrl+C | stop the running turn; clear the box; twice on an empty box to quit |
| Ctrl+D | quit (on an empty box) |
| Tab | complete a `/command` or an `@file` |
| Ctrl+O | show or hide tool output in full |
| Mouse wheel, PageUp / PageDown, Shift+Up / Shift+Down | scroll (hold Shift to select text with the mouse) |
| Up / Down | earlier messages (history is kept in `~/.anu/history.jsonl`) |

Type `@` and part of a file name, then press Tab, to put a project file's path in your message.

## Commands

| Command | What it does |
|---|---|
| `/help` | commands and keys |
| `/model [name]` | switch model (without a name: pick from the server's list) |
| `/resume [run id]` | continue an earlier session |
| `/new` (`/clear`) | start a new session |
| `/session` | this session: run id, model, files |
| `/ledger` | this session's progress log |
| `/settings`, `/settings set <key> <value>` | show or change settings |
| `/quit` (`/exit`) | leave parmanu |

## Skills and prompt templates

A **skill** is a folder with a `SKILL.md` file in it. parmanu lists skills to the model, which reads one when the task
matches its description; `/skill:<name> <message>` uses one directly.

```
~/.anu/skills/<name>/SKILL.md         # every project (ANU_HOME moves ~/.anu)
<project>/.anu/skills/<name>/SKILL.md # this project, after `anu trust`
<project>/.claude/skills/<name>/SKILL.md, .agents/skills/..., .pi/skills/...   # read too
```

`SKILL.md` starts with frontmatter; the body is the instructions:

```
---
name: api-design
description: Rules for designing HTTP APIs in this project. Use when adding or changing an endpoint.
---
Use plural nouns for collections. ...
```

The name is lowercase letters, digits and dashes (it defaults to the folder's name). A file directly in `.anu/`
(such as `.anu/api-design.md`) is not a skill; it has to be `skills/<name>/SKILL.md`.

A **prompt template** is a Markdown file in `~/.anu/prompts/` or, after `anu trust`, `<project>/.anu/prompts/`.
`review.md` becomes `/review`. Its frontmatter may hold a `description`; in the body `$1`..`$9` are the arguments,
`$@` or `$ARGUMENTS` all of them, `${1:-default}` an argument with a default, and `${@:2}` the arguments from the
second on.

## Without the chat

- `anu -p "<task>"` does one headless run with your settings, prints the answer and exits. With a 27B to 35B model on an
  existing project, turn on the [recommended switches](settings.md#for-a-27b-to-35b-model-in-an-existing-project) first.
- `anu ledger [run id]` shows a run's progress log.
- `anu libindex build|status|clear` manages the library index. The index lists the names your project's libraries
  export (Java, Rust, Go, Python, JavaScript, C++), so the model checks an API before it calls it. parmanu builds the index
  on its own the first time it needs it; `build` builds it ahead of time.
