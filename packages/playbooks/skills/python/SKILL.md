---
name: python
description: Python tasks: py_compile first, read the last line of the traceback, then pytest -x.
---

# Python playbook

Check: `python -m py_compile <file>`. Tests: `python -m pytest -q -x` (`-k name` for one).

## The loop

1. Run the check command above before you edit anything. If it fails on the untouched code, the toolchain or the stub is the problem: fix that first, or say so.
2. Read the test file whole before writing code. The tests are the spec: names, signatures, error types and messages must match them exactly.
3. After each edit run the check, then the tests. Read the **first** error only; later errors are often caused by it. Fix it and run again.
4. If the same syntax error comes back twice, stop patching: read the whole file and write it again in full, keeping the names and signatures the tests use.
5. Do not change the tests. Do not report done until the test command passes; say what still fails if it does not.

## Watch for

- `pytest.raises(ValueError, match=...)` checks the type and the message text.
- Mutable default arguments, `/` versus `//`, and names that shadow built-ins (`list`, `id`, `type`) cause quiet failures.
- In a traceback the last line is the error and the last frame in your file is where it happened.
