// Keep exact subscription-model effort values; native "max" is otherwise remapped to "high".
export const EFFORT_LABELS = { auto: '模型默认', none: '关闭', minimal: '最少', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高', ultra: '极限' };

export function getEffortOptions(model) {
    if (!model?.metadata?.courtyard_plan_bridge) return [];
    return (model.metadata.supported_reasoning_efforts || []).filter(value => value !== 'auto' && Object.hasOwn(EFFORT_LABELS, value));
}

export function withReasoningOverride(parameters, effort, parseYaml) {
    const parsed = parameters.custom_include_body ? parseYaml(parameters.custom_include_body) : {};
    if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error('自定义请求参数需要是键值对象，请在连接设置中检查。');
    const overrides = { ...parsed };
    const reasoning = { ...overrides.reasoning };
    delete reasoning.effort;
    if (effort !== 'auto') reasoning.effort = effort;
    if (Object.keys(reasoning).length) overrides.reasoning = reasoning;
    else delete overrides.reasoning;
    // JSON is valid YAML; preserve all unrelated custom fields without mutating saved settings.
    parameters.custom_include_body = JSON.stringify(overrides);
    delete parameters.reasoning_effort;
    // Omit legacy overrides as well when the user explicitly chooses the model default.
    if (effort === 'auto') {
        delete overrides.reasoning_effort;
        parameters.custom_include_body = JSON.stringify(overrides);
    }
    return parameters;
}
