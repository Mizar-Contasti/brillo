// Acceso a los monitores externos por DDC/CI con la orden `ddcutil`.
// No importa nada de GNOME Shell: lo usan la extensión, las preferencias y las pruebas (gjs).
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

// Códigos VCP de MCCS: 0x10 brillo, 0x12 contraste.
export const BRIGHTNESS = 0x10;
export const CONTRAST = 0x12;
export const PRESET = 0x14; // modo de color (temperatura del propio monitor)
export const GAIN_R = 0x16, GAIN_G = 0x18, GAIN_B = 0x1A;
export const INPUT = 0x60;
export const VOLUME = 0x62;

const INPUT_NAMES = {0x01: 'VGA 1', 0x02: 'VGA 2', 0x03: 'DVI 1', 0x04: 'DVI 2', 0x0f: 'DisplayPort 1',
    0x10: 'DisplayPort 2', 0x11: 'HDMI 1', 0x12: 'HDMI 2', 0x1b: 'USB-C', 0x13: 'Componente', 0x05: 'Compuesto'};
const PRESET_NAMES = {0x01: 'sRGB', 0x02: 'Nativo', 0x03: '4000 K', 0x04: '5000 K', 0x05: '6500 K', 0x06: '7500 K',
    0x07: '8200 K', 0x08: '9300 K', 0x09: '10000 K', 0x0a: '11500 K', 0x0b: 'Personalizado (rojo, verde, azul)',
    0x0c: 'Usuario 2', 0x0d: 'Usuario 3'};
const hex = code => code.toString(16).padStart(2, '0');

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
    const m = text.match(/VCP\s+[0-9A-Fa-f]{2}\s+C\s+(\d+)\s+(\d+)/);
    if (!m)
        throw new Error(`Respuesta inesperada de ddcutil: ${text.trim()}`);
    return {current: Number(m[1]), max: Number(m[2])};
}

export async function getVcp(bus, code, cancellable = null) {
    return parseGetvcp(await run(['--bus', String(bus), 'getvcp', hex(code), '--terse'], cancellable));
}

export async function setVcp(bus, code, raw, cancellable = null) {
    await run(['--bus', String(bus), 'setvcp', hex(code), String(Math.round(raw)), '--noverify'], cancellable);
}

export const getBrightness = (bus, c) => getVcp(bus, BRIGHTNESS, c);

// Valor actual de un ajuste de lista («VCP 60 SNC x11», «VCP 14 CNC x00 x0b x00 x05»).
export function parseGetvcpNC(text) {
    const m = text.match(/VCP\s+[0-9A-Fa-f]{2}\s+C?S?NC\s+(.*)/);
    if (!m)
        throw new Error(`Respuesta inesperada de ddcutil: ${text.trim()}`);
    const bytes = m[1].trim().split(/\s+/).map(h => parseInt(h.replace(/^x/, ''), 16));
    return bytes[bytes.length - 1];
}

export async function getVcpNC(bus, code, cancellable = null) {
    return parseGetvcpNC(await run(['--bus', String(bus), 'getvcp', hex(code), '--terse'], cancellable));
}

// Lee `ddcutil capabilities`: qué ajustes admite el monitor y los valores de las listas.
export function parseCapabilities(text) {
    const features = new Set();
    const values = {};
    let cur = null, inValues = false;
    for (const line of text.split('\n')) {
        let m;
        if ((m = line.match(/^\s*Feature:\s*([0-9A-Fa-f]{2})\s*\((.*)\)/))) {
            cur = parseInt(m[1], 16);
            features.add(cur);
            inValues = false;
        } else if (cur !== null && /^\s*Values:\s*$/.test(line)) {
            inValues = true;
            values[cur] = [];
        } else if (cur !== null && inValues && (m = line.match(/^\s+([0-9A-Fa-f]{2}):\s*(.*)$/))) {
            values[cur].push({value: parseInt(m[1], 16), label: m[2].trim()});
        } else if (!/^\s{6,}/.test(line)) {
            inValues = false;
        }
    }
    return {features, values};
}

export function inputName(v, raw = '') {
    return INPUT_NAMES[v] ?? (raw || `Entrada ${v}`);
}

export function presetName(v, raw = '') {
    return PRESET_NAMES[v] ?? (raw || `Modo ${v}`);
}

