import { defineTextTrack, type TextCueInit, type TextTrackHandle } from '@videojs/core';
import type { VideoPlayerStore } from '@videojs/html';

/** What a heat cue carries: the colour its span of the time slider is drawn in. */
export interface FunscriptHeatValue {
    color: string;
}

export type FunscriptHeatCue = TextCueInit<FunscriptHeatValue>;

/** App text track holding one cue per span of equal funscript heat; `<media-funscript-heat-markers>` draws it. */
export const funscriptHeatTrack = defineTextTrack<FunscriptHeatValue>({ kind: 'metadata', label: 'funscript-heat' });

const handles = new WeakMap<VideoPlayerStore, TextTrackHandle<FunscriptHeatValue>>();

/**
 * Replaces a player's heat track. App tracks outlive source changes, so the caller sets the cues
 * of every file it loads; null or no cues removes the track and leaves the slider as it was.
 */
export function setFunscriptHeat(store: VideoPlayerStore, cues: readonly FunscriptHeatCue[] | null): void {
    handles.get(store)?.remove();
    handles.delete(store);
    if (cues && cues.length > 0) handles.set(store, store.addTextTrack(funscriptHeatTrack, { cues }));
}
