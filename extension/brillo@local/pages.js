// Páginas de ajustes de Brillo (GTK4 + libadwaita). Las usan la app y la ventana de la extensión.
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import * as Ddc from './ddc.js';
import * as Schedule from './schedule.js';
import * as Profiles from './profiles.js';
import * as System from './system.js';

const SHORTCUTS = [
    ['brightness-up-all', 'Subir todas las pantallas'],
    ['brightness-down-all', 'Bajar todas las pantallas'],
    ['brightness-up-monitor', 'Subir la pantalla del puntero'],
    ['brightness-down-monitor', 'Bajar la pantalla del puntero'],
    ['contrast-up-all', 'Subir el contraste'],
    ['contrast-down-all', 'Bajar el contraste'],
    ['filter-toggle', 'Encender o apagar el filtro de luz azul'],
    ['filter-up', 'Más filtro de luz azul'],
    ['filter-down', 'Menos filtro de luz azul'],
    ['next-profile', 'Pasar al siguiente perfil'],
    ['screens-off', 'Apagar las pantallas'],
];

// «Al iniciar sesión»: crea o quita ~/.config/autostart/local.Brillo.desktop
const APP_JS = GLib.build_filenamev([GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'app.js']);
const AUTOSTART = GLib.build_filenamev([GLib.get_user_config_dir(), 'autostart', 'local.Brillo.desktop']);

export function startupGroup() {
    const g = new Adw.PreferencesGroup({title: 'Al iniciar sesión',
        description: 'El sol de la barra superior siempre arranca con la sesión. Esto abre además la ventana de Brillo.'});
    const row = new Adw.SwitchRow({title: 'Abrir Brillo al iniciar sesión',
        active: GLib.file_test(AUTOSTART, GLib.FileTest.EXISTS)});
    row.connect('notify::active', () => {
        try {
            if (row.active) {
                GLib.mkdir_with_parents(GLib.path_get_dirname(AUTOSTART), 0o755);
                GLib.file_set_contents(AUTOSTART, ['[Desktop Entry]', 'Type=Application', 'Name=Brillo',
                    `Exec=gjs -m ${APP_JS}`, 'Icon=local.Brillo', 'X-GNOME-Autostart-enabled=true', ''].join('\n'));
            } else {
                GLib.unlink(AUTOSTART);
            }
        } catch (e) {
            console.warn(`Brillo: ${e.message}`);
        }
    });
    g.add(row);
    return g;
}

// «Al no usar el equipo»: la usan Ajustes y la pestaña Avanzado de la app.
export function idleGroup(settings) {
    const g = new Adw.PreferencesGroup({title: 'Al no usar el equipo',
        description: 'Baja el brillo de las pantallas cuando no tocas el ratón ni el teclado, y lo devuelve al volver. No lo hace con un vídeo a pantalla completa ni si una aplicación pide que no se apague la pantalla.'});
    const on = new Adw.SwitchRow({title: 'Bajar el brillo'});
    settings.bind('idle-dim', on, 'active', Gio.SettingsBindFlags.DEFAULT);
    g.add(on);
    const mins = new Adw.SpinRow({title: 'Después de (minutos)', adjustment: new Gtk.Adjustment({lower: 1, upper: 120, step_increment: 1})});
    settings.bind('idle-dim-minutes', mins, 'value', Gio.SettingsBindFlags.DEFAULT);
    settings.bind('idle-dim', mins, 'sensitive', Gio.SettingsBindFlags.GET);
    g.add(mins);
    const lvl = new Adw.SpinRow({title: 'Hasta el (%)', adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 5})});
    settings.bind('idle-dim-level', lvl, 'value', Gio.SettingsBindFlags.DEFAULT);
    settings.bind('idle-dim', lvl, 'sensitive', Gio.SettingsBindFlags.GET);
    g.add(lvl);
    return g;
}

