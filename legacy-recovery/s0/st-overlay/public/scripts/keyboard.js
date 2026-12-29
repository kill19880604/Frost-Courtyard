/* All selectors that should act as interactables / keyboard buttons by default */
const interactableSelectors = [
    '.interactable', // Main interactable class for ALL interactable controls (can also be manually added in code, so that's why its listed here)
    '.custom_interactable', // Manually made interactable controls via code (see 'makeKeyboardInteractable()')
    '.menu_button', // General menu button in ST
    '.right_menu_button', // Button-likes in many menus
    '.drawer-icon', // Main "menu bar" icons
    '.inline-drawer-icon', // Buttons/icons inside the drawer menus
    '.paginationjs-pages li a', // Pagination buttons
    '.group_select, .character_select, .bogus_folder_select', // Cards to select char, group or folder in character list and other places
    '.swipe_picker_block', // Swipe picker entries in the swipe history popup
    '.avatar-container', // Persona list blocks
    '.tag .tag_remove', // Remove button in removable tags
    '.bg_example', // Background elements in the background menu
    '.bg_example .jg-button, .bg_example .mobile-only-menu-toggle', // The inline buttons on the backgrounds
    '#options a', // Option entries in the popup options menu
    '.mes_buttons .mes_button', // Small inline buttons on the chat messages
    '.extraMesButtons>div:not(.mes_button)', // The extra/extension buttons inline on the chat messages
    '.swipe_left, .swipe_right', // Swipe buttons on the last message
    '.stscript_btn', // STscript buttons in the chat bar
    '.select2_choice_clickable+span.select2-container .select2-selection__choice__display', // select2 control elements if they are meant to be clickable
    '.avatar_load_preview', // Char display avatar selection
    '.bg_tabs_list .bg_tab_button', // Background tabs
    '.select_chat_block', // The blocks to select a past chat in the past chats menu
    '.select_chat_block .exportRawChatButton', // Export raw chat button in the past chats menu
    '.select_chat_block .exportChatButton', // Export chat button in the past chats menu
    '.select_chat_block .PastChat_cross', // Delete chat button in the past chats menu
    '.select_chat_block .renameChatButton', // The button to rename a past chat in the past chats menu
];

if (CSS.supports('selector(:has(*))')) {
    // Option entries in the extension menu popup that are coming from extensions
    interactableSelectors.push('#extensionsMenu div:has(.extensionsMenuExtensionButton)');
}

export const INTERACTABLE_CONTROL_CLASS = 'interactable';
export const CUSTOM_INTERACTABLE_CONTROL_CLASS = 'custom_interactable';

export const NOT_FOCUSABLE_CONTROL_CLASS = 'not_focusable';
export const DISABLED_CONTROL_CLASS = 'disabled';

let selectorIndexDirty = true;
let combinedSelector = '';
let fallbackSelectors = [];
let trackedClasses = new Set();
let ancestorClasses = new Set();
let hasUnindexedSelector = false;
let keyboardInitialized = false;

const CLASS_TOKEN_RE = /\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g;

function extractClasses(segment) {
    const out = [];
    CLASS_TOKEN_RE.lastIndex = 0;
    let match;
    while ((match = CLASS_TOKEN_RE.exec(segment)) !== null) {
        out.push(match[1]);
    }
    return out;
}

function rebuildSelectorIndex() {
    if (!selectorIndexDirty) return;
    const valid = [];
    const fallback = [];
    const tracked = new Set();
    const ancestor = new Set();
    let unindexed = false;

    for (const raw of interactableSelectors) {
        for (const sub of raw.split(',')) {
            const selector = sub.trim();
            if (!selector) continue;
            if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
                if (CSS.supports(`selector(${selector})`)) valid.push(selector);
                else fallback.push(selector);
            } else {
                valid.push(selector);
            }
            const allClasses = extractClasses(selector);
            if (!allClasses.length) {
                unindexed = true;
            } else {
                for (const cls of allClasses) tracked.add(cls);
            }
            // If a selector contains combinators or :has(), class changes on ancestors/siblings can affect descendants.
            if (/[\s>+~]/.test(selector) || selector.includes(':has(')) {
                const parts = selector.split(/[\s>+~]+/).filter(Boolean);
                for (let i = 0; i < parts.length - 1; i++) {
                    for (const cls of extractClasses(parts[i])) ancestor.add(cls);
                }
                const hasMatch = selector.match(/:has\(([^)]+)\)/g);
                if (hasMatch) {
                    for (const fragment of hasMatch) {
                        for (const cls of extractClasses(fragment)) ancestor.add(cls);
                    }
                }
            }
        }
    }

    combinedSelector = valid.join(', ');
    fallbackSelectors = fallback;
    trackedClasses = tracked;
    ancestorClasses = ancestor;
    hasUnindexedSelector = unindexed;
    selectorIndexDirty = false;
}

