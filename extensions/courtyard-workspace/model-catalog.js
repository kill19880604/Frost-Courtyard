// The UI uses a family id. Only ids returned by ACP go on the wire.
const level = /-(none|minimal|low|medium|high|xhigh|max|ultra)$/i;
const order = ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const agyBase = id => id.replace(level, '');
export const agyEffort = id => id.match(level)?.[1].toLowerCase() || 'auto';
export const modelChoice = (source, id) => source + '|' + (source === 'agy' ? agyBase(id) : id);

export function groupModels(items) {
    const groups = new Map();
    for (const item of items) {
        const id = item.modelId || item.id;
        if (!id) continue;
        const key = agyBase(id), effort = agyEffort(id);
        if (!groups.has(key)) {
            const name = !item.name || item.name === id ? key
                : effort === 'auto' ? item.name : item.name.replace(/\s*\((?:none|minimal|low|medium|high|xhigh|max|ultra)\)$/i, '').trim();
            groups.set(key, { id: key, name: name || key, variants: new Map() });
        }
        groups.get(key).variants.set(effort, id);
    }
    return groups;
}

export let agyGroups = new Map();
export function setAgyModels(items) {
    agyGroups = groupModels(items);
}

export function agySelection(id, preferred, groups = agyGroups) {
    const base = agyBase(id);
    const known = groups.get(base);
    const name = known?.name || base;
    const variants = new Map(known?.variants);
    if (!known || (base !== id && !variants.has(agyEffort(id)))) variants.set(agyEffort(id), id);
    const levels = order.filter(value => variants.has(value));
    const effort = [preferred, agyEffort(id), 'high', 'medium'].find(value => variants.has(value)) || levels[0];
    return { base, name, levels, effort, modelId: variants.get(effort) };
}

export function portraitProvider(source, id) {
    if (/deepseek/i.test(id) || source === 'deepseek') return 'deepseek';
    if (/claude|anthropic/i.test(id) || source === 'claude') return 'claude';
    if (/gemini|google/i.test(id) || ['makersuite', 'vertexai'].includes(source)) return 'gemini';
    return 'openai';
}

// Bindings accept stable source IDs. A translated heading must not change routing.
export function bindingModelGroups(options) {
    const groups = new Map();
    for (const option of options) {
        if (!/^(agy|custom|deepseek)\|.+/.test(option.value)) continue;
        const label = option.parentElement.label || '当前连接';
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push([option.textContent, option.value]);
    }
    return [...groups];
}

export function appendBindingModels(control, groups) {
    for (const [name, entries] of groups) {
        const group = document.createElement('optgroup');
        group.label = name;
        for (const [label, value] of entries) group.append(new Option(label, value));
        control.append(group);
    }
}
