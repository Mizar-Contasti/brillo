// Cosas del sistema que usan la app, la extensión y la orden «brillo». Sin dependencias de GNOME Shell.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {DEFAULT_SUN} from './schedule.js';

function getProp(dest, path, iface, prop) {
    return new Promise(resolve => {
        Gio.DBus.session.call(dest, path, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [iface, prop]), null, Gio.DBusCallFlags.NONE, 2000, null, (c, res) => {
                try {
                    resolve(c.call_finish(res).deepUnpack()[0].deepUnpack());
                } catch {
                    resolve(null);
                }
            });
    });
}

const okHour = h => typeof h === 'number' && h > 0 && h < 24;

// Amanecer y atardecer de hoy (en horas, p. ej. 7.2), según la ubicación que usa GNOME.
export async function getSun() {
    const [sunrise, sunset] = await Promise.all(['Sunrise', 'Sunset'].map(p =>
        getProp('org.gnome.SettingsDaemon.Color', '/org/gnome/SettingsDaemon/Color', 'org.gnome.SettingsDaemon.Color', p)));
    if (okHour(sunrise) && okHour(sunset) && sunrise < sunset)
        return {sunrise, sunset, known: true};
    return {...DEFAULT_SUN, known: false};
}

// Apaga todas las pantallas (se encienden solas al mover el ratón o pulsar una tecla).
// La espera evita que la propia tecla o clic las vuelva a encender.
export function screensOff(delayMs = 800) {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
        Gio.DBus.session.call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
            'org.freedesktop.DBus.Properties', 'Set',
            new GLib.Variant('(ssv)', ['org.gnome.Mutter.DisplayConfig', 'PowerSaveMode', new GLib.Variant('i', 3)]),
            null, Gio.DBusCallFlags.NONE, 2000, null, (c, res) => {
                try {
                    c.call_finish(res);
                } catch (e) {
                    console.warn(`Brillo: no se pudieron apagar las pantallas: ${e.message}`);
                }
            });
        return GLib.SOURCE_REMOVE;
    });
}

// ¿Hay algo (un vídeo, una llamada) que pide que no se atenúe la pantalla?
export function idleInhibited() {
    return new Promise(resolve => {
        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
            'org.gnome.SessionManager', 'IsInhibited', new GLib.Variant('(u)', [8]),
            null, Gio.DBusCallFlags.NONE, 2000, null, (c, res) => {
                try {
                    resolve(c.call_finish(res).deepUnpack()[0]);
                } catch {
                    resolve(false);
                }
            });
    });
}
