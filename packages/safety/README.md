# @parmanu/safety

A parmanu extension that refuses the tool calls that do lasting damage. Each refusal is one line the model reads, so it
can pick another way.

| Stops | Example |
| --- | --- |
| `rm -r` on a path outside the project, `~`, `$HOME` or a drive root | `rm -rf ../other`, `rm -rf ~/x` |
| reading or writing secret files | `.env`, `.env.local`, `*.pem`, `*.key`, `id_rsa`, a `.json` with an `api_key` or `token` field |
| a force push to the default branch | `git push -f origin main`, `git push --force-with-lease` while on main |

`.env.example` (and `.sample`, `.template`) stay readable, and `rm -rf dist` inside the project goes through.
`/safety` lists what it stopped this session.

```sh
anu install npm:@parmanu/safety
```
