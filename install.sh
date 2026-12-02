#!/usr/bin/env bash
# cortana installer for Linux and macOS.
#   curl -fsSL https://raw.githubusercontent.com/churnware/cortana/main/install.sh | bash
#
# Environment:
#   CORTANA_INSTALL_DIR  where the app goes          (default ~/.local/share/cortana)
#   CORTANA_REF          branch or tag to install    (default: the latest release)
#   CORTANA_ADD_TO_PATH  1 / 0 to skip the PATH prompt
set -euo pipefail

REPO="churnware/cortana"
REF="${CORTANA_REF:-}"
DIR="${CORTANA_INSTALL_DIR:-$HOME/.local/share/cortana}"
BIN="$DIR/bin"

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  B=$'\033[1m'; C=$'\033[36m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; D=$'\033[2m'; N=$'\033[0m'
else
  B=; C=; G=; Y=; R=; D=; N=
fi
step() { printf '  %s◆%s %s\n' "$C" "$N" "$*"; }
ok()   { printf '  %s●%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s▲%s %s\n' "$Y" "$N" "$*"; }
die()  { printf '  %s■%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

# The script itself arrives on stdin under `curl | bash`, so prompts read the terminal.
ask() {
  local reply
  if [ -r /dev/tty ]; then
    printf '  %s?%s %s [Y/n] ' "$B" "$N" "$1" >/dev/tty
    read -r reply </dev/tty || reply=
  else
    reply=n
  fi
  case "$reply" in [nN]*) return 1 ;; *) return 0 ;; esac
}

printf '\n  %scortana%s %sinstaller%s\n\n' "$B" "$N" "$D" "$N"

command -v curl >/dev/null || die "curl is required"
command -v tar >/dev/null || die "tar is required"

if ! command -v bun >/dev/null; then
  export PATH="$HOME/.bun/bin:$PATH"
  if ! command -v bun >/dev/null; then
    ask "Bun is not installed. Install it now (https://bun.sh)?" || die "cortana needs Bun: https://bun.sh"
    curl -fsSL https://bun.sh/install | bash >/dev/null
    command -v bun >/dev/null || die "Bun install failed"
  fi
fi
ok "Bun $(bun --version)"

if [ -z "$REF" ]; then
  REF="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null \
    | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n1)" || true
  [ -n "$REF" ] || { REF=main; warn "No release found; installing ${C}main${N}"; }
fi

step "Downloading $REPO@$REF"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" | tar -xz -C "$TMP" --strip-components=1
if [ -e "$DIR" ]; then
  grep -qs '"name": "cortana"' "$DIR/package.json" || die "$DIR exists and is not a cortana install; set CORTANA_INSTALL_DIR"
  rm -rf "$DIR"
fi
mkdir -p "$(dirname "$DIR")"
mv "$TMP" "$DIR"
trap - EXIT
# `cortana update` reads this to tell release installs from branch installs.
printf '{ "ref": "%s" }\n' "$REF" >"$DIR/install.json"

step "Installing dependencies"
(cd "$DIR" && bun install --production --silent)

mkdir -p "$BIN"
cat >"$BIN/cortana" <<EOF
#!/usr/bin/env sh
exec "$(command -v bun)" "$DIR/src/index.ts" "\$@"
EOF
chmod +x "$BIN/cortana"
ok "Installed to ${D}$DIR${N}"

case ":$PATH:" in
  *":$BIN:"*) ok "cortana is already on PATH" ;;
  *)
    case "${CORTANA_ADD_TO_PATH:-}" in
      1) add=1 ;; 0) add=0 ;; *) if ask "Add cortana to your PATH?"; then add=1; else add=0; fi ;;
    esac
    if [ "$add" = 1 ]; then
      case "$(basename "${SHELL:-sh}")" in
        zsh) RC="$HOME/.zshrc" ;; bash) RC="$HOME/.bashrc" ;; fish) RC="" ;; *) RC="$HOME/.profile" ;;
      esac
      if [ -z "$RC" ]; then
        fish -c "fish_add_path -U '$BIN'" && ok "Added to PATH (fish)"
      else
        grep -qsF "$BIN" "$RC" || printf '\n# cortana\nexport PATH="%s:$PATH"\n' "$BIN" >>"$RC"
        ok "Added to PATH in ${D}$RC${N}; open a new shell to use it"
      fi
    else
      warn "Not on PATH. Run it as ${C}$BIN/cortana${N}"
    fi
    ;;
esac

if ! command -v microsoft-edge >/dev/null && ! command -v microsoft-edge-stable >/dev/null && [ "$(uname)" != Darwin ]; then
  warn "Microsoft Edge not found. Install it, or set ${C}CORTANA_CHANNEL=chromium${N} and run"
  printf '      %s\n' "${C}cd $DIR && bunx playwright install chromium${N}"
fi

printf '\n  Next: %scortana login%s, then %scortana launch%s\n\n' "$C" "$N" "$C" "$N"
