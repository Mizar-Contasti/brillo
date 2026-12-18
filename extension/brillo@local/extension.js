// Brillo: control del brillo de todas las pantallas desde la barra superior de GNOME.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import * as Ddc from './ddc.js';
import * as Schedule from './schedule.js';

const KEYS = ['brightness-up-all', 'brightness-down-all', 'brightness-up-monitor', 'brightness-down-monitor'];
const SCHEDULE_TICK_S = 30;
const FADE_STEP_S = 10;

// ───────────────────────── Pantallas ─────────────────────────

// Pantalla interna: usa el control de brillo del propio GNOME (Mutter → logind/sysfs).
class InternalScreen {
    constructor(scale) {
        this.kind = 'internal';
        this.scale = scale;
        this.id = `internal:${scale.name}`;
        this.name = scale.name;
        this.error = null;
    }

    get hw() {
        return Math.round(this.scale.value * 100);
    }

    get monitorIndex() {
        return this.scale.monitor.get_number();
    }

    async read() {
        return this.hw;
    }

    set(percent) {
        this.scale.value = Math.max(0, Math.min(100, percent)) / 100;
        return Promise.resolve();
    }
}

// Pantalla externa por DDC/CI, enlazada con el monitor que ve Mutter (por su conector).
class ExternalScreen extends Ddc.DdcDisplay {
    get monitorIndex() {
        return findLogicalMonitor(this.connector)?.get_number() ?? -1;
    }
}

function* allMonitors() {
    const mm = global.backend.get_monitor_manager();
    for (const lm of mm.get_logical_monitors()) {
        for (const m of lm.get_monitors())
            yield [lm, m];
    }
}

function findLogicalMonitor(connector) {
    for (const [lm, m] of allMonitors()) {
        if (m.get_connector() === connector)
            return lm;
    }
    return null;
}

function gnomeDisplayName(connector) {
    for (const [, m] of allMonitors()) {
        if (m.get_connector() === connector)
            return m.get_display_name();
    }
    return null;
}

// ───────────────────────── Fila del menú ─────────────────────────

