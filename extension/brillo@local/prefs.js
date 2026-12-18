// Ventana de ajustes de la extensión (la abre el engranaje del panel o la app Extensiones).
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {BrilloPages} from './pages.js';

export default class BrilloPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(720, 720);
        new BrilloPages().fill(window, this.getSettings(), window);
    }
}
