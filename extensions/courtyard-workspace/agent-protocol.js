const names = { search: 'tavern_search', image: 'tavern_image', speech: 'tavern_speech' };

// Native DeepSeek thinking accepts auto/none, rather than a forced named tool.
export function configureAgentRequest(parameters, run, chat) {
    const next = !run.plan ? 'tavern_plan' : run.plan.steps.map(step => names[step]).find(name => !run.done.has(name));
    const pending = next && (run.attempts[next] || 0) < 2 ? next : null;
    const deepseek = parameters.chat_completion_source === 'deepseek';
    const userContent = parameters.messages?.findLast(message => message.role === 'user')?.content;
    const directVision = !run.plan && Array.isArray(userContent) && userContent.some(part => part.type === 'image_url');
    parameters.tools = parameters.tools.filter(tool => tool.function?.name?.startsWith('tavern_'))
        .filter(tool => !(deepseek || directVision) || !pending || tool.function.name === pending)
        .map(tool => ({ ...tool, function: { ...tool.function, ...(!deepseek ? { strict: true } : {}) } }));
    parameters.parallel_tool_calls = false;
    parameters.tool_choice = pending ? (deepseek || directVision) ? 'auto' : { type: 'function', function: { name: pending } } : 'none';
    if (!deepseek) return;
    const calls = new Map(), texts = new Map();
    for (const message of chat) {
        if (message.extra?.api !== 'deepseek' || message.extra?.model !== parameters.model) continue;
        for (const call of message.extra.tool_invocations || []) if (call.reasoning) calls.set(call.id, call.reasoning);
        if (message.is_user || message.is_system || !message.extra.reasoning) continue;
        const text = String(message.mes).replace(/\r/g, '');
        for (const key of [text, message.name + ': ' + text]) {
            if (!texts.has(key)) texts.set(key, []);
            texts.get(key).push(message.extra.reasoning);
        }
    }
    for (const message of parameters.messages.toReversed()) {
        if (message.role !== 'assistant') continue;
        const reasoning = message.tool_calls?.map(call => calls.get(call.id)).find(Boolean) || texts.get(message.content)?.pop();
        if (reasoning) message.reasoning_content = reasoning;
    }
}
