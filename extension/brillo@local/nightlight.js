// Filtro de luz azul: usa la «Luz nocturna» de GNOME (funciona en Wayland y en todas las pantallas).
// Sin dependencias de GNOME Shell: lo usan la app y la extensión.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SCHEMA = 'org.gnome.settings-daemon.plugins.color';
// Rango del control «Intensidad»: 0 % = 4700 K (apenas cálido), 100 % = 1700 K (muy cálido).
const WARM = 1700, COOL = 4700;

export const MODES = ['always', 'sunset', 'custom'];
export const MODE_LABELS = ['Siempre', 'Del atardecer al amanecer', 'Horario propio'];

export function available() {
    return !!Gio.SettingsSchemaSource.get_default().lookup(SCHEMA, true);
}

export class NightLight {
    constructor() {
        this.settings = new Gio.Settings({schema_id: SCHEMA});
    }

    get enabled() {
        return this.settings.get_boolean('night-light-enabled');
    }

    set enabled(v) {
        this.settings.set_boolean('night-light-enabled', v);
    }

    // 0..100
    get intensity() {
        const t = this.settings.get_uint('night-light-temperature');
        return Math.round(Math.max(0, Math.min(100, (COOL - t) * 100 / (COOL - WARM))));
    }

    set intensity(p) {
        p = Math.max(0, Math.min(100, p));
        this.settings.set_uint('night-light-temperature', Math.round(COOL - p * (COOL - WARM) / 100));
    }

    get mode() {
        if (this.settings.get_boolean('night-light-schedule-automatic'))
            return 'sunset';
        const from = this.settings.get_double('night-light-schedule-from');
        const to = this.settings.get_double('night-light-schedule-to');
        return Math.abs(from - to) < 0.01 ? 'always' : 'custom';
    }

    // custom: {from, to} en horas (p. ej. 20.5 = 20:30)
    setMode(mode, custom = null) {
        const s = this.settings;
        if (mode === 'sunset') {
            s.set_boolean('night-light-schedule-automatic', true);
        } else if (mode === 'always') {
            s.set_boolean('night-light-schedule-automatic', false);
            s.set_double('night-light-schedule-from', 0);
            s.set_double('night-light-schedule-to', 0);
        } else {
            s.set_boolean('night-light-schedule-automatic', false);
            const {from = 20, to = 7} = custom ?? {};
            s.set_double('night-light-schedule-from', from);
            s.set_double('night-light-schedule-to', to === from ? (to + 1) % 24 : to);
        }
    }

    get from() {
        return this.settings.get_double('night-light-schedule-from');
    }

    get to() {
        return this.settings.get_double('night-light-schedule-to');
    }

    // Activo en este momento (según GNOME).
    isActive(callback) {
        Gio.DBus.session.call('org.gnome.SettingsDaemon.Color', '/org/gnome/SettingsDaemon/Color',
            'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', ['org.gnome.SettingsDaemon.Color', 'NightLightActive']),
            null, Gio.DBusCallFlags.NONE, 2000, null, (c, res) => {
                try {
                    callback(c.call_finish(res).deepUnpack()[0].deepUnpack());
                } catch {
                    callback(false);
                }
            });
    }

    connect(fn) {
        return this.settings.connect('changed', fn);
    }

    disconnect(id) {
        this.settings.disconnect(id);
    }
}
