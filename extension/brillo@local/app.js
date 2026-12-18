// Brillo: la aplicación (ventana propia). Usa los mismos ajustes que el icono de la barra superior.
// Se lanza con:  gjs -m app.js
import Gtk from 'gi://Gtk?version=4.0';
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import System from 'system';

import * as Ddc from './ddc.js';
import * as Schedule from './schedule.js';
import {BrilloPages} from './pages.js';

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
    _init(icon, title, onChange) {
        super._init({activatable: false, title});
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6,
            margin_top: 12, margin_bottom: 10, margin_start: 14, margin_end: 14});
        const top = new Gtk.Box({spacing: 10});
        top.append(new Gtk.Image({icon_name: icon}));
        this._title = new Gtk.Label({label: title, xalign: 0, hexpand: true, css_classes: ['heading'],
            ellipsize: 3});
        this._value = new Gtk.Label({label: '—', css_classes: ['dim-label', 'numeric']});
        top.append(this._title);
        top.append(this._value);
        box.append(top);
        this.scale = new Gtk.Scale({orientation: Gtk.Orientation.HORIZONTAL, draw_value: false, hexpand: true,
            adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 1, page_increment: 10})});
        this.scale.update_property([Gtk.AccessibleProperty.LABEL], [title]);
        box.append(this.scale);
        this.set_child(box);
        this._quiet = false;
        this.scale.connect('value-changed', () => {
            const v = Math.round(this.scale.get_value());
            this._value.label = `${v} %`;
            if (!this._quiet)
                onChange(v);
        });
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
        super._init({application: app, title: 'Brillo', default_width: 460, default_height: 520,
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

        this._stack = new Gtk.Stack({transition_type: Gtk.StackTransitionType.CROSSFADE});
        const spinner = new Adw.Spinner({width_request: 32, height_request: 32});
        this._stack.add_named(new Adw.StatusPage({title: 'Buscando monitores…', child: spinner}), 'loading');
        const again = new Gtk.Button({label: 'Buscar otra vez', halign: Gtk.Align.CENTER, css_classes: ['pill', 'suggested-action']});
        again.connect('clicked', () => this.detect());
        this._empty = new Adw.StatusPage({icon_name: 'video-display-symbolic', title: 'No se encontraron pantallas',
            description: 'Enciende DDC/CI en el menú de tu monitor y vuelve a buscar.', child: again});
        this._stack.add_named(this._empty, 'empty');

        this._list = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 18,
            margin_top: 18, margin_bottom: 18, margin_start: 12, margin_end: 12});
        const clamp = new Adw.Clamp({maximum_size: 560, child: this._list});
        this._stack.add_named(new Gtk.ScrolledWindow({child: clamp, hscrollbar_policy: Gtk.PolicyType.NEVER}), 'list');

        const view = new Adw.ToolbarView({content: this._stack});
        view.add_top_bar(header);
        this.set_content(view);

        this._sigs = [
            this.settings.connect('changed::monitors', () => this._configChanged()),
            this.settings.connect('changed::show-all-slider', () => this._build()),
            this.settings.connect('changed::schedule-enabled', () => this._updateFooter()),
            this.settings.connect('changed::schedule', () => this._updateFooter()),
        ];
        // Al volver a la ventana, releer (el brillo pudo cambiar desde la barra o el monitor).
        this.connect('notify::is-active', () => {
            if (this.is_active && this.screens.length)
                this.readAll();
        });
        this._loadConfig();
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

    _build() {
        let child;
        while ((child = this._list.get_first_child()))
            this._list.remove(child);
        this.rows.clear();
        this._allRow = null;
        const screens = this.visible();
        if (!screens.length) {
            this._stack.visible_child_name = 'empty';
            return;
        }
        if (screens.length > 1 && this.settings.get_boolean('show-all-slider')) {
            const g = new Adw.PreferencesGroup();
            this._allRow = new SliderRow('display-brightness-symbolic', 'Todas las pantallas', v => {
                for (const s of this.visible())
                    this.apply(s, v);
                this._refresh('all');
            });
            g.add(this._allRow);
            this._list.append(g);
        }
        const g = new Adw.PreferencesGroup({title: 'Pantallas'});
        for (const s of screens) {
            const row = new SliderRow(s.kind === 'internal' ? 'computer-symbolic' : 'video-display-symbolic',
                this.nameOf(s), v => {
                    if (this.settings.get_boolean('link-levels')) {
                        for (const o of this.visible())
                            this.apply(o, v);
                    } else {
                        this.apply(s, v);
                    }
                    this._refresh(s);
                });
            this.rows.set(s, row);
            g.add(row);
        }
        this._list.append(g);
        this._footer = new Gtk.Label({wrap: true, xalign: 0, css_classes: ['dim-label', 'caption'], margin_start: 6});
        this._list.append(this._footer);
        this._updateFooter();
        this._refresh();
        this._stack.visible_child_name = 'list';
    }

    _refresh(except = null) {
        for (const [s, row] of this.rows) {
            if (s !== except)
                row.setLevel(this.levelOf(s));
            row.setError(!!s.error);
        }
        if (this._allRow && except !== 'all')
            this._allRow.setLevel(this.average());
    }

    _updateFooter() {
        if (!this._footer)
            return;
        const lines = [];
        if (this.settings.get_boolean('schedule-enabled')) {
            const entries = Schedule.parse(this.settings.get_string('schedule'));
            const now = GLib.DateTime.new_now_local();
            const {active, next} = Schedule.current(entries, now.get_hour() * 60 + now.get_minute());
            if (active && next && next !== active)
                lines.push(`Horario activo: ${active.level} % ahora, ${next.level} % a las ${next.time}.`);
        }
        lines.push('También puedes usar el icono del sol de la barra superior, la rueda del ratón sobre él y los atajos de teclado.');
        this._footer.label = lines.join('\n');
    }

    vfunc_close_request() {
        this._sigs.forEach(id => this.settings.disconnect(id));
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
        prefs.connect('activate', () => {
            if (this._prefs) {
                this._prefs.present();
                return;
            }
            this._prefs = new Adw.PreferencesWindow({title: 'Ajustes de Brillo', application: this,
                default_width: 620, default_height: 720, search_enabled: false});
            new BrilloPages().fill(this._prefs, this.settings, this._prefs);
            this._prefs.connect('close-request', () => {
                this._prefs = null;
                return false;
            });
            this._prefs.present();
        });
        this.add_action(prefs);
        this.set_accels_for_action('app.preferences', ['<Control>comma']);

        const about = new Gio.SimpleAction({name: 'about'});
        about.connect('activate', () => new Adw.AboutDialog({
            application_name: 'Brillo', application_icon: APP_ID, version: VERSION,
            developer_name: 'Mizar Contasti', license_type: Gtk.License.MIT_X11,
            comments: 'Brillo de todas tus pantallas en un solo lugar: monitores externos por DDC/CI y la pantalla del portátil.',
        }).present(this.active_window));
        this.add_action(about);

        const quit = new Gio.SimpleAction({name: 'quit'});
        quit.connect('activate', () => this.quit());
        this.add_action(quit);
        this.set_accels_for_action('app.quit', ['<Control>q']);
        this.set_accels_for_action('window.close', ['<Control>w']);
    }

    vfunc_activate() {
        (this.active_window ?? new BrilloWindow(this)).present();
    }
});

new BrilloApp().run([System.programInvocationName, ...ARGV]);
