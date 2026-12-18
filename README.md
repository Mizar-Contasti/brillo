# Brillo

Controla el **brillo y el contraste** de **todas tus pantallas**, al estilo de Twinkle Tray en Windows. Funciona con monitores externos (por **DDC/CI**) y con la pantalla interna de un portátil.

Tiene dos partes que comparten los mismos ajustes:

- **La aplicación «Brillo»**: búscala en *Actividades* (tecla Super) escribiendo «Brillo». Tiene dos pestañas:
  - **Básico**: brillo y contraste de cada monitor y de todos, **perfiles**, **filtro de luz azul**, horario y atajos, y el botón para **apagar las pantallas** (arriba).
  - **Avanzado**: por monitor, **entrada** (HDMI, DisplayPort…), **volumen** de sus altavoces, **modo de color** y **rojo, verde y azul**; **bajar el brillo al no usar el equipo**; enlaces a todos los ajustes y la **orden `brillo`** para la terminal.

  En el menú ☰ están los **Ajustes** (Ctrl+,). Sigue el **modo claro u oscuro** y el **color de acento** del sistema.
- **El sol en la barra superior**, para tenerlo siempre a mano aunque cierres la ventana (es una extensión de GNOME y aparece después de volver a entrar en la sesión; la app avisa con una franja y un botón «Cerrar sesión» mientras no esté activo).

Lo que hace:

- **Icono del sol** arriba a la derecha. Al pulsarlo se abre un panel con un control para cada monitor, con su nombre.
- **«Todas las pantallas»**: un control que mueve todas a la vez.
- **Filtro de luz azul**: encenderlo, elegir cuándo (siempre, del atardecer al amanecer u horario propio) y su **intensidad** en %. Usa la Luz nocturna de GNOME, que tiñe todas las pantallas a la vez.
- **Contraste** de cada monitor y de todos a la vez (si el monitor lo admite por DDC/CI). Se puede ocultar en Ajustes.
- **Botón de cadena**: con él activado, al mover el control de una pantalla las demás se ponen igual.
- **Rueda del ratón** (opcional, en Ajustes → General): girarla sobre el sol o sobre un control cambia el brillo sin hacer clic. Viene apagada: así la rueda solo mueve la página y no cambias el brillo sin querer.
- **Al minimizar** la ventana, se esconde en el sol de la barra superior en vez de quedarse en el dock. **Abrir al iniciar sesión**: opción en Ajustes → General.
- **Atajos de teclado** (se pueden cambiar en Ajustes):

  | Atajo | Qué hace |
  |---|---|
  | `Super + Alt + RePág` | Sube el brillo de todas las pantallas |
  | `Super + Alt + AvPág` | Baja el brillo de todas las pantallas |
  | `Mayús + Super + Alt + RePág` | Sube el brillo de la pantalla donde está el ratón |
  | `Mayús + Super + Alt + AvPág` | Baja el brillo de la pantalla donde está el ratón |
  | `Ctrl + Super + Alt + RePág / AvPág` | Sube o baja el contraste |
  | `Super + Alt + N` | Enciende o apaga el filtro de luz azul |
  | `Super + Alt + Inicio / Fin` | Más o menos filtro de luz azul |
  | `Super + Alt + P` | Pasa al siguiente perfil |
  | `Super + Alt + O` | Apaga las pantallas |

- **Perfiles** de un clic (Día, Noche, Lectura, Película, o los tuyos): brillo, contraste y filtro de golpe. En la app y en el panel del sol.
- **Apagar las pantallas** con un botón o un atajo; se encienden al mover el ratón.
- **Bajar el brillo al no usar el equipo** (opcional), y devolverlo al volver. No lo hace con un vídeo a pantalla completa.
- **Horario** (opcional): eliges horas y niveles, fijos o **según el amanecer y el atardecer** de tu zona (por ejemplo 80 % al amanecer, 55 % al atardecer y 35 % a las 22:30). Si activas «Incluir el filtro de luz azul», cada hora fija también la intensidad del filtro (0 % = apagado). El cambio se hace **poco a poco**, en los minutos que elijas.
- **Por monitor**: cambiarle el nombre, ocultarlo, o fijar su brillo real mínimo y máximo para igualar monitores que brillan distinto.
- **Arranca sola** con la sesión, porque es una extensión de GNOME.
- **Orden `brillo` para la terminal**: `brillo` (ver niveles), `brillo 60`, `brillo +10`, `brillo 40 --pantalla 2`, `brillo contraste 70`, `brillo filtro 50` (u `on`/`off`), `brillo perfil Noche`, `brillo apagar`. `brillo ayuda` lo explica todo.

