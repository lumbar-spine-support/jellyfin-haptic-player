import { getTextCues } from '@videojs/core';
import { selectTextCues, selectTime } from '@videojs/core/dom';
import { PlayerController, playerContext, UIElement, type PropertyValues } from '@videojs/html';
import { funscriptGraphFilter, funscriptGraphTrack } from '../features/funscript-graph';
import './funscript-graph.css';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Width of the SVG's coordinate space; the SVG stretches it to the slider. */
const VIEW_WIDTH = 1000;
/** Graph height in SVG units, with room above the top for half the stroke. */
const VIEW_HEIGHT = 100;
const TOP_INSET = 4;

/**
 * Funscript intensity graph above the time slider, like YouTube's "most replayed" graph: a smooth
 * line with a fill fading towards the track. It reads the app's `funscript-graph` cues (one per
 * slice of the media) from the player store, so it follows the track whatever sets it.
 *
 * Decorative: the slider's own value is what assistive technology reads.
 *
 * https://videojs.org/docs/framework/html/how-to/build-your-own-component
 */
export class FunscriptGraphElement extends UIElement {
    static readonly tagName = 'media-funscript-graph';

    readonly #textCues = new PlayerController(this, playerContext, selectTextCues);
    readonly #time = new PlayerController(this, playerContext, selectTime);
    #stopWatching: (() => void) | null = null;
    #watchedWith: unknown = null;
    #drawn: { cues: readonly unknown[]; duration: number } | null = null;
    readonly #svg = document.createElementNS(SVG_NS, 'svg');
    readonly #area = document.createElementNS(SVG_NS, 'path');
    readonly #line = document.createElementNS(SVG_NS, 'path');

    constructor() {
        super();
        const gradientId = `funscript-graph-fade-${Math.random().toString(36).slice(2)}`;
        this.#svg.setAttribute('viewBox', `0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`);
        this.#svg.setAttribute('preserveAspectRatio', 'none');
        this.#svg.innerHTML = `<defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">`
            + '<stop offset="0" class="media-funscript-graph-fade-top"/>'
            + '<stop offset="1" class="media-funscript-graph-fade-bottom"/></linearGradient></defs>';
        this.#area.setAttribute('class', 'media-funscript-graph-area');
        this.#area.setAttribute('fill', `url(#${gradientId})`);
        this.#line.setAttribute('class', 'media-funscript-graph-line');
        this.#line.setAttribute('vector-effect', 'non-scaling-stroke');
        this.#svg.append(this.#area, this.#line);
    }

    override connectedCallback(): void {
        super.connectedCallback();
        this.setAttribute('aria-hidden', 'true');
        if (!this.#svg.isConnected) this.append(this.#svg);
    }

    override disconnectedCallback(): void {
        this.#unwatch();
        super.disconnectedCallback();
    }

    protected override update(changed: PropertyValues): void {
        super.update(changed);
        const textCues = this.#textCues.value;
        // The store reads metadata tracks only while something watches them.
        if (this.isConnected && textCues && this.#watchedWith !== textCues.watchTextCues) {
            this.#unwatch();
            this.#watchedWith = textCues.watchTextCues;
            this.#stopWatching = textCues.watchTextCues(funscriptGraphFilter);
        }
        const cues = textCues ? getTextCues(textCues, funscriptGraphTrack) : [];
        const duration = this.#time.value?.duration ?? 0;
        if (this.#drawn?.cues === cues && this.#drawn.duration === duration) return;
        this.#drawn = { cues, duration };

        const points = duration > 0
            ? cues.map((cue) => ({
                x: (((cue.startTime + cue.endTime) / 2) / duration) * VIEW_WIDTH,
                y: VIEW_HEIGHT - Math.min(1, Math.max(0, cue.value?.intensity ?? 0)) * (VIEW_HEIGHT - TOP_INSET),
            }))
            : [];
        this.toggleAttribute('data-empty', points.length < 2);
        if (points.length < 2) {
            this.#line.removeAttribute('d');
            this.#area.removeAttribute('d');
            return;
        }
        const line = smoothPath(points);
        this.#line.setAttribute('d', line);
        this.#area.setAttribute('d', `${line} L ${points[points.length - 1]!.x} ${VIEW_HEIGHT} L ${points[0]!.x} ${VIEW_HEIGHT} Z`);
    }

    #unwatch(): void {
        this.#stopWatching?.();
        this.#stopWatching = null;
        this.#watchedWith = null;
    }
}

/**
 * A smooth path through the points: quadratic curves between neighbouring midpoints, with each point
 * as the control. It stays within the points' range, so the graph never overshoots 0 or 1.
 */
function smoothPath(points: readonly { x: number; y: number }[]): string {
    const f = (n: number): string => n.toFixed(1);
    const first = points[0]!;
    let d = `M ${f(first.x)} ${f(first.y)}`;
    for (let i = 1; i < points.length - 1; i++) {
        const p = points[i]!;
        const next = points[i + 1]!;
        d += ` Q ${f(p.x)} ${f(p.y)} ${f((p.x + next.x) / 2)} ${f((p.y + next.y) / 2)}`;
    }
    const last = points[points.length - 1]!;
    return `${d} L ${f(last.x)} ${f(last.y)}`;
}

customElements.define(FunscriptGraphElement.tagName, FunscriptGraphElement);
