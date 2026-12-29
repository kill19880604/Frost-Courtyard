const lists = new WeakMap();

// Keep the live DOM node when a summary changes. Reordering keeps native state on current Edge.
export function syncRows(container, entries, keyFor, mount) {
    const previous = lists.get(container) ?? new Map();
    const current = new Map(entries.map(entry => [keyFor(entry), entry]));
    for (const [key, row] of previous) {
        if (current.has(key)) continue;
        row.element.remove();
        previous.delete(key);
    }
    if (!previous.size && container.firstChild) container.replaceChildren();
    let cursor = container.firstElementChild;
    for (const [key, entry] of current) {
        let row = previous.get(key);
        if (!row) {
            row = mount(entry);
            previous.set(key, row);
        }
        row.update(entry);
        const element = row.element;
        if (element === cursor) {
            cursor = cursor.nextElementSibling;
        } else if (element.parentElement === container && container.moveBefore) {
            container.moveBefore(element, cursor);
        } else {
            container.insertBefore(element, cursor);
        }
    }
    lists.set(container, previous);
}
