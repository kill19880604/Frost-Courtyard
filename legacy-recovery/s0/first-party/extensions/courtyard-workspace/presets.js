import { CHAT_IMAGES, chatImageMode } from './media-profiles.js';
import { getContext } from '/scripts/extensions.js';
import { isGenerating } from '/script.js';
import { selectConnection } from './connections.js';
import { isAgyGenerating } from './agy-chat.js';
import { agySelection, agyEffort, modelChoice, bindingModelGroups, appendBindingModels } from './model-catalog.js';
import { DRAWING_ENGINES } from './drawing-catalog.js';
import { DRAWING_MOTIFS } from './drawing-motifs.js';
import { createCharacterConfigApplier, currentChatSessionKey } from './character-config.js';

const describe = preset => preset.source === 'inherit'
    ? '继承默认模型'
    : preset.source === 'agy'
        ? agySelection(preset.model).name + ' · ' + EFFORT_LABELS[agyEffort(preset.model)]
        : preset.model;
import { bridge } from './bridge-client.js';
import { getEffortOptions, EFFORT_LABELS } from './reasoning.js';
import { model_list } from '/scripts/openai.js';

function field(caption, control) {
    const label = document.createElement('label');
    label.append(caption, control);
    return label;
}

function group(title, ...fields) {
    const section = document.createElement('fieldset'), legend = document.createElement('legend');
    legend.textContent = title;
    section.append(legend, ...fields);
    return section;
}

