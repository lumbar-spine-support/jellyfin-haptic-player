/** localStorage key of the last played file and where it was, restored on the next page load. */
export const RESUME_KEY = 'happy-resume';

/** Saved at most this often (in seconds of playback) while playing; pausing, seeking and hiding the page save at once. */
const SAVE_INTERVAL_S = 5;
/** Closer to the start than this, the file is reopened from the top. */
const MIN_POSITION_S = 5;
/** Closer to the end than this, the file counts as finished and is reopened from the top. */
const END_MARGIN_S = 10;

export interface ResumePoint {
    trackId: string;
    /** Seconds into the file. */
    position: number;
}

type ResumeStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The minimal session surface the saver reads; `PlaybackSession` satisfies it. */
export interface ResumeSource {
    readonly activeTrackId: string | null;
    readonly activeStore: { readonly state: { paused: boolean; currentTime: number; duration: number } };
    onChange(listener: () => void): unknown;
}

/** The stored point, or null; a malformed value is dropped. */
export function readResumePoint(storage: ResumeStorage): ResumePoint | null {
    let raw: string | null;
    try {
        raw = storage.getItem(RESUME_KEY);
    } catch {
        return null;
    }
    if (raw === null) return null;
    try {
        const value = JSON.parse(raw) as Partial<ResumePoint> | null;
        if (value && typeof value.trackId === 'string' && value.trackId
            && typeof value.position === 'number' && Number.isFinite(value.position) && value.position >= 0) {
            return { trackId: value.trackId, position: value.position };
        }
    } catch { /* dropped below */ }
    clearResumePoint(storage);
    return null;
}

export function writeResumePoint(storage: ResumeStorage, point: ResumePoint): void {
    try {
        storage.setItem(RESUME_KEY, JSON.stringify(point));
    } catch { /* storage full or blocked: resuming is a convenience */ }
}

export function clearResumePoint(storage: ResumeStorage): void {
    try {
        storage.removeItem(RESUME_KEY);
    } catch { /* blocked storage */ }
}

/** Where to reopen a file left at `position`: from the top when barely started or (almost) finished. */
export function resumePosition(position: number, duration: number): number {
    if (!Number.isFinite(position) || position < MIN_POSITION_S) return 0;
    if (Number.isFinite(duration) && duration > 0 && duration - position < END_MARGIN_S) return 0;
    return position;
}

/**
 * Keeps the resume point in step with the active player. Only a track that was played in this
 * page is saved, so a file restored paused (still loading, at zero) never overwrites its own
 * point. Returns `flush`, for the page going away.
 */
export function rememberPlayback(session: ResumeSource, storage: ResumeStorage): () => void {
    let playedId: string | null = null;
    let last: { trackId: string; position: number; paused: boolean } | null = null;

    const save = (force: boolean): void => {
        const trackId = session.activeTrackId;
        if (!trackId || trackId !== playedId) return;
        const { paused, currentTime, duration } = session.activeStore.state;
        const changed = !last || last.trackId !== trackId || last.paused !== paused;
        if (!force && !changed && Math.abs(currentTime - last!.position) < SAVE_INTERVAL_S) return;
        last = { trackId, position: currentTime, paused };
        writeResumePoint(storage, { trackId, position: resumePosition(currentTime, duration) });
    };

    session.onChange(() => {
        const trackId = session.activeTrackId;
        if (trackId && !session.activeStore.state.paused) playedId = trackId;
        save(false);
    });
    return () => save(true);
}
