import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Single source of truth for separating program directories from mutable user data.
// When TAVERN_DATA_DIR is unset, all paths preserve exact legacy in-place locations.
export function resolveTavernPaths({ root = defaultRoot, env = process.env } = {}) {
  const customData = env.TAVERN_DATA_DIR ? path.resolve(env.TAVERN_DATA_DIR) : '';
  const kitDir = path.join(root, 'tavern-kit');
  const dataDir = customData ? path.join(customData, 'data') : path.join(kitDir, 'data');
  const installed = !customData && fs.existsSync(path.join(root, 'frost-layout-v1'));
  const accountDir = installed ? path.resolve(root, '../Data/Accounts') : dataDir;
  const defaultK2Dir = path.join(kitDir, 'data', 'k2-editorial');
  const customK2Dir = path.join(dataDir, 'k2-editorial');
  const k2Dir = customData && !fs.existsSync(path.join(customK2Dir, 'presets')) && fs.existsSync(path.join(defaultK2Dir, 'presets'))
    ? defaultK2Dir
    : customK2Dir;
  const qqBaseDir = path.join(kitDir, 'qq');
  const qqStoreDir = customData ? path.join(customData, 'qq-store') : path.join(qqBaseDir, 'store');
  const logsDir = customData ? path.join(customData, 'logs') : path.join(root, 'logs');
  const webDataDir = env.TAVERN_WEB_DATA_DIR ? path.resolve(env.TAVERN_WEB_DATA_DIR, 'default-user') : path.join(root, 'SillyTavern', 'data', 'default-user');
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
    accountDir,
    credentialsFile: path.join(accountDir, 'credentials.json'),
    agyConfigFile: path.join(accountDir, 'agy-config.json'),
    charactersFile: path.join(dataDir, 'drawing-characters.json'),
    lorasFile: path.join(dataDir, 'drawing-loras.json'),
    onebotTokenFile: path.join(accountDir, 'qq-onebot.token'),
    k2Dir,
    extensionDir: path.join(root, 'SillyTavern', 'data', 'default-user', 'extensions', 'courtyard-workspace'),
    voicePythonDir: path.join(root, 'voice-python'),
    voiceEnvDir: path.join(root, 'voice-env'),
    comfyDir: path.join(root, 'ComfyUI_windows_portable'),
  };
}
