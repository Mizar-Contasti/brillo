// Perfiles: brillo, contraste y filtro de luz azul de un clic. Sin dependencias de GNOME Shell.
//   {name, level, contrast, filter}  — contrast o filter en null = no se tocan; filter 0 = filtro apagado.

function pct(v) {
    if (v === null || v === undefined || v === '')
        return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null;
}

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
        .filter(p => p && typeof p.name === 'string' && p.name.trim())
        .map(p => ({name: p.name.trim(), level: pct(p.level), contrast: pct(p.contrast), filter: pct(p.filter)}));
}

export function find(list, name) {
    const n = String(name).trim().toLowerCase();
    return list.find(p => p.name.toLowerCase() === n) ?? list.find(p => p.name.toLowerCase().startsWith(n)) ?? null;
}

// night: un NightLight de nightlight.js
export function applyFilter(night, filter) {
    if (!night || filter === null)
        return;
    if (filter <= 0) {
        night.enabled = false;
    } else {
        night.intensity = filter;
        night.setMode('always');
        night.enabled = true;
    }
}

export function describe(p) {
    const parts = [];
    if (p.level !== null)
        parts.push(`brillo ${p.level} %`);
    if (p.contrast !== null)
        parts.push(`contraste ${p.contrast} %`);
    if (p.filter !== null)
        parts.push(p.filter > 0 ? `filtro ${p.filter} %` : 'sin filtro');
    return parts.join(' · ');
}
