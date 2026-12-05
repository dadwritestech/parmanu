---
name: go
description: Go tasks: go vet first, read the first error, then go test with -run to focus.
---

# Go playbook

Check: `go vet ./...` (it type-checks too). Tests: `go test ./...`, or `go test -run TestName ./...` for one.

## The loop

1. Run the check command above before you edit anything. If it fails on the untouched code, the toolchain or the stub is the problem: fix that first, or say so.
2. Read the test file whole before writing code. The tests are the spec: names, signatures, error types and messages must match them exactly.
3. After each edit run the check, then the tests. Read the **first** error only; later errors are often caused by it. Fix it and run again.
4. If the same syntax error comes back twice, stop patching: read the whole file and write it again in full, keeping the names and signatures the tests use.
5. Do not change the tests. Do not report done until the test command passes; say what still fails if it does not.

## Watch for

- Errors are values: return `(result, error)`; tests often compare `err.Error()` text or check `err != nil`.
- Table-driven tests print the failing case name; find that row in the table before changing code.
- An unused import or variable is a compile error, not a warning.