function readJson(settings, key, fallback) {
    try {
        return JSON.parse(settings.get_string(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

export class BrilloPages {
    // target: Adw.PreferencesWindow o Adw.PreferencesDialog. parent: widget sobre el que abrir diálogos.
    fill(target, settings, parent) {
        target._settings = settings;
        target.add(this._generalPage(settings));
        target.add(this._monitorsPage(settings));
        target.add(this._schedulePage(settings));
        target.add(this._profilesPage(settings));
        target.add(this._shortcutsPage(settings, parent ?? target));
    }

    // ── General ──
    _generalPage(settings) {
        const page = new Adw.PreferencesPage({name: 'general', title: 'General', icon_name: 'display-brightness-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Controles',
            description: 'El icono del sol de la barra superior abre los mismos controles.',
        });
        page.add(group);

        const link = new Adw.SwitchRow({title: 'Mover todas juntas',
            subtitle: 'Al mover el control de una pantalla, las demás se ponen igual (botón de cadena del panel)'});
        settings.bind('link-levels', link, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(link);

        const wheel = new Adw.SwitchRow({title: 'Cambiar con la rueda del ratón',
            subtitle: 'Girar la rueda sobre el sol o sobre un control cambia el brillo sin hacer clic. Apagado: la rueda solo mueve la página y el brillo se cambia con clic o arrastrando'});
        settings.bind('scroll-wheel', wheel, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(wheel);

        const all = new Adw.SwitchRow({title: 'Control «Todas las pantallas»',
            subtitle: 'Se muestra cuando hay más de una pantalla'});
        settings.bind('show-all-slider', all, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(all);

        const contrast = new Adw.SwitchRow({title: 'Control de contraste',
            subtitle: 'Muestra también el contraste de cada monitor (si el monitor lo admite)'});
        settings.bind('show-contrast', contrast, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(contrast);

        const osd = new Adw.SwitchRow({title: 'Aviso en pantalla',
            subtitle: 'Muestra el nivel al usar la rueda o un atajo'});
        settings.bind('show-osd', osd, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(osd);

        const step = new Adw.SpinRow({title: 'Paso', subtitle: 'Cuánto cambia el brillo con cada giro de la rueda o cada atajo (%)',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 25, step_increment: 1})});
        settings.bind('step', step, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(step);
        page.add(startupGroup());
        page.add(idleGroup(settings));
        return page;
    }

    // ── Monitores ──
    _monitorsPage(settings) {
        const page = new Adw.PreferencesPage({name: 'monitores', title: 'Monitores', icon_name: 'video-display-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Monitores',
            description: 'Cambia el nombre, oculta un monitor o ajusta su rango. El mínimo y el máximo sirven para igualar monitores que brillan distinto: el 0 % y el 100 % del control equivalen a esos valores reales.',
        });
        page.add(group);

        const save = (id, patch) => {
            const cfg = readJson(settings, 'monitors', {});
            cfg[id] = {...(cfg[id] ?? {}), ...patch};
            settings.set_string('monitors', JSON.stringify(cfg));
        };

        const rows = [];
        let detected = null;
        const fill = () => {
            rows.forEach(r => group.remove(r));
            rows.length = 0;
            let known = readJson(settings, 'known-monitors', []);
            if (!known.length && detected)
                known = detected;
            if (!known.length && detected === null && Ddc.ddcutilPath()) {
                // La extensión aún no guardó la lista: buscarlos aquí mismo.
                detected = [];
                Ddc.detect().then(list => {
                    detected = list.map(d => ({id: d.id, name: d.name, kind: 'ddc'}));
                    if (detected.length)
                        fill();
                }).catch(e => console.warn(`Brillo: ${e.message}`));
            }
            const cfg = readJson(settings, 'monitors', {});
            if (!known.length) {
                const r = new Adw.ActionRow({title: 'Todavía no se ha encontrado ningún monitor',
                    subtitle: 'La lista aparece cuando la extensión está activa y encuentra monitores.'});
                group.add(r);
                rows.push(r);
            }
            for (const m of known) {
                const c = cfg[m.id] ?? {};
                const exp = new Adw.ExpanderRow({title: GLib.markup_escape_text(c.name || m.name, -1),
                    subtitle: m.kind === 'internal' ? 'Pantalla interna' : `DDC/CI · ${GLib.markup_escape_text(m.name, -1)}`});
                exp.add_prefix(new Gtk.Image({icon_name: m.kind === 'internal' ? 'computer-symbolic' : 'video-display-symbolic'}));

                const name = new Adw.EntryRow({title: 'Nombre (vacío = el de GNOME)', text: c.name ?? '', show_apply_button: true});
                name.connect('apply', () => {
                    save(m.id, {name: name.text.trim() || undefined});
                    exp.title = GLib.markup_escape_text(name.text.trim() || m.name, -1);
                });
                exp.add_row(name);

                const hide = new Adw.SwitchRow({title: 'Ocultar en el panel', active: !!c.hidden});
                hide.connect('notify::active', () => save(m.id, {hidden: hide.active || undefined}));
                exp.add_row(hide);

                const min = new Adw.SpinRow({title: 'Brillo real mínimo (%)',
                    adjustment: new Gtk.Adjustment({lower: 0, upper: 99, step_increment: 1, value: c.min ?? 0})});
                const max = new Adw.SpinRow({title: 'Brillo real máximo (%)',
                    adjustment: new Gtk.Adjustment({lower: 1, upper: 100, step_increment: 1, value: c.max ?? 100})});
                min.connect('notify::value', () => {
                    if (max.value <= min.value)
                        max.value = min.value + 1;
                    save(m.id, {min: min.value, max: max.value});
                });
                max.connect('notify::value', () => {
                    if (min.value >= max.value)
                        min.value = max.value - 1;
                    save(m.id, {min: min.value, max: max.value});
                });
                exp.add_row(min);
                exp.add_row(max);
                group.add(exp);
                rows.push(exp);
            }
        };
        fill();
        settings.connect('changed::known-monitors', fill);
        return page;
    }

    // ── Horario ──
    _schedulePage(settings) {
        const page = new Adw.PreferencesPage({name: 'horario', title: 'Horario', icon_name: 'alarm-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Brillo y filtro según la hora',
            description: 'A cada hora de la lista, el brillo de todas las pantallas (y, si quieres, el filtro de luz azul) cambia poco a poco hasta el nivel indicado. Una hora puede ser fija o ir con el amanecer o el atardecer de tu zona, que cambian solos a lo largo del año. Puedes seguir moviendo el brillo a mano: el horario vuelve a mandar en el siguiente cambio.',
        });
        page.add(group);

        const enabled = new Adw.SwitchRow({title: 'Ajustar según la hora'});
        settings.bind('schedule-enabled', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(enabled);

        const fade = new Adw.SpinRow({title: 'Duración del cambio (minutos)', subtitle: '0 = al momento',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 60, step_increment: 1})});
        settings.bind('schedule-transition', fade, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(fade);

        const withFilter = new Adw.SwitchRow({title: 'Incluir el filtro de luz azul',
            subtitle: 'Cada hora fija también la intensidad del filtro (0 % = apagado)'});
        settings.bind('schedule-filter', withFilter, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(withFilter);

        const list = new Adw.PreferencesGroup({title: 'Horas'});
        const add = new Gtk.Button({icon_name: 'list-add-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Añadir una hora', css_classes: ['flat']});
        list.set_header_suffix(add);
        page.add(list);

        let sun = Schedule.DEFAULT_SUN;
        System.getSun().then(s => {
            sun = s;
            list.description = s.known
                ? `Hoy en tu zona: amanecer ${Schedule.fromMinutes(s.sunrise * 60)}, atardecer ${Schedule.fromMinutes(s.sunset * 60)}.`
                : 'GNOME no sabe tu ubicación: se usa amanecer 07:00 y atardecer 19:00. Activa «Servicios de ubicación» en Ajustes → Privacidad para usar las horas reales.';
            fill();
        });

        const KINDS = ['fixed', Schedule.SUNRISE, Schedule.SUNSET];
        let entries = Schedule.parse(settings.get_string('schedule'))
            .map(e => ({time: e.time, offset: e.offset, level: e.level, filter: e.filter ?? 0}));
        const rows = [];
        const store = () => {
            const clean = entries.map(e => {
                const o = {time: e.time, level: e.level, filter: e.filter};
                if (!e.time.includes(':'))
                    o.offset = e.offset ?? 0;
                return o;
            });
            settings.set_string('schedule', JSON.stringify(clean));
        };
        const spin = (lower, upper, step, value, chars = 2, extra = {}) => new Gtk.SpinButton({
            adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, value}),
            valign: Gtk.Align.CENTER, numeric: true, width_chars: chars, ...extra});
        const fill = () => {
            rows.forEach(r => list.remove(r));
            rows.length = 0;
            entries.sort((a, b) => Schedule.resolve(a.time, a.offset, sun) - Schedule.resolve(b.time, b.offset, sun));
            entries.forEach(e => {
                const row = new Adw.ActionRow();
                const kind = new Gtk.DropDown({model: Gtk.StringList.new(['A las', 'Amanecer', 'Atardecer']),
                    valign: Gtk.Align.CENTER, selected: Math.max(0, KINDS.indexOf(e.time.includes(':') ? 'fixed' : e.time))});
                row.add_prefix(kind);
                const fixedMin = Schedule.toMinutes(e.time) ?? 7 * 60;
                const hour = spin(0, 23, 1, Math.floor(fixedMin / 60), 2, {wrap: true});
                const min = spin(0, 59, 5, fixedMin % 60, 2, {wrap: true});
                for (const sb of [hour, min])
                    sb.connect('output', () => (sb.text = String(sb.value).padStart(2, '0'), true));
                const colon = new Gtk.Label({label: ':'});
                const offset = spin(-180, 180, 15, e.offset ?? 0, 4, {tooltip_text: 'Minutos antes (−) o después (+)'});
                const offLabel = new Gtk.Label({label: 'min', css_classes: ['dim-label']});
                const level = spin(0, 100, 5, e.level, 3, {tooltip_text: 'Brillo (%)'});
                const filter = spin(0, 100, 10, e.filter, 3, {tooltip_text: 'Filtro de luz azul (0 = apagado)'});
                settings.bind('schedule-filter', filter, 'visible', Gio.SettingsBindFlags.GET);
                const showKind = () => {
                    const fixed = kind.selected === 0;
                    hour.visible = min.visible = colon.visible = fixed;
                    offset.visible = offLabel.visible = !fixed;
                    row.subtitle = fixed ? '' : Schedule.label({...e, min: Schedule.resolve(e.time, e.offset, sun)});
                };
                const update = () => {
                    e.time = kind.selected === 0 ? Schedule.fromMinutes(hour.value * 60 + min.value) : KINDS[kind.selected];
                    e.offset = offset.value;
                    e.level = level.value;
                    e.filter = filter.value;
                    showKind();
                    store();
                };
                for (const w of [hour, min, offset, level, filter])
                    w.connect('value-changed', update);
                kind.connect('notify::selected', update);
                const del = new Gtk.Button({icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER,
                    tooltip_text: 'Quitar', css_classes: ['flat']});
                del.connect('clicked', () => {
                    entries = entries.filter(x => x !== e);
                    store();
                    fill();
                });
                for (const w of [hour, colon, min, offset, offLabel])
                    row.add_suffix(w);
                row.add_suffix(new Gtk.Image({icon_name: 'display-brightness-symbolic', margin_start: 10, tooltip_text: 'Brillo'}));
                row.add_suffix(level);
                const filterIcon = new Gtk.Image({icon_name: 'night-light-symbolic', margin_start: 10, tooltip_text: 'Filtro de luz azul'});
                settings.bind('schedule-filter', filterIcon, 'visible', Gio.SettingsBindFlags.GET);
                row.add_suffix(filterIcon);
                row.add_suffix(filter);
                row.add_suffix(del);
                showKind();
                list.add(row);
                rows.push(row);
            });
            if (!entries.length) {
                const r = new Adw.ActionRow({title: 'No hay horas. Pulsa + para añadir una.'});
                list.add(r);
                rows.push(r);
            }
        };
        add.connect('clicked', () => {
            const fixed = entries.filter(e => e.time.includes(':'));
            const last = fixed.length ? Schedule.toMinutes(fixed[fixed.length - 1].time) : 7 * 60;
            entries.push({time: Schedule.fromMinutes(last + 60), offset: 0, level: 50, filter: 0});
            store();
            fill();
        });
        fill();
        return page;
    }

    // ── Perfiles ──
    _profilesPage(settings) {
        const page = new Adw.PreferencesPage({name: 'perfiles', title: 'Perfiles', icon_name: 'view-grid-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Perfiles',
            description: 'Un perfil cambia de un clic el brillo, el contraste y el filtro de luz azul. Aparecen en la aplicación y en el sol de la barra superior. «Sin cambiar» deja ese ajuste como esté.',
        });
        const add = new Gtk.Button({icon_name: 'list-add-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Añadir un perfil', css_classes: ['flat']});
        group.set_header_suffix(add);
        page.add(group);
        let list = Profiles.parse(settings.get_string('profiles'));
        const store = () => settings.set_string('profiles', JSON.stringify(list));
        const rows = [];
        // Valor opcional: interruptor + número
        const optional = (exp, title, key, step, offText) => {
            const row = new Adw.ActionRow({title});
            const sw = new Gtk.Switch({valign: Gtk.Align.CENTER, active: exp.p[key] !== null,
                tooltip_text: `Cambiar el ${title.toLowerCase()}`});
            const sb = new Gtk.SpinButton({adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: step,
                value: exp.p[key] ?? 50}), valign: Gtk.Align.CENTER, numeric: true, width_chars: 3, sensitive: sw.active});
            const sync = () => {
                sb.sensitive = sw.active;
                row.subtitle = !sw.active ? 'Sin cambiar' : (offText && sb.value === 0 ? offText : '');
            };
            sw.connect('notify::active', () => {
                exp.p[key] = sw.active ? sb.value : null;
                sync();
                store();
            });
            sb.connect('value-changed', () => {
                exp.p[key] = sb.value;
                sync();
                store();
                exp.subtitle = Profiles.describe(exp.p);
            });
            sync();
            row.add_suffix(sb);
            row.add_suffix(new Gtk.Label({label: '%'}));
            row.add_suffix(sw);
            exp.add_row(row);
        };
        const fill = () => {
            rows.forEach(r => group.remove(r));
            rows.length = 0;
            for (const p of list) {
                const exp = new Adw.ExpanderRow({title: GLib.markup_escape_text(p.name, -1), subtitle: Profiles.describe(p)});
                exp.p = p;
                const name = new Adw.EntryRow({title: 'Nombre', text: p.name});
                name.connect('changed', () => {
                    if (name.text.trim()) {
                        p.name = name.text.trim();
                        exp.title = GLib.markup_escape_text(p.name, -1);
                        store();
                    }
                });
                exp.add_row(name);
                optional(exp, 'Brillo', 'level', 5);
                optional(exp, 'Contraste', 'contrast', 5);
                optional(exp, 'Filtro de luz azul', 'filter', 10, 'Apagado');
                const del = new Adw.ButtonRow({title: 'Quitar este perfil', css_classes: ['destructive-action']});
                del.connect('activated', () => {
                    list = list.filter(x => x !== p);
                    store();
                    fill();
                });
                exp.add_row(del);
                group.add(exp);
                rows.push(exp);
            }
            if (!list.length) {
                const r = new Adw.ActionRow({title: 'No hay perfiles. Pulsa + para añadir uno.'});
                group.add(r);
                rows.push(r);
            }
        };
        add.connect('clicked', () => {
            let n = list.length + 1;
            while (list.some(p => p.name === `Perfil ${n}`))
                n++;
            list.push({name: `Perfil ${n}`, level: 50, contrast: null, filter: null});
            store();
            fill();
        });
        const reset = new Adw.ButtonRow({title: 'Volver a los perfiles de fábrica'});
        reset.connect('activated', () => {
            settings.reset('profiles');
            list = Profiles.parse(settings.get_string('profiles'));
            fill();
        });
        const g2 = new Adw.PreferencesGroup();
        g2.add(reset);
        page.add(g2);
        fill();
        return page;
    }

    // ── Atajos ──
    _shortcutsPage(settings, window) {
        const page = new Adw.PreferencesPage({name: 'atajos', title: 'Atajos', icon_name: 'input-keyboard-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Atajos de teclado',
            description: 'Pulsa un atajo para cambiarlo. En la ventana que se abre, Retroceso lo borra y Esc cancela. «La pantalla del puntero» es aquella donde está el ratón.',
        });
        page.add(group);
        for (const [key, title] of SHORTCUTS) {
            const row = new Adw.ActionRow({title});
            const label = new Gtk.ShortcutLabel({accelerator: settings.get_strv(key)[0] ?? '',
                disabled_text: 'Sin atajo', valign: Gtk.Align.CENTER});
            row.add_suffix(label);
            row.activatable = true;
            row.connect('activated', () => this._captureShortcut(window, title, accel => {
                settings.set_strv(key, accel ? [accel] : []);
            }));
            settings.connect(`changed::${key}`, () => (label.accelerator = settings.get_strv(key)[0] ?? ''));
            group.add(row);
        }
        const reset = new Adw.ButtonRow({title: 'Volver a los atajos de fábrica'});
        reset.connect('activated', () => SHORTCUTS.forEach(([k]) => settings.reset(k)));
        const g2 = new Adw.PreferencesGroup();
        g2.add(reset);
        page.add(g2);
        return page;
    }

    _captureShortcut(window, title, done) {
        const dialog = new Adw.AlertDialog({heading: title, body: 'Pulsa la combinación de teclas nueva.\nRetroceso: sin atajo · Esc: cancelar'});
        dialog.add_response('cancel', 'Cancelar');
        const ctl = new Gtk.EventControllerKey();
        ctl.connect('key-pressed', (_c, keyval, keycode, state) => {
            const mods = state & Gtk.accelerator_get_default_mod_mask();
            if (keyval === Gdk.KEY_Escape && !mods) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (keyval === Gdk.KEY_BackSpace && !mods) {
                done(null);
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (!Gtk.accelerator_valid(keyval, mods) && !(mods && keyval))
                return Gdk.EVENT_STOP;
            const accel = Gtk.accelerator_name_with_keycode(null, keyval, keycode, mods);
            if (!accel || [Gdk.KEY_Shift_L, Gdk.KEY_Shift_R, Gdk.KEY_Control_L, Gdk.KEY_Control_R,
                Gdk.KEY_Alt_L, Gdk.KEY_Alt_R, Gdk.KEY_Super_L, Gdk.KEY_Super_R].includes(keyval))
                return Gdk.EVENT_STOP;
            done(accel);
            dialog.close();
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(ctl);
        dialog.present(window);
    }
}