export function setupPresets({ page, button }) {
    page.body.innerHTML = '<div class="cw-preset-layout"><section><h3>已保存的角色配置</h3><p class="cw-drawing-caption">保存模型、音色与工作流组合；删除预设不影响本地文件或聊天记录。</p><div class="cw-preset-list"></div></section><form class="cw-preset-form"><h3>保存当前配置</h3><label>预设名称<input name="name" required maxlength="80" placeholder="例如：日常聊天与配图"></label><label>角色<select name="character" required aria-label="预设角色"></select></label><label class="cw-preset-check cw-check"><input name="isCharacterDefault" type="checkbox"><span class="cw-check-mark" aria-hidden="true"></span>设为该角色默认配置</label><p class="cw-preset-description"></p><div class="cw-inline-actions"></div></form></div>';
    const ctx = getContext(), list = page.body.querySelector('.cw-preset-list'), form = page.body.querySelector('form'), choices = form.elements.character;
    let presets = [], voiceName = '本机音色', voiceProfiles = [];
    const safe = fn => async () => { try { await fn(); } catch (error) { page.tell(error.message, true); } };
    const save = button('保存为新预设', 'save', () => form.requestSubmit(), 'cw-primary');
    form.querySelector('.cw-inline-actions').append(save);
    function current() {
        const c = getContext(), s = c.chatCompletionSettings, w = c.extensionSettings.courtyardWorkspace || {}, v = c.extensionSettings.courtyardVoice || {}, d = c.extensionSettings.courtyardDrawing || {};
        return {
            name: form.elements.name.value,
            character: choices.value,
            isCharacterDefault: Boolean(form.elements.isCharacterDefault?.checked),
            source: w.agyModel ? 'agy' : s.chat_completion_source,
            model: w.agyModel || c.getChatCompletionModel(),
            effort: w.agyModel ? agyEffort(w.agyModel) : w.reasoningByModel?.[c.getChatCompletionModel()] || 'auto',
            imageMode: chatImageMode(c.extensionSettings.sd?.comfy_workflow) || 'preview',
            drawingEngine: d.engine || '',
            drawingMotif: d.motif || '',
            voiceProfileId: voiceProfiles.find(p => p.active)?.id || '',
            voiceMode: v.mode || 'preview',
            voiceSpeed: v.speed || 1,
            webSearch: w.webSearch === true,
            contextK: w.compactionK || 256,
        };
    }
    const presetApplier = createCharacterConfigApplier({
        getContext,
        selectConnection: (source, model, effort, options) => selectConnection(source, model, effort, options),
        activateVoiceProfile: id => bridge('/api/voice/profiles/activate', { id, allowOffline: true }),
        resolveImageWorkflow: mode => (CHAT_IMAGES[mode] || CHAT_IMAGES.preview).file,
        isAllowedDrawingEngine: id => Object.hasOwn(DRAWING_ENGINES, id),
        isBusy: () => isGenerating() || isAgyGenerating(),
        agyEffort,
        chatImageMode,
        onApplied: ({ avatar, scopeKey, config, provenance }) => {
            const latest = getContext();
            const key = scopeKey || currentChatSessionKey(latest);
            if (key) {
                const ws = latest.extensionSettings.courtyardWorkspace ??= {};
                (ws.sessionOverrides ??= {})[key] = { ...config };
                latest.saveSettingsDebounced?.();
            }
            document.dispatchEvent(new CustomEvent('cw:preset-applied', { detail: { character: avatar, scopeKey: key, manual: true, config, provenance } }));
        },
    });
    function render() {
        list.replaceChildren();
        if (!presets.length) list.textContent = '暂无预设。';
        for (const preset of presets) {
            const row = document.createElement('article'); row.className = 'cw-preset-row';
            const title = document.createElement('h4');
            title.textContent = preset.name + (preset.isCharacterDefault ? ' · 角色默认' : '');
            const voiceProfileLabel = voiceProfiles.find(p => p.id === preset.voiceProfileId)?.name || voiceName;
            const engineLabel = preset.drawingEngine && DRAWING_ENGINES[preset.drawingEngine]?.label;
            const description = document.createElement('p');
            description.textContent = [
                ctx.characters.find(c => c.avatar === preset.character)?.name || preset.character,
                describe(preset),
                preset.imageMode === 'quality' ? '精画' : '快速配图',
                engineLabel ? `工作台 ${engineLabel}` : '',
                voiceProfileLabel + (preset.voiceMode === 'quality' ? ' · 高质量语音' : ' · 快速语音'),
                preset.webSearch ? '允许搜索' : '搜索关闭',
            ].filter(Boolean).join(' · ');
            const actions = document.createElement('div'); actions.className = 'cw-inline-actions';
            actions.append(button('打开角色并应用', 'arrow-right', safe(async () => {
                if (isGenerating() || isAgyGenerating()) throw Error('请等待当前生成完成后应用预设。');
                const id = ctx.characters.findIndex(c => c.avatar === preset.character);
                if (id < 0) throw Error('预设中的角色已不存在，请编辑预设。');
                const supported = preset.source === 'deepseek' ? ['none', 'low', 'high', 'max'] : getEffortOptions(model_list.find(m => m.id === preset.model));
                if (preset.source !== 'inherit' && supported.length && preset.effort !== 'auto' && !supported.includes(preset.effort)) throw Error('当前模型不再支持预设的思考强度，请编辑后保存。');
                document.dispatchEvent(new CustomEvent('cw:preset-applying', { detail: { character: preset.character } }));
                await ctx.selectCharacterById(id, { switchMenu: false });
                if (getContext().characters[getContext().characterId]?.avatar !== preset.character) throw Error('角色尚未切换完成，请稍后重试。');
                const applied = await presetApplier.apply({
                    avatar: preset.character,
                    scopeKey: currentChatSessionKey(getContext()),
                    characterPreset: preset,
                    manual: true,
                });
                if (!applied.ok) {
                    if (applied.connectionFailed) throw Error('模型连接未成功应用，未覆盖其他冲突设置：' + applied.error.message);
                    if (applied.busy) throw Error('请等待当前生成完成后应用预设。');
                    throw Error('角色状态已变更，请重试应用预设。');
                }
                page.close(); window.toastr.success('已应用角色预设。');
            }), 'cw-primary'));
            actions.append(button('编辑组合', 'pencil', () => {
                row.querySelector('.cw-preset-edit')?.remove();
                const editor = document.createElement('div'); editor.className = 'cw-preset-edit';
                const name = document.createElement('input'); name.value = preset.name; name.setAttribute('aria-label', '修改预设名称');
                const model = document.createElement('select'); model.setAttribute('aria-label', '修改预设模型');
                model.add(new Option('继承应用默认模型', 'inherit'));
                appendBindingModels(model, bindingModelGroups(document.querySelector('#cw-chat-model')?.options || []));
                const value = preset.source === 'inherit' ? 'inherit' : modelChoice(preset.source, preset.model);
                if (![...model.options].some(o => o.value === value)) model.add(new Option(preset.model || '继承默认', value)); model.value = value;
                const effort = document.createElement('select'); effort.setAttribute('aria-label', '预设思考强度');
                function efforts(preferred = preset.effort) {
                    if (model.value === 'inherit') {
                        effort.replaceChildren(new Option('继承默认', 'auto'));
                        effort.value = 'auto';
                        effort.disabled = true;
                        return;
                    }
                    if (model.value.startsWith('agy|')) {
                        const active = model.value === value ? preset.model : model.value.slice(4);
                        const { levels, effort: selected } = agySelection(active, preferred);
                        effort.replaceChildren(...levels.map(v => new Option(EFFORT_LABELS[v], v)));
                        effort.value = selected;
                        effort.disabled = levels.length === 1;
                        return;
                    }
                    effort.disabled = false;
                    const [source, id] = model.value.split('|'), supported = source === 'deepseek' ? ['none', 'low', 'high', 'max'] : getEffortOptions(model_list.find(m => m.id === id)), values = ['auto', ...supported];
                    if (!supported.length && preferred !== 'auto') values.push(preferred);
                    effort.replaceChildren(...values.map(value => new Option((EFFORT_LABELS[value] || value) + (!supported.length && value !== 'auto' ? ' · 待连接确认' : ''), value))); effort.value = values.includes(preferred) ? preferred : 'auto';
                }
                efforts(); model.addEventListener('change', () => efforts('auto'));
                const character = document.createElement('select'); character.setAttribute('aria-label', '预设角色人设'); character.append(...ctx.characters.map(c => new Option(c.name, c.avatar))); character.value = preset.character;
                const image = document.createElement('select'); image.setAttribute('aria-label', '预设绘图档位'); image.append(new Option('快速配图', 'preview'), new Option('精画', 'quality')); image.value = preset.imageMode;
                const drawEngine = document.createElement('select'); drawEngine.setAttribute('aria-label', '工作台默认引擎');
                drawEngine.add(new Option('继承默认引擎', ''));
                for (const [eid, spec] of Object.entries(DRAWING_ENGINES)) drawEngine.add(new Option(spec.label, eid));
                drawEngine.value = preset.drawingEngine || '';
                const drawMotif = document.createElement('select'); drawMotif.setAttribute('aria-label', '写词风格母题');
                drawMotif.add(new Option('继承默认风格', ''));
                for (const m of DRAWING_MOTIFS) drawMotif.add(new Option(m.label, m.id));
                drawMotif.value = preset.drawingMotif || '';
                const voiceProf = document.createElement('select'); voiceProf.setAttribute('aria-label', '参考音色槽位');
                voiceProf.add(new Option('继承当前音色', ''));
                for (const vp of voiceProfiles) voiceProf.add(new Option(vp.name, vp.id));
                voiceProf.value = preset.voiceProfileId || '';
                const voice = document.createElement('select'); voice.setAttribute('aria-label', '预设语音档位'); voice.append(new Option(voiceName + ' · 快速语音', 'preview'), new Option(voiceName + ' · 高质量语音', 'quality')); voice.value = preset.voiceMode;
                const speed = document.createElement('input'); speed.type = 'number'; speed.min = '.5'; speed.max = '2'; speed.step = '.1'; speed.value = preset.voiceSpeed; speed.setAttribute('aria-label', '预设语速');
                const search = document.createElement('input'); search.type = 'checkbox'; search.checked = preset.webSearch;
                const searchMark = document.createElement('span'); searchMark.className = 'cw-check-mark'; searchMark.setAttribute('aria-hidden', 'true');
                const searchLabel = document.createElement('label'); searchLabel.append(search, searchMark, '允许联网搜索'); searchLabel.className = 'cw-preset-check cw-check';
                const isDef = document.createElement('input'); isDef.type = 'checkbox'; isDef.checked = preset.isCharacterDefault === true;
                const isDefMark = document.createElement('span'); isDefMark.className = 'cw-check-mark'; isDefMark.setAttribute('aria-hidden', 'true');
                const isDefLabel = document.createElement('label'); isDefLabel.append(isDef, isDefMark, '设为该角色默认配置'); isDefLabel.className = 'cw-preset-check cw-check';
                const limit = document.createElement('input'); limit.type = 'number'; limit.min = '8'; limit.max = '2048'; limit.value = preset.contextK; limit.setAttribute('aria-label', '预设压缩阈值 K token');
                editor.append(field('预设名称', name), isDefLabel,
                    group('角色与模型', field('角色', character), field('聊天模型', model), field('思考强度', effort)),
                    group('图片与写词风格', field('聊天配图档位', image), field('工作台引擎', drawEngine), field('写词母题', drawMotif)),
                    group('音色与语音', field('音色槽位 ID', voiceProf), field('语音质量', voice), field('语速（倍）', speed)),
                    group('联网与记忆', searchLabel, field('自动压缩阈值（K tokens）', limit)),
                    button('保存修改', 'save', safe(async () => {
                    if (!speed.reportValidity() || !limit.reportValidity()) return;
                    const [source, id = ''] = model.value === 'inherit' ? ['inherit', ''] : model.value.split('|');
                    await bridge('/api/presets', {
                        ...preset,
                        name: name.value,
                        character: character.value,
                        isCharacterDefault: isDef.checked,
                        source,
                        model: source === 'inherit' ? '' : (source === 'agy' ? agySelection(id, effort.value).modelId : id),
                        effort: effort.value,
                        imageMode: image.value,
                        drawingEngine: drawEngine.value,
                        drawingMotif: drawMotif.value,
                        voiceProfileId: voiceProf.value,
                        voiceMode: voice.value,
                        voiceSpeed: Number(speed.value),
                        webSearch: search.checked,
                        contextK: Number(limit.value),
                    });
                    document.dispatchEvent(new CustomEvent('cw:presets-updated'));
                    await load();
                }), 'cw-primary'));
                row.append(editor);
            }));
            actions.append(button('删除预设', 'x', safe(async () => { await bridge('/api/presets/delete', { id: preset.id }); document.dispatchEvent(new CustomEvent('cw:presets-updated')); await load(); page.tell('已删除预设（模型权重与聊天历史不受影响）。'); })));
            row.append(title, description, actions); list.append(row);
        }
    }
    async function load() {
        const selected = choices.value || ctx.characters[ctx.characterId]?.avatar;
        choices.replaceChildren(...ctx.characters.map(c => new Option(c.name, c.avatar))); if (selected) choices.value = selected;
        const [data, vpData] = await Promise.all([
            bridge('/api/presets'),
            bridge('/api/voice/profiles').catch(() => ({ activeId: '', profiles: [] })),
        ]);
        voiceName = data.voiceName || '本机音色';
        voiceProfiles = Array.isArray(vpData?.profiles)
            ? vpData.profiles.map(p => ({ ...p, active: p.id === vpData.activeId }))
            : [];
        const config = current();
        form.querySelector('.cw-preset-description').textContent = describe(config) + ' · ' + [config.imageMode === 'quality' ? '精画' : '快速配图', voiceName, config.voiceMode === 'quality' ? '高质量语音' : '快速语音', config.voiceSpeed + ' 倍速', config.webSearch ? '搜索开启' : '搜索关闭', config.contextK + 'K 自动压缩'].join(' · ');
        presets = data.presets; render();
    }
    form.addEventListener('submit', event => { event.preventDefault(); void safe(async () => { save.disabled = true; try { await bridge('/api/presets', current()); form.elements.name.value = ''; document.dispatchEvent(new CustomEvent('cw:presets-updated')); await load(); page.tell('角色预设已保存。'); } finally { save.disabled = false; } })(); });
    return load;
}
