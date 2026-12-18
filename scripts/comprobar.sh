#!/bin/bash
# Comprueba que los monitores externos se pueden controlar por DDC/CI sin contraseña.
ok=1
if ! command -v ddcutil >/dev/null; then
  echo "✗ Falta ddcutil. Instálalo con:  sudo apt install ddcutil"; exit 1
fi
if ! lsmod | grep -q '^i2c_dev' && [ ! -d /sys/class/i2c-dev ]; then
  echo "✗ El módulo i2c-dev no está cargado. Ejecuta:  sudo bash $(dirname "$0")/permisos-i2c.sh"; ok=0
fi
out=$(ddcutil detect --terse 2>&1)
n=$(grep -c '^Display ' <<<"$out")
if [ "$n" -gt 0 ]; then
  echo "✓ ddcutil ve $n monitor(es) con DDC/CI:"
  grep -E '^\s+Monitor:' <<<"$out" | sed 's/^ */    /'
else
  echo "✗ ddcutil no encontró monitores con DDC/CI."
  grep -qi 'permission' <<<"$out" && echo "  Parece un problema de permisos. Ejecuta:  sudo bash $(dirname "$0")/permisos-i2c.sh  y vuelve a entrar en la sesión."
  ok=0
fi
ls /sys/class/backlight 2>/dev/null | grep -q . && echo "✓ Pantalla interna: la controla GNOME (también sale en el panel)."
[ $ok = 1 ]
