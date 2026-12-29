# Security policy

## Supported versions

Fixes go into the latest version on npm. Older versions don't get separate fixes, so update first: `npm install -g parmanu@latest`.

## Reporting a vulnerability

Don't open a public issue. Report it privately through **Security → [Report a vulnerability](https://github.com/dadwritestech/parmanu/security/advisories/new)**.

Please include:

- the output of `anu --version`, and your operating system
- the steps to reproduce it, as small as you can make them
- what an attacker gains, and what they need first
- the permission mode, and whether the project was trusted (`anu trust`)

Remove API keys and private code from logs and ledgers before you attach them.

parmanu is maintained by one person, so there is no guaranteed response time. Please keep the details private until a fix is released. You will be credited in the advisory if you want to be.

## What counts

parmanu runs commands and edits files on your computer. In the default permission mode, `auto`, tools run without asking (see [permissions](docs/permissions.md)). A model doing something harmful in that mode is a risk of the mode, not a vulnerability by itself.

These are vulnerabilities:

- a tool call that gets past a deny rule, an ask rule or plan mode
- a project's models, skills, extensions or hooks loading before the project is trusted, where the docs say trust is needed
- an API key or token written to a log, a ledger, or sent to the wrong server
- a problem in the published npm packages or the install

Extensions, hooks, packages and MCP servers you install run with your permissions. Report a problem in one of them to its author, unless parmanu is the cause.
