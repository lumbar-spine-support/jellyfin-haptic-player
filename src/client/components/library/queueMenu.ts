/** What the library's item menus can ask for; the app provides it. */
export interface QueueActions {
    playNext(trackIds: string[]): void;
    enqueue(trackIds: string[]): void;
    /** Asks for confirmation, then deletes the playlist from Jellyfin. */
    deletePlaylist(playlistId: string, name: string): void;
    /** Opens the item's page in Jellyfin's own web client. */
    openInJellyfin(itemId: string): void;
}

let actions: QueueActions | null = null;

/** Publishes the object every queue menu drives. */
export function setQueueActions(next: QueueActions | null): void {
    actions = next;
}

/** What an item's "⋯" menu offers; each entry shows only when its option is given. */
export interface ItemMenuOptions {
    /** Names the item in the toggle's accessible label and in confirmations. */
    label: string;
    /** "Play next" and "Add to queue"; read on click, so the menu queues what the item holds then. */
    trackIds?: () => string[];
    /** "Delete playlist", for playlists the user may delete. */
    deletablePlaylistId?: string;
    /** "Jump to Jellyfin": the Jellyfin item the entry opens. */
    jellyfinId?: string;
    /** "Apply filter": a person's artist filter. */
    applyFilter?: () => void;
}

/**
 * "⋯" dropdown of a card, a list row or a row of the album/playlist page: queueing,
 * the person's filter, the item in Jellyfin and deleting a playlist, as `options` allow.
 */
export function createQueueMenu(options: ItemMenuOptions): HTMLElement {
    const { label, trackIds, deletablePlaylistId, jellyfinId, applyFilter } = options;
    const wrapper = document.createElement('div');
    wrapper.className = 'dropdown queue-menu';
    // Cards and rows open their item on click; the menu must not.
    wrapper.addEventListener('click', (event) => event.stopPropagation());

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn btn-link btn-sm p-0 lh-1 queue-menu-toggle';
    toggle.dataset.bsToggle = 'dropdown';
    // Fixed positioning keeps the menu from being clipped by the table or card grid.
    toggle.dataset.bsPopperConfig = '{"strategy":"fixed"}';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', `More options for ${label}`);
    toggle.title = 'More options';
    toggle.innerHTML = '<i class="bi bi-three-dots-vertical" aria-hidden="true"></i>';

    const menu = document.createElement('ul');
    menu.className = 'dropdown-menu dropdown-menu-end';
    // The wrapper keeps clicks from the card or row, and so from Bootstrap's
    // close-on-click handler too: close the menu here.
    const choose = (action: () => void) => () => {
        action();
        window.bootstrap?.Dropdown.getInstance(toggle)?.hide();
    };
    const groups: HTMLLIElement[][] = [];
    if (trackIds) {
        groups.push([
            menuItem('bi-skip-end-fill', 'Play next', choose(() => actions?.playNext(trackIds()))),
            menuItem('bi-plus-lg', 'Add to queue', choose(() => actions?.enqueue(trackIds()))),
        ]);
    }
    const links: HTMLLIElement[] = [];
    if (applyFilter) links.push(menuItem('bi-funnel-fill', 'Apply filter', choose(applyFilter)));
    if (jellyfinId) links.push(menuItem('bi-box-arrow-up-right', 'Jump to Jellyfin', choose(() => actions?.openInJellyfin(jellyfinId))));
    if (links.length) groups.push(links);
    if (deletablePlaylistId) {
        const remove = menuItem('bi-trash3', 'Delete playlist', choose(() => actions?.deletePlaylist(deletablePlaylistId, label)));
        remove.firstElementChild?.classList.add('text-danger');
        groups.push([remove]);
    }
    groups.forEach((items, index) => {
        if (index > 0) {
            const divider = document.createElement('li');
            divider.innerHTML = '<hr class="dropdown-divider">';
            menu.appendChild(divider);
        }
        for (const item of items) menu.appendChild(item);
    });
    wrapper.appendChild(toggle);
    wrapper.appendChild(menu);
    return wrapper;
}

/** `icon` and `text` are fixed strings from this module, never user data. */
function menuItem(icon: string, text: string, onClick: () => void): HTMLLIElement {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'dropdown-item d-flex align-items-center gap-2';
    button.innerHTML = `<i class="bi ${icon}" aria-hidden="true"></i>${text}`;
    button.addEventListener('click', onClick);
    li.appendChild(button);
    return li;
}
