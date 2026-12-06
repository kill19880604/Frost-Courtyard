import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Single source of truth for separating program directories from mutable user data.
// When TAVERN_DATA_DIR is unset, all paths preserve exact legacy in-place locations.
export function resolveTavernPaths({ root = defaultRoot, env = process.env } = {}) {
  const customData = env.TAVERN_DATA_DIR ? path.resolve(env.TAVERN_DATA_DIR) : '';
  const kitDir = path.join(root, 'tavern-kit');
  const dataDir = customData ? path.join(customData, 'data') : path.join(kitDir, 'data');
  const qqBaseDir = path.join(kitDir, 'qq');
  const qqStoreDir = customData ? path.join(customData, 'qq-store') : path.join(qqBaseDir, 'store');
  const logsDir = customData ? path.join(customData, 'logs') : path.join(root, 'logs');
  const webDataDir = path.join(root, 'SillyTavern', 'data', 'default-user');
  const qqRuntimeDataDir = customData
    ? path.join(customData, 'qq-runtime', 'default-user')
    : path.join(qqBaseDir, 'runtime', 'default-user');

  return {
    root,
    kitDir,
    customDataDir: customData || null,
    dataDir,
    qqBaseDir,
    qqStoreDir,
    logsDir,
    webDataDir,
    qqRuntimeDataDir,
    workspaceFile: path.join(dataDir, 'workspace.json'),
    credentialsFile: path.join(dataDir, 'credentials.json'),
    agyConfigFile: path.join(dataDir, 'agy-config.json'),
    charactersFile: path.join(dataDir, 'drawing-characters.json'),
    lorasFile: path.join(dataDir, 'drawing-loras.json'),
    onebotTokenFile: path.join(dataDir, 'qq-onebot.token'),
    k2Dir: path.join(kitDir, 'data', 'k2-editorial'),
    extensionDir: path.join(root, 'SillyTavern', 'data', 'default-user', 'extensions', 'courtyard-workspace'),
    voicePythonDir: path.join(root, 'voice-python'),
    voiceEnvDir: path.join(root, 'voice-env'),
    comfyDir: path.join(root, 'ComfyUI_windows_portable'),
  };
}