const SliderRow = GObject.registerClass(
class SliderRow extends PopupMenu.PopupBaseMenuItem {
    _init(iconName, title, onChange) {
        super._init({activate: false, hover: false, can_focus: false, style_class: 'brillo-row'});
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this.add_child(box);

        const top = new St.BoxLayout({style_class: 'brillo-row-top', x_expand: true});
        this._icon = new St.Icon({icon_name: iconName, style_class: 'brillo-row-icon'});
        this._title = new St.Label({text: title, style_class: 'brillo-row-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        this._value = new St.Label({text: '', style_class: 'brillo-row-value', y_align: Clutter.ActorAlign.CENTER});
        top.add_child(this._icon);
        top.add_child(this._title);
        top.add_child(this._value);
        box.add_child(top);

        this.slider = new Slider(0);
        this.slider.accessible_name = title;
        box.add_child(this.slider);

        this._quiet = false;
        this.slider.connect('notify::value', () => {
            const level = Math.round(this.slider.value * 100);
            this._value.text = `${level} %`;
            if (!this._quiet)
                onChange(level);
        });
    }

    setLevel(level) {
        this._quiet = true;
        this.slider.value = Math.max(0, Math.min(100, level ?? 0)) / 100;
        this._value.text = level === null ? '—' : `${Math.round(level)} %`;
        this._quiet = false;
    }

    setError(text) {
        this.slider.reactive = !text;
        this.slider.opacity = text ? 100 : 255;
        if (text)
            this._value.text = text;
    }
});

// ───────────────────────── Indicador ─────────────────────────

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.5, 'Brillo', false);
        this._ext = ext;
        this.add_style_class_name('brillo-indicator');
        this.add_child(new St.Icon({icon_name: 'display-brightness-symbolic', style_class: 'system-status-icon'}));
        this.accessible_name = 'Brillo de las pantallas';

        this._scrollAccum = 0;
        this.connect('scroll-event', (_a, event) => this._onScroll(event));

        // Cabecera: título + vincular + buscar + ajustes
        const header = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false, style_class: 'brillo-header'});
        header.add_child(new St.Label({text: 'Brillo', style_class: 'brillo-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER}));
        this._linkButton = this._iconButton('insert-link-symbolic', 'Mover todas juntas', true);
        this._linkButton.connect('notify::checked', () =>
            ext.settings.set_boolean('link-levels', this._linkButton.checked));
        const refresh = this._iconButton('view-refresh-symbolic', 'Buscar monitores otra vez');
        refresh.connect('clicked', () => ext.ctl.detect());
        const prefs = this._iconButton('emblem-system-symbolic', 'Ajustes');
        prefs.connect('clicked', () => {
            this.menu.close();
            ext.openPreferences();
        });
        header.add_child(this._linkButton);
        header.add_child(refresh);
        header.add_child(prefs);
        this.menu.addMenuItem(header);

        this._section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._section);

        this._footer = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'brillo-footer'});
        this._footerLabel = new St.Label({text: '', x_expand: true});
        this._footer.add_child(this._footerLabel);
        this.menu.addMenuItem(this._footer);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                ext.ctl.readAll();
        });
        this._rows = new Map();
        this._allRow = null;
        this.syncLink();
    }

    _iconButton(icon, label, toggle = false) {
        const b = new St.Button({style_class: 'icon-button brillo-button', can_focus: true, toggle_mode: toggle,
            accessible_name: label, child: new St.Icon({icon_name: icon, style_class: 'popup-menu-icon'})});
        return b;
    }

    syncLink() {
        this._linkButton.checked = this._ext.settings.get_boolean('link-levels');
    }

    rebuild() {
        const ctl = this._ext.ctl;
        this._section.removeAll();
        this._rows.clear();
        this._allRow = null;
        const screens = ctl.visibleScreens();

        if (screens.length === 0) {
            const msg = ctl.detecting ? 'Buscando monitores…' : (ctl.lastError
                ? `No se pudo usar ddcutil: ${ctl.lastError}` : 'No hay pantallas con brillo ajustable.');
            this._section.addMenuItem(new PopupMenu.PopupMenuItem(msg, {reactive: false}));
        }

        if (screens.length > 1 && this._ext.settings.get_boolean('show-all-slider')) {
            this._allRow = new SliderRow('display-brightness-symbolic', 'Todas las pantallas', level => ctl.setAll(level));
            this._allRow.add_style_class_name('brillo-all');
            this._section.addMenuItem(this._allRow);
            this._section.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
        for (const s of screens) {
            const row = new SliderRow(s.kind === 'internal' ? 'computer-symbolic' : 'video-display-symbolic',
                ctl.nameOf(s), level => ctl.setLevel(s, level));
            this._rows.set(s, row);
            this._section.addMenuItem(row);
        }
        this.updateValues();
    }

    updateValues() {
        const ctl = this._ext.ctl;
        for (const [s, row] of this._rows) {
            row.setLevel(ctl.levelOf(s));
            row.setError(s.error ? 'sin respuesta' : null);
        }
        this._allRow?.setLevel(ctl.averageLevel());
        this._footerLabel.text = ctl.scheduleText();
        this._footer.visible = this._footerLabel.text !== '';
    }

    // Solo actualiza las filas que no se están arrastrando.
    updateOthers(except) {
        const ctl = this._ext.ctl;
        for (const [s, row] of this._rows) {
            if (s !== except)
                row.setLevel(ctl.levelOf(s));
        }
        if (this._allRow && except !== 'all')
            this._allRow.setLevel(ctl.averageLevel());
    }

    _onScroll(event) {
        const dir = event.get_scroll_direction();
        let steps = 0;
        if (dir === Clutter.ScrollDirection.UP)
            steps = 1;
        else if (dir === Clutter.ScrollDirection.DOWN)
            steps = -1;
        else if (dir === Clutter.ScrollDirection.SMOOTH) {
            const [, dy] = event.get_scroll_delta();
            this._scrollAccum -= dy;
            steps = Math.trunc(this._scrollAccum);
            this._scrollAccum -= steps;
        }
        if (steps)
            this._ext.ctl.stepAll(steps * this._ext.settings.get_int('step'), {osd: !this.menu.isOpen});
        return Clutter.EVENT_STOP;
    }
});

// ───────────────────────── Lógica ─────────────────────────

class Controller {
    constructor(ext) {
        this._ext = ext;
        this.settings = ext.settings;
        this.screens = [];
        this.detecting = false;
        this.lastError = null;
        this._config = {};
        this._loadConfig();
        this._schedIndex = null;
        this._fadeId = 0;
        this._detectId = 0;
        this._cancel = new Gio.Cancellable();
    }

    _loadConfig() {
        try {
            this._config = JSON.parse(this.settings.get_string('monitors')) ?? {};
        } catch {
            this._config = {};
        }
    }

    configChanged() {
        this._loadConfig();
        this._ext.indicator?.rebuild();
    }

    cfg(s) {
        return this._config[s.id] ?? {};
    }

    nameOf(s) {
        const c = this.cfg(s);
        if (c.name)
            return c.name;
        if (s.kind === 'ddc')
            return gnomeDisplayName(s.connector) ?? s.name;
        return s.name;
    }

    visibleScreens() {
        return this.screens.filter(s => !this.cfg(s).hidden);
    }

