#!/usr/bin/env bash
set -euo pipefail

mode=$1
target=$2
version=8.30.1
case "$(uname -m)" in
  x86_64)
    arch=x64
    checksum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
  aarch64)
    arch=arm64
    checksum=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
  *) echo "::error::Unsupported Gitleaks architecture."; exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
asset="gitleaks_${version}_linux_$arch.tar.gz"
curl --disable --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --max-time 120 --output "$work/$asset" \
  "https://github.com/gitleaks/gitleaks/releases/download/v$version/$asset"
printf '%s  %s\n' "$checksum" "$work/$asset" | sha256sum --check --status
tar -xzf "$work/$asset" -C "$work" gitleaks
printf '[extend]\nuseDefault = true\n' > "$work/scanner.toml"
touch "$work/.gitleaksignore"
options=(
  --config "$work/scanner.toml" --gitleaks-ignore-path "$work/.gitleaksignore"
  --ignore-gitleaks-allow --redact=100 --max-decode-depth=2 --no-banner
)
case "$mode" in
  git) options+=(--max-archive-depth=1 '--log-opts=--all --full-history -m') ;;
  dir) ;;
  *) echo "::error::Unknown scan target."; exit 1 ;;
esac
if ! "$work/gitleaks" "$mode" "${options[@]}" "$target" >/dev/null 2>&1; then
  echo "::error::Gitleaks failed for $target. Reproduce locally with full redaction."
  exit 1
fi
