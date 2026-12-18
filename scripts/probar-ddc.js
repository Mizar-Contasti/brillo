// Prueba el módulo DDC con los monitores reales: los detecta, lee el brillo,
// lo baja y lo sube, y lo deja como estaba.  Uso: gjs -m scripts/probar-ddc.js
import GLib from 'gi://GLib';
import * as Ddc from '../extension/brillo@local/ddc.js';

const loop = new GLib.MainLoop(null, false);
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (r(), false)));
let fails = 0;
const check = (ok, msg) => {
    print(`${ok ? 'OK ' : 'MAL'} ${msg}`);
    if (!ok)
        fails++;
};

async function main() {
    const list = await Ddc.detect();
    check(list.length > 0, `monitores DDC detectados: ${list.map(d => `${d.name} (${d.connector}, bus ${d.bus})`).join(', ')}`);
    for (const info of list) {
        const d = new Ddc.DdcDisplay(info);
        const orig = await d.read();
        check(orig !== null, `${d.name}: brillo actual ${orig} %`);
        if (orig === null)
            continue;
        const low = orig > 50 ? orig - 30 : orig + 30;
        // Varias órdenes seguidas: solo debe llegar la última.
        d.set(low + 10);
        d.set(low + 5);
        await d.set(low);
        await sleep(300);
        const now = await d.read();
        check(Math.abs(now - low) <= 1, `${d.name}: puesto a ${low} %, el monitor dice ${now} %`);
        await d.set(orig);
        await sleep(300);
        check(Math.abs((await d.read()) - orig) <= 1, `${d.name}: devuelto a ${orig} %`);
        // Contraste
        const oc = d.contrast;
        check(oc !== null, `${d.name}: contraste actual ${oc} %`);
        if (oc === null)
            continue;
        const tc = oc > 50 ? oc - 20 : oc + 20;
        d.set(orig);
        await d.setContrast(tc);
        await d.read();
        check(Math.abs(d.contrast - tc) <= 1 && Math.abs(d.hw - orig) <= 1, `${d.name}: contraste a ${tc} % → ${d.contrast} % (brillo sigue en ${d.hw} %)`);
        await d.setContrast(oc);
        await d.read();
        check(Math.abs(d.contrast - oc) <= 1, `${d.name}: contraste devuelto a ${oc} %`);
    }
}

main().catch(e => {
    print(`MAL ${e.message}`);
    fails++;
}).finally(() => loop.quit());
loop.run();
print(fails ? `\n${fails} fallo(s)` : '\nTodo bien');
if (fails)
    imports.system.exit(1);
