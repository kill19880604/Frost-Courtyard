import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {CHAT_IMAGES} from '../../extensions/courtyard-workspace/media-profiles.js';
export function resolveWorkflow(template, values) {
  const visit = value => {
    if (typeof value === 'string') return /^%\w+%$/.test(value) && value.slice(1, -1) in values ? values[value.slice(1, -1)] : value;
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, visit(v)]));
    return value;
  };
  return visit(template);
}

// Bridge the two existing web/QQ Anima-2B templates, not the six independent workbench presets.
export const legacyChatDrawingWorkflow={id:'frost-chat-anima-2b',contractMajor:1, revision:1,
  async build({directory,mode,prompt,negative,width,height,seed,boundLora}){
    const preset=CHAT_IMAGES[mode];if(!preset)throw Error('当前聊天未配置所选绘图档位。');
    const template=JSON.parse(await fs.readFile(path.join(directory,'user','workflows',preset.file),'utf8'));
      const workflow = resolveWorkflow(template, { prompt, negative_prompt: negative || '', width, height, seed });
      if (boundLora?.name) {
        const ksamplerEntry = Object.entries(workflow).find(([, n]) => n.class_type === 'KSampler');
        if (ksamplerEntry) {
          workflow['900'] = {
            class_type: 'LoraLoaderModelOnly',
            inputs: { model: ksamplerEntry[1].inputs.model, lora_name: boundLora.name, strength_model: boundLora.strength || 0.85 },
          };
          ksamplerEntry[1].inputs.model = ['900', 0];
        }
      }
      for (const node of Object.values(workflow)) if (node.class_type === 'SaveImage') node.inputs.filename_prefix = 'Tavern_Agent_' + randomUUID();
    const sampler=Object.values(workflow).find(n=>n.class_type==='KSampler')?.inputs || {};
    return {workflow,recipe:{workflow:preset.file,steps:sampler.steps,scale:sampler.cfg}};
  },
};
