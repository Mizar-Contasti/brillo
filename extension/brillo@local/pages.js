// Páginas de ajustes de Brillo (GTK4 + libadwaita). Las usan la app y la ventana de la extensión.
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import * as Ddc from './ddc.js';
import * as Schedule from './schedule.js';

const SHORTCUTS = [
    ['brightness-up-all', 'Subir todas las pantallas'],
    ['brightness-down-all', 'Bajar todas las pantallas'],
    ['brightness-up-monitor', 'Subir la pantalla del puntero'],
    ['brightness-down-monitor', 'Bajar la pantalla del puntero'],
];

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
        target.add(this._shortcutsPage(settings, parent ?? target));
    }

    // ── General ──
    _generalPage(settings) {
        const page = new Adw.PreferencesPage({title: 'General', icon_name: 'display-brightness-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Panel',
            description: 'Pulsa el icono del sol en la barra superior para abrir los controles. Gira la rueda del ratón sobre él para cambiar el brillo de todas las pantallas.',
        });
        page.add(group);

        const link = new Adw.SwitchRow({title: 'Mover todas juntas',
            subtitle: 'Al mover el control de una pantalla, las demás se ponen igual (botón de cadena del panel)'});
        settings.bind('link-levels', link, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(link);

        const all = new Adw.SwitchRow({title: 'Control «Todas las pantallas»',
            subtitle: 'Se muestra cuando hay más de una pantalla'});
        settings.bind('show-all-slider', all, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(all);

        const osd = new Adw.SwitchRow({title: 'Aviso en pantalla',
            subtitle: 'Muestra el nivel al usar la rueda o un atajo'});
        settings.bind('show-osd', osd, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(osd);

        const step = new Adw.SpinRow({title: 'Paso', subtitle: 'Cuánto cambia el brillo con cada giro de la rueda o cada atajo (%)',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 25, step_increment: 1})});
        settings.bind('step', step, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(step);
        return page;
    }

    // ── Monitores ──
    _monitorsPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Monitores', icon_name: 'video-display-symbolic'});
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
        const page = new Adw.PreferencesPage({title: 'Horario', icon_name: 'alarm-symbolic'});
        const group = new Adw.PreferencesGroup({
            title: 'Brillo según la hora',
            description: 'A cada hora de la lista, todas las pantallas pasan poco a poco al nivel indicado. Puedes seguir moviendo el brillo a mano: el horario vuelve a mandar en el siguiente cambio.',
        });
        page.add(group);

        const enabled = new Adw.SwitchRow({title: 'Ajustar según la hora'});
        settings.bind('schedule-enabled', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(enabled);

        const fade = new Adw.SpinRow({title: 'Duración del cambio (minutos)', subtitle: '0 = al momento',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 60, step_increment: 1})});
        settings.bind('schedule-transition', fade, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(fade);

        const list = new Adw.PreferencesGroup({title: 'Horas'});
        const add = new Gtk.Button({icon_name: 'list-add-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Añadir una hora', css_classes: ['flat']});
        list.set_header_suffix(add);
        page.add(list);

        let entries = Schedule.parse(settings.get_string('schedule')).map(e => ({time: e.time, level: e.level}));
        const rows = [];
        const store = () => {
            const clean = entries.map(e => ({time: e.time, level: e.level}));
            settings.set_string('schedule', JSON.stringify(clean));
        };
        const fill = () => {
            rows.forEach(r => list.remove(r));
            rows.length = 0;
            entries.sort((a, b) => Schedule.toMinutes(a.time) - Schedule.toMinutes(b.time));
            entries.forEach(e => {
                const row = new Adw.ActionRow({title: 'A las'});
                const [h, m] = e.time.split(':').map(Number);
                const hour = new Gtk.SpinButton({adjustment: new Gtk.Adjustment({lower: 0, upper: 23, step_increment: 1, value: h}),
                    valign: Gtk.Align.CENTER, wrap: true, numeric: true, width_chars: 2});
                const min = new Gtk.SpinButton({adjustment: new Gtk.Adjustment({lower: 0, upper: 59, step_increment: 5, value: m}),
                    valign: Gtk.Align.CENTER, wrap: true, numeric: true, width_chars: 2});
                for (const sb of [hour, min])
                    sb.connect('output', () => (sb.text = String(sb.value).padStart(2, '0'), true));
                const level = new Gtk.SpinButton({adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 5, value: e.level}),
                    valign: Gtk.Align.CENTER, numeric: true, width_chars: 3});
                const update = () => {
                    e.time = Schedule.fromMinutes(hour.value * 60 + min.value);
                    e.level = level.value;
                    store();
                };
                hour.connect('value-changed', update);
                min.connect('value-changed', update);
                level.connect('value-changed', update);
                const del = new Gtk.Button({icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER,
                    tooltip_text: 'Quitar', css_classes: ['flat']});
                del.connect('clicked', () => {
                    entries = entries.filter(x => x !== e);
                    store();
                    fill();
                });
                row.add_suffix(hour);
                row.add_suffix(new Gtk.Label({label: ':'}));
                row.add_suffix(min);
                row.add_suffix(new Gtk.Label({label: 'brillo', margin_start: 12}));
                row.add_suffix(level);
                row.add_suffix(new Gtk.Label({label: '%'}));
                row.add_suffix(del);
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
            const last = entries.length ? Schedule.toMinutes(entries[entries.length - 1].time) : 7 * 60;
            entries.push({time: Schedule.fromMinutes((last + 60) % (24 * 60)), level: 50});
            store();
            fill();
        });
        fill();
        return page;
    }

    // ── Atajos ──
    _shortcutsPage(settings, window) {
        const page = new Adw.PreferencesPage({title: 'Atajos', icon_name: 'input-keyboard-symbolic'});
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
