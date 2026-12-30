#!/bin/sh
# Installs or upgrades Hearth on Linux with systemd:
#   curl -fsSL https://raw.githubusercontent.com/aortbals/hearth-blood/main/install.sh | sh
# Downloads the latest release, checks it against its published checksum, then runs
# `sudo hearth install`. Set HEARTH_URL to download from somewhere else.
set -eu

main() {
  base="${HEARTH_URL:-https://github.com/aortbals/hearth-blood/releases/latest/download}"
  [ "$(uname -s)" = Linux ] || fail "this script is for Linux; see the README for the Mac"
  case "$(uname -m)" in
    x86_64) file=hearth-linux-x64 ;;
    aarch64 | arm64) file=hearth-linux-arm64 ;;
    *) fail "there is no build for $(uname -m)" ;;
  esac
  for tool in curl sha256sum; do command -v "$tool" >/dev/null || fail "$tool is needed"; done
  sudo=
  [ "$(id -u)" = 0 ] || sudo=sudo

  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  curl -fsSL "$base/$file" -o "$dir/$file" || fail "could not download $base/$file"
  curl -fsSL "$base/SHA256SUMS" -o "$dir/SHA256SUMS" || fail "could not download the checksums"
  (cd "$dir" && grep " $file\$" SHA256SUMS | sha256sum -c - >/dev/null 2>&1) || fail "the download does not match its checksum"
  # Put it in place before running it: many servers let nothing run from /tmp.
  $sudo install -m 755 "$dir/$file" /usr/local/bin/hearth.new
  $sudo mv -f /usr/local/bin/hearth.new /usr/local/bin/hearth
  $sudo /usr/local/bin/hearth install
}

fail() {
  echo "install: $1" >&2
  exit 1
}

# Nothing runs until the whole script has arrived.
main
