# Packages

A package bundles skills, prompt templates, extensions, themes and hooks so you can install them in one step. parmanu
installs its own packages and Claude Code plugins, and reads Claude Code marketplaces.

## Install

```sh
anu install ./my-kit                  # a folder on disk, read in place
anu install github:acme/review-kit    # a GitHub repo, cloned
anu install git:https://example.com/kit.git
anu install npm:@acme/parmanu-kit       # an npm package
anu install fmt@acme                  # a plugin from a marketplace you added
```

- `anu list` shows what is installed, global and this project's.
- `anu update [name]` pulls git packages and updates npm ones. A folder package is read in place and needs no update.
- `anu remove <name>` removes a package. A folder package's files are left where they are.

Packages install into `~/.anu` (`$ANU_HOME`) and load in every chat, except with `--no-global`. Add `-l` to install into this project's
`.anu/packages.json` instead. A project's packages load only once you trust the project (`anu trust`), and they load
before the global ones.

## Marketplaces

A Claude Code marketplace is a folder or repo with `.claude-plugin/marketplace.json` listing plugins.

```sh
anu marketplace add github:acme/plugins
anu marketplace list                  # every plugin, as plugin@marketplace
anu marketplace update [name]
anu marketplace remove <name>
```

A plugin's `source` can be a path, a git repo, or an npm package: `{ "source": "npm", "package": "@acme/kit",
"version": "^1.2" }` installs as `npm:@acme/kit@^1.2`.

## Official packages

parmanu's own marketplace lists the packages the parmanu project keeps:

| Package | What it does |
| --- | --- |
| `@parmanu/safety` | blocks `rm -r` outside the project, reads of secret files (`.env`, keys, JSON with tokens), and force pushes to the default branch; `/safety` lists what it stopped |
| `@parmanu/playbooks` | skills for Rust, Go, Java, C++, Python and JavaScript: the check command, the fix loop, the usual traps |
| `@parmanu/llamaforge` | `/models`, `/load` and `/unload` for a LlamaForge router; the key comes from `LLAMAFORGE_API_KEY` or LlamaForge's config and is never shown |

```sh
anu install npm:@parmanu/safety
anu install npm:@parmanu/playbooks
```

The [parmanu repo](https://github.com/dadwritestech/parmanu)'s `.claude-plugin/marketplace.json` lists the same three:

```sh
anu marketplace add github:dadwritestech/parmanu
anu install safety@parmanu
```

## Write your own

```sh
npm create parmanu-package my-kit -- --kind extension    # or skill, theme, hook
cd my-kit && bun test && anu install .
```

The new package has the resource, a README and a test that passes. Publish it with `npm publish --access public`
and add the `parmanu-package` keyword so people can find it.

## What loads from a package

A Claude Code plugin (it has `.claude-plugin/plugin.json`):

| Plugin part | In parmanu |
| --- | --- |
| `commands/*.md` | prompt templates |
| `skills/<name>/SKILL.md` | skills |
| `hooks/hooks.json` | hooks, with `${CLAUDE_PLUGIN_ROOT}` set to the plugin's folder |
| `agents/*.md` | [subagents](agents.md) |

A parmanu package names its parts under a `"parmanu"` key in `package.json` (a `"pi"` key is read too):

```json
{ "name": "my-kit", "parmanu": { "skills": ["skills"], "prompts": ["prompts"], "extensions": ["extensions"], "themes": ["themes"] } }
```

Without that key parmanu looks for the folders `skills/`, `prompts/`, `extensions/` and `themes/`.

Your own skills and prompts in `~/.anu` and `.anu` win over a package's when the names clash. `--no-extensions`
skips package extensions too, and `--no-hooks` skips package hooks.