    _range(s) {
        const c = this.cfg(s);
        const min = Math.max(0, Math.min(99, Number(c.min ?? 0)));
        const max = Math.max(min + 1, Math.min(100, Number(c.max ?? 100)));
        return [min, max];
    }

    // Nivel que ve el usuario (0–100), ya con el mínimo y el máximo de cada monitor.
    levelOf(s) {
        if (s.hw === null || s.hw === undefined)
            return null;
        const [min, max] = this._range(s);
        return Math.max(0, Math.min(100, Math.round((s.hw - min) * 100 / (max - min))));
    }

    _hwFor(s, level) {
        const [min, max] = this._range(s);
        return min + Math.max(0, Math.min(100, level)) * (max - min) / 100;
    }

    averageLevel() {
        const levels = this.visibleScreens().map(s => this.levelOf(s)).filter(l => l !== null);
        return levels.length ? Math.round(levels.reduce((a, b) => a + b, 0) / levels.length) : null;
    }

    _apply(s, level) {
        return s.set(this._hwFor(s, level)).then(() => {
            if (s.error)
                this._ext.indicator?.updateValues();
        });
    }

    setLevel(s, level) {
        if (this.settings.get_boolean('link-levels')) {
            for (const o of this.visibleScreens())
                this._apply(o, level);
        } else {
            this._apply(s, level);
        }
        this._ext.indicator?.updateOthers(s);
    }

    setAll(level) {
        for (const s of this.visibleScreens())
            this._apply(s, level);
        this._ext.indicator?.updateOthers('all');
    }

    _step(list, delta, osd) {
        const linked = this.settings.get_boolean('link-levels');
        const base = linked ? this.averageLevel() : null;
        for (const s of list) {
            const cur = linked ? base : this.levelOf(s);
            if (cur === null)
                continue;
            this._apply(s, Math.max(0, Math.min(100, cur + delta)));
        }
        this._ext.indicator?.updateValues();
        if (osd && this.settings.get_boolean('show-osd'))
            this._osd(list);
    }

    stepAll(delta, {osd = true} = {}) {
        this._step(this.visibleScreens(), delta, osd);
    }

    stepPointer(delta) {
        const lm = global.backend.get_current_logical_monitor();
        const idx = lm?.get_number();
        const list = this.visibleScreens().filter(s => s.monitorIndex === idx);
        this._step(list.length ? list : this.visibleScreens(), delta, true);
    }

    _osd(list) {
        const levels = {};
        for (const s of list) {
            const l = this.levelOf(s);
            if (s.monitorIndex >= 0 && l !== null)
                levels[s.monitorIndex] = {level: l / 100};
        }
        // Sin saber en qué pantalla está el monitor: el nivel medio en la principal.
        if (!Object.keys(levels).length && list.length) {
            const avg = list.map(s => this.levelOf(s)).filter(l => l !== null);
            if (avg.length)
                levels[Main.layoutManager.primaryIndex] = {level: avg.reduce((a, b) => a + b, 0) / avg.length / 100};
        }
        Main.osdWindowManager.show(Gio.Icon.new_for_string('display-brightness-symbolic'), null, levels);
    }

    async readAll() {
        await Promise.all(this.screens.filter(s => s.kind === 'ddc').map(s => s.read()));
        this._ext.indicator?.updateValues();
    }

