// The OneBot service owns login. These labels only describe its public connection state.
export function onebotName({ provider, mode }) {
    if (provider === 'napcat' || mode === 'napcat') return 'NapCatQQ';
    if (provider === 'llbot' || (!provider && mode === 'external')) return 'LLBot';
    return '外部 OneBot';
}

export function qqStatus({ online, account, preparing, workerReady, backend }) {
    if (online) return 'QQ ' + account + ' 已连接' + (workerReady || backend?.mode === 'napcat' ? '' : ' · 聊天服务准备中');
    if (preparing) return '正在准备 QQ 连接…';
    if (!backend || !['napcat', 'external'].includes(backend.mode)) return 'QQ 未连接';
    const direction = backend.transport === 'reverse' ? '反向 WS 等待连入' : '正向 WS 未连接';
    return [onebotName(backend) + ' ' + direction, backend.onebotUrl].filter(Boolean).join(' · ');
}
