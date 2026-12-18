// Brillo: la aplicación (ventana propia). Usa los mismos ajustes que el icono de la barra superior.
// Se lanza con:  gjs -m app.js
import Gtk from 'gi://Gtk?version=4.0';
import Gdk from 'gi://Gdk?version=4.0';
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import System from 'system';

import * as Ddc from './ddc.js';
import * as Schedule from './schedule.js';
import * as Night from './nightlight.js';
import * as Profiles from './profiles.js';
import * as Sys from './system.js';
import {BrilloPages, idleGroup} from './pages.js';

const APP_ID = 'local.Brillo';
const VERSION = '1.0';
const DIR = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);

function loadSettings() {
    const source = Gio.SettingsSchemaSource.new_from_directory(`${DIR}/schemas`,
        Gio.SettingsSchemaSource.get_default(), false);
    const schema = source.lookup('org.gnome.shell.extensions.brillo-local', false);
    return new Gio.Settings({settings_schema: schema});
}

// ───────── Pantalla interna (portátiles): sysfs para leer, logind para escribir (sin contraseña) ─────────
class Backlight {
    constructor(name) {
        this.kind = 'internal';
        this.name = 'Pantalla del portátil';
        this.dev = name;
        this.id = `backlight:${name}`;
        this.hw = null;
        this.error = null;
        this._max = 1;
    }

    static list() {
        const out = [];
        const dir = Gio.File.new_for_path('/sys/class/backlight');
        try {
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null)))
                out.push(new Backlight(info.get_name()));
        } catch {}
        return out;
    }

    _readInt(file) {
        const [, bytes] = GLib.file_get_contents(`/sys/class/backlight/${this.dev}/${file}`);
        return Number(new TextDecoder().decode(bytes).trim());
    }

    async read() {
        try {
            this._max = this._readInt('max_brightness') || 1;
            this.hw = Math.round(this._readInt('brightness') * 100 / this._max);
            this.error = null;
        } catch (e) {
            this.error = e.message;
        }
        return this.hw;
    }

    set(percent) {
        this.hw = Math.max(0, Math.min(100, Math.round(percent)));
        return new Promise(resolve => {
            Gio.DBus.system.call('org.freedesktop.login1', '/org/freedesktop/login1/session/auto',
                'org.freedesktop.login1.Session', 'SetBrightness',
                new GLib.Variant('(ssu)', ['backlight', this.dev, Math.round(this.hw * this._max / 100)]),
                null, Gio.DBusCallFlags.NONE, -1, null, (c, res) => {
                    try {
                        c.call_finish(res);
                        this.error = null;
                    } catch (e) {
                        this.error = e.message;
                    }
                    resolve();
                });
        });
    }
}

// ───────── Fila con control deslizante ─────────
const SliderRow = GObject.registerClass(
class SliderRow extends Adw.PreferencesRow {
    _init(icon, title, onChange, settings = null) {
        super._init({activatable: false, title});
        const box = new Gtk.Box({spacing: 12, margin_top: 8, margin_bottom: 8, margin_start: 14, margin_end: 14});
        box.append(new Gtk.Image({icon_name: icon}));
        box.append(new Gtk.Label({label: title, xalign: 0, width_chars: 9}));
        this.scale = new Gtk.Scale({orientation: Gtk.Orientation.HORIZONTAL, draw_value: false, hexpand: true,
            adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 1, page_increment: 10})});
        box.append(this.scale);
        // Sin «rueda del ratón» activada, la rueda sobre el control mueve la página, no el brillo.
        const wheel = new Gtk.EventControllerScroll({flags: Gtk.EventControllerScrollFlags.VERTICAL,
            propagation_phase: Gtk.PropagationPhase.CAPTURE});
        wheel.connect('scroll', (_c, _dx, dy) => {
            const s = settings ?? this.get_root()?.settings;
            if (s?.get_boolean('scroll-wheel'))
                return false;
            const sw = this.get_ancestor(Gtk.ScrolledWindow.$gtype);
            if (sw) {
                const adj = sw.vadjustment;
                adj.value = Math.max(adj.lower, Math.min(adj.upper - adj.page_size, adj.value + dy * 50));
            }
            return true;
        });
        this.scale.add_controller(wheel);
        this._value = new Gtk.Label({label: '—', css_classes: ['dim-label', 'numeric'], width_chars: 5, xalign: 1});
        box.append(this._value);
        this.set_child(box);
        this._quiet = false;
        this.scale.connect('value-changed', () => {
            const v = Math.round(this.scale.get_value());
            this._value.label = `${v} %`;
            if (!this._quiet)
                onChange(v);
        });
    }

    setAccessibleName(name) {
        this.scale.update_property([Gtk.AccessibleProperty.LABEL], [name]);
    }

    setLevel(level) {
        this._quiet = true;
        this.scale.set_value(level ?? 0);
        this._value.label = level === null ? '—' : `${Math.round(level)} %`;
        this._quiet = false;
    }

    setError(err) {
        this.scale.sensitive = !err;
        if (err)
            this._value.label = 'sin respuesta';
    }
});

