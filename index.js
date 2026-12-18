import { PLUGIN_VERSION } from './src/defaults.js';
import { loadSettings, getSTContext } from './src/storage.js';
import { PlotDirectorEngine } from './src/engine.js';
import { DirectorUI } from './src/ui.js';

let initialized = false;

function initExtension() {
    if (initialized) return;
    initialized = true;

    const settings = loadSettings();
    let ui = null;

    const engine = new PlotDirectorEngine(
        () => settings,
        (state) => ui?.renderState(state),
        (title, message) => ui?.showBanner(title, message),
    );

    ui = new DirectorUI(settings, engine);
    ui.mount();
    engine._emit();

    window.STAutoPlotDirector = {
        version: PLUGIN_VERSION,
        open: () => ui.openPanel(),
        pause: () => engine.pause(),
        start: () => engine.startOrResume(),
    };

    console.log(`[自动剧情导演] v${PLUGIN_VERSION} 已加载（双层预设架构 · 兼容 SillyTavern & TauriTavern）`);
}

function bootstrap() {
    const ctx = getSTContext();
    const eventSource = ctx?.eventSource;
    const eventTypes = ctx?.event_types;

    if (eventSource?.on && eventTypes?.APP_READY) {
        eventSource.on(eventTypes.APP_READY, () => setTimeout(initExtension, 150));
    }

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        setTimeout(initExtension, 800);
    } else {
        window.addEventListener('DOMContentLoaded', () => setTimeout(initExtension, 800));
    }
}

bootstrap();