Probado en Ubuntu 26.04 (GNOME 50, Wayland) con una tarjeta NVIDIA y dos monitores: HP 22fw y Acer SB242Y.

## Instalar

```bash
git clone https://github.com/Mizar-Contasti/brillo.git
cd brillo
bash scripts/instalar.sh
```

Necesita Ubuntu 24.10 o más nuevo (GNOME 48–50) con `ddcutil` (`sudo apt install ddcutil`) para los monitores externos.

La aplicación **Brillo** ya se puede abrir al momento desde *Actividades*. Para el icono del sol de la barra superior, **cierra sesión y vuelve a entrar** una vez: en Wayland, GNOME solo carga extensiones nuevas al iniciar la sesión.

`instalar.sh` no pide contraseña. Al terminar comprueba si `ddcutil` ve tus monitores. Si dice que faltan permisos (en este equipo no hace falta), ejecuta esto una vez en una terminal; te pedirá tu contraseña:

```bash
sudo bash scripts/permisos-i2c.sh
```

Ese script instala `ddcutil`, carga el módulo `i2c-dev` en cada arranque y da a tu usuario acceso a `/dev/i2c-*`. Luego hay que cerrar sesión y volver a entrar.

Para quitarla: `bash scripts/desinstalar.sh`.

## Ajustes

En la aplicación: menú ☰ → **Ajustes** (o Ctrl+,). También desde el engranaje del panel del sol. Tiene cinco pestañas:

- **General**: mover todas juntas, mostrar el control «Todas las pantallas», el aviso en pantalla, el paso de la rueda y los atajos, y bajar el brillo al no usar el equipo.
- **Monitores**: nombre, ocultar, brillo real mínimo y máximo de cada uno.
- **Horario**: activarlo, cuánto dura cada cambio, y la lista de horas (botón **+** para añadir). Cada hora puede ser fija, al amanecer o al atardecer (con minutos antes o después).
- **Perfiles**: crear, cambiar o quitar perfiles. «Sin cambiar» deja ese ajuste como esté.
- **Atajos**: pulsa uno y luego la combinación nueva. Retroceso lo deja sin atajo y Esc cancela.

## Por qué una extensión de GNOME Shell (las dos opciones)

Antes de empezar se compararon dos formas de hacerlo:

| | **A. Extensión de GNOME Shell** (elegida) | **B. App GTK4/libadwaita + indicador de bandeja** |
|---|---|---|
| Icono | Propio en la barra superior, como el de sonido o red. | GNOME no tiene bandeja. Depende de la extensión de AppIndicator de Ubuntu, y para usarlo desde GTK4 habría que programar el protocolo StatusNotifierItem a mano (la librería de AppIndicator es de GTK3). |
| Panel con controles | Un menú desplegable bajo el icono, con controles deslizantes de GNOME. | Un indicador solo puede mostrar un menú de texto. Los controles irían en una ventana aparte, y en Wayland una app no puede colocarla junto al icono. |
| Rueda del ratón sobre el icono | Directo. | Posible (`Scroll` de StatusNotifierItem), pero depende de la extensión de bandeja. |
| Atajos globales | Directos, los registra GNOME Shell. | En Wayland hacen falta el portal GlobalShortcuts (con diálogo de permiso) o atajos personalizados que lancen una orden. |
| Aviso de brillo en pantalla | El mismo de GNOME. | Habría que hacer uno propio. |
| Pantalla interna | Usa el control de brillo que ya tiene GNOME. | Por logind (`SetBrightness`) o sysfs. |
| Inicio con la sesión | Automático. | Un archivo en `~/.config/autostart`. |
| En contra | Tras instalarla hay que volver a entrar en la sesión. Hay que revisarla con cada versión nueva de GNOME. Corre dentro de GNOME Shell, así que nunca debe bloquearlo: por eso `ddcutil` se ejecuta siempre como proceso aparte y asíncrono. | Más piezas y una experiencia menos integrada. Sería la opción para KDE u otros escritorios. |

