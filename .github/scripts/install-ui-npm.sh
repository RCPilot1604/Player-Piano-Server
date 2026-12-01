#!/usr/bin/env bash
set -euo pipefail

target="${1:?Pass a new installation directory}"
version=11.21.3
checksum=e427fe8c4f9772d6e11ffce338ea970be8adcbb79e73f4e4938425dfcb5feb0fb586da76c183c7984e1cd51d44b370d8db6ec0735e3e48bae5609c2406271b4e

mkdir -m 700 -- "$target"
archive="$target/npm.tgz"
curl --disable --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --max-time 120 --output "$archive" "https://registry.npmjs.org/npm/-/npm-$version.tgz"
printf '%s  %s\n' "$checksum" "$archive" | sha512sum --check --status
tar -xzf "$archive" -C "$target" --strip-components=1
rm -- "$archive"
test "$(node "$target/bin/npm-cli.js" --version)" = "$version"
