// MCP can answer with JSON or SSE (including the supported 2025 protocol).
export async function readMcpResponse(response, expectedId) {
    let message;
    if (response.headers.get('Content-Type')?.includes('text/event-stream')) {
        const decoder = new TextDecoder(); let pending = '';
        for await (const chunk of response.body) {
            pending += decoder.decode(chunk, { stream: true });
            let boundary;
            while ((boundary = /\r?\n\r?\n/.exec(pending))) {
                const block = pending.slice(0, boundary.index); pending = pending.slice(boundary.index + boundary[0].length);
                const text = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
                if (!text) continue;
                const item = JSON.parse(text); if ((expectedId === undefined || item.id === expectedId) && ('result' in item || 'error' in item)) message = item;
            }
        }
    } else message = await response.json();
    if (message && expectedId !== undefined && message.id !== expectedId) throw Error('MCP 返回的调用编号不匹配。');
    if (!response.ok || message?.error) throw Error(message?.error?.message || 'MCP 工具请求未完成。');
    if (!message || !('result' in message)) throw Error('MCP 连接结束但没有返回执行结果。');
    return message.result;
}
