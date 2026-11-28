#!/bin/bash
# Double-click to import new bank texts (Telebirr, CBE, BOA) into FamilyCFO.
# Reads them from Messages on this Mac, shows what it found, saves on Enter.
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
cd "$(dirname "$(readlink "$0" || echo "$0")")/.." || exit 1

APP_URL="https://familycfo.lovable.app/inbox"
CONFIG_DIR="$HOME/.config/familycfo"
CONFIG="$CONFIG_DIR/sync.json"

echo "FamilyCFO — import bank texts"
echo "-----------------------------"

# One-time setup: which account, and its password kept in this Mac's Keychain.
if [ ! -f "$CONFIG" ]; then
  read -r -p "Your FamilyCFO email: " EMAIL
  mkdir -p "$CONFIG_DIR"
  printf '{"email": "%s"}\n' "$EMAIL" > "$CONFIG"
fi
EMAIL=$(sed -n 's/.*"email"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$CONFIG")

if ! security find-generic-password -s familycfo-sync -a "$EMAIL" >/dev/null 2>&1; then
  echo "First time only: type your FamilyCFO password for $EMAIL."
  echo "It is stored in this Mac's Keychain and nowhere else. Nothing shows while you type."
  security add-generic-password -s familycfo-sync -a "$EMAIL" -w || exit 1
fi

node --experimental-strip-types --no-warnings scripts/sms-sync.ts --confirm "$@"
status=$?

if [ $status -eq 2 ]; then
  echo
  echo "Opening the setting now: turn ON 'Terminal' in the list, then double-click this icon again."
  open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
elif [ $status -eq 3 ]; then
  echo
  echo "That password did not work, so it was removed. Double-click this icon again to retype it."
  security delete-generic-password -s familycfo-sync -a "$EMAIL" >/dev/null 2>&1
elif [ $status -eq 0 ]; then
  open "$APP_URL"
fi

echo
read -r -n 1 -p "Press any key to close."