// ───────── Ventana ─────────
const BrilloWindow = GObject.registerClass(
class BrilloWindow extends Adw.ApplicationWindow {
    _init(app) {
        super._init({application: app, title: 'Brillo', default_width: 480, default_height: 800,
            icon_name: APP_ID});
        this.settings = app.settings;
        this.screens = [];
        this.rows = new Map();
        this._config = {};

        const header = new Adw.HeaderBar();
        const refresh = new Gtk.Button({icon_name: 'view-refresh-symbolic', tooltip_text: 'Buscar monitores otra vez'});
        refresh.connect('clicked', () => this.detect());
        header.pack_start(refresh);

        const menu = new Gio.Menu();
        menu.append('Ajustes', 'app.preferences');
        menu.append('Acerca de Brillo', 'app.about');
        header.pack_end(new Gtk.MenuButton({icon_name: 'open-menu-symbolic', menu_model: menu, tooltip_text: 'Menú principal'}));
        const link = new Gtk.ToggleButton({icon_name: 'insert-link-symbolic', tooltip_text: 'Mover todas juntas'});
        this.settings.bind('link-levels', link, 'active', Gio.SettingsBindFlags.DEFAULT);
        header.pack_end(link);
        const off = new Gtk.Button({icon_name: 'brillo-screen-off-symbolic', tooltip_text: 'Apagar pantallas (se encienden al mover el ratón)'});
        off.connect('clicked', () => Sys.screensOff(1000));
        header.pack_end(off);

        this._stack = new Gtk.Stack({transition_type: Gtk.StackTransitionType.CROSSFADE});
        const spinner = new Adw.Spinner({width_request: 32, height_request: 32});
        this._stack.add_named(new Adw.StatusPage({title: 'Buscando monitores…', child: spinner}), 'loading');
        const again = new Gtk.Button({label: 'Buscar otra vez', halign: Gtk.Align.CENTER, css_classes: ['pill', 'suggested-action']});
        again.connect('clicked', () => this.detect());
        this._empty = new Adw.StatusPage({icon_name: 'video-display-symbolic', title: 'No se encontraron pantallas',
            description: 'Enciende DDC/CI en el menú de tu monitor y vuelve a buscar.', child: again});
        this._stack.add_named(this._empty, 'empty');

        // Dos pestañas: Básico (lo de cada día) y Avanzado (el resto)
        const page = () => {
            const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 18,
                margin_top: 18, margin_bottom: 18, margin_start: 12, margin_end: 12});
            const sw = new Gtk.ScrolledWindow({child: new Adw.Clamp({maximum_size: 560, child: box}),
                hscrollbar_policy: Gtk.PolicyType.NEVER});
            return [box, sw];
        };
        let basicPage, advPage;
        [this._list, basicPage] = page();
        [this._adv, advPage] = page();
        this._views = new Adw.ViewStack();
        this._views.add_titled_with_icon(basicPage, 'basico', 'Básico', 'brillo-sun-symbolic');
        this._views.add_titled_with_icon(advPage, 'avanzado', 'Avanzado', 'emblem-system-symbolic');
        this._views.connect('notify::visible-child-name', () => {
            if (this._views.visible_child_name === 'avanzado')
                this._buildAdvanced();
        });
        this._stack.add_named(this._views, 'list');
        header.title_widget = new Adw.ViewSwitcher({stack: this._views, policy: Adw.ViewSwitcherPolicy.WIDE});
        if (GLib.getenv('BRILLO_TAB') === 'avanzado')
            this._views.visible_child_name = 'avanzado';

        this._banner = new Adw.Banner({title: 'El sol de la barra superior, los atajos y el horario se activan al volver a entrar en la sesión.',
            button_label: 'Cerrar sesión', revealed: false});
        this._banner.connect('button-clicked', () => {
            try {
                Gio.Subprocess.new(['gnome-session-quit', '--logout'], Gio.SubprocessFlags.NONE);
            } catch (e) {
                console.warn(e.message);
            }
        });
        const view = new Adw.ToolbarView({content: this._stack});
        view.add_top_bar(header);
        view.add_top_bar(this._banner);
        this._checkExtension();
        this.set_content(view);

        this._sigs = [
            this.settings.connect('changed::monitors', () => this._configChanged()),
            this.settings.connect('changed::show-all-slider', () => this._build()),
            this.settings.connect('changed::schedule-enabled', () => this._updateFooter()),
            this.settings.connect('changed::schedule', () => this._updateFooter()),
            this.settings.connect('changed::schedule-filter', () => this._updateFooter()),
            this.settings.connect('changed::show-contrast', () => this._build()),
            this.settings.connect('changed::profiles', () => this._fillProfiles()),
            this.settings.connect('changed::active-profile', () => this._fillProfiles()),
            ...['brightness-up-all', 'brightness-down-all'].map(k => this.settings.connect(`changed::${k}`, () => this._updateFooter())),
        ];
        // Al volver a la ventana, releer (el brillo pudo cambiar desde la barra o el monitor).
        this.connect('notify::is-active', () => {
            if (this.is_active && this.screens.length)
                this.readAll();
        });
        this._loadConfig();
        Sys.getSun().then(sun => {
            this._sun = sun;
            this._updateFooter();
        });
        this.detect();
    }

    _loadConfig() {
        try {
            this._config = JSON.parse(this.settings.get_string('monitors')) ?? {};
        } catch {
            this._config = {};
        }
    }

    _configChanged() {
        this._loadConfig();
        this._build();
    }

    cfg(s) {
        return this._config[s.id] ?? {};
    }

    nameOf(s) {
        return this.cfg(s).name || s.name;
    }

    visible() {
        return this.screens.filter(s => !this.cfg(s).hidden);
    }

    _range(s) {
        const c = this.cfg(s);
        const min = Math.max(0, Math.min(99, Number(c.min ?? 0)));
        return [min, Math.max(min + 1, Math.min(100, Number(c.max ?? 100)))];
    }

    levelOf(s) {
        if (s.hw === null || s.hw === undefined)
            return null;
        const [min, max] = this._range(s);
        return Math.max(0, Math.min(100, Math.round((s.hw - min) * 100 / (max - min))));
    }

    apply(s, level) {
        const [min, max] = this._range(s);
        s.set(min + Math.max(0, Math.min(100, level)) * (max - min) / 100).then(() => {
            if (s.error)
                this.rows.get(s)?.setError(true);
        });
    }

    _clearProfile() {
        if (this.settings.get_string('active-profile'))
            this.settings.set_string('active-profile', '');
    }

    applyProfile(p) {
        if (p.level !== null) {
            for (const s of this.visible())
                this.apply(s, p.level);
        }
        if (p.contrast !== null) {
            for (const s of this.visible().filter(x => this._hasContrast(x)))
                s.setContrast(p.contrast);
        }
        if (Night.available())
            Profiles.applyFilter(this._night ??= new Night.NightLight(), p.filter);
        this.settings.set_string('active-profile', p.name);
        this._refresh();
    }

    _profilesGroup() {
        const g = new Adw.PreferencesGroup({title: 'Perfiles',
            description: 'Brillo, contraste y filtro de un clic.'});
        const edit = new Gtk.Button({icon_name: 'document-edit-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Editar perfiles', css_classes: ['flat']});
        edit.connect('clicked', () => this._openPrefs('perfiles'));
        g.set_header_suffix(edit);
        this._profilesBox = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, homogeneous: true,
            max_children_per_line: 4, min_children_per_line: 2, column_spacing: 8, row_spacing: 8});
        g.add(this._profilesBox);
        this._fillProfiles();
        return g;
    }

    _fillProfiles() {
        if (!this._profilesBox)
            return;
        this._profilesBox.remove_all();
        const active = this.settings.get_string('active-profile');
        for (const p of Profiles.parse(this.settings.get_string('profiles'))) {
            const b = new Gtk.Button({label: p.name, tooltip_text: Profiles.describe(p),
                css_classes: p.name === active ? ['pill', 'suggested-action'] : ['pill']});
            b.update_property([Gtk.AccessibleProperty.LABEL], [`Perfil ${p.name}: ${Profiles.describe(p)}`]);
            b.connect('clicked', () => this.applyProfile(p));
            this._profilesBox.append(b);
        }
    }

    average() {
        const l = this.visible().map(s => this.levelOf(s)).filter(x => x !== null);
        return l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length) : null;
    }

    async detect() {
        this._stack.visible_child_name = 'loading';
        const screens = Backlight.list();
        try {
            if (!Ddc.ddcutilPath())
                throw new Error('Falta ddcutil. Instálalo con: sudo apt install ddcutil');
            for (const info of await Ddc.detect())
                screens.push(new Ddc.DdcDisplay(info));
            this._empty.description = 'Enciende DDC/CI en el menú de tu monitor y vuelve a buscar.';
        } catch (e) {
            this._empty.description = e.message;
        }
        await Promise.all(screens.map(s => s.read()));
        this.screens = screens;
        // Para la pestaña Monitores de Ajustes (si el icono de la barra aún no la guardó).
        const known = screens.map(s => ({id: s.id, name: s.name, kind: s.kind}));
        if (known.length && this.settings.get_string('known-monitors') === '[]')
            this.settings.set_string('known-monitors', JSON.stringify(known));
        this._build();
    }

    async readAll() {
        await Promise.all(this.screens.map(s => s.read()));
        this._refresh();
    }

    _checkExtension() {
        Gio.DBus.session.call('org.gnome.Shell.Extensions', '/org/gnome/Shell/Extensions',
            'org.gnome.Shell.Extensions', 'GetExtensionInfo', new GLib.Variant('(s)', ['brillo@local']),
            null, Gio.DBusCallFlags.NONE, 3000, null, (c, res) => {
                let active = false;
                try {
                    const [info] = c.call_finish(res).deepUnpack();
                    active = info.state?.deepUnpack?.() === 1;
                } catch {}
                this.extensionActive = active;
                this._banner.revealed = !active;
                this._updateFooter();
            });
    }

    _hasContrast(s) {
        return this.settings.get_boolean('show-contrast') && s.contrast !== null && s.contrast !== undefined && !!s.setContrast;
    }

    applyContrast(list, v) {
        for (const s of list)
            s.setContrast(v);
    }

    averageContrast(list) {
        const l = list.map(s => s.contrast).filter(x => x !== null && x !== undefined);
        return l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length) : null;
    }

    // Filtro de luz azul (Luz nocturna de GNOME)
    _nightGroup() {
        const nl = this._night ??= new Night.NightLight();
        if (this._nightSig)
            nl.disconnect(this._nightSig);
        const g = new Adw.PreferencesGroup({title: 'Filtro de luz azul',
            description: 'Pone las pantallas más cálidas (menos luz azul) para descansar la vista. Usa la Luz nocturna de GNOME.'});
        const exp = new Adw.ExpanderRow({title: 'Filtro de luz azul', show_enable_switch: true, expanded: true});
        exp.add_prefix(new Gtk.Image({icon_name: 'night-light-symbolic'}));
        g.add(exp);

        const when = new Adw.ComboRow({title: 'Cuándo', model: Gtk.StringList.new(Night.MODE_LABELS)});
        exp.add_row(when);
        const hourRow = (title, getter) => {
            const row = new Adw.ActionRow({title});
            const h = new Gtk.SpinButton({adjustment: new Gtk.Adjustment({lower: 0, upper: 23, step_increment: 1}),
                valign: Gtk.Align.CENTER, wrap: true, numeric: true, width_chars: 2});
            const m = new Gtk.SpinButton({adjustment: new Gtk.Adjustment({lower: 0, upper: 55, step_increment: 5}),
                valign: Gtk.Align.CENTER, wrap: true, numeric: true, width_chars: 2});
            for (const sb of [h, m])
                sb.connect('output', () => (sb.text = String(sb.value).padStart(2, '0'), true));
            row.add_suffix(h);
            row.add_suffix(new Gtk.Label({label: ':'}));
            row.add_suffix(m);
            row._set = v => {
                h.value = Math.floor(v);
                m.value = Math.round((v % 1) * 60 / 5) * 5 % 60;
            };
            row._get = () => h.value + m.value / 60;
            row._spins = [h, m];
            return row;
        };
        const fromRow = hourRow('Desde las');
        const toRow = hourRow('Hasta las');
        exp.add_row(fromRow);
        exp.add_row(toRow);
        const intensity = new SliderRow('night-light-symbolic', 'Intensidad', v => (nl.intensity = v));
        intensity.setAccessibleName('Intensidad del filtro de luz azul');
        exp.add_row(intensity);

        let quiet = false;
        const sync = () => {
            quiet = true;
            exp.enable_expansion = nl.enabled;
            const mode = nl.mode;
            when.selected = Night.MODES.indexOf(mode);
            fromRow.visible = toRow.visible = mode === 'custom';
            if (mode === 'custom') {
                fromRow._set(nl.from);
                toRow._set(nl.to);
            }
            intensity.setLevel(nl.intensity);
            nl.isActive(active => {
                exp.subtitle = !nl.enabled ? 'Apagado'
                    : active ? 'Encendido ahora' : 'Encendido, se activará a su hora';
            });
            quiet = false;
        };
        exp.connect('notify::enable-expansion', () => {
            if (!quiet)
                nl.enabled = exp.enable_expansion;
        });
        when.connect('notify::selected', () => {
            if (quiet)
                return;
            nl.setMode(Night.MODES[when.selected], {from: 20, to: 7});
        });
        for (const sb of [...fromRow._spins, ...toRow._spins]) {
            sb.connect('value-changed', () => {
                if (!quiet)
                    nl.setMode('custom', {from: fromRow._get(), to: toRow._get()});
            });
        }
        this._nightSig = nl.connect(() => sync());
        sync();
        return g;
    }

    _openPrefs(page) {
        this.application.openPreferences(page);
    }

    _build() {
        let child;
        while ((child = this._list.get_first_child()))
            this._list.remove(child);
        this.rows.clear();
        this.contrastRows = new Map();
        this._allRow = null;
        this._allContrastRow = null;
        const screens = this.visible();
        if (!screens.length) {
            this._stack.visible_child_name = 'empty';
            return;
        }
        const withContrast = screens.filter(s => this._hasContrast(s));
        if (screens.length > 1 && this.settings.get_boolean('show-all-slider')) {
            const g = new Adw.PreferencesGroup({title: 'Todas las pantallas'});
            this._allRow = new SliderRow('brillo-sun-symbolic', 'Brillo', v => {
                this._clearProfile();
                for (const s of this.visible())
                    this.apply(s, v);
                this._refresh('all');
            });
            this._allRow.setAccessibleName('Brillo de todas las pantallas');
            g.add(this._allRow);
            if (withContrast.length > 1) {
                this._allContrastRow = new SliderRow('brillo-contrast-symbolic', 'Contraste', v => {
                    this.applyContrast(withContrast, v);
                    this._refresh('call');
                });
                this._allContrastRow.setAccessibleName('Contraste de todas las pantallas');
                g.add(this._allContrastRow);
            }
            this._list.append(g);
        }
        for (const s of screens) {
            const g = new Adw.PreferencesGroup({title: this.nameOf(s)});
            const row = new SliderRow('brillo-sun-symbolic', 'Brillo', v => {
                this._clearProfile();
                if (this.settings.get_boolean('link-levels')) {
                    for (const o of this.visible())
                        this.apply(o, v);
                } else {
                    this.apply(s, v);
                }
                this._refresh(s);
            });
            row.setAccessibleName(`Brillo de ${this.nameOf(s)}`);
            this.rows.set(s, row);
            g.add(row);
            if (this._hasContrast(s)) {
                const c = new SliderRow('brillo-contrast-symbolic', 'Contraste', v => {
                    this.applyContrast(this.settings.get_boolean('link-levels') ? withContrast : [s], v);
                    this._refresh(`c:${s.id}`);
                });
                c.setAccessibleName(`Contraste de ${this.nameOf(s)}`);
                this.contrastRows.set(s, c);
                g.add(c);
            }
            this._list.append(g);
        }

        this._list.append(this._profilesGroup());

        if (Night.available())
            this._list.append(this._nightGroup());

        // Automático: horario y atajos, a la vista.
        const auto = new Adw.PreferencesGroup({title: 'Automático'});
        this._schedRow = new Adw.ActionRow({title: 'Brillo y filtro según la hora', activatable: true});
        this._schedRow.add_prefix(new Gtk.Image({icon_name: 'alarm-symbolic'}));
        const sw = new Gtk.Switch({valign: Gtk.Align.CENTER});
        this.settings.bind('schedule-enabled', sw, 'active', Gio.SettingsBindFlags.DEFAULT);
        this._schedRow.add_suffix(sw);
        this._schedRow.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        this._schedRow.connect('activated', () => this._openPrefs('horario'));
        auto.add(this._schedRow);
        this._keysRow = new Adw.ActionRow({title: 'Atajos de teclado', activatable: true});
        this._keysRow.add_prefix(new Gtk.Image({icon_name: 'input-keyboard-symbolic'}));
        this._keysRow.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        this._keysRow.connect('activated', () => this._openPrefs('atajos'));
        auto.add(this._keysRow);
        this._list.append(auto);

        this._footer = new Gtk.Label({wrap: true, xalign: 0, css_classes: ['dim-label', 'caption'], margin_start: 6});
        this._list.append(this._footer);
        this._updateFooter();
        this._refresh();
        this._stack.visible_child_name = 'list';
        this._advBuilt = false;
        if (this._views.visible_child_name === 'avanzado')
            this._buildAdvanced();
    }

    // ───── Pestaña Avanzado ─────
    async _buildAdvanced() {
        if (this._advBuilt)
            return;
        this._advBuilt = true;
        let child;
        while ((child = this._adv.get_first_child()))
            this._adv.remove(child);
        const loading = new Adw.Spinner({height_request: 32, margin_top: 24});
        this._adv.append(loading);
        const ddc = this.visible().filter(s => s.kind === 'ddc');
        await Promise.all(ddc.map(s => s.readAdvanced()));
        if (loading.get_parent())
            this._adv.remove(loading);

        for (const s of ddc)
            this._adv.append(this._advancedMonitor(s));

        this._adv.append(idleGroup(this.settings));

        const more = new Adw.PreferencesGroup({title: 'Más ajustes'});
        const link = (title, subtitle, icon, page) => {
            const r = new Adw.ActionRow({title, subtitle, activatable: true});
            r.add_prefix(new Gtk.Image({icon_name: icon}));
            r.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
            r.connect('activated', () => this._openPrefs(page));
            more.add(r);
        };
        link('Monitores', 'Nombre, ocultar y rango (mínimo y máximo) de cada monitor', 'video-display-symbolic', 'monitores');
        link('Perfiles', 'Crear, cambiar o quitar perfiles', 'view-grid-symbolic', 'perfiles');
        link('Horario', 'Horas fijas o según el amanecer y el atardecer', 'alarm-symbolic', 'horario');
        link('Atajos de teclado', 'Brillo, contraste, filtro, perfiles y apagar pantallas', 'input-keyboard-symbolic', 'atajos');
        link('General', 'Paso de la rueda, aviso en pantalla y controles visibles', 'preferences-system-symbolic', 'general');
        this._adv.append(more);

        const term = new Adw.PreferencesGroup({title: 'Desde la terminal',
            description: 'La orden «brillo» hace lo mismo sin abrir la ventana. Útil para tus propios atajos o scripts.'});
        const examples = [
            ['brillo', 'Ver pantallas y niveles'],
            ['brillo 60', 'Brillo de todas al 60 %'],
            ['brillo +10', 'Subir (o bajar con -10)'],
            ['brillo 40 --pantalla 2', 'Solo una pantalla (número o nombre)'],
            ['brillo contraste 70', 'Contraste'],
            ['brillo filtro 50', 'Filtro de luz azul (on, off o %)'],
            ['brillo perfil Noche', 'Aplicar un perfil'],
            ['brillo apagar', 'Apagar las pantallas'],
        ];
        for (const [cmd, what] of examples) {
            const r = new Adw.ActionRow({title: cmd, subtitle: what, title_selectable: true, css_classes: ['monospace']});
            const copy = new Gtk.Button({icon_name: 'edit-copy-symbolic', valign: Gtk.Align.CENTER, css_classes: ['flat'],
                tooltip_text: 'Copiar'});
            copy.connect('clicked', () => this.get_clipboard().set(cmd));
            r.add_suffix(copy);
            term.add(r);
        }
        this._adv.append(term);
    }

    _advancedMonitor(s) {
        const g = new Adw.PreferencesGroup({title: this.nameOf(s)});
        let any = false;

        if (s.input !== null && s.inputs?.length > 1) {
            any = true;
            const row = new Adw.ComboRow({title: 'Entrada', subtitle: 'Por dónde recibe la imagen el monitor',
                model: Gtk.StringList.new(s.inputs.map(o => o.label))});
            row.add_prefix(new Gtk.Image({icon_name: 'video-joined-displays-symbolic'}));
            let cur = Math.max(0, s.inputs.findIndex(o => o.value === s.input));
            row.selected = cur;
            row.connect('notify::selected', () => {
                const want = s.inputs[row.selected];
                if (row.selected === cur || !want)
                    return;
                const d = new Adw.AlertDialog({heading: `¿Cambiar a ${want.label}?`,
                    body: `${this.nameOf(s)} dejará de mostrar este escritorio si no hay nada conectado a ${want.label}. Para volver, usa los botones del propio monitor.`});
                d.add_response('cancel', 'Cancelar');
                d.add_response('ok', 'Cambiar');
                d.set_response_appearance('ok', Adw.ResponseAppearance.DESTRUCTIVE);
                d.connect('response', (_d, r) => {
                    if (r === 'ok') {
                        s.setValue(Ddc.INPUT, want.value);
                        cur = row.selected;
                    } else {
                        row.selected = cur;
                    }
                });
                d.present(this);
            });
            g.add(row);
        }

        if (s.volume !== null && s.volume !== undefined) {
            any = true;
            const v = new SliderRow('audio-volume-high-symbolic', 'Volumen', x => s.setContinuous(Ddc.VOLUME, x));
            v.setAccessibleName(`Volumen de ${this.nameOf(s)}`);
            v.setLevel(s.volume);
            g.add(v);
        }

        if (s.preset !== null && s.presets?.length) {
            any = true;
            const custom = s.presets.find(o => o.value === 0x0b);
            const row = new Adw.ComboRow({title: 'Modo de color',
                subtitle: 'La temperatura de color del propio monitor. Más K = más azulado',
                model: Gtk.StringList.new(s.presets.map(o => o.label))});
            row.add_prefix(new Gtk.Image({icon_name: 'applications-graphics-symbolic'}));
            row.selected = Math.max(0, s.presets.findIndex(o => o.value === s.preset));
            g.add(row);
            const gains = [];
            if (custom && Object.values(s.gains ?? {}).some(x => x !== null)) {
                for (const [code, name] of [[Ddc.GAIN_R, 'Rojo'], [Ddc.GAIN_G, 'Verde'], [Ddc.GAIN_B, 'Azul']]) {
                    if (s.gains[code] === null || s.gains[code] === undefined)
                        continue;
                    const r = new SliderRow('color-select-symbolic', name, x => s.setContinuous(code, x));
                    r.setAccessibleName(`${name} de ${this.nameOf(s)}`);
                    r.setLevel(s.gains[code]);
                    gains.push(r);
                    g.add(r);
                }
            }
            const syncGains = () => {
                const isCustom = s.preset === 0x0b;
                for (const r of gains)
                    r.sensitive = isCustom;
                if (gains.length)
                    row.subtitle = isCustom ? 'Mueve el rojo, el verde y el azul a tu gusto'
                        : 'La temperatura de color del propio monitor. Elige «Personalizado» para mover rojo, verde y azul';
            };
            let cur = row.selected;
            const change = want => {
                s.setValue(Ddc.PRESET, want.value).then(async () => {
                    // Algunos monitores cambian el brillo o el contraste con el modo de color.
                    await s.read();
                    this._refresh();
                });
                cur = row.selected;
                syncGains();
            };
            row.connect('notify::selected', () => {
                const want = s.presets[row.selected];
                if (!want || row.selected === cur)
                    return;
                const from = s.presets[cur];
                if (!from?.oneWay) {
                    change(want);
                    return;
                }
                const d = new Adw.AlertDialog({heading: `¿Cambiar a ${want.label}?`,
                    body: `${this.nameOf(s)} no deja volver a «${from.label}» desde el ordenador. Para volver, tendrás que usar el menú del propio monitor.`});
                d.add_response('cancel', 'Cancelar');
                d.add_response('ok', 'Cambiar');
                d.connect('response', (_d, r) => {
                    if (r === 'ok')
                        change(want);
                    else
                        row.selected = cur;
                });
                d.present(this);
            });
            syncGains();
        }

        if (!any)
            g.add(new Adw.ActionRow({title: 'Este monitor no tiene ajustes avanzados por DDC/CI'}));
        return g;
    }

    _refresh(except = null) {
        for (const [s, row] of this.rows) {
            if (s !== except)
                row.setLevel(this.levelOf(s));
            row.setError(!!s.error);
        }
        if (this._allRow && except !== 'all')
            this._allRow.setLevel(this.average());
        for (const [s, row] of this.contrastRows ?? []) {
            if (except !== `c:${s.id}`)
                row.setLevel(s.contrast);
        }
        if (this._allContrastRow && except !== 'call')
            this._allContrastRow.setLevel(this.averageContrast([...(this.contrastRows ?? new Map()).keys()]));
    }

    _updateFooter() {
        if (!this._footer)
            return;
        const pretty = a => {
            if (!a)
                return 'sin atajo';
            const [ok, key, mods] = Gtk.accelerator_parse(a);
            return ok && key ? Gtk.accelerator_get_label(key, mods) : a;
        };
        if (this.settings.get_boolean('schedule-enabled')) {
            const entries = Schedule.parse(this.settings.get_string('schedule'), this._sun ?? Schedule.DEFAULT_SUN);
            const now = GLib.DateTime.new_now_local();
            const {active, next} = Schedule.current(entries, now.get_hour() * 60 + now.get_minute());
            const f = this.settings.get_boolean('schedule-filter');
            const fmt = e => f ? `${e.level} % (filtro ${e.filter} %)` : `${e.level} %`;
            this._schedRow.subtitle = active && next && next !== active
                ? `Ahora ${fmt(active)}; ${next.time.includes(':') ? `a las ${next.time}` : Schedule.label(next)} pasa a ${fmt(next)}`
                : 'Activo';
        } else {
            this._schedRow.subtitle = 'Apagado. Pulsa para elegir horas y niveles';
        }
        this._keysRow.subtitle = `Subir: ${pretty(this.settings.get_strv('brightness-up-all')[0])} · Bajar: ${pretty(this.settings.get_strv('brightness-down-all')[0])}`;
        this._footer.label = this.extensionActive
            ? 'Al cerrar esta ventana, Brillo sigue en la barra superior: el sol de arriba a la derecha. Al minimizarla, también se esconde ahí.'
            : 'Cuando vuelvas a entrar en la sesión, Brillo también estará en la barra superior (el sol), con la rueda del ratón, los atajos y el horario.';
    }

    vfunc_close_request() {
        this._sigs.forEach(id => this.settings.disconnect(id));
        if (this._nightSig)
            this._night.disconnect(this._nightSig);
        return false;
    }
});

