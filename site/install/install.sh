#!/bin/sh
# Installs parmanu's prebuilt anu binary from npm, without needing node or npm.
#   curl -fsSL https://parmanu.dev/install.sh | sh
# PARMANU_VERSION picks a version (default: latest); PARMANU_BIN_DIR the install folder (default: ~/.local/bin).
set -eu

REGISTRY="${PARMANU_REGISTRY:-https://registry.npmjs.org}"
VERSION="${PARMANU_VERSION:-latest}"
BIN_DIR="${PARMANU_BIN_DIR:-$HOME/.local/bin}"

fail() { echo "parmanu: $*" >&2; exit 1; }

os="${PARMANU_OS:-$(uname -s)}"
arch="${PARMANU_ARCH:-$(uname -m)}"
unsupported="no prebuilt binary for $os $arch. On Windows use: irm https://parmanu.dev/install.ps1 | iex. Anywhere with node: npm i -g parmanu"

case "$os" in
  Linux) plat=linux ;;
  Darwin) plat=darwin ;;
  *) fail "$unsupported" ;;
esac
case "$arch" in
  x86_64 | amd64) cpu=x64 ;;
  aarch64 | arm64) cpu=arm64 ;;
  *) fail "$unsupported" ;;
esac

# An x64 shell under Rosetta still gets the native arm64 build.
if [ "$plat" = darwin ] && [ "$cpu" = x64 ] && [ -z "${PARMANU_ARCH:-}" ] &&
  [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  cpu=arm64
fi

musl=""
if [ "$plat" = linux ]; then
  libc="${PARMANU_LIBC:-}"
  if [ -z "$libc" ]; then
    if ls /lib/ld-musl-* >/dev/null 2>&1 || (ldd --version 2>&1 | grep -qi musl); then libc=musl; else libc=glibc; fi
  fi
  [ "$libc" = musl ] && musl="-musl"
fi

target="$plat-$cpu$musl"
manifest="$(curl -fsSL "$REGISTRY/@parmanu%2fcli-$target/$VERSION")" ||
  fail "could not read @parmanu/cli-$target@$VERSION from $REGISTRY"

# The manifest is one line of JSON; these fields hold no quotes.
json_field() { printf '%s' "$manifest" | tr -d '\n' | sed -n "s/.*\"$1\" *: *\"\\([^\"]*\\)\".*/\\1/p"; }
got_version="$(json_field version)"
tarball="$(json_field tarball)"
integrity="$(json_field integrity)"
[ -n "$tarball" ] && [ -n "$integrity" ] || fail "the registry answer for @parmanu/cli-$target has no tarball"

if [ -n "${PARMANU_DRY_RUN:-}" ]; then
  echo "target=$target"
  echo "version=$got_version"
  echo "tarball=$tarball"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$tarball" -o "$tmp/p.tgz" || fail "download failed: $tarball"

# npm's integrity is sha512-<base64 digest>.
want="${integrity#sha512-}"
if command -v openssl >/dev/null 2>&1; then
  have="$(openssl dgst -sha512 -binary "$tmp/p.tgz" | openssl base64 -A)"
else
  want="$(printf '%s' "$want" | base64 -d | od -An -tx1 | tr -d ' \n')"
  have="$( (sha512sum "$tmp/p.tgz" 2>/dev/null || shasum -a 512 "$tmp/p.tgz") | cut -d' ' -f1)"
fi
[ "$have" = "$want" ] || fail "integrity check failed for $tarball; nothing was installed"

tar -xzf "$tmp/p.tgz" -C "$tmp"
[ -f "$tmp/package/bin/anu" ] || fail "the package holds no bin/anu"

mkdir -p "$BIN_DIR"
cp "$tmp/package/bin/anu" "$BIN_DIR/anu.new"
chmod +x "$BIN_DIR/anu.new"
mv -f "$BIN_DIR/anu.new" "$BIN_DIR/anu"
ln -sf anu "$BIN_DIR/parmanu" 2>/dev/null || cp "$BIN_DIR/anu" "$BIN_DIR/parmanu"

echo "installed parmanu $got_version ($target) to $BIN_DIR"
case ":$PATH:" in
  *":$BIN_DIR:"*) echo "run: anu" ;;
  *) echo "$BIN_DIR is not on your PATH: add it (for example, export PATH=\"$BIN_DIR:\$PATH\" in your shell profile), or run $BIN_DIR/anu directly." ;;
esac
