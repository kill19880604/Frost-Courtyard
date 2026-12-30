import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveTavernPaths } from '../config/paths.mjs';
import { requireMediaUnretained } from '../workspace/media-retention.mjs';

// Only files created by this tool runtime can be discarded by a test/session.
export async function discardArtifacts(root, channel, store, artifacts, isolatedPaths) {
  const paths = isolatedPaths || resolveTavernPaths({root});
  const directory = channel === 'qq' ? paths.qqRuntimeDataDir : paths.webDataDir;
  for (const artifact of artifacts) {
    if (!/^\/user\/(images|files)\/agent-[a-f0-9-]+\.(png|wav)$/.test(artifact.url)) throw Error('非本轮工具生成文件，未清理。');
    await requireMediaUnretained(directory,artifact.url);
    const file = path.join(directory, artifact.url.slice(1)), output = artifact.recipe?.comfyOutput;
    if (output && /^Tavern_Agent_[a-f0-9-]+_\d+_\.png$/.test(output.filename)) {
      const folder = paths.drawingOutputDir, original = path.resolve(folder, output.subfolder || '', output.filename);
      await requireMediaUnretained(directory,output.filename);
      if (original.startsWith(folder + path.sep)) {
        const pair = await Promise.all([fs.readFile(original).catch(() => null), fs.readFile(file).catch(() => null)]);
        if (pair[0] && pair[1] && pair[0].equals(pair[1])) await fs.unlink(original);
      }
    }
    await fs.unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  await store.removeMediaByIds(artifacts.map(a => channel + ':' + a.url));
}