// Un monitor externo. Junta los cambios rápidos (arrastrar un control) para mandar
// solo el último valor de cada ajuste: nunca hay más de una orden a la vez por monitor.
export class DdcDisplay {
    constructor(info) {
        Object.assign(this, info);
        this.kind = 'ddc';
        this.max = 100;
        this.hw = null; // brillo real en %, o null si no se pudo leer
        this.contrast = null; // contraste en %, o null si el monitor no lo admite
        this._contrastMax = 100;
        this.error = null;
        this._pending = new Map();
        this._max = {};
        this.caps = null;
        this._busy = null;
    }

    // Lo avanzado (se lee solo cuando hace falta): volumen, entrada, modo de color y rojo/verde/azul.
    async readAdvanced() {
        if (!this.caps) {
            try {
                this.caps = parseCapabilities(await run(['--bus', String(this.bus), 'capabilities']));
            } catch {
                this.caps = {features: new Set(), values: {}};
            }
        }
        const cont = async code => {
            try {
                const {current, max} = await getVcp(this.bus, code);
                this._max[code] = max || 100;
                return Math.round(current * 100 / (max || 100));
            } catch {
                return null;
            }
        };
        const nc = async code => {
            try {
                return await getVcpNC(this.bus, code);
            } catch {
                return null;
            }
        };
        const f = this.caps.features;
        this.volume = f.has(VOLUME) ? await cont(VOLUME) : null;
        this.input = f.has(INPUT) ? await nc(INPUT) : null;
        this.inputs = (this.caps.values[INPUT] ?? []).map(o => ({value: o.value, label: inputName(o.value, o.label)}));
        if (this.input !== null && !this.inputs.some(o => o.value === this.input))
            this.inputs.push({value: this.input, label: inputName(this.input)});
        this.preset = f.has(PRESET) ? await nc(PRESET) : null;
        this.presets = (this.caps.values[PRESET] ?? []).map(o => ({value: o.value, label: presetName(o.value, o.label)}));
        // El modo actual puede no estar en la lista del monitor (p. ej. «Nativo»): se muestra,
        // pero una vez fuera de él no se puede volver por DDC/CI.
        if (this.preset !== null && !this.presets.some(o => o.value === this.preset))
            this.presets.push({value: this.preset, label: presetName(this.preset), oneWay: true});
        this.gains = {};
        for (const code of [GAIN_R, GAIN_G, GAIN_B])
            this.gains[code] = f.has(code) || f.has(GAIN_R) ? await cont(code) : null;
        this.canPowerOff = f.has(0xD6);
        return this;
    }

    // percent 0..100 para ajustes continuos (volumen, rojo, verde, azul)
    setContinuous(code, percent) {
        const p = clamp(percent);
        if (code === VOLUME)
            this.volume = p;
        else if (this.gains && code in this.gains)
            this.gains[code] = p;
        return this._queue(code, p * (this._max[code] ?? 100) / 100);
    }

    // valor de la lista (entrada, modo de color)
    setValue(code, value) {
        if (code === INPUT)
            this.input = value;
        if (code === PRESET)
            this.preset = value;
        return this._queue(code, value);
    }

    async read() {
        try {
            const {current, max} = await getVcp(this.bus, BRIGHTNESS);
            this.max = max || 100;
            this.hw = Math.round(current * 100 / this.max);
            this.error = null;
        } catch (e) {
            this.error = e.message;
            return this.hw;
        }
        try {
            const {current, max} = await getVcp(this.bus, CONTRAST);
            this._contrastMax = max || 100;
            this.contrast = Math.round(current * 100 / this._contrastMax);
        } catch {
            this.contrast = null;
        }
        return this.hw;
    }

    // percent: 0..100 (brillo real del monitor). La promesa se cumple cuando
    // el monitor ya tiene el último valor pedido.
    set(percent) {
        this.hw = clamp(percent);
        return this._queue(BRIGHTNESS, this.hw * this.max / 100);
    }

    setContrast(percent) {
        this.contrast = clamp(percent);
        return this._queue(CONTRAST, this.contrast * this._contrastMax / 100);
    }

    _queue(code, raw) {
        this._pending.delete(code);
        this._pending.set(code, raw);
        if (!this._busy)
            this._busy = this._flush().finally(() => (this._busy = null));
        return this._busy;
    }

    async _flush() {
        while (this._pending.size) {
            const [code, raw] = this._pending.entries().next().value;
            this._pending.delete(code);
            try {
                await setVcp(this.bus, code, raw);
                this.error = null;
            } catch (e) {
                this.error = e.message;
            }
        }
    }
}

const clamp = v => Math.max(0, Math.min(100, Math.round(v)));
