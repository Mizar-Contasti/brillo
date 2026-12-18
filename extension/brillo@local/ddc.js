// Acceso a los monitores externos por DDC/CI con la orden `ddcutil`.
// No importa nada de GNOME Shell: lo usan la extensión, las preferencias y las pruebas (gjs).
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const VCP_BRIGHTNESS = '10';

// Marcas más comunes del código de fabricante del EDID.
const BRANDS = {
    ACR: 'Acer', AOC: 'AOC', AUS: 'ASUS', BNQ: 'BenQ', DEL: 'Dell', GSM: 'LG', HPN: 'HP',
    HWP: 'HP', LEN: 'Lenovo', MSI: 'MSI', PHL: 'Philips', SAM: 'Samsung', SNY: 'Sony',
    VSC: 'ViewSonic', GBT: 'Gigabyte', IVM: 'iiyama', EIZ: 'EIZO', NEC: 'NEC', HKC: 'HKC',
    XMI: 'Xiaomi', HSD: 'HannStar', KOS: 'KOORUI', AOP: 'AOpen',
};

export function ddcutilPath() {
    return GLib.find_program_in_path('ddcutil');
}

async function run(args, cancellable = null) {
    const proc = Gio.Subprocess.new(['ddcutil', ...args],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [stdout, stderr] = await proc.communicate_utf8_async(null, cancellable);
    if (!proc.get_successful())
        throw new Error((stderr || stdout || 'ddcutil falló').trim().split('\n').pop());
    return stdout;
}

// Nombre legible a partir de "HPN:HP 22fw:3CM1082PXB".
export function prettyName(mfg, model) {
    const brand = BRANDS[mfg] ?? mfg;
    if (!model)
        return brand || 'Monitor';
    if (!brand || model.toLowerCase().startsWith(brand.toLowerCase()))
        return model;
    return `${brand} ${model}`;
}

// Lee la salida de `ddcutil detect --terse`.
export function parseDetect(text) {
    const displays = [];
    let cur = null;
    for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (/^Display \d+/.test(line)) {
            cur = {valid: true};
            displays.push(cur);
        } else if (/^Invalid display/.test(line) || /^Phantom display/.test(line)) {
            cur = {valid: false};
            displays.push(cur);
        } else if (cur) {
            let m;
            if ((m = line.match(/^I2C bus:\s*\/dev\/i2c-(\d+)/)))
                cur.bus = Number(m[1]);
            else if ((m = line.match(/^DRM[_ ]connector:\s*(\S+)/)))
                cur.drm = m[1];
            else if ((m = line.match(/^Monitor:\s*(.*)$/))) {
                const [mfg = '', model = '', serial = ''] = m[1].split(':');
                Object.assign(cur, {mfg, model, serial});
            }
        }
    }
    return displays.filter(d => d.valid && d.bus !== undefined).map(d => ({
        bus: d.bus,
        // "card1-DP-1" → "DP-1", el nombre que usa Mutter.
        connector: d.drm ? d.drm.replace(/^card\d+-/, '') : null,
        id: [d.mfg, d.model, d.serial].join(':'),
        name: prettyName(d.mfg, d.model),
    }));
}

export async function detect(cancellable = null) {
    return parseDetect(await run(['detect', '--terse'], cancellable));
}

// "VCP 10 C 73 100" → {current: 73, max: 100}
export function parseGetvcp(text) {
    const m = text.match(/VCP\s+10\s+C\s+(\d+)\s+(\d+)/);
    if (!m)
        throw new Error(`Respuesta inesperada de ddcutil: ${text.trim()}`);
    return {current: Number(m[1]), max: Number(m[2])};
}

export async function getBrightness(bus, cancellable = null) {
    return parseGetvcp(await run(['--bus', String(bus), 'getvcp', VCP_BRIGHTNESS, '--terse'], cancellable));
}

export async function setBrightness(bus, raw, cancellable = null) {
    await run(['--bus', String(bus), 'setvcp', VCP_BRIGHTNESS, String(Math.round(raw)), '--noverify'],
        cancellable);
}

// Un monitor externo. Junta los cambios rápidos (arrastrar el control) para mandar
// solo el último valor: nunca hay más de una orden a la vez para el mismo bus.
export class DdcDisplay {
    constructor(info) {
        Object.assign(this, info);
        this.kind = 'ddc';
        this.max = 100;
        this.hw = null; // valor real del monitor en %, o null si no se pudo leer
        this.error = null;
        this._pending = null;
        this._busy = null;
    }

    async read() {
        try {
            const {current, max} = await getBrightness(this.bus);
            this.max = max || 100;
            this.hw = Math.round(current * 100 / this.max);
            this.error = null;
        } catch (e) {
            this.error = e.message;
        }
        return this.hw;
    }

    // percent: 0..100 (valor real del monitor). Devuelve una promesa que se cumple
    // cuando el monitor ya tiene el último valor pedido.
    set(percent) {
        percent = Math.max(0, Math.min(100, Math.round(percent)));
        this.hw = percent;
        this._pending = percent;
        if (!this._busy)
            this._busy = this._flush().finally(() => (this._busy = null));
        return this._busy;
    }

    async _flush() {
        while (this._pending !== null) {
            const value = this._pending;
            this._pending = null;
            try {
                await setBrightness(this.bus, value * this.max / 100);
                this.error = null;
            } catch (e) {
                this.error = e.message;
            }
        }
    }
}
