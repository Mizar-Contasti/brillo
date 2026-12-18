#!/bin/bash
# Quita la extensión Brillo. Tus monitores se quedan con el brillo que tengan.
set -eu
UUID=brillo@local
gnome-extensions disable "$UUID" 2>/dev/null || true
python3 - "$UUID" <<'PY'
import sys, ast, subprocess
uuid = sys.argv[1]
cur = ast.literal_eval(subprocess.check_output(['gsettings', 'get', 'org.gnome.shell', 'enabled-extensions'], text=True).replace('@as ', ''))
if uuid in cur:
    cur.remove(uuid)
    subprocess.check_call(['gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', str(cur)])
PY
rm -rf "$HOME/.local/share/gnome-shell/extensions/$UUID"
rm -f "$HOME/.local/bin/brillo" "$HOME/.local/share/applications/local.Brillo.desktop" "$HOME/.local/share/icons/hicolor/scalable/apps/local.Brillo.svg"
echo "Brillo desinstalado. Los ajustes guardados se borran con: dconf reset -f /org/gnome/shell/extensions/brillo-local/"
