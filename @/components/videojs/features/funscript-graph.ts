import { defineTextTrack, type TextCueInit, type TextTrackHandle } from '@videojs/core';
import type { VideoPlayerStore } from '@videojs/html';

/** What a graph cue carries: the funscript intensity (0–1) of its slice of the media. */
export interface FunscriptGraphValue {
    intensity: number;
}

export type FunscriptGraphCue = TextCueInit<FunscriptGraphValue>;

const identity = { kind: 'metadata', label: 'funscript-graph' } as const;

/** App text track holding one cue per slice of the media; `<media-funscript-graph>` draws it above the time slider. */
export const funscriptGraphTrack = defineTextTrack<FunscriptGraphValue>(identity);

/** The same track as a plain filter, for `watchTextCues`. */
export const funscriptGraphFilter = identity;

const handles = new WeakMap<VideoPlayerStore, TextTrackHandle<FunscriptGraphValue>>();

/**
 * Replaces a player's graph track. App tracks outlive source changes, so the caller sets the cues
 * of every file it loads; null or no cues removes the track and the graph with it.
 */
export function setFunscriptGraph(store: VideoPlayerStore, cues: readonly FunscriptGraphCue[] | null): void {
    handles.get(store)?.remove();
    handles.delete(store);
    if (cues && cues.length > 0) handles.set(store, store.addTextTrack(funscriptGraphTrack, { cues }));
}