function parseClassSet(raw) {
    const out = new Set();
    if (!raw) return out;
    for (const token of String(raw).split(/\s+/)) {
        if (token) out.add(token);
    }
    return out;
}

function diffClasses(oldValue, newValue) {
    const prev = parseClassSet(oldValue);
    const next = parseClassSet(newValue);
    const changed = new Set();
    for (const token of prev) if (!next.has(token)) changed.add(token);
    for (const token of next) if (!prev.has(token)) changed.add(token);
    return changed;
}

function deduplicateRoots(nodes) {
    if (nodes.size <= 1) return [...nodes];
    const result = [];
    for (const node of nodes) {
        let cur = node.parentElement;
        let covered = false;
        while (cur) {
            if (nodes.has(cur)) {
                covered = true;
                break;
            }
            cur = cur.parentElement;
        }
        if (!covered) result.push(node);
    }
    return result;
}

/**
 * An observer that will check if any new interactables or disabled states change in the body
 * @type {MutationObserver}
 */
const observer = new MutationObserver(mutations => {
    rebuildSelectorIndex();
    const subtreeRoots = new Set();
    const selfCandidates = new Set();
    const focusabilityRoots = new Set();

    for (const mutation of mutations) {
        if (mutation.type === 'childList') {
            for (const node of mutation.addedNodes) {
                if (node.nodeType === Node.ELEMENT_NODE && node instanceof Element) {
                    subtreeRoots.add(node);
                }
            }
        } else if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
            const target = mutation.target;
            if (!(target instanceof Element)) continue;
            const currentClass = target.getAttribute('class') ?? '';
            const oldClass = mutation.oldValue ?? '';
            if (currentClass === oldClass) continue;
            const changed = diffClasses(oldClass, currentClass);
            if (!changed.size) continue;

            if (changed.has(DISABLED_CONTROL_CLASS) || changed.has(NOT_FOCUSABLE_CONTROL_CLASS)) {
                focusabilityRoots.add(target);
            }
            let needsSubtree = hasUnindexedSelector;
            let needsSelf = hasUnindexedSelector;
            if (!needsSubtree) {
                for (const token of changed) {
                    if (ancestorClasses.has(token)) {
                        needsSubtree = true;
                        break;
                    }
                    if (trackedClasses.has(token)) {
                        needsSelf = true;
                    }
                }
            }
            if (needsSubtree) {
                subtreeRoots.add(target);
            } else if (needsSelf) {
                selfCandidates.add(target);
            }
        }
    }

    for (const root of deduplicateRoots(subtreeRoots)) {
        handleNodeChange(root);
    }
    for (const el of selfCandidates) {
        if (!el.isConnected) continue;
        if (isKeyboardInteractable(el)) {
            makeKeyboardInteractable(el);
        }
    }
    for (const root of deduplicateRoots(focusabilityRoots)) {
        if (!root.isConnected) continue;
        const targets = [];
        if (root.classList.contains(INTERACTABLE_CONTROL_CLASS) || isKeyboardInteractable(root)) {
            targets.push(root);
        }
        const descendants = root.querySelectorAll(`.${INTERACTABLE_CONTROL_CLASS}`);
        for (const el of descendants) targets.push(el);
        if (targets.length) syncInteractableFocusability(targets);
    }
});

/**
 * Function to handle node changes (added or ancestor-class-modified nodes)
 * @param {Element} node
 */
