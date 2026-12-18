// Orden «brillo» para la terminal. Usa los mismos ajustes (nombres, rango, perfiles) que la app.
//   gjs -m cli.js [orden]
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import * as Ddc from './ddc.js';
import * as Night from './nightlight.js';
import * as Profiles from './profiles.js';
import * as Sys from './system.js';

const DIR = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);

const HELP = `Uso: brillo [orden] [--pantalla N|nombre]

  brillo                       muestra las pantallas y sus niveles
  brillo 60                    brillo de todas al 60 %
  brillo +10 | brillo -10      sube o baja el brillo
  brillo contraste 70          contraste (también +10 / -10)
  brillo filtro on|off|50      filtro de luz azul (50 = intensidad en %)
  brillo perfil Noche          aplica un perfil (sin nombre: lista los perfiles)
  brillo apagar                apaga las pantallas (vuelven al mover el ratón)
  brillo ayuda                 esta ayuda

  --pantalla 2  o  --pantalla HP   solo esa pantalla (número de la lista o parte del nombre)`;

function settings() {
    const source = Gio.SettingsSchemaSource.new_from_directory(`${DIR}/schemas`,
        Gio.SettingsSchemaSource.get_default(), false);
    return new Gio.Settings({settings_schema: source.lookup('org.gnome.shell.extensions.brillo-local', false)});
}

function json(s, key, fb) {
    try {
        return JSON.parse(s.get_string(key)) ?? fb;
    } catch {
        return fb;
    }
}

function fail(msg) {
    printerr(`brillo: ${msg}`);
    return 1;
}

