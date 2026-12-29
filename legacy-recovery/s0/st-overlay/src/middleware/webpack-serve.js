import path from 'node:path';
import fs from 'node:fs/promises';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { serverDirectory } from '../server-directory.js';
import { resolveVerifiedPrebuiltBundle } from '../prebuilt-manifest.js';

export default function getWebpackServeMiddleware() {
    let outputPath = '';
    let outputFile = 'lib.js';
    let gzipReady = false;
    let sourceKind = 'uninitialized';

    /**
     * Serves the compiled frontend dependency bundle (prebuilt or dynamically built fallback)
     * with full conditional-cache and gzip negotiation parity.
     * @param {import('express').Request} req Request object.
     * @param {import('express').Response} res Response object.
     * @param {import('express').NextFunction} next Next function.
     * @type {import('express').RequestHandler}
     */
    function devMiddleware(req, res, next) {
        if (!outputPath || !outputFile) return next();
        const parsedPath = path.parse(req.path);

        if (req.method === 'GET' && parsedPath.dir === '/' && parsedPath.base === outputFile) {
            res.vary('Accept-Encoding');
            if (gzipReady && req.acceptsEncodings('gzip')) {
                res.type('application/javascript');
                res.setHeader('Content-Encoding', 'gzip');
                return res.sendFile(`${outputFile}.gz`, { root: outputPath });
            }
            return res.sendFile(outputFile, { root: outputPath });
        }

        next();
    }

    devMiddleware.getBundleStatus = () => ({ outputPath, outputFile, gzipReady, sourceKind });

    /**
     * Uses verified prebuilt frontend bundle when available; dynamically imports Webpack
     * only when building for development, after upgrade, or if prebuilt artifacts are missing/corrupt.
     * @param {object} param Parameters.
     * @param {boolean} [param.forceDist=false] Whether to force the use the /dist folder.
     * @param {boolean} [param.pruneCache=false] Whether to prune old cache directories before compiling.
     * @returns {Promise<void>}
     */
    devMiddleware.runWebpackCompiler = async ({ forceDist = false, pruneCache = false } = {}) => {
        if (!forceDist && process.env.ST_FORCE_WEBPACK_REBUILD !== '1') {
            const verified = resolveVerifiedPrebuiltBundle(serverDirectory);
            if (verified.ok) {
                outputPath = verified.outputPath;
                outputFile = verified.outputFile;
                gzipReady = verified.gzipOk;
                sourceKind = verified.slot === 'previous' ? 'prebuilt-previous' : 'prebuilt-current';
                if (verified.slot === 'previous') {
                    console.warn(`Prebuilt bundle current slot unavailable (${verified.fallbackFrom}); serving verified previous build.`);
                } else {
                    console.log(`Frontend libraries verified (prebuilt ${verified.manifest.pkgVersion}).`);
                }
                return;
            }
            console.warn(`Prebuilt frontend bundle bypassed (${verified.reason}); falling back to Webpack build.`);
        }

        console.log();
        console.log('Compiling frontend libraries...');

        const [{ default: webpack }, { default: getPublicLibConfig }] = await Promise.all([
            import('webpack'),
            import('../../webpack.config.js'),
        ]);
        const publicLibConfig = getPublicLibConfig({ forceDist, pruneCache });
        outputPath = publicLibConfig.output?.path || '';
        outputFile = publicLibConfig.output?.filename || 'lib.js';
        sourceKind = 'webpack-runtime';
        const compiler = webpack(publicLibConfig);

        return new Promise((resolve) => {
            compiler.run((_error, stats) => {
                const output = stats?.toString(publicLibConfig.stats);
                if (output) {
                    console.log(output);
                    console.log();
                }
                compiler.close(async () => {
                    // Keep the compressed bundle alongside Webpack's persistent output.
                    // Regular requests can then use sendFile and its conditional-cache handling.
                    try {
                        const source = path.join(outputPath, outputFile);
                        const compressed = `${source}.gz`;
                        const sourceStat = await fs.stat(source);
                        const gzipStat = await fs.stat(compressed).catch(() => null);
                        if (!gzipStat || gzipStat.mtimeMs < sourceStat.mtimeMs) {
                            const tmpGz = `${compressed}.${process.pid}.tmp`;
                            await fs.writeFile(tmpGz, await promisify(gzip)(await fs.readFile(source)));
                            await fs.rename(tmpGz, compressed);
                        }
                        gzipReady = true;
                    } catch (error) {
                        gzipReady = false;
                        console.warn('Frontend compression cache unavailable:', error.message);
                    }
                    resolve();
                });
            });
        });
    };

    return devMiddleware;
}
