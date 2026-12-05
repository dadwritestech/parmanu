#!/bin/bash
# Runs an exercise's tests on a writable copy of the read-only /work mount.
# Usage: anu-test <lang>
set -u
lang=${1:?usage: anu-test <lang>}
rm -rf /run/x && mkdir -p /run/x
tar -C /work --exclude=.git --exclude=.anu --exclude=node_modules --exclude=build --exclude=target --exclude=.gradle -cf - . | tar -C /run/x -xf -
cd /run/x
# C++ CMakeLists name the target after the directory, so build in /run/<exercise> (from <exercise>_test.cpp).
if [ "$lang" = cpp ]; then
  t=$(ls *_test.cpp 2>/dev/null | head -1)
  if [ -n "$t" ]; then mv /run/x "/run/${t%_test.cpp}" && cd "/run/${t%_test.cpp}"; fi
fi
case "$lang" in
  python) exec timeout 240 python3 -m pytest -rA -p no:cacheprovider ;;
  go) exec timeout 240 go test -v ./... ;;
  rust) exec timeout 240 cargo test --offline -- --include-ignored ;;
  javascript) ln -s /npm-install/node_modules node_modules && exec timeout 240 npm test --silent ;;
  java) exec timeout 240 gradle test --offline --no-daemon --console=plain ;;
  cpp) mkdir -p build && cd build && timeout 120 cmake -DEXERCISM_RUN_ALL_TESTS=1 -G "Unix Makefiles" .. && exec timeout 240 make ;;
  *) echo "anu-test: unknown language: $lang" >&2; exit 2 ;;
esac
