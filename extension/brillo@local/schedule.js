// Cálculos del brillo por horario. Sin dependencias de GNOME Shell.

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
    const h = Math.floor(total / 60) % 24, m = total % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// Entradas válidas ordenadas por hora: [{time:'07:00', level:80, min:420}, ...]
export function parse(json) {
    let list;
    try {
        list = JSON.parse(json);
    } catch {
        return [];
    }
    if (!Array.isArray(list))
        return [];
    return list
        .map(e => ({time: e.time, level: Math.max(0, Math.min(100, Math.round(Number(e.level)))), min: toMinutes(e.time)}))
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
