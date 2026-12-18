#!/bin/bash
# Prueba la extensión en un GNOME Shell aparte e invisible (no toca tu escritorio, pero SÍ
# cambia el brillo real de tus monitores durante unos segundos y lo deja como estaba).
# Uso: bash scripts/probar-shell.sh  → resultados y capturas en /tmp/brillo-prueba-$USER
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -z "${BRILLO_INNER:-}" ]; then
  RUN="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/brillo-prueba"
  OUT="${BRILLO_TEST_OUT:-/tmp/brillo-prueba-$USER}"
  rm -rf "$RUN" "$OUT"; mkdir -p -m 700 "$RUN/servicios" "$RUN/rt" "$RUN/data/gnome-shell/extensions" "$RUN/config/glib-2.0/settings" "$OUT"
  # Copias de las extensiones y ajustes propios (keyfile): nada de tu dconf real.
  cp -r "$ROOT/extension/brillo@local" "$RUN/data/gnome-shell/extensions/"
  glib-compile-schemas "$RUN/data/gnome-shell/extensions/brillo@local/schemas"
  cp -r "$ROOT/scripts/prueba-shell/brillo-test@local" "$RUN/data/gnome-shell/extensions/"
  cat > "$RUN/config/glib-2.0/settings/keyfile" <<K
[org/gnome/shell]
enabled-extensions=['brillo@local', 'brillo-test@local']
disable-user-extensions=false
welcome-dialog-last-shown-version='999'
K
  # Bus de accesibilidad privado y servicios de la sesión real bloqueados (ver desktop-control).
  printf '[D-BUS Service]\nName=org.a11y.Bus\nExec=/usr/bin/env XDG_RUNTIME_DIR=%s/rt /usr/libexec/at-spi-bus-launcher\n' "$RUN" > "$RUN/servicios/org.a11y.Bus.service"
  for name in org.freedesktop.secrets org.gnome.keyring org.freedesktop.portal.Desktop org.freedesktop.portal.Documents \
      org.freedesktop.impl.portal.PermissionStore org.freedesktop.impl.portal.desktop.gnome org.freedesktop.impl.portal.desktop.gtk \
      org.freedesktop.LocalSearch3 org.freedesktop.Tracker3.Miner.Files org.gnome.evolution.dataserver.Sources5 \
      org.gnome.evolution.dataserver.Calendar8 org.gnome.evolution.dataserver.AddressBook10 org.gnome.Shell.CalendarServer \
      ca.desrt.dconf org.freedesktop.systemd1 org.gtk.vfs.Daemon org.gtk.vfs.Metadata; do
    printf '[D-BUS Service]\nName=%s\nExec=/bin/false\n' "$name" > "$RUN/servicios/$name.service"
  done
  cat > "$RUN/bus.conf" <<B
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><keep_umask/><listen>unix:dir=$RUN</listen><auth>EXTERNAL</auth>
<servicedir>$RUN/servicios</servicedir><standard_session_servicedirs/>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>
B
  export BRILLO_INNER=1 BRILLO_TEST_OUT="$OUT" BRILLO_RUN="$RUN"
  unset WAYLAND_DISPLAY DISPLAY
  exec dbus-run-session --config-file="$RUN/bus.conf" -- bash "$ROOT/scripts/probar-shell.sh" "$@"
fi
export GIO_USE_VFS=local XDG_DATA_HOME="$BRILLO_RUN/data" XDG_CONFIG_HOME="$BRILLO_RUN/config" GSETTINGS_BACKEND=keyfile
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x1000 --wayland-display=brillo-prueba-wl >"$BRILLO_TEST_OUT/shell.log" 2>&1 &
PID=$!
for _ in $(seq 1 240); do [ -f "$BRILLO_TEST_OUT/fin" ] && break; sleep 1; done
kill $PID 2>/dev/null; wait $PID 2>/dev/null
cat "$BRILLO_TEST_OUT/resultado.txt" 2>/dev/null || { echo "Sin resultado; mira $BRILLO_TEST_OUT/shell.log"; exit 1; }
grep -q '^Todo bien' "$BRILLO_TEST_OUT/resultado.txt"
