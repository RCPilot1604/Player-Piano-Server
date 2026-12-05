#!/usr/bin/env bash
set -euo pipefail

mode="${1:?Pass git or dir}"
target="${2:?Pass the scan target}"
case "$mode" in
  git)
    if [[ "$(git -C "$target" rev-parse --is-inside-work-tree 2>/dev/null)" != true ]]; then
      echo "::error::The Git scan target is not a working tree."
      exit 1
    fi ;;
  dir)
    if [[ ! -d "$target" ]]; then
      echo "::error::The directory scan target is missing."
      exit 1
    fi ;;
  *) echo "::error::Unknown scan mode."; exit 1 ;;
esac

version=8.30.1
case "$(uname -m)" in
  x86_64)
    architecture=x64
    checksum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
  aarch64)
    architecture=arm64
    checksum=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
  *) echo "::error::Unsupported Gitleaks architecture."; exit 1 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
asset="gitleaks_${version}_linux_$architecture.tar.gz"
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
if [[ "$mode" = git ]]; then
  options+=(--max-archive-depth=1 '--log-opts=--all --full-history -m')
fi

# Scanner output can contain file paths or surrounding text from untrusted commits.
if ! "$work/gitleaks" "$mode" "${options[@]}" "$target" >/dev/null 2>&1; then
  echo "::error::Gitleaks blocked this check. Reproduce locally with full redaction."
  exit 1
fi
