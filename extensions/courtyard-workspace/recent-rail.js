import { getContext } from '/scripts/extensions.js';
import { getRecentChats } from '/scripts/welcome-screen.js';
import { createIcon } from './icons.js';
import { openConversation } from './conversation-navigation.js';
import { syncRows } from './list-rows.js';

export function setupRecentRail(rail) {
    const section = document.createElement('section');
    section.className = 'cw-rail-recents';
    section.setAttribute('aria-label', '最近对话');
    section.innerHTML = '<h2>最近对话</h2><div class="cw-rail-rows"></div><p class="cw-rail-empty" role="status"></p>';
    const rows = section.querySelector('.cw-rail-rows'), status = section.querySelector('p');
    rail.querySelector('.cw-nav-group[aria-label="偏好"]').before(section);
    const key = item => JSON.stringify([item.groupId || item.avatar, item.chatId]);
    let entries = [], mine = 0, lastAt = -Infinity, timer, opening = false;
    const context = () => getContext();
    function paint() {
        const ctx = context();
        const current = key({ groupId: ctx.groupId ? String(ctx.groupId) : null, avatar: ctx.characters[ctx.characterId]?.avatar, chatId: ctx.getCurrentChatId() });
        syncRows(rows, entries, key, () => {
            const element = document.createElement('button');
            element.type = 'button';
            element.className = 'cw-recent-rail-entry';
            const badge = document.createElement('span');
            badge.className = 'cw-recent-rail-icon';
            const image = document.createElement('img');
            image.alt = ''; image.loading = 'lazy';
            const fallback = createIcon('book-open');
            badge.append(image, fallback);
            const content = document.createElement('span');
            content.className = 'cw-recent-rail-copy';
            const title = document.createElement('strong'), caption = document.createElement('small');
            content.append(title, caption);
            element.append(badge, content);
            let item;
            element.addEventListener('click', async () => {
                if (opening) return;
                opening = true;
                try { await openConversation({ origin: item }); }
                catch (err) { window.toastr.error(err.message); }
                finally { opening = false; }
            });
            return { element, update(entry) {
                item = entry;
                title.textContent = entry.title;
                caption.textContent = entry.character;
                if (entry.thumbnail && image.getAttribute('src') !== entry.thumbnail) image.src = entry.thumbnail;
                image.hidden = !entry.thumbnail;
                fallback.toggleAttribute('hidden', Boolean(entry.thumbnail));
                element.title = entry.title + (entry.character ? ' · ' + entry.character : '');
                element.setAttribute('aria-label', element.title);
                if (key(entry) === current) element.setAttribute('aria-current', 'true');
                else element.removeAttribute('aria-current');
            } };
        });
        status.textContent = entries.length ? '' : '还没有最近对话';
    }
    async function refresh() {
        const generation = ++mine;
        try {
            const chats = await getRecentChats();
            if (generation !== mine) return;
            entries = chats.slice(0, 3).map(item => ({
                chatId: item.chat_name, avatar: item.avatar, groupId: item.group ? String(item.group) : null,
                title: item.chat_name, character: item.char_name, thumbnail: item.char_thumbnail,
            }));
            lastAt = performance.now();
            paint();
        } catch {
            if (!entries.length) status.textContent = '暂未读到最近对话';
        }
    }
    function fromWelcome(root) {
        const latest = [...root.querySelectorAll('.recentChat')].slice(0, 3);
        ++mine;
        entries = latest.map(item => ({
            chatId: item.dataset.file, avatar: item.dataset.avatar, groupId: item.dataset.group || null,
            title: item.dataset.file,
            character: item.querySelector('img')?.alt || '',
            thumbnail: item.querySelector('img')?.getAttribute('src'),
        }));
        lastAt = performance.now();
        paint();
    }
    const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 400); };
    const { eventSource, eventTypes } = context();
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        paint();
        if (context().getCurrentChatId() && (!entries.length || performance.now() - lastAt > 1200)) later();
    });
    for (const type of ['CHAT_CREATED', 'CHAT_DELETED', 'CHAT_RENAMED', 'GROUP_CHAT_CREATED', 'GROUP_CHAT_DELETED']) {
        eventSource.on(eventTypes[type], () => { if (context().getCurrentChatId()) later(); });
    }
    const home = document.querySelector('#chat .welcomePanel');
    if (home?.querySelector('.recentChat')) fromWelcome(home);
    else if (context().getCurrentChatId()) later();
    else paint();
    document.addEventListener('cw:recent-chats-rendered', event => fromWelcome(event.detail));
    window.addEventListener('pagehide', () => clearTimeout(timer), { once: true });
}

