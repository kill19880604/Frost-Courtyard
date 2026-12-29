// QQ transport and model/UI adapters stay outside the per-turn workflow.
export async function executeQQJob(job, { context, connect, sendUser, canReadImages, imageQuestion, agent, compact, compactCommand, compactReport, compactionFailure }) {
    await context().getCharacters();
    const avatar = job.binding.id + '.png', index = context().characters.findIndex(c => c.avatar === avatar);
    if (index < 0) throw Error('独立角色副本未找到，请重新保存 QQ 会话设置。');
    await context().selectCharacterById(index, { switchMenu: false });
    if (context().characters[context().characterId]?.avatar !== avatar) throw Error('角色切换未完成。');
    const chatId = `QQ-${job.account}-${job.binding.id}`;
    if (context().getCurrentChatId() !== chatId) await context().openCharacterChat(chatId);
    for (const message of job.manual || []) if (!context().chat.some(m => m.extra?.qqManualId === message.jobId)) context().chat.push({ name: context().name2, is_user: false, is_system: false, send_date: message.time, mes: message.text, extra: { qqManualId: message.jobId } });
    context().setExtensionPrompt('courtyard_qq_channel', job.kind === 'group' ? '当前来自 QQ 群。昵称和 QQ 号区分发言者，本群共享记忆，不混淆成员经历；只回应本次被提及的内容。' : '当前来自 QQ 私聊。使用本角色与本会话的记忆。', 1, 0, false, 0);
    await connect(job.binding);
    if (job.operation === 'compact') { const result = await compact(); return { compaction: { message: compactReport(result), before: result.before, after: result.after, changed: result.changed }, output: [] }; }
    const inputMedia = job.inputMedia || [];
    if (job.imageCount) {
        const supportsImages = !inputMedia.length || canReadImages();
        const missing = job.imageCount - inputMedia.length;
        const hint = missing ? `（${missing} 张图片未能读取，请在回复中说明，勿猜测内容。）` : '';
        const question = job.rawText ? job.text : inputMedia.length ? (job.kind === 'group' ? job.text : '') + imageQuestion : job.text;
        await sendUser([question, hint].filter(Boolean).join('\n'), job.kind === 'group' ? '群成员' : job.nickname, inputMedia);
        if (!supportsImages || (!inputMedia.length && !job.rawText)) {
            const text = supportsImages ? '这次收到的图片暂时读不到，可以重新发送一次。' : '当前会话的模型只支持文字，换成支持识图的模型后再发给我。';
            return { output: [{ type: 'text', text }] };
        }
    }
    await agent.begin({ channel: 'qq', id: job.id }, { chatId, avatar, groupId: null, name: context().name2, account: job.account, bindingId: job.binding.id, ...(job.operation === 'agent-test' ? { diagnostic: true } : {}) }, job.binding);
    if (job.operation === 'regenerate') {
        const recipe = job.recipe;
        await agent.call('tavern_plan', { steps: [job.mediaType === 'image' ? 'image' : 'speech'], goal: '按用户点击的原参数在本机再次生成，不向 QQ 发送。' });
        if (job.mediaType === 'image') await agent.call('tavern_image', { prompt: recipe.prompt, mode: recipe.mode || null, width: recipe.width || null, height: recipe.height || null, seed: recipe.seed ?? null });
        else await agent.call('tavern_speech', { text: recipe.text, mode: recipe.mode || null, speed: recipe.speed || null });
        return { output: (await agent.report()).artifacts.map(({ type, url }) => ({ type, url })) };
    }
    if (!job.imageCount) {
        await sendUser(job.text, job.kind === 'group' ? '群成员' : job.nickname); await context().saveChat();
        if (compactCommand(job.rawText)) { const result = await compact(); return { output: [{ type: 'text', text: compactReport(result) }] }; }
    }
    const before = context().chat.length;
    let error;
    try { await context().generate('normal', { automatic_trigger: true }); if (compactionFailure()) throw Error(compactionFailure()); } catch (e) { error = e; }
    const report = await agent.report();
    const reply = context().chat.slice(before).findLast(m => !m.is_user && !m.is_system && !m.extra?.tool_invocations && m.mes)?.mes || '';
    const output = [...(reply ? [{ type: 'text', text: reply }] : []), ...report.artifacts.map(({ type, url }) => ({ type, url }))];
    if (error) return { output, error: error.message };
    let toolWarning;
    if (report.missing.length) {
        const labels = { search: '搜索', image: '配图', speech: '语音' }, failure = report.runs.findLast(r => r.error)?.error || '工具没有返回已核验结果。';
        toolWarning = `本次${report.missing.map(step => labels[step]).join('、')}尚未完成：${failure}`;
        output.push({ type: 'text', text: toolWarning });
    }
    if (!output.length) throw Error('模型没有返回回复或已核验的工具结果。');
    return { output, toolWarning };
}