function handleNodeChange(node) {
    if (node.nodeType === Node.ELEMENT_NODE && node instanceof Element) {
        // Handle keyboard interactables
        if (isKeyboardInteractable(node)) {
            makeKeyboardInteractable(node);
        }
        initializeInteractables(node);
    }
}

/**
 * Registers an interactable class (for example for an extension) and makes it keyboard interactable.
 * Optionally apply the 'not_focusable' and 'disabled' classes if needed.
 *
 * @param {string} interactableSelector - The CSS selector for the interactable (Supports class combinations, chained via dots like <c>tag.actionable</c>, and sub selectors)
 * @param {object} [options={}] - Optional settings for the interactable
 * @param {boolean} [options.disabledByDefault=false] - Whether interactables of this class should be disabled by default
 * @param {boolean} [options.notFocusableByDefault=false] - Whether interactables of this class should not be focusable by default
 */
export function registerInteractableType(interactableSelector, { disabledByDefault = false, notFocusableByDefault = false } = {}) {
    if (!interactableSelectors.includes(interactableSelector)) {
        interactableSelectors.push(interactableSelector);
        selectorIndexDirty = true;
    }

    const interactables = document.querySelectorAll(interactableSelector);

    if (disabledByDefault || notFocusableByDefault) {
        interactables.forEach(interactable => {
            if (disabledByDefault && !interactable.classList.contains(DISABLED_CONTROL_CLASS)) interactable.classList.add(DISABLED_CONTROL_CLASS);
            if (notFocusableByDefault && !interactable.classList.contains(NOT_FOCUSABLE_CONTROL_CLASS)) interactable.classList.add(NOT_FOCUSABLE_CONTROL_CLASS);
        });
    }

    makeKeyboardInteractable(...interactables);
}

/**
 * Checks if the given control is a keyboard-enabled interactable.
 *
 * @param {Element} control - The control element to check
 * @returns {boolean} Returns true if the control is a keyboard interactable, false otherwise
 */
export function isKeyboardInteractable(control) {
    rebuildSelectorIndex();
    if (combinedSelector) {
        try {
            if (control.matches(combinedSelector)) return true;
        } catch {
            return interactableSelectors.some(selector => {
                try { return control.matches(selector); } catch { return false; }
            });
        }
    }
    return fallbackSelectors.some(selector => {
        try { return control.matches(selector); } catch { return false; }
    });
}

/**
 * Check if the element or any parent element has 'disabled' or 'not_focusable' class
 * @param {Element} el
 * @returns {boolean}
 */
function hasDisabledOrNotFocusableAncestor(el) {
    while (el) {
        if (el.classList.contains(NOT_FOCUSABLE_CONTROL_CLASS) || el.classList.contains(DISABLED_CONTROL_CLASS)) {
            return true;
        }
        el = el.parentElement;
    }
    return false;
}

function syncSingleFocusability(interactable) {
    if (!hasDisabledOrNotFocusableAncestor(interactable)) {
        if (!interactable.hasAttribute('tabindex')) {
            const orig = interactable.getAttribute('data-original-tabindex');
            const tabIndex = (orig && orig !== 'null') ? orig : '0';
            interactable.setAttribute('tabindex', tabIndex);
        }
    } else if (interactable.hasAttribute('tabindex')) {
        interactable.setAttribute('data-original-tabindex', interactable.getAttribute('tabindex'));
        interactable.removeAttribute('tabindex');
    }
}

function syncInteractableFocusability(interactables) {
    for (const interactable of interactables) {
        if (!interactable.classList.contains(INTERACTABLE_CONTROL_CLASS)) {
            interactable.classList.add(INTERACTABLE_CONTROL_CLASS);
        }
        syncSingleFocusability(interactable);
    }
}

/**
 * Makes all the given controls keyboard interactable and sets their state.
 * If the control doesn't have any of the classes, it will be set to a custom-enabled keyboard interactable.
 *
 * @param {Element[]} interactables - The controls to make interactable and set their state
 */
