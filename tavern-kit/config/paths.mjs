import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { managedLayout } from './managed-layout.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Single source of truth for separating program directories from mutable user data.
// When TAVERN_DATA_DIR is unset, all paths preserve exact legacy in-place locations.
export function resolveTavernPaths({ root = defaultRoot, env = process.env } = {}) {
  const managed=managedLayout(root,env);if(managed)return managed;
  // Only a program directory, never the enclosing storage container.
  if (!fs.existsSync(path.join(root, 'frost-layout-v1')) && fs.existsSync(path.join(root, 'App', 'frost-layout-v1'))) {
    throw Object.assign(new Error('Expected a program directory, not the installed storage container.'), { code: 'FROST_PROGRAM_ROOT_REQUIRED' });
  }
  const customData = env.TAVERN_DATA_DIR ? path.resolve(env.TAVERN_DATA_DIR) : '';
  const kitDir = path.join(root, 'tavern-kit');
  const dataDir = customData ? path.join(customData, 'data') : path.join(kitDir, 'data');
  const installed = !customData && fs.existsSync(path.join(root, 'frost-layout-v1'));
  const accountDir = installed ? path.resolve(root, '../Data/Accounts') : dataDir;
  // If this profile has no library, return an empty library instead of borrowing a different profile's private media.
  const k2Dir = path.join(dataDir, 'k2-editorial');
  const qqBaseDir = path.join(kitDir, 'qq');
  const qqStoreDir = customData ? path.join(customData, 'qq-store') : path.join(qqBaseDir, 'store');
  const logsDir = customData ? path.join(customData, 'logs') : path.join(root, 'logs');
  const webRoot = env.TAVERN_WEB_DATA_DIR ? path.resolve(env.TAVERN_WEB_DATA_DIR)
    : customData ? path.join(customData, 'web') : path.join(root, 'SillyTavern', 'data');
  const webDataDir = path.join(webRoot, 'default-user');
  const qqRuntimeDataDir = customData
    ? path.join(customData, 'qq-runtime', 'default-user')
    : path.join(qqBaseDir, 'runtime', 'default-user');

  return {
    root,
    kitDir,
    customDataDir: customData || null,
    dataDir,
    qqBaseDir,
    qqBackendFile: customData ? path.join(customData, 'qq-config', 'backend.json') : path.join(qqBaseDir, 'backend.json'),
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
    // The legacy installed path is the S0 link to Library/Images/ComfyUI.
    // An explicitly isolated account must never write to that same output archive.
    drawingOutputDir: customData ? path.join(dataDir,'drawing-output') : path.join(root,'ComfyUI_windows_portable','ComfyUI','output'),
    comfyDir: path.join(root, 'ComfyUI_windows_portable'),
  };
}
