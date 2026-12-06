import { getContext } from '/scripts/extensions.js';
import { isGenerating } from '/script.js';
import { bridge } from './bridge-client.js';
import { getEffortOptions, EFFORT_LABELS } from './reasoning.js';
import { model_list } from '/scripts/openai.js';

export function setupPresets({ page, button }) {
    page.body.innerHTML = '<div class="cw-preset-layout"><section><h3>已保存的组合</h3><div class="cw-preset-list"></div></section><form class="cw-preset-form"><h3>保存当前配置</h3><label>预设名称<input name="name" required maxlength="80" placeholder="例如：日常聊天与快速配图"></label><label>角色<select name="character" required aria-label="预设角色"></select></label><p class="cw-preset-description"></p><div class="cw-inline-actions"></div></form></div>';
    const ctx = getContext(), list = page.body.querySelector('.cw-preset-list'), form = page.body.querySelector('form'), choices = form.elements.character;
    let presets = [];
    const safe = fn => async () => { try { await fn(); } catch (error) { page.tell(error.message, true); } };
    const save = button('保存为新预设', 'save', () => form.requestSubmit(), 'cw-primary');
    form.querySelector('.cw-inline-actions').append(save);
    function current() {
        const c = getContext(), s = c.chatCompletionSettings, w = c.extensionSettings.courtyardWorkspace || {}, v = c.extensionSettings.courtyardVoice || {};
        return { name: form.elements.name.value, character: choices.value, source: s.chat_completion_source, model: c.getChatCompletionModel(), effort: w.reasoningByModel?.[c.getChatCompletionModel()] || 'auto', imageMode: c.extensionSettings.sd?.comfy_workflow === 'anima-quality.json' ? 'quality' : 'preview', voiceMode: v.mode || 'preview', voiceSpeed: v.speed || 1, webSearch: w.webSearch === true, contextK: w.compactionK || 256 };
    }
    function render() {
        list.replaceChildren();
        if (!presets.length) list.textContent = '暂无预设。';
        for (const preset of presets) {
            const row = document.createElement('article'); row.className = 'cw-preset-row';
            const title = document.createElement('h4'); title.textContent = preset.name;
            const description = document.createElement('p'); description.textContent = [ctx.characters.find(c => c.avatar === preset.character)?.name || preset.character, preset.model, preset.imageMode === 'quality' ? '精画' : '快速配图', preset.voiceName + (preset.voiceMode === 'quality' ? ' · 高质量语音' : ' · 快速语音'), preset.webSearch ? '允许搜索' : '搜索关闭'].join(' · ');
            const actions = document.createElement('div'); actions.className = 'cw-inline-actions';
            actions.append(button('打开角色并应用', 'arrow-right', safe(async () => {
                if (isGenerating()) throw Error('请等待当前生成完成后应用预设。');
                const id = ctx.characters.findIndex(c => c.avatar === preset.character);
                if (id < 0) throw Error('预设中的角色已不存在，请编辑预设。');
                const supported = preset.source === 'deepseek' ? ['none', 'low', 'high', 'max'] : getEffortOptions(model_list.find(m => m.id === preset.model));
                if (preset.source !== 'inherit' && supported.length && preset.effort !== 'auto' && !supported.includes(preset.effort)) throw Error('当前模型不再支持预设的思考强度，请编辑后保存。');
                await ctx.selectCharacterById(id, { switchMenu: false });
                if (getContext().characters[getContext().characterId]?.avatar !== preset.character) throw Error('角色尚未切换完成，请稍后重试。');
                if (preset.source !== 'inherit') {
                    const select = document.querySelector('#cw-chat-model'), value = preset.source + '|' + preset.model;
                    if (![...select.options].some(o => o.value === value)) select.add(new Option(preset.model, value));
                    select.value = value; select.dispatchEvent(new Event('change', { bubbles: true }));
                }
                const workspace = ctx.extensionSettings.courtyardWorkspace ??= {}, voice = ctx.extensionSettings.courtyardVoice ??= {};
                (workspace.reasoningByModel ??= {})[preset.model] = preset.effort;
                Object.assign(workspace, { webSearch: preset.webSearch, compactionK: preset.contextK });
                Object.assign(voice, { mode: preset.voiceMode, speed: preset.voiceSpeed });
                ctx.extensionSettings.sd.comfy_workflow = preset.imageMode === 'quality' ? 'anima-quality.json' : 'anima-preview.json';
                ctx.saveSettingsDebounced(); document.dispatchEvent(new CustomEvent('cw:preset-applied'));
                page.close(); window.toastr.success('已应用预设。');
            }), 'cw-primary'));
            actions.append(button('编辑组合', 'pencil', () => {
                row.querySelector('.cw-preset-edit')?.remove();
                const editor = document.createElement('div'); editor.className = 'cw-preset-edit';
                const name = document.createElement('input'); name.value = preset.name; name.setAttribute('aria-label', '修改预设名称');
                const model = document.createElement('select'); model.setAttribute('aria-label', '修改预设模型');
                model.append(...[...document.querySelector('#cw-chat-model').options].map(o => new Option(o.textContent, o.value)));
                const value = preset.source + '|' + preset.model;
                if (![...model.options].some(o => o.value === value)) model.add(new Option(preset.model, value)); model.value = value;
                const effort = document.createElement('select'); effort.setAttribute('aria-label', '预设思考强度');
                function efforts(preferred = preset.effort) {
                    const [source, id] = model.value.split('|'), supported = source === 'deepseek' ? ['none', 'low', 'high', 'max'] : getEffortOptions(model_list.find(m => m.id === id)), values = ['auto', ...supported];
                    if (!supported.length && preferred !== 'auto') values.push(preferred);
                    effort.replaceChildren(...values.map(value => new Option((EFFORT_LABELS[value] || value) + (!supported.length && value !== 'auto' ? ' · 待连接确认' : ''), value))); effort.value = values.includes(preferred) ? preferred : 'auto';
                }
                efforts(); model.addEventListener('change', () => efforts('auto'));
                const character = document.createElement('select'); character.setAttribute('aria-label', '预设角色人设'); character.append(...ctx.characters.map(c => new Option(c.name, c.avatar))); character.value = preset.character;
                const image = document.createElement('select'); image.setAttribute('aria-label', '预设绘图档位'); image.append(new Option('快速配图', 'preview'), new Option('精画', 'quality')); image.value = preset.imageMode;
                const voice = document.createElement('select'); voice.setAttribute('aria-label', '预设语音档位'); voice.append(new Option('艾维文娜 · 快速语音', 'preview'), new Option('艾维文娜 · 高质量语音', 'quality')); voice.value = preset.voiceMode;
                const speed = document.createElement('input'); speed.type = 'number'; speed.min = '.5'; speed.max = '2'; speed.step = '.1'; speed.value = preset.voiceSpeed; speed.setAttribute('aria-label', '预设语速');
                const search = document.createElement('input'); search.type = 'checkbox'; search.checked = preset.webSearch;
                const searchLabel = document.createElement('label'); searchLabel.append(search, '允许联网搜索');
                const limit = document.createElement('input'); limit.type = 'number'; limit.min = '8'; limit.max = '2048'; limit.value = preset.contextK; limit.setAttribute('aria-label', '预设压缩阈值 K token');
                editor.append(name, character, model, effort, image, voice, speed, searchLabel, limit, button('保存修改', 'save', safe(async () => {
                    if (!speed.reportValidity() || !limit.reportValidity()) return;
                    const [source, id] = model.value.split('|');
                    await bridge('/api/presets', { ...preset, name: name.value, character: character.value, source, model: id, effort: effort.value, imageMode: image.value, voiceMode: voice.value, voiceSpeed: Number(speed.value), webSearch: search.checked, contextK: Number(limit.value) }); await load();
                }), 'cw-primary'));
                row.append(editor);
            }));
            actions.append(button('删除预设', 'x', safe(async () => { await bridge('/api/presets/delete', { id: preset.id }); await load(); })));
            row.append(title, description, actions); list.append(row);
        }
    }
    async function load() {
        const selected = choices.value || ctx.characters[ctx.characterId]?.avatar;
        choices.replaceChildren(...ctx.characters.map(c => new Option(c.name, c.avatar))); if (selected) choices.value = selected;
        const config = current();
        form.querySelector('.cw-preset-description').textContent = config.model + ' · ' + (config.imageMode === 'quality' ? '精画' : '快速配图') + ' · 艾维文娜 · ' + (config.webSearch ? '搜索开启' : '搜索关闭');
        presets = (await bridge('/api/presets')).presets; render();
    }
    form.addEventListener('submit', event => { event.preventDefault(); void safe(async () => { save.disabled = true; try { await bridge('/api/presets', current()); form.elements.name.value = ''; await load(); page.tell('预设已保存。'); } finally { save.disabled = false; } })(); });
    return load;
}
