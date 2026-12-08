import { getTextCues } from '@videojs/core';
import { selectTextCues } from '@videojs/core/dom';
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
 * https://videojs.org/docs/framework/html/reference/components/time-slider-markers
 */
export class FunscriptHeatMarkersElement extends TimeSliderMarkersElement {
    readonly #textCues = new PlayerController(this, playerContext, selectTextCues);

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
    }
}

// The base class types `tagName` as its own literal, so a subclass cannot restate it.
export const FUNSCRIPT_HEAT_MARKERS_TAG = 'media-funscript-heat-markers';

customElements.define(FUNSCRIPT_HEAT_MARKERS_TAG, FunscriptHeatMarkersElement);
