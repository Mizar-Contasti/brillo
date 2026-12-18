#!/bin/bash
# Solo hace falta si `comprobar.sh` dice que faltan permisos. Ejecútalo con sudo, en una terminal:
#   sudo bash scripts/permisos-i2c.sh
# Carga i2c-dev en cada arranque y da acceso a /dev/i2c-* al grupo i2c (y a tu usuario).
set -eu
[ "$(id -u)" = 0 ] || { echo "Ejecútalo con sudo."; exit 1; }
USER_REAL="${SUDO_USER:-}"
apt-get install -y ddcutil
echo i2c-dev > /etc/modules-load.d/i2c-dev.conf
modprobe i2c-dev
getent group i2c >/dev/null || groupadd --system i2c
[ -n "$USER_REAL" ] && usermod -aG i2c "$USER_REAL"
cat > /etc/udev/rules.d/60-brillo-i2c.rules <<'R'
KERNEL=="i2c-[0-9]*", SUBSYSTEM=="i2c-dev", GROUP="i2c", MODE="0660", TAG+="uaccess"
R
udevadm control --reload-rules
udevadm trigger --subsystem-match=i2c-dev
echo "Listo. Cierra sesión y vuelve a entrar para que cuente el grupo i2c."
