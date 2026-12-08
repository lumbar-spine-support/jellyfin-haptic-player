import { getTextCues, normalizeChapterCues } from '@videojs/core';
import { selectTextCues, selectTextTrack, selectTime } from '@videojs/core/dom';
import { PlayerController, playerContext, TimeSliderMarkersElement, type PropertyValues } from '@videojs/html';
import { funscriptHeatTrack } from '../features/funscript-heat';
import './funscript-heat-markers.css';

/**
 * Colours the time slider by funscript heat: the stock markers element drawing the heat track,
 * plus each marker's colour from its cue, which the stock element does not pass to the DOM.
 *
 * The stock element orders markers by start time and drops only cues past the end of the media.
 * Heat cues never overlap and start at or after 0, so the n-th marker is the n-th cue of the track.
 *
 * The chapter gaps stay empty: a mask (`--funscript-heat-chapters`) keeps only the chapter segments,
 * from the same ranges and insets `<media-time-slider-chapters>` draws the track with.
 *
 * https://videojs.org/docs/framework/html/reference/components/time-slider-markers
 */
export class FunscriptHeatMarkersElement extends TimeSliderMarkersElement {
    readonly #textCues = new PlayerController(this, playerContext, selectTextCues);
    readonly #textTrack = new PlayerController(this, playerContext, selectTextTrack);
    readonly #time = new PlayerController(this, playerContext, selectTime);

    constructor() {
        super();
        this.filter = funscriptHeatTrack;
    }

    protected override update(changed: PropertyValues): void {
        super.update(changed);
        const textCues = this.#textCues.value;
        const cues = textCues ? getTextCues(textCues, funscriptHeatTrack) : [];
        let index = 0;
        for (const marker of this.children) {
            if (!(marker instanceof HTMLElement) || marker instanceof HTMLTemplateElement) continue;
            const color = cues[index++]?.value?.color;
            if (color) marker.style.setProperty('--funscript-heat-color', color);
            else marker.style.removeProperty('--funscript-heat-color');
        }
        this.toggleAttribute('data-empty', index === 0);
        this.#maskChapterGaps();
    }

    #maskChapterGaps(): void {
        const duration = this.#time.value?.duration ?? 0;
        const ranges = normalizeChapterCues(this.#textTrack.value?.chaptersCues ?? [], 0, duration);
        if (ranges.length < 2) {
            this.style.removeProperty('--funscript-heat-chapters');
            return;
        }
        // Like the chapter tracks: half a spacing in from every edge between two segments.
        const inset = 'var(--media-spacing) * 0.5';
        const stops = ranges.flatMap(({ start, end }, i) => {
            const from = `calc(${(start / duration) * 100}% + ${i === 0 ? '0px' : inset})`;
            const to = `calc(${(end / duration) * 100}% - ${i === ranges.length - 1 ? '0px' : inset})`;
            return [`transparent ${from}`, `#000 ${from}`, `#000 ${to}`, `transparent ${to}`];
        });
        this.style.setProperty('--funscript-heat-chapters', `linear-gradient(to right, ${stops.join(', ')})`);
    }
}

// The base class types `tagName` as its own literal, so a subclass cannot restate it.
export const FUNSCRIPT_HEAT_MARKERS_TAG = 'media-funscript-heat-markers';

customElements.define(FUNSCRIPT_HEAT_MARKERS_TAG, FunscriptHeatMarkersElement);
