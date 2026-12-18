#!/bin/bash
# Instala la extensión Brillo para tu usuario. No pide contraseña.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UUID=brillo@local
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

command -v ddcutil >/dev/null || echo "Aviso: falta ddcutil (sudo apt install ddcutil). Sin él solo se controla la pantalla interna."

mkdir -p "$DEST"
rm -rf "${DEST:?}"/*
cp -r "$ROOT/extension/$UUID/." "$DEST/"
glib-compile-schemas "$DEST/schemas"

# La aplicación «Brillo» (aparece al buscarla en Actividades / Mostrar aplicaciones).
mkdir -p "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/scalable/apps"
cp "$ROOT/icons/local.Brillo.svg" "$HOME/.local/share/icons/hicolor/scalable/apps/"
mkdir -p "$HOME/.local/share/icons/hicolor/symbolic/apps"
cp "$ROOT/icons/local.Brillo-symbolic.svg" "$HOME/.local/share/icons/hicolor/symbolic/apps/"
sed "s|@APP@|$DEST/app.js|" "$ROOT/data/local.Brillo.desktop.in" > "$HOME/.local/share/applications/local.Brillo.desktop"
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true

# Orden «brillo» para la terminal
mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\nexec gjs -m "%s/cli.js" "$@"\n' "$DEST" > "$HOME/.local/bin/brillo"
chmod +x "$HOME/.local/bin/brillo"
gtk-update-icon-cache -q -t "$HOME/.local/share/icons/hicolor" 2>/dev/null || true

# Activarla (si GNOME Shell aún no la conoce, se añade a la lista y carga al volver a entrar).
if ! gnome-extensions enable "$UUID" 2>/dev/null; then
  python3 - "$UUID" <<'PY'
import sys, ast, subprocess
uuid = sys.argv[1]
cur = ast.literal_eval(subprocess.check_output(['gsettings', 'get', 'org.gnome.shell', 'enabled-extensions'], text=True).replace('@as ', ''))
if uuid not in cur:
    cur.append(uuid)
    subprocess.check_call(['gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', str(cur)])
PY
  echo "Instalada. Cierra sesión y vuelve a entrar para que aparezca el icono."
else
  echo "Instalada y activada."
fi
bash "$ROOT/scripts/comprobar.sh" || true
