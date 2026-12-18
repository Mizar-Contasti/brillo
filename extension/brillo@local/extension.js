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
import * as Night from './nightlight.js';
import * as Profiles from './profiles.js';
import * as System from './system.js';

const KEYS = ['brightness-up-all', 'brightness-down-all', 'brightness-up-monitor', 'brightness-down-monitor',
    'contrast-up-all', 'contrast-down-all', 'filter-toggle', 'filter-up', 'filter-down', 'screens-off', 'next-profile'];
const SUN_REFRESH_S = 600;

// ¿La rueda del ratón cambia los controles? (si no, solo con clic o arrastrando)
let wheelEnabled = () => false;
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
    _init(icon, title, onChange, {compact = false} = {}) {
        super._init({activate: false, hover: false, can_focus: false,
            style_class: compact ? 'brillo-row brillo-row-compact' : 'brillo-row'});
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this.add_child(box);

        const top = new St.BoxLayout({style_class: 'brillo-row-top', x_expand: true});
        this._icon = new St.Icon({gicon: icon, style_class: 'brillo-row-icon'});
        this._title = new St.Label({text: title, style_class: 'brillo-row-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        this._value = new St.Label({text: '', style_class: 'brillo-row-value', y_align: Clutter.ActorAlign.CENTER});
        top.add_child(this._icon);
        top.add_child(this._title);
        top.add_child(this._value);
        box.add_child(top);

        this.slider = new Slider(0);
        this.slider.accessible_name = title;
        this.slider.connect('scroll-event', () => wheelEnabled() ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP);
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
        this.add_child(new St.Icon({gicon: ext.icon('brillo-sun'), style_class: 'system-status-icon'}));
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
        const off = this._iconButton(null, 'Apagar pantallas (se encienden al mover el ratón)', false, ext.icon('brillo-screen-off'));
        off.connect('clicked', () => {
            this.menu.close();
            System.screensOff();
        });
        const refresh = this._iconButton('view-refresh-symbolic', 'Buscar monitores otra vez');
        refresh.connect('clicked', () => ext.ctl.detect());
        const prefs = this._iconButton('emblem-system-symbolic', 'Abrir Brillo (ajustes, horario y atajos)');
        prefs.connect('clicked', () => {
            this.menu.close();
            ext.openApp();
        });
        header.add_child(this._linkButton);
        header.add_child(off);
        header.add_child(refresh);
        header.add_child(prefs);
        this.menu.addMenuItem(header);

        this._section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._section);

        this._profilesItem = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false,
            style_class: 'brillo-profiles'});
        this._profilesBox = new St.BoxLayout({x_expand: true, style_class: 'brillo-chips'});
        this._profilesItem.add_child(this._profilesBox);
        this.menu.addMenuItem(this._profilesItem);
        this.rebuildProfiles();

        // Filtro de luz azul (Luz nocturna de GNOME)
        if (Night.available()) {
            this._night = new Night.NightLight();
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this._nightSwitch = new PopupMenu.PopupSwitchMenuItem('Filtro de luz azul', this._night.enabled);
            this._nightSwitch.insert_child_at_index(new St.Icon({icon_name: 'night-light-symbolic', style_class: 'popup-menu-icon'}), 1);
            this._nightSwitch.connect('toggled', (_i, on) => (this._night.enabled = on));
            this.menu.addMenuItem(this._nightSwitch);
            this._nightRow = new SliderRow(Gio.ThemedIcon.new('night-light-symbolic'), 'Intensidad',
                v => (this._night.intensity = v), {compact: true});
            this.menu.addMenuItem(this._nightRow);
            this._nightSig = this._night.connect(() => this._syncNight());
            this._syncNight();
        }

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

    _syncNight() {
        this._nightSwitch.setToggleState(this._night.enabled);
        this._nightRow.visible = this._night.enabled;
        this._nightRow.setLevel(this._night.intensity);
    }

    _onDestroy() {
        if (this._nightSig)
            this._night.disconnect(this._nightSig);
        this._nightSig = 0;
        super._onDestroy?.();
    }

    _iconButton(icon, label, toggle = false, gicon = null) {
        const child = gicon ? new St.Icon({gicon, style_class: 'popup-menu-icon'})
            : new St.Icon({icon_name: icon, style_class: 'popup-menu-icon'});
        return new St.Button({style_class: 'icon-button brillo-button', can_focus: true, toggle_mode: toggle,
            accessible_name: label, child});
    }

    // Perfiles: una fila de botones
    rebuildProfiles() {
        this._profilesBox.destroy_all_children();
        const list = Profiles.parse(this._ext.settings.get_string('profiles'));
        this._profilesItem.visible = list.length > 0;
        const active = this._ext.settings.get_string('active-profile');
        this._profileButtons = [];
        for (const p of list) {
            const b = new St.Button({label: p.name, style_class: 'button brillo-chip', can_focus: true, x_expand: true,
                accessible_name: `Perfil ${p.name}: ${Profiles.describe(p)}`});
            if (p.name === active)
                b.add_style_pseudo_class('checked');
            b.connect('clicked', () => this._ext.ctl.applyProfile(p));
            this._profilesBox.add_child(b);
            this._profileButtons.push(b);
        }
    }

    syncLink() {
        this._linkButton.checked = this._ext.settings.get_boolean('link-levels');
    }

    rebuild() {
        const ctl = this._ext.ctl;
        this._section.removeAll();
        this._rows.clear();
        this._contrastRows = new Map();
        this._allRow = null;
        this._allContrastRow = null;
        const screens = ctl.visibleScreens();

        if (screens.length === 0) {
            const msg = ctl.detecting ? 'Buscando monitores…' : (ctl.lastError
                ? `No se pudo usar ddcutil: ${ctl.lastError}` : 'No hay pantallas con brillo ajustable.');
            this._section.addMenuItem(new PopupMenu.PopupMenuItem(msg, {reactive: false}));
        }

        if (screens.length > 1 && this._ext.settings.get_boolean('show-all-slider')) {
            this._allRow = new SliderRow(this._ext.icon('brillo-sun'), 'Todas las pantallas', level => ctl.setAll(level));
            this._allRow.add_style_class_name('brillo-all');
            this._section.addMenuItem(this._allRow);
            if (this._showContrast() && screens.filter(s => s.contrast !== null && s.contrast !== undefined).length > 1) {
                this._allContrastRow = new SliderRow(this._ext.icon('brillo-contrast'), 'Contraste',
                    v => ctl.setAllContrast(v), {compact: true});
                this._section.addMenuItem(this._allContrastRow);
            }
            this._section.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
        for (const s of screens) {
            const row = new SliderRow(Gio.ThemedIcon.new(s.kind === 'internal' ? 'computer-symbolic' : 'video-display-symbolic'),
                ctl.nameOf(s), level => ctl.setLevel(s, level));
            this._rows.set(s, row);
            this._section.addMenuItem(row);
            if (this._showContrast() && s.contrast !== null && s.contrast !== undefined) {
                const c = new SliderRow(this._ext.icon('brillo-contrast'), 'Contraste',
                    v => ctl.setContrast(s, v), {compact: true});
                this._contrastRows.set(s, c);
                this._section.addMenuItem(c);
            }
        }
        this.updateValues();
    }

    _showContrast() {
        return this._ext.settings.get_boolean('show-contrast');
    }

    updateValues() {
        const ctl = this._ext.ctl;
        for (const [s, row] of this._rows) {
            row.setLevel(ctl.levelOf(s));
            row.setError(s.error ? 'sin respuesta' : null);
        }
        for (const [s, row] of this._contrastRows ?? [])
            row.setLevel(s.contrast);
        this._allRow?.setLevel(ctl.averageLevel());
        this._allContrastRow?.setLevel(ctl.averageContrast());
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
        for (const [s, row] of this._contrastRows ?? []) {
            if (except !== `c:${s.id}`)
                row.setLevel(s.contrast);
        }
        if (this._allContrastRow && except !== 'call')
            this._allContrastRow.setLevel(ctl.averageContrast());
    }

    _onScroll(event) {
        if (!wheelEnabled())
            return Clutter.EVENT_PROPAGATE;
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
        this._clearProfile();
    }

    _clearProfile() {
        if (this.settings.get_string('active-profile'))
            this.settings.set_string('active-profile', '');
    }

    _contrastScreens() {
        return this.visibleScreens().filter(s => s.contrast !== null && s.contrast !== undefined && s.setContrast);
    }

    averageContrast() {
        const l = this._contrastScreens().map(s => s.contrast);
        return l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length) : null;
    }

    setContrast(s, value) {
        const list = this.settings.get_boolean('link-levels') ? this._contrastScreens() : [s];
        for (const o of list)
            o.setContrast(value);
        this._ext.indicator?.updateOthers(`c:${s.id}`);
    }

    setAllContrast(value) {
        for (const s of this._contrastScreens())
            s.setContrast(value);
        this._ext.indicator?.updateOthers('call');
    }

    setAll(level) {
        for (const s of this.visibleScreens())
            this._apply(s, level);
        this._ext.indicator?.updateOthers('all');
        this._clearProfile();
    }

    get night() {
        if (!Night.available())
            return null;
        return (this._night ??= new Night.NightLight());
    }

    // ── Perfiles ──
    applyProfile(p) {
        this._stopFade();
        if (p.level !== null) {
            for (const s of this.visibleScreens())
                this._apply(s, p.level);
        }
        if (p.contrast !== null) {
            for (const s of this._contrastScreens())
                s.setContrast(p.contrast);
        }
        Profiles.applyFilter(this.night, p.filter);
        this.settings.set_string('active-profile', p.name);
        this._ext.indicator?.updateValues();
        return p;
    }

    nextProfile() {
        const list = Profiles.parse(this.settings.get_string('profiles'));
        if (!list.length)
            return;
        const cur = list.findIndex(p => p.name === this.settings.get_string('active-profile'));
        const p = this.applyProfile(list[(cur + 1) % list.length]);
        if (this.settings.get_boolean('show-osd'))
            Main.osdWindowManager.showAll(this._ext.icon('brillo-sun'), `${p.name}\n${Profiles.describe(p)}`, null, -1);
    }

    // ── Contraste y filtro con atajos ──
    stepContrast(delta) {
        const list = this._contrastScreens();
        const base = this.averageContrast();
        if (base === null)
            return;
        const v = Math.max(0, Math.min(100, base + delta));
        for (const s of list)
            s.setContrast(v);
        this._ext.indicator?.updateValues();
        if (this.settings.get_boolean('show-osd'))
            Main.osdWindowManager.showAll(this._ext.icon('brillo-contrast'), 'Contraste', v / 100, -1);
    }

    toggleFilter() {
        const nl = this.night;
        if (!nl)
            return;
        nl.enabled = !nl.enabled;
        if (this.settings.get_boolean('show-osd'))
            Main.osdWindowManager.showAll(Gio.ThemedIcon.new(nl.enabled ? 'night-light-symbolic' : 'night-light-disabled-symbolic'),
                nl.enabled ? 'Filtro de luz azul encendido' : 'Filtro de luz azul apagado', null, -1);
    }

    stepFilter(delta) {
        const nl = this.night;
        if (!nl)
            return;
        const v = Math.max(0, Math.min(100, nl.intensity + delta));
        nl.intensity = v;
        if (!nl.enabled && delta > 0) {
            nl.setMode('always');
            nl.enabled = true;
        }
        if (this.settings.get_boolean('show-osd'))
            Main.osdWindowManager.showAll(Gio.ThemedIcon.new('night-light-symbolic'), 'Filtro de luz azul', v / 100, -1);
    }

    // ── Atenuar al no usar el equipo ──
    idleSetup() {
        const mon = global.backend.get_core_idle_monitor();
        if (this._idleWatch)
            mon.remove_watch(this._idleWatch);
        this._idleWatch = 0;
        if (!this.settings.get_boolean('idle-dim'))
            return;
        this._idleWatch = mon.add_idle_watch(this.settings.get_int('idle-dim-minutes') * 60 * 1000, () => this._idleStart());
    }

    async _idleStart() {
        if (this._idleSaved)
            return;
        // No atenuar con un vídeo a pantalla completa ni si algo lo pide (reproductores, llamadas).
        if (global.display.focus_window?.is_fullscreen?.())
            return;
        if (await System.idleInhibited())
            return;
        const target = this.settings.get_int('idle-dim-level');
        this._stopFade();
        this._idleSaved = new Map();
        for (const s of this.visibleScreens()) {
            const l = this.levelOf(s);
            if (l === null || l <= target)
                continue;
            this._idleSaved.set(s, l);
            this._apply(s, target);
        }
        const mon = global.backend.get_core_idle_monitor();
        this._activeWatch = mon.add_user_active_watch(() => {
            this._activeWatch = 0;
            this._idleEnd();
        });
        this._ext.indicator?.updateValues();
    }

    _idleEnd() {
        const saved = this._idleSaved;
        this._idleSaved = null;
        for (const [s, l] of saved ?? []) {
            if (this.screens.includes(s))
                this._apply(s, l);
        }
        this._ext.indicator?.updateValues();
        this.scheduleTick();
    }

    get dimmed() {
        return !!this._idleSaved;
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
        Main.osdWindowManager.show(this._ext.icon('brillo-sun'), null, levels);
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

    _entries() {
        return Schedule.parse(this.settings.get_string('schedule'), this._sun ?? Schedule.DEFAULT_SUN);
    }

    async refreshSun() {
        const now = GLib.get_monotonic_time() / 1e6;
        if (this._sun && now - this._sunAt < SUN_REFRESH_S)
            return;
        this._sunAt = now;
        const sun = await System.getSun();
        const changed = !this._sun || sun.sunrise !== this._sun.sunrise || sun.sunset !== this._sun.sunset;
        this._sun = sun;
        if (changed)
            this._ext.indicator?.updateValues();
    }

    scheduleText() {
        if (this.dimmed)
            return 'Brillo bajado porque no estás usando el equipo';
        if (!this.settings.get_boolean('schedule-enabled'))
            return '';
        const entries = this._entries();
        const {active, next} = Schedule.current(entries, this._nowMinutes());
        if (!active)
            return 'Horario activado, pero sin horas';
        const f = this.settings.get_boolean('schedule-filter');
        const fmt = e => f ? `${e.level} %, filtro ${e.filter} %` : `${e.level} %`;
        if (next === active)
            return `Horario: ${fmt(active)} todo el día`;
        return `Horario: ${fmt(active)} ahora · ${fmt(next)} ${next.time.includes(':') ? `a las ${next.time}` : Schedule.label(next)}`;
    }

    scheduleTick() {
        this.refreshSun().then(() => this._scheduleTick()).catch(e => console.warn(`Brillo: ${e.message}`));
    }

    _scheduleTick() {
        if (!this.settings.get_boolean('schedule-enabled') || !this.screens.length) {
            this._schedIndex = null;
            return;
        }
        if (this.dimmed)
            return;
        const entries = this._entries();
        const {active, index} = Schedule.current(entries, this._nowMinutes());
        if (!active)
            return;
        const first = this._schedIndex === null;
        if (!first && index === this._schedIndex)
            return;
        this._schedIndex = index;
        const minutes = first ? 0 : this.settings.get_int('schedule-transition');
        const filter = this.settings.get_boolean('schedule-filter') && Night.available() ? active.filter : null;
        this._fadeTo(active.level, minutes, filter);
        this._ext.indicator?.updateValues();
    }

    // Lleva el brillo (y el filtro de luz azul, si filter no es null) poco a poco al objetivo.
    _fadeTo(target, minutes, filter = null) {
        this._stopFade();
        const screens = this.visibleScreens();
        const steps = Math.max(1, Math.round(minutes * 60 / FADE_STEP_S));
        const start = new Map(screens.map(s => [s, this.levelOf(s) ?? target]));
        let night = filter !== null ? (this._night ??= new Night.NightLight()) : null;
        if (night && filter === 0 && !night.enabled)
            night = null; // ya está apagado: no tocar

        const nightStart = night ? (night.enabled && night.mode === 'always' ? night.intensity : 0) : 0;
        if (night && filter > 0 && !(night.enabled && night.mode === 'always')) {
            night.intensity = nightStart;
            night.setMode('always');
            night.enabled = true;
        }
        let k = 0;
        const step = () => {
            k++;
            for (const s of screens)
                this._apply(s, start.get(s) + (target - start.get(s)) * k / steps);
            if (night) {
                night.intensity = nightStart + (filter - nightStart) * k / steps;
                if (k >= steps && filter === 0)
                    night.enabled = false;
            }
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
        const mon = global.backend.get_core_idle_monitor();
        if (this._idleWatch)
            mon.remove_watch(this._idleWatch);
        if (this._activeWatch)
            mon.remove_watch(this._activeWatch);
        this._idleWatch = this._activeWatch = 0;
        this._cancel.cancel();
        this._stopFade();
        if (this._detectId)
            GLib.source_remove(this._detectId);
        this._detectId = 0;
    }
}

// ───────────────────────── Extensión ─────────────────────────

export default class BrilloExtension extends Extension {
    icon(name) {
        return Gio.FileIcon.new(this.dir.get_child('icons').get_child(`${name}-symbolic.svg`));
    }

    // Abre la aplicación «Brillo» (si está instalada); si no, la ventana de ajustes.
    openApp() {
        const app = Shell.AppSystem.get_default().lookup_app('local.Brillo.desktop');
        if (app)
            app.activate();
        else
            this.openPreferences();
    }

    enable() {
        this.settings = this.getSettings();
        wheelEnabled = () => this.settings?.get_boolean('scroll-wheel') ?? false;
        this.ctl = new Controller(this);
        this.indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this.indicator);

        this.settings.connectObject(
            'changed::monitors', () => this.ctl.configChanged(),
            'changed::show-all-slider', () => this.indicator.rebuild(),
            'changed::show-contrast', () => this.indicator.rebuild(),
            'changed::link-levels', () => this.indicator.syncLink(),
            'changed::schedule-enabled', () => this.ctl.scheduleChanged(),
            'changed::schedule', () => this.ctl.scheduleChanged(),
            'changed::schedule-filter', () => this.ctl.scheduleChanged(),
            'changed::profiles', () => this.indicator.rebuildProfiles(),
            'changed::active-profile', () => this.indicator.rebuildProfiles(),
            'changed::idle-dim', () => this.ctl.idleSetup(),
            'changed::idle-dim-minutes', () => this.ctl.idleSetup(),
            this);
        this.ctl.idleSetup();

        const handlers = {
            'brightness-up-all': () => this.ctl.stepAll(this.settings.get_int('step')),
            'brightness-down-all': () => this.ctl.stepAll(-this.settings.get_int('step')),
            'brightness-up-monitor': () => this.ctl.stepPointer(this.settings.get_int('step')),
            'brightness-down-monitor': () => this.ctl.stepPointer(-this.settings.get_int('step')),
            'contrast-up-all': () => this.ctl.stepContrast(this.settings.get_int('step')),
            'contrast-down-all': () => this.ctl.stepContrast(-this.settings.get_int('step')),
            'filter-toggle': () => this.ctl.toggleFilter(),
            'filter-up': () => this.ctl.stepFilter(10),
            'filter-down': () => this.ctl.stepFilter(-10),
            'screens-off': () => System.screensOff(),
            'next-profile': () => this.ctl.nextProfile(),
        };
        for (const key of KEYS)
            Main.wm.addKeybinding(key, this.settings, Meta.KeyBindingFlags.NONE, Shell.ActionMode.ALL, handlers[key]);

        // Al minimizar la ventana de Brillo, se esconde en el sol (no se queda en el dock).
        global.window_manager.connectObject('minimize', (_wm, actor) => {
            if (actor.meta_window?.get_wm_class() !== 'local.Brillo')
                return;
            Gio.DBus.session.call('local.Brillo', '/local/Brillo', 'org.gtk.Actions', 'Activate',
                new GLib.Variant('(sava{sv})', ['esconder', [], {}]), null, Gio.DBusCallFlags.NONE, 2000, null,
                (c, res) => {
                    try {
                        c.call_finish(res);
                    } catch (e) {
                        console.warn(`Brillo: ${e.message}`);
                    }
                });
        }, this);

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
        global.window_manager.disconnectObject(this);
        Main.brightnessManager?.disconnectObject(this);
        this.settings.disconnectObject(this);
        this.ctl.destroy();
        this.ctl = null;
        this.indicator.destroy();
        this.indicator = null;
        this.settings = null;
    }
}
