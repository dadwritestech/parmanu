---
name: rust
description: Rust tasks: cargo check first, read the first compiler error and its help lines, then cargo test.
---

# Rust playbook

Check: `cargo check` (add `--tests` to type-check the tests too). Tests: `cargo test`; with `-- --include-ignored` when the task says so.

## The loop

1. Run the check command above before you edit anything. If it fails on the untouched code, the toolchain or the stub is the problem: fix that first, or say so.
2. Read the test file whole before writing code. The tests are the spec: names, signatures, error types and messages must match them exactly.
3. After each edit run the check, then the tests. Read the **first** error only; later errors are often caused by it. Fix it and run again.
4. If the same syntax error comes back twice, stop patching: read the whole file and write it again in full, keeping the names and signatures the tests use.
5. Do not change the tests. Do not report done until the test command passes; say what still fails if it does not.

## Watch for

- The compiler usually says exactly what to change ("expected `&str`, found `String`", "borrowed value does not live long enough"). Apply its `help:` line before inventing a fix.
- Tests compare exact `Err` variants and payloads: the enum must match the test, variant for variant.
- `#[ignore]`d tests count when the task command passes `--include-ignored`.