// ───────── Aplicación ─────────
const BrilloApp = GObject.registerClass(
class BrilloApp extends Adw.Application {
    _init() {
        super._init({application_id: APP_ID, flags: Gio.ApplicationFlags.DEFAULT_FLAGS});
        GLib.set_application_name('Brillo');
        this.settings = loadSettings();

        const prefs = new Gio.SimpleAction({name: 'preferences'});
        prefs.connect('activate', () => this.openPreferences());
        this.add_action(prefs);

        this.set_accels_for_action('app.preferences', ['<Control>comma']);

        const about = new Gio.SimpleAction({name: 'about'});
        about.connect('activate', () => new Adw.AboutDialog({
            application_name: 'Brillo', application_icon: APP_ID, version: VERSION,
            developer_name: 'Mizar Contasti', license_type: Gtk.License.MIT_X11,
            comments: 'Brillo de todas tus pantallas en un solo lugar: monitores externos por DDC/CI y la pantalla del portátil.',
        }).present(this.active_window));
        this.add_action(about);

        // La barra superior la llama al minimizar la ventana: se esconde en el sol en vez de quedarse en el dock.
        const hide = new Gio.SimpleAction({name: 'esconder'});
        hide.connect('activate', () => this.get_windows().forEach(w => w.set_visible(false)));
        this.add_action(hide);

        const quit = new Gio.SimpleAction({name: 'quit'});
        quit.connect('activate', () => this.quit());
        this.add_action(quit);
        this.set_accels_for_action('app.quit', ['<Control>q']);
        this.set_accels_for_action('window.close', ['<Control>w']);
    }

    openPreferences(page = null) {
        if (!this._prefs) {
            this._prefs = new Adw.PreferencesWindow({title: 'Ajustes de Brillo', application: this,
                transient_for: this.active_window, default_width: 720, default_height: 720, search_enabled: false});
            new BrilloPages().fill(this._prefs, this.settings, this._prefs);
            this._prefs.connect('close-request', () => {
                this._prefs = null;
                return false;
            });
        }
        if (page)
            this._prefs.visible_page_name = page;
        this._prefs.present();
    }

    vfunc_startup() {
        super.vfunc_startup();
        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(`${DIR}/icons`);
    }

    vfunc_activate() {
        (this.active_window ?? this.get_windows()[0] ?? new BrilloWindow(this)).present();
        if (GLib.getenv('BRILLO_PREFS'))
            this.openPreferences(GLib.getenv('BRILLO_PREFS'));
    }
});

new BrilloApp().run([System.programInvocationName, ...ARGV]);