    detectSoon(seconds = 3) {
        if (this._detectId)
            GLib.source_remove(this._detectId);
        this._detectId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._detectId = 0;
            this.detect();
            return GLib.SOURCE_REMOVE;
        });
    }

    async detect() {
        if (this.detecting)
            return;
        this.detecting = true;
        const internals = (Main.brightnessManager?.scales ?? []).map(sc => new InternalScreen(sc));
        if (!this.screens.length)
            this._ext.indicator?.rebuild();
        let ddc = [];
        try {
            if (!Ddc.ddcutilPath())
                throw new Error('no está instalado (sudo apt install ddcutil)');
            const found = await Ddc.detect(this._cancel);
            ddc = found.map(info => new ExternalScreen(info));
            await Promise.all(ddc.map(s => s.read()));
            this.lastError = null;
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            this.lastError = e.message;
            console.warn(`Brillo: ${e.message}`);
        } finally {
            this.detecting = false;
        }
        this.screens = [...internals, ...ddc];
        this.settings.set_string('known-monitors', JSON.stringify(this.screens.map(s => ({
            id: s.id, name: s.kind === 'ddc' ? (gnomeDisplayName(s.connector) ?? s.name) : s.name, kind: s.kind,
        }))));
        this._ext.indicator?.rebuild();
        this._schedIndex = null;
        this.scheduleTick();
    }

    // ── Horario ──
    scheduleChanged() {
        this._schedIndex = null;
        this.scheduleTick();
        this._ext.indicator?.updateValues();
    }

    _nowMinutes() {
        const now = GLib.DateTime.new_now_local();
        return now.get_hour() * 60 + now.get_minute();
    }

    scheduleText() {
        if (!this.settings.get_boolean('schedule-enabled'))
            return '';
        const entries = Schedule.parse(this.settings.get_string('schedule'));
        const {active, next} = Schedule.current(entries, this._nowMinutes());
        if (!active)
            return 'Horario activado, pero sin horas';
        if (next === active)
            return `Horario: ${active.level} % todo el día`;
        return `Horario: ${active.level} % ahora · ${next.level} % a las ${next.time}`;
    }

    scheduleTick() {
        if (!this.settings.get_boolean('schedule-enabled') || !this.screens.length) {
            this._schedIndex = null;
            return;
        }
        const entries = Schedule.parse(this.settings.get_string('schedule'));
        const {active, index} = Schedule.current(entries, this._nowMinutes());
        if (!active)
            return;
        const first = this._schedIndex === null;
        if (!first && index === this._schedIndex)
            return;
        this._schedIndex = index;
        const minutes = first ? 0 : this.settings.get_int('schedule-transition');
        this._fadeTo(active.level, minutes);
        this._ext.indicator?.updateValues();
    }

    _fadeTo(target, minutes) {
        this._stopFade();
        const screens = this.visibleScreens();
        const steps = Math.max(1, Math.round(minutes * 60 / FADE_STEP_S));
        const start = new Map(screens.map(s => [s, this.levelOf(s) ?? target]));
        let k = 0;
        const step = () => {
            k++;
            for (const s of screens)
                this._apply(s, start.get(s) + (target - start.get(s)) * k / steps);
            this._ext.indicator?.updateValues();
            if (k >= steps) {
                this._fadeId = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        };
        if (steps === 1) {
            step();
            return;
        }
        this._fadeId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, FADE_STEP_S, step);
        step();
    }

    _stopFade() {
        if (this._fadeId) {
            GLib.source_remove(this._fadeId);
            this._fadeId = 0;
        }
    }

    resumed() {
        this._schedIndex = null;
        this.detectSoon(4);
    }

    destroy() {
        this._cancel.cancel();
        this._stopFade();
        if (this._detectId)
            GLib.source_remove(this._detectId);
        this._detectId = 0;
    }
}

// ───────────────────────── Extensión ─────────────────────────

export default class BrilloExtension extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.ctl = new Controller(this);
        this.indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this.indicator);

        this.settings.connectObject(
            'changed::monitors', () => this.ctl.configChanged(),
            'changed::show-all-slider', () => this.indicator.rebuild(),
            'changed::link-levels', () => this.indicator.syncLink(),
            'changed::schedule-enabled', () => this.ctl.scheduleChanged(),
            'changed::schedule', () => this.ctl.scheduleChanged(),
            this);

        const handlers = {
            'brightness-up-all': () => this.ctl.stepAll(this.settings.get_int('step')),
            'brightness-down-all': () => this.ctl.stepAll(-this.settings.get_int('step')),
            'brightness-up-monitor': () => this.ctl.stepPointer(this.settings.get_int('step')),
            'brightness-down-monitor': () => this.ctl.stepPointer(-this.settings.get_int('step')),
        };
        for (const key of KEYS)
            Main.wm.addKeybinding(key, this.settings, Meta.KeyBindingFlags.NONE, Shell.ActionMode.ALL, handlers[key]);

        global.backend.get_monitor_manager().connectObject('monitors-changed', () => this.ctl.detectSoon(3), this);
        Main.brightnessManager?.connectObject('changed', () => this.ctl.detectSoon(1), this);

        this._sleepId = Gio.DBus.system.signal_subscribe('org.freedesktop.login1', 'org.freedesktop.login1.Manager',
            'PrepareForSleep', '/org/freedesktop/login1', null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                if (!params.deep_unpack()[0])
                    this.ctl.resumed();
            });

        this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, SCHEDULE_TICK_S, () => {
            this.ctl.scheduleTick();
            return GLib.SOURCE_CONTINUE;
        });

        this.ctl.detect();
    }

    disable() {
        for (const key of KEYS)
            Main.wm.removeKeybinding(key);
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
        if (this._sleepId)
            Gio.DBus.system.signal_unsubscribe(this._sleepId);
        this._sleepId = 0;
        global.backend.get_monitor_manager().disconnectObject(this);
        Main.brightnessManager?.disconnectObject(this);
        this.settings.disconnectObject(this);
        this.ctl.destroy();
        this.ctl = null;
        this.indicator.destroy();
        this.indicator = null;
        this.settings = null;
    }
}
