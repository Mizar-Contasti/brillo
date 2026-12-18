// Prueba automática de la extensión Brillo dentro de un GNOME Shell aparte (probar-shell.sh).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const OUT = GLib.getenv('BRILLO_TEST_OUT');
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (r(), false)));
const lines = [];
let fails = 0;
const log = (ok, msg) => {
    lines.push(`${ok ? 'OK ' : 'MAL'} ${msg}`);
    if (!ok)
        fails++;
    GLib.file_set_contents(`${OUT}/resultado.txt`, lines.join('\n') + '\n');
};

async function shot(name) {
    const file = Gio.File.new_for_path(`${OUT}/${name}.png`);
    const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
    await new Promise((res, rej) => new Shell.Screenshot().screenshot(false, stream, (o, r) => {
        try {
            o.screenshot_finish(r);
            res();
        } catch (e) {
            rej(e);
        }
    }));
    stream.close(null);
}

async function waitFor(fn, ms = 20000) {
    const t = Date.now();
    while (!fn()) {
        if (Date.now() - t > ms)
            return false;
        await sleep(200);
    }
    return true;
}

async function run(brillo) {
    const Ddc = await import(`file://${brillo.path}/ddc.js`);
    const ind = Main.panel.statusArea['brillo@local'];
    log(!!ind, 'icono en la barra superior');
    const ctl = brillo.stateObj.ctl;
    log(await waitFor(() => !ctl.detecting && ctl.screens.length > 0), `monitores en el panel: ${ctl.screens.map(s => ctl.nameOf(s)).join(', ')}`);
    const ddc = ctl.screens.filter(s => s.kind === 'ddc');
    const real = async () => Promise.all(ddc.map(async s => Math.round((await Ddc.getBrightness(s.bus)).current * 100 / s.max)));
    const orig = await real();
    log(true, `brillo inicial real: ${orig.join(', ')}`);

    ind.menu.open(false);
    await sleep(800);
    await shot('1-panel');
    const rows = [...ind._rows.values()];
    log(rows.length === ddc.length && !!ind._allRow, `panel con ${rows.length} controles de monitor + «Todas las pantallas»`);

    // Mover el control de un monitor (como al arrastrar): varios valores seguidos.
    for (const v of [0.9, 0.8, 0.7, 0.6])
        rows[0].slider.value = v;
    await sleep(1500);
    let now = await real();
    log(now[0] === 60 && now[1] === orig[1], `control del 1.º monitor a 60 %: real ${now.join(', ')}`);

    // Control de todas
    ind._allRow.slider.value = 0.4;
    await sleep(1500);
    now = await real();
    log(now.every(v => v === 40), `«Todas las pantallas» a 40 %: real ${now.join(', ')}`);
    await shot('2-panel-40');

    // Contraste
    const realC = async () => Promise.all(ddc.map(async s => (await Ddc.getVcp(s.bus, Ddc.CONTRAST)).current));
    const origC = await realC();
    const cRows = [...(ind._contrastRows ?? new Map()).values()];
    log(cRows.length === ddc.length && !!ind._allContrastRow, `controles de contraste: ${cRows.length} + «todas»`);
    cRows[0].slider.value = 0.5;
    await sleep(1500);
    let c = await realC();
    log(c[0] === 50 && c[1] === origC[1], `contraste del 1.º a 50 %: real ${c.join(', ')}`);
    ind._allContrastRow.slider.value = 0.7;
    await sleep(1500);
    c = await realC();
    log(c.every(v => v === 70), `contraste de todas a 70 %: real ${c.join(', ')}`);
    await shot('2b-contraste');
    for (let i = 0; i < ddc.length; i++)
        await ddc[i].setContrast(origC[i]);
    c = await realC();
    log(c.join() === origC.join(), `contraste restaurado: ${c.join(', ')}`);

    // Vincular
    brillo.stateObj.settings.set_boolean('link-levels', true);
    await sleep(200);
    log(ind._linkButton.checked, 'botón vincular activado');
    rows[1].slider.value = 0.7;
    await sleep(1500);
    now = await real();
    log(now.every(v => v === 70), `vinculadas, 2.º monitor a 70 %: real ${now.join(', ')}`);
    brillo.stateObj.settings.set_boolean('link-levels', false);
    ind.menu.close(false);

    // Rueda apagada (por defecto): ni el sol ni los controles cambian sin hacer clic
    {
        const before = await real();
        const fakeEv = {get_scroll_direction: () => Clutter.ScrollDirection.UP};
        ind._onScroll(fakeEv);
        await sleep(1200);
        const after = await real();
        log(after.join() === before.join(), `rueda apagada: el sol no cambia nada (${before.join(', ')} → ${after.join(', ')})`);
        brillo.stateObj.settings.set_boolean('scroll-wheel', true);
    }

    // Rueda sobre el icono
    const fake = dir => ({get_scroll_direction: () => dir, get_scroll_delta: () => [0, 0]});
    ind._onScroll(fake(Clutter.ScrollDirection.DOWN));
    ind._onScroll(fake(Clutter.ScrollDirection.DOWN));
    await sleep(1500);
    now = await real();
    log(now.every(v => v === 60), `rueda abajo ×2 (paso 5): real ${now.join(', ')}`);
    ind._onScroll(fake(Clutter.ScrollDirection.UP));
    await sleep(1500);
    now = await real();
    log(now.every(v => v === 65), `rueda arriba ×1: real ${now.join(', ')}`);

    // Atajos registrados en Mutter
    const keys = ['brightness-up-all', 'brightness-down-all', 'brightness-up-monitor', 'brightness-down-monitor'];
    const actions = keys.map(k => Main.wm._allowedKeybindings[k]);
    log(actions.every(Boolean), `atajos registrados: ${keys.join(', ')}`);

    // Mínimo/máximo por monitor
    const id0 = ddc[0].id;
    brillo.stateObj.settings.set_string('monitors', JSON.stringify({[id0]: {min: 20, max: 80, name: 'Mi monitor'}}));
    await sleep(300);
    ctl.setAll(50);
    await sleep(1500);
    now = await real();
    log(now[0] === 50 && now[1] === 50, `rango 20–80 en el 1.º: «50 %» → real ${now[0]} (esperado 50), el otro ${now[1]}`);
    ctl.setAll(0);
    await sleep(1500);
    now = await real();
    log(now[0] === 20 && now[1] === 0, `«0 %» → real ${now.join(', ')} (esperado 20, 0)`);
    log(ctl.nameOf(ddc[0]) === 'Mi monitor', `nombre propio: ${ctl.nameOf(ddc[0])}`);
    brillo.stateObj.settings.set_string('monitors', '{}');

    // Horario: entrada que ya pasó → se aplica al momento
    const nowMin = GLib.DateTime.new_now_local();
    const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const cur = nowMin.get_hour() * 60 + nowMin.get_minute();
    brillo.stateObj.settings.set_string('schedule', JSON.stringify([
        {time: hhmm((cur + 1440 - 5) % 1440), level: 35}, {time: hhmm((cur + 120) % 1440), level: 90}]));
    brillo.stateObj.settings.set_boolean('schedule-enabled', true);
    await sleep(2000);
    now = await real();
    log(now.every(v => v === 35), `horario (35 % desde hace 5 min): real ${now.join(', ')}`);
    ind.menu.open(false);
    await sleep(800);
    await shot('3-panel-horario');
    log(ind._footer.visible, `pie del panel: «${ind._footerLabel.text}»`);
    ind.menu.close(false);
    brillo.stateObj.settings.set_boolean('schedule-enabled', false);

    // Filtro de luz azul: interruptor del panel
    const nl = new Gio.Settings({schema_id: 'org.gnome.settings-daemon.plugins.color'});
    nl.set_boolean('night-light-enabled', false);
    ind._nightSwitch.toggle();
    await sleep(300);
    log(nl.get_boolean('night-light-enabled'), 'interruptor «Filtro de luz azul» del panel lo enciende');
    ind._nightRow.slider.value = 0.5;
    await sleep(300);
    log(nl.get_uint('night-light-temperature') === 3200, `intensidad 50 % → ${nl.get_uint('night-light-temperature')} K`);
    nl.set_boolean('night-light-enabled', false);

    // Horario con filtro: al momento (entrada que ya pasó)
    const S = brillo.stateObj.settings;
    S.set_boolean('schedule-filter', true);
    S.set_string('schedule', JSON.stringify([
        {time: hhmm((cur + 1440 - 5) % 1440), level: 45, filter: 60}, {time: hhmm((cur + 120) % 1440), level: 90, filter: 0}]));
    S.set_boolean('schedule-enabled', true);
    await sleep(2000);
    now = await real();
    const t60 = nl.get_uint('night-light-temperature');
    log(now.every(v => v === 45) && nl.get_boolean('night-light-enabled') && !nl.get_boolean('night-light-schedule-automatic') && t60 === 2900,
        `horario con filtro: brillo ${now.join(', ')}, filtro encendido=${nl.get_boolean('night-light-enabled')}, ${t60} K (60 % = 2900 K)`);

    // Cambio gradual: 1 minuto hacia brillo 85 / filtro 0
    S.set_int('schedule-transition', 1);
    ctl._fadeTo(85, 1, 0);
    await sleep(15000);
    const mid = await real();
    const tMid = nl.get_uint('night-light-temperature');
    log(mid.every(v => v > 45 && v < 85) && tMid > 2900 && tMid < 4700, `a los 15 s va a medio camino: brillo ${mid.join(', ')}, ${tMid} K`);
    await sleep(52000);
    now = await real();
    log(now.every(v => v === 85) && !nl.get_boolean('night-light-enabled'), `al minuto: brillo ${now.join(', ')}, filtro apagado=${!nl.get_boolean('night-light-enabled')}`);
    S.set_boolean('schedule-enabled', false);
    S.set_boolean('schedule-filter', false);

    // Atajos nuevos
    const newKeys = ['contrast-up-all', 'contrast-down-all', 'filter-toggle', 'filter-up', 'filter-down', 'screens-off', 'next-profile'];
    log(newKeys.every(k => Main.wm._allowedKeybindings[k]), `atajos nuevos registrados: ${newKeys.join(', ')}`);

    // Perfiles en el panel
    ind.menu.open(false);
    await sleep(600);
    log(ind._profileButtons?.length === 4, `perfiles en el panel: ${(ind._profileButtons ?? []).map(b => b.label).join(', ')}`);
    ind._profileButtons[1].emit('clicked', 0); // Noche: 30 %, filtro 70 %
    await sleep(1500);
    now = await real();
    await shot('6-panel-perfiles');
    log(now.every(v => v === 30) && nl.get_boolean('night-light-enabled') && nl.get_uint('night-light-temperature') === 2600 &&
        S.get_string('active-profile') === 'Noche',
    `perfil «Noche»: brillo ${now.join(', ')}, filtro ${nl.get_boolean('night-light-enabled')} ${nl.get_uint('night-light-temperature')} K, activo «${S.get_string('active-profile')}»`);
    ind.menu.close(false);
    ctl.nextProfile(); // Lectura: 50 %, filtro 40 %
    await sleep(1500);
    now = await real();
    log(now.every(v => v === 50) && nl.get_uint('night-light-temperature') === 3500 && S.get_string('active-profile') === 'Lectura',
        `atajo «siguiente perfil» → ${S.get_string('active-profile')}: brillo ${now.join(', ')}, ${nl.get_uint('night-light-temperature')} K`);
    ctl.setAll(55);
    await sleep(300);
    log(S.get_string('active-profile') === '', 'mover el brillo a mano quita la marca del perfil');

    // Filtro y contraste con atajos
    ctl.toggleFilter();
    log(!nl.get_boolean('night-light-enabled'), 'atajo del filtro lo apaga');
    ctl.stepFilter(10);
    log(nl.get_boolean('night-light-enabled') && nl.get_uint('night-light-temperature') === 3200, `atajo «más filtro» lo enciende a ${nl.get_uint('night-light-temperature')} K (50 %)`);
    nl.set_boolean('night-light-enabled', false);
    const c0 = await realC();
    ctl.stepContrast(-10);
    await sleep(1500);
    const c1 = await realC();
    const avg = Math.round(c0.reduce((a, b) => a + b, 0) / c0.length);
    log(c1.every(v => v === avg - 10), `atajo «bajar contraste»: ${c0.join(', ')} → ${c1.join(', ')}`);
    for (let i = 0; i < ddc.length; i++)
        await ddc[i].setContrast(c0[i]);
    log((await realC()).join() === c0.join(), 'contraste restaurado');

    // Atenuar al no usar el equipo
    S.set_int('idle-dim-level', 10);
    await ctl._idleStart();
    await sleep(1500);
    now = await real();
    log(now.every(v => v === 10) && ctl.dimmed, `sin usar el equipo: brillo ${now.join(', ')}; panel: «${ctl.scheduleText()}»`);
    ctl._idleEnd();
    await sleep(1500);
    now = await real();
    log(now.every(v => v === 55) && !ctl.dimmed, `al volver: brillo ${now.join(', ')}`);

    // Horario según el sol (sin ubicación: amanecer 07:00, atardecer 19:00)
    S.set_string('schedule', JSON.stringify([{time: 'amanecer', offset: 0, level: 62}, {time: 'atardecer', offset: -30, level: 66}]));
    S.set_boolean('schedule-enabled', true);
    await sleep(2500);
    now = await real();
    const expectSun = cur >= 7 * 60 && cur < 18 * 60 + 30 ? 62 : 66;
    log(now.every(v => v === expectSun) && /amanecer|atardecer/.test(ctl.scheduleText()),
        `horario con amanecer/atardecer: brillo ${now.join(', ')} (esperado ${expectSun}); «${ctl.scheduleText()}»`);
    S.set_boolean('schedule-enabled', false);
    S.reset('schedule');

    // Dejar todo como estaba
    for (let i = 0; i < ddc.length; i++)
        await ddc[i].set(orig[i]);
    await sleep(500);
    now = await real();
    log(now.join() === orig.join(), `restaurado: ${now.join(', ')}`);

    // Modo oscuro y color de acento del sistema
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    iface.set_string('color-scheme', 'prefer-dark');
    iface.set_string('accent-color', 'teal');
    await sleep(1500);
    ind.menu.open(false);
    await sleep(800);
    await shot('9-panel-oscuro');
    ind.menu.close(false);

    // La aplicación «Brillo» con el filtro desplegado
    nl.set_boolean('night-light-enabled', true);
    nl.set_boolean('night-light-schedule-automatic', false);
    nl.set_double('night-light-schedule-from', 21);
    nl.set_double('night-light-schedule-to', 6.5);
    const appProc = Gio.Subprocess.new(['gjs', '-m', `${brillo.path}/app.js`], Gio.SubprocessFlags.NONE);
    const appOk = await waitFor(() => global.get_window_actors().some(a => a.meta_window.get_wm_class() === 'local.Brillo'), 20000);
    await sleep(2500);
    global.get_window_actors().find(a => a.meta_window.get_wm_class() === 'local.Brillo')?.meta_window.maximize?.(3);
    await sleep(1500);
    await shot('5-app');
    log(appOk, 'la aplicación se abre');
    {
        const mw = global.get_window_actors().find(a => a.meta_window.get_wm_class() === 'local.Brillo')?.meta_window;
        mw?.minimize();
        const gone = await waitFor(() => !global.get_window_actors().some(a => a.meta_window.get_wm_class() === 'local.Brillo'), 8000);
        const app = Shell.AppSystem.get_default().lookup_app('local.Brillo.desktop');
        log(gone, `al minimizar se esconde (no queda en el dock); ventanas: ${global.get_window_actors().map(a => a.meta_window.get_wm_class()).join(', ')}`);
        Gio.Subprocess.new(['gjs', '-m', `${brillo.path}/app.js`], Gio.SubprocessFlags.NONE);
        const back = await waitFor(() => global.get_window_actors().some(a => a.meta_window.get_wm_class() === 'local.Brillo' && a.visible), 15000);
        log(back, 'al abrirla otra vez vuelve la misma ventana');
    }
    appProc.force_exit();
    await sleep(800);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('BRILLO_TAB', 'avanzado', true);
    // El GNOME aislado no tiene el portal de escritorio: se fuerza lo que el sistema diría.
    launcher.setenv('ADW_DEBUG_COLOR_SCHEME', 'prefer-dark', true);
    launcher.setenv('ADW_DEBUG_ACCENT_COLOR', 'teal', true);
    const app2 = launcher.spawnv(['gjs', '-m', `${brillo.path}/app.js`]);
    await waitFor(() => global.get_window_actors().some(a => a.meta_window.get_wm_class() === 'local.Brillo'), 20000);
    await sleep(6000);
    global.get_window_actors().find(a => a.meta_window.get_wm_class() === 'local.Brillo')?.meta_window.maximize?.(3);
    await sleep(1500);
    await shot('7-app-avanzado');
    app2.force_exit();
    for (const pg of ['horario', 'perfiles']) {
        await sleep(800);
        const l = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        l.setenv('BRILLO_PREFS', pg, true);
        const pr = l.spawnv(['gjs', '-m', `${brillo.path}/app.js`]);
        const okp = await waitFor(() => global.get_window_actors().some(a => a.meta_window.get_title() === 'Ajustes de Brillo'), 20000);
        await sleep(2500);
        const w = global.get_window_actors().find(a => a.meta_window.get_title() === 'Ajustes de Brillo')?.meta_window;
        w?.maximize?.(3);
        w?.activate?.(global.get_current_time());
        await sleep(1500);
        await shot(`8-ajustes-${pg}`);
        log(okp, `ajustes, página ${pg}`);
        pr.force_exit();
    }
    nl.set_boolean('night-light-enabled', false);
    await sleep(500);

    // Ventana de ajustes, desde el engranaje del panel
    ind.menu.open(false);
    await sleep(500);
    const gear = ind.menu.box.get_first_child().get_children().find(c => c.accessible_name?.startsWith('Abrir Brillo'));
    gear.emit('clicked', 0);
    await sleep(1000);
    log(!ind.menu.isOpen, `tras el engranaje el panel se cierra (isOpen=${ind.menu.isOpen})`);
    ind.menu.toggle();
    await sleep(800);
    log(ind.menu.isOpen && ind.menu.actor.visible, `el panel se vuelve a abrir después (isOpen=${ind.menu.isOpen}, visible=${ind.menu.actor.visible}, grab=${Main.panel.menuManager.activeMenu === ind.menu})`);
    ind.menu.close(false);
    const ok = await waitFor(() => global.get_window_actors().some(a => /Brillo/.test(a.meta_window.get_title() ?? '')), 20000);
    await sleep(1500);
    await shot('4-ajustes');
    log(ok, `ventana de ajustes: ${global.get_window_actors().map(a => a.meta_window.get_title()).join(' | ')}`);
}

export default class TestExt extends Extension {
    enable() {
        GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            const brillo = Main.extensionManager.lookup('brillo@local');
            if (!brillo?.stateObj?.ctl) {
                log(false, `extensión Brillo no activa (estado ${brillo?.state}, error ${brillo?.error})`);
                GLib.file_set_contents(`${OUT}/fin`, '1');
                return false;
            }
            run(brillo).catch(e => log(false, `${e}\n${e.stack}`)).finally(() => {
                lines.push(fails ? `\n${fails} fallo(s)` : '\nTodo bien');
                GLib.file_set_contents(`${OUT}/resultado.txt`, lines.join('\n') + '\n');
                GLib.file_set_contents(`${OUT}/fin`, '1');
            });
            return false;
        });
    }

    disable() {}
}