async function main(argv) {
    const S = settings();
    const cfg = json(S, 'monitors', {});
    let target = null;
    const args = [];
    for (let i = 0; i < argv.length; i++) {
        if (['--pantalla', '-p', '--monitor', '-m'].includes(argv[i]))
            target = argv[++i];
        else if (argv[i].startsWith('--pantalla='))
            target = argv[i].split('=')[1];
        else
            args.push(argv[i]);
    }
    const [cmd = '', arg] = args;
    const c = cmd.toLowerCase();

    if (['ayuda', 'help', '-h', '--help'].includes(c)) {
        print(HELP);
        return 0;
    }
    if (['apagar', 'off'].includes(c)) {
        const loop = new GLib.MainLoop(null, false);
        Sys.screensOff(300);
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => (loop.quit(), GLib.SOURCE_REMOVE));
        loop.run();
        return 0;
    }
    if (['filtro', 'filter'].includes(c)) {
        if (!Night.available())
            return fail('este escritorio no tiene Luz nocturna de GNOME');
        const nl = new Night.NightLight();
        if (!arg) {
            print(`Filtro de luz azul: ${nl.enabled ? 'encendido' : 'apagado'}, intensidad ${nl.intensity} %`);
            return 0;
        }
        if (['on', 'si', 'sí', 'encender'].includes(arg)) {
            nl.enabled = true;
        } else if (['off', 'no', 'apagar'].includes(arg)) {
            nl.enabled = false;
        } else {
            const v = /^[+-]/.test(arg) ? nl.intensity + Number(arg) : Number(arg);
            if (!Number.isFinite(v))
                return fail(`no entiendo «${arg}»`);
            Profiles.applyFilter(nl, Math.max(0, Math.min(100, v)));
        }
        Gio.Settings.sync();
        print(`Filtro de luz azul: ${nl.enabled ? `encendido, ${nl.intensity} %` : 'apagado'}`);
        return 0;
    }

    // Lo demás necesita los monitores
    if (!Ddc.ddcutilPath())
        return fail('falta ddcutil (sudo apt install ddcutil)');
    const screens = [];
    for (const info of await Ddc.detect()) {
        const d = new Ddc.DdcDisplay(info);
        const k = cfg[d.id] ?? {};
        if (k.hidden)
            continue;
        d.label = k.name || d.name;
        const min = Math.max(0, Math.min(99, Number(k.min ?? 0)));
        d.range = [min, Math.max(min + 1, Math.min(100, Number(k.max ?? 100)))];
        screens.push(d);
    }
    if (!screens.length)
        return fail('no se encontró ningún monitor con DDC/CI');
    await Promise.all(screens.map(s => s.read()));
    let list = screens;
    if (target !== null) {
        const n = Number(target);
        list = Number.isInteger(n) && n >= 1 && n <= screens.length ? [screens[n - 1]]
            : screens.filter(s => s.label.toLowerCase().includes(String(target).toLowerCase()));
        if (!list.length)
            return fail(`no hay ninguna pantalla «${target}». Usa «brillo» para ver la lista`);
    }
    const level = s => s.hw === null ? null : Math.max(0, Math.min(100, Math.round((s.hw - s.range[0]) * 100 / (s.range[1] - s.range[0]))));
    const setLevel = (s, l) => s.set(s.range[0] + Math.max(0, Math.min(100, l)) * (s.range[1] - s.range[0]) / 100);
    const show = () => screens.forEach((s, i) => print(`${i + 1}. ${s.label}: brillo ${level(s) ?? '—'} %${s.contrast !== null ? `, contraste ${s.contrast} %` : ''}${s.error ? ' (sin respuesta)' : ''}`));

    if (c === '') {
        show();
        if (Night.available()) {
            const nl = new Night.NightLight();
            print(`Filtro de luz azul: ${nl.enabled ? `encendido, ${nl.intensity} %` : 'apagado'}`);
        }
        return 0;
    }
    if (['perfil', 'profile'].includes(c)) {
        const all = Profiles.parse(S.get_string('profiles'));
        if (!arg) {
            all.forEach(p => print(`${p.name}: ${Profiles.describe(p)}`));
            return 0;
        }
        const p = Profiles.find(all, args.slice(1).join(' '));
        if (!p)
            return fail(`no hay ningún perfil «${arg}». Perfiles: ${all.map(x => x.name).join(', ')}`);
        const jobs = [];
        if (p.level !== null)
            jobs.push(...list.map(s => setLevel(s, p.level)));
        if (p.contrast !== null)
            jobs.push(...list.filter(s => s.contrast !== null).map(s => s.setContrast(p.contrast)));
        if (Night.available())
            Profiles.applyFilter(new Night.NightLight(), p.filter);
        await Promise.all(jobs);
        S.set_string('active-profile', p.name);
        Gio.Settings.sync();
        print(`Perfil «${p.name}»: ${Profiles.describe(p)}`);
        return 0;
    }
    if (['contraste', 'contrast'].includes(c)) {
        const withC = list.filter(s => s.contrast !== null);
        if (!withC.length)
            return fail('ninguna de estas pantallas admite contraste');
        if (!arg) {
            withC.forEach(s => print(`${s.label}: contraste ${s.contrast} %`));
            return 0;
        }
        const rel = /^[+-]/.test(arg);
        if (!Number.isFinite(Number(arg)))
            return fail(`no entiendo «${arg}»`);
        await Promise.all(withC.map(s => s.setContrast(rel ? s.contrast + Number(arg) : Number(arg))));
        withC.forEach(s => print(`${s.label}: contraste ${s.contrast} %`));
        return 0;
    }
    const val = ['brillo', 'brightness'].includes(c) ? arg : cmd;
    if (val !== undefined && Number.isFinite(Number(val))) {
        const rel = /^[+-]/.test(val);
        if (S.get_string('active-profile'))
            S.set_string('active-profile', '');
        await Promise.all(list.map(s => setLevel(s, rel ? (level(s) ?? 0) + Number(val) : Number(val))));
        Gio.Settings.sync();
        list.forEach(s => print(`${s.label}: brillo ${level(s)} %`));
        return 0;
    }
    printerr(`brillo: no entiendo «${argv.join(' ')}»\n`);
    print(HELP);
    return 2;
}

const loop = new GLib.MainLoop(null, false);
let code = 0;
main(ARGV).then(c => (code = c)).catch(e => {
    printerr(`brillo: ${e.message}`);
    code = 1;
}).finally(() => loop.quit());
loop.run();
System.exit(code);
