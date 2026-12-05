# @parmanu/playbooks

Six skills, one per language, written from what went wrong in parmanu's polyglot evals. Small models lose runs the same
few ways: they edit before the toolchain works, they chase the tenth compiler error instead of the first, and they patch
a file with broken syntax line by line until it is worse. Each playbook is the loop that avoids those.

| Skill | Check first | Tests |
| --- | --- | --- |
| `rust` | `cargo check` | `cargo test` |
| `go` | `go vet ./...` | `go test ./...` |
| `java` | `gradle compileJava` / `mvn -q compile` | `gradle test` / `mvn test` |
| `cpp` | `cmake --build build` | `ctest --test-dir build` |
| `python` | `python -m py_compile <file>` | `python -m pytest -q` |
| `javascript` | `node --check <file>` / `tsc --noEmit` | `npm test` |

```sh
anu install npm:@parmanu/playbooks
```

parmanu offers a skill when the task mentions its language; `/skills` lists them.
