# create-parmanu-package

Writes a new parmanu package with one resource, a README and a test that passes.

```sh
npm create parmanu-package my-kit -- --kind extension
bunx create-parmanu-package my-kit --kind skill
```

`--kind` is `skill`, `extension` (the default), `theme` or `hook`. `--name @you/my-kit` sets the npm name (default: the
folder name). Then `cd my-kit && bun test && anu install .`
