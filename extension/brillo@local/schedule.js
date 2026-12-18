// Cálculos del brillo por horario. Sin dependencias de GNOME Shell.
//
// Cada entrada: {time, level, filter, offset}
//   time: "07:30", "amanecer" o "atardecer"
//   offset: minutos antes (-) o después (+) del amanecer/atardecer (solo para esos dos)

export const SUNRISE = 'amanecer';
export const SUNSET = 'atardecer';
export const DEFAULT_SUN = {sunrise: 7, sunset: 19}; // horas, si GNOME no sabe dónde estás

// "07:30" → 450
export function toMinutes(hhmm) {
    const m = String(hhmm).match(/^(\d{1,2}):(\d{2})$/);
    if (!m)
        return null;
    const h = Number(m[1]), min = Number(m[2]);
    if (h > 23 || min > 59)
        return null;
    return h * 60 + min;
}

export function fromMinutes(total) {
    total = ((Math.round(total) % 1440) + 1440) % 1440;
    const h = Math.floor(total / 60), m = total % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function clampPct(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
}

// Minutos del día en que toca una entrada.
export function resolve(time, offset = 0, sun = DEFAULT_SUN) {
    if (time === SUNRISE || time === SUNSET) {
        const h = time === SUNRISE ? sun.sunrise : sun.sunset;
        return ((Math.round(h * 60 + (Number(offset) || 0)) % 1440) + 1440) % 1440;
    }
    return toMinutes(time);
}

// Texto para mostrar: «07:00», «al amanecer (07:12)», «30 min antes del atardecer (17:34)».
export function label(e) {
    if (e.time !== SUNRISE && e.time !== SUNSET)
        return e.time;
    const what = e.time === SUNRISE ? 'amanecer' : 'atardecer';
    const off = Number(e.offset) || 0;
    const base = off === 0 ? `al ${what}` : `${Math.abs(off)} min ${off < 0 ? 'antes' : 'después'} del ${what}`;
    return `${base} (${fromMinutes(e.min)})`;
}

// Entradas válidas ordenadas por hora: [{time, offset, level, filter, min}, ...]
export function parse(json, sun = DEFAULT_SUN) {
    let list;
    try {
        list = JSON.parse(json);
    } catch {
        return [];
    }
    if (!Array.isArray(list))
        return [];
    return list
        .map(e => ({
            time: e.time,
            offset: Number(e.offset) || 0,
            level: clampPct(e.level, NaN),
            filter: clampPct(e.filter, 0),
            min: resolve(e.time, e.offset, sun),
        }))
        .filter(e => e.min !== null && Number.isFinite(e.level))
        .sort((a, b) => a.min - b.min);
}

// La entrada que manda ahora (la última que ya pasó; antes de la primera del día,
// la última del día anterior) y la siguiente.
export function current(entries, nowMinutes) {
    if (!entries.length)
        return {active: null, next: null, index: -1};
    let index = entries.length - 1;
    for (let i = 0; i < entries.length; i++) {
        if (entries[i].min <= nowMinutes)
            index = i;
    }
    return {active: entries[index], next: entries[(index + 1) % entries.length], index};
}