export function makeKeyboardInteractable(...interactables) {
    for (const interactable of interactables) {
        // If this control doesn't have any of the classes, lets say the caller knows this and wants this to be a custom-enabled keyboard control.
        if (!isKeyboardInteractable(interactable)) {
            interactable.classList.add(CUSTOM_INTERACTABLE_CONTROL_CLASS);
        }

        // Just for CSS styling and future reference, every keyboard interactable control should have a common class
        if (!interactable.classList.contains(INTERACTABLE_CONTROL_CLASS)) {
            interactable.classList.add(INTERACTABLE_CONTROL_CLASS);
        }

        syncSingleFocusability(interactable);
    }
}

/**
 * Initializes the focusability of controls on the given element or the document
 *
 * @param {Element|Document} [element=document] - The element on which to initialize the interactable state. Defaults to the document.
 */
function initializeInteractables(element = document) {
    const interactables = getAllInteractables(element);
    if (interactables.length) makeKeyboardInteractable(...interactables);
}

/**
 * Queries all interactables within the given element based on the given selectors and returns them as an array
 *
 * @param {Element|Document} element - The element within which to query the interactables
 * @returns {HTMLElement[]} An array containing all the interactables that match the given selectors
 */
function getAllInteractables(element) {
    rebuildSelectorIndex();
    if (!fallbackSelectors.length && combinedSelector) {
        try {
            return Array.from(element.querySelectorAll(combinedSelector));
        } catch {
            // Fall back to per-selector querying if any dynamic selector fails.
        }
    }
    const found = new Set();
    for (const selector of interactableSelectors) {
        try {
            for (const el of element.querySelectorAll(selector)) found.add(el);
        } catch {
            // Skip invalid custom selector.
        }
    }
    return [...found];
}

/**
 * Single delegated focusout handler for all .scroll-reset-container elements.
 * Avoids attaching duplicate anonymous focusout listeners on persistent containers across page switches.
 * @param {FocusEvent} event
 */
function handleScrollResetFocusOut(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    let container = target.closest('.scroll-reset-container');
    while (container) {
        const current = container;
        setTimeout(() => {
            if (current.isConnected && !current.contains(document.activeElement)) {
                current.scrollTop = 0;
                current.scrollLeft = 0;
            }
        }, 0);
        container = container.parentElement?.closest('.scroll-reset-container') ?? null;
    }
}

/**
 * Handles keydown events on the document to trigger click on Enter key press for interactables
 *
 * @param {KeyboardEvent} event - The keyboard event
 */
function handleGlobalKeyDown(event) {
    if (event.key === 'Enter') {
        if (!(event.target instanceof HTMLElement))
            return;

        // Only count enter on this interactable if no modifier key is pressed
        if (event.altKey || event.ctrlKey || event.shiftKey)
            return;

        // Traverse up the DOM tree to find the actual interactable element
        let target = event.target;
        while (target && !isKeyboardInteractable(target)) {
            target = target.parentElement;
        }

        // Trigger click if a valid interactable is found and it's not disabled
        if (target && !target.classList.contains(DISABLED_CONTROL_CLASS)) {
            console.debug('Triggering click on keyboard-focused interactable control via Enter', target);
            target.click();
        }
    }
}

/**
 * Cleans up keyboard observers and delegated listeners (supports clean reload/teardown).
 */
export function disposeKeyboard() {
    if (!keyboardInitialized) return;
    observer.disconnect();
    document.removeEventListener('keydown', handleGlobalKeyDown);
    document.removeEventListener('focusout', handleScrollResetFocusOut, true);
    keyboardInitialized = false;
}

/**
 * Initializes several keyboard functionalities for ST
 */
export function initKeyboard() {
    if (keyboardInitialized) {
        initializeInteractables();
        return;
    }
    keyboardInitialized = true;
    rebuildSelectorIndex();

    // Start observing the body for added elements and attribute changes (with oldValue to skip no-op class writes)
    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
        attributeOldValue: true,
    });

    // Initialize already existing controls
    initializeInteractables();

    // Single delegated listeners (idempotent and removable)
    document.addEventListener('keydown', handleGlobalKeyDown);
    document.addEventListener('focusout', handleScrollResetFocusOut, true);
}
