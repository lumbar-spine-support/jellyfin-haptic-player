import { storedSetting } from '../../utils/storedSetting';

/** The parts of a `KeyboardEvent` the cinema hotkey looks at. */
export interface HotkeyEventLike {
    key: string;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    repeat: boolean;
    defaultPrevented: boolean;
    target: EventTarget | null;
}

/** Whether the target takes typed text, so a key pressed there must not trigger anything. */
function isTextEntry(target: EventTarget | null): boolean {
    const element = target as { tagName?: unknown; isContentEditable?: unknown } | null;
    if (!element || typeof element.tagName !== 'string') return false;
    if (element.isContentEditable === true) return true;
    return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT';
}

/** `t` toggles cinema mode, as on YouTube, unless typed into a field or combined with a modifier. */
export function isCinemaHotkey(event: HotkeyEventLike): boolean {
    return (event.key === 't' || event.key === 'T')
        && !event.altKey && !event.ctrlKey && !event.metaKey
        && !event.repeat && !event.defaultPrevented
        && !isTextEntry(event.target);
}

/**
 * Touch-only devices (phones, tablets): the player already fills their width, so cinema mode is
 * never shown or applied there. Keep in step with the media query in `_videojs.scss`.
 */
export const CINEMA_UNSUPPORTED_QUERY = '(hover: none) and (pointer: coarse)';

/**
 * The *Cinema mode* button in each player's top bar (and the `t` key) lets the video take the
 * window's whole width, like YouTube's theater mode. It only sets `body.cinema`; the styles widen
 * the visible player slot unless that slot holds audio, whose button is hidden as well. The choice
 * is kept per browser and applies to both player slots; on touch-only devices it stays off
 * without changing that choice.
 */
export function mountCinemaMode(): void {
    const setting = storedSetting('happy-cinema', false);
    let enabled = setting.get();
    const playerView = document.getElementById('player-view');
    const unsupported = window.matchMedia(CINEMA_UNSUPPORTED_QUERY);

    const players = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('video-player')];

    // `100vw` counts the always-shown page scrollbar, so the full-bleed width is measured instead.
    const syncViewportWidth = (): void => {
        document.documentElement.style.setProperty('--app-viewport-width', `${document.documentElement.clientWidth}px`);
    };

    const apply = (): void => {
        document.body.classList.toggle('cinema', enabled && !unsupported.matches);
        // Worded like the skin's own PiP and fullscreen buttons; the tooltip's `T` chip is static markup.
        const label = enabled ? 'Exit cinema mode' : 'Enter cinema mode';
        for (const button of document.querySelectorAll<HTMLElement>('[data-cinema-toggle]')) {
            button.setAttribute('aria-pressed', String(enabled));
            button.setAttribute('aria-label', label);
            button.toggleAttribute('data-active', enabled);
        }
        for (const text of document.querySelectorAll<HTMLElement>('[data-cinema-label]')) text.textContent = label;
    };

    const toggle = (): void => {
        enabled = !enabled;
        setting.set(enabled);
        apply();
    };

    /** The player slot shown on the page, if it holds a video (audio never goes into cinema mode). */
    const showsVideo = (): boolean => {
        if (!playerView?.checkVisibility()) return false;
        return players().some((player) => {
            const slot = player.closest<HTMLElement>('.player-slot');
            return !!slot?.checkVisibility() && !player.classList.contains('audio-only');
        });
    };

    for (const player of players()) {
        player.addEventListener('click', (event) => {
            if ((event.target as Element | null)?.closest?.('[data-cinema-toggle]')) toggle();
        });
    }
    document.addEventListener('keydown', (event) => {
        if (unsupported.matches || !isCinemaHotkey(event) || !showsVideo()) return;
        event.preventDefault();
        toggle();
    });
    // DevTools' device mode (and a tablet's keyboard or mouse) can switch this without a reload.
    unsupported.addEventListener('change', apply);
    window.addEventListener('resize', syncViewportWidth);
    new ResizeObserver(syncViewportWidth).observe(document.documentElement);
    syncViewportWidth();
    apply();
}
