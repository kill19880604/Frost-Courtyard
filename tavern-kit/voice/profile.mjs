import { readFileSync } from 'node:fs';

// An unavailable voice pack must not prevent the chat or QQ bridge from starting.
function readVoiceName() {
  try {
    const profile = JSON.parse(readFileSync(new URL('./profile.json', import.meta.url), 'utf8'));
    return profile.name || '本机音色';
  } catch (error) {
    console.warn('[voice] 无法读取音色配置', error.message);
    return '本机音色';
  }
}

export const voiceName = readVoiceName();