Al final se usan las dos: la extensión para el icono, la rueda, los atajos y el horario, y una **aplicación GTK4/libadwaita** («Brillo», `app.js`) para quien prefiere abrir una ventana desde el menú de aplicaciones. Las dos comparten los mismos ajustes.

## Cómo está hecho

| Archivo | Qué hace |
|---|---|
| `extension/brillo@local/app.js` | La aplicación «Brillo» (GTK4 + libadwaita): ventana con los controles y los Ajustes. Se instala con su icono (`icons/local.Brillo.svg`) y su lanzador (`data/local.Brillo.desktop.in`). |
| `extension/brillo@local/extension.js` | El icono, el panel, la rueda, los atajos, el horario y el aviso en pantalla. Vuelve a buscar monitores cuando conectas o desconectas uno y al despertar el equipo. |
| `extension/brillo@local/ddc.js` | Habla con los monitores externos mediante `ddcutil` (VCP 0x10 brillo y 0x12 contraste). Si arrastras el control deprisa, junta los cambios y manda solo el último, con una sola orden a la vez por monitor (cada orden tarda unos 0,1 s). |
| `extension/brillo@local/nightlight.js` | El filtro de luz azul (lee y cambia la Luz nocturna de GNOME). |
| `extension/brillo@local/schedule.js` | Calcula qué nivel del horario toca a cada hora (también con amanecer y atardecer). |
| `extension/brillo@local/profiles.js` | Los perfiles. |
| `extension/brillo@local/system.js` | Amanecer y atardecer (de GNOME), apagar las pantallas (Mutter) y saber si algo pide no atenuar. |
| `extension/brillo@local/cli.js` | La orden `brillo` para la terminal (se instala en `~/.local/bin/brillo`). |
| `extension/brillo@local/pages.js` | Las pestañas de Ajustes (GTK4 + libadwaita), compartidas por la app y la extensión (`prefs.js`). |
| `extension/brillo@local/schemas/` | Los ajustes guardados (en dconf, `/org/gnome/shell/extensions/brillo-local/`). |
| `scripts/instalar.sh`, `desinstalar.sh` | Instalan o quitan la extensión para tu usuario. |
| `scripts/comprobar.sh` | Dice si `ddcutil` ve tus monitores. |
| `scripts/permisos-i2c.sh` | Solo si faltan permisos (con sudo). |
| `scripts/probar-ddc.js` | Prueba rápida con tus monitores: los busca, cambia el brillo y lo deja como estaba. `gjs -m scripts/probar-ddc.js` |
| `scripts/probar-shell.sh` | Prueba completa en un GNOME Shell aparte e invisible (sin tocar tu escritorio): abre el panel, mueve los controles, usa la rueda, el rango por monitor y el horario, saca capturas y comprueba con `ddcutil` que el brillo real cambió. Lo deja todo como estaba. |

Para la **pantalla interna**, la extensión no toca sysfs: usa el control de brillo de GNOME (Mutter), que ya pasa por logind y no necesita permisos especiales. Así el control del panel y las teclas de brillo del portátil van siempre de acuerdo.

Nada abre puertos de red. Todo funciona en tu equipo.

## Si algo no va

- **Un monitor no aparece**: enciende DDC/CI en el menú del propio monitor (suele estar en «Otros» o «Sistema»). Luego pulsa el botón de recargar del panel.
- **Sale «sin respuesta»**: el monitor está apagado, en reposo o no acepta DDC/CI por esa entrada. Algunos monitores no lo aceptan por HDMI y sí por DisplayPort.
- **Con NVIDIA** casi siempre va bien. Si `ddcutil detect` no ve nada, revisa los consejos del sitio de ddcutil sobre NVIDIA.
- **Ver errores**: `journalctl --user -b | grep -i brillo`.
- **Modo de color**: algunos monitores tienen modos que solo se eligen con sus botones (el HP 22fw, «Nativo»). Si sales de uno así, la app avisa antes: para volver, usa el menú del monitor.
- **Cambiar de entrada** deja el monitor sin imagen si no hay nada conectado en la otra; se vuelve con los botones del monitor.
- **La orden `brillo` no se encuentra**: cierra sesión y vuelve a entrar (Ubuntu añade `~/.local/bin` al iniciar sesión).

## Licencia

MIT. Este proyecto toma las ideas de [Twinkle Tray](https://github.com/xanderfrangos/twinkle-tray) (MIT), pero el código y la interfaz son propios.
