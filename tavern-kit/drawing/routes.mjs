import fs from 'node:fs';

// Dedicated HTTP route handler for Drawing Workbench, K2 library, LoRA catalog, references, and character archive.
export function createDrawingRoutes({
  drawing,
  drawingComparison = null,
  references,
  characterArchive,
  k2Library,
  loraCatalog,
  matchAllCharacters,
  buildInfo,
  json,
  responseSignal,
}) {
  function handleThumb(res, url) {
    if (url.pathname !== '/api/drawing/k2/thumb' && url.pathname !== '/api/drawing/loras/thumb') return false;
    const asset = url.pathname === '/api/drawing/loras/thumb'
      ? loraCatalog.thumbFile(url.searchParams.get('name'))
      : k2Library.thumbFile(url.searchParams.get('kind'), url.searchParams.get('id'));
    if (!asset) {
      json(res, 404, { error: '找不到该素材缩略图。' });
      return true;
    }
    const bytes = fs.readFileSync(asset.file);
    res.writeHead(200, {
      'Content-Type': asset.mime,
      'Content-Length': bytes.length,
      'Cache-Control': 'private, max-age=86400',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      Vary: 'Origin',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(bytes);
    return true;
  }

  async function handle(req, res, url, body) {
    if (!url.pathname.startsWith('/api/drawing/')) return false;
    const id = url.searchParams.get('id');
    switch (req.method + ' ' + url.pathname) {
      case 'GET /api/drawing/encoders': {
        const wake = url.searchParams.get('wake') !== '0';
        try {
          json(res, 200, { ...(await drawing.encoders({ wake, signal: responseSignal(res) })), ...buildInfo() });
        } catch (err) {
          if (!wake && (/fetch failed|ECONNREFUSED/i.test(String(err?.message)) || err?.cause?.code === 'ECONNREFUSED')) {
            json(res, 200, { connected: false, dormant: true, ...buildInfo() });
          } else {
            throw err;
          }
        }
        return true;
      }
      case 'POST /api/drawing/references/find': json(res, 200, await references.find(body, responseSignal(res))); return true;
      case 'POST /api/drawing/references/local': json(res, 201, await references.local(body)); return true;
      case 'POST /api/drawing/references/select': json(res, 201, await references.select(body.key, responseSignal(res))); return true;
      case 'GET /api/drawing/references/file':
      case 'GET /api/drawing/references/preview': {
        const image = url.pathname.endsWith('/preview')
          ? await references.preview(url.searchParams.get('key'), responseSignal(res), url.searchParams.get('chrome') !== '0')
          : await references.file(id);
        res.writeHead(200, {
          'Content-Type': image.mime,
          'Content-Length': image.bytes.length,
          'Cache-Control': 'private, max-age=600',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(image.bytes);
        return true;
      }
      case 'GET /api/drawing/characters': {
        const match = url.searchParams.get('match');
        json(res, 200, { characters: match ? matchAllCharacters(match) : characterArchive.list() });
        return true;
      }
      case 'POST /api/drawing/characters': json(res, 200, { character: characterArchive.upsert(body) }); return true;
      case 'POST /api/drawing/characters/delete': json(res, 200, characterArchive.remove(body.id)); return true;
      case 'GET /api/drawing/k2/meta': json(res, 200, k2Library.meta()); return true;
      case 'GET /api/drawing/k2/motifs': json(res, 200, k2Library.searchMotifs({
        q: url.searchParams.get('q') || '',
        genre: url.searchParams.get('genre') || '',
        series: url.searchParams.get('series') || '',
        aspect: url.searchParams.get('aspect') || '',
        limit: url.searchParams.get('limit'),
        offset: url.searchParams.get('offset'),
      })); return true;
      case 'GET /api/drawing/k2/motif': {
        const item = k2Library.getMotif(id);
        item ? json(res, 200, item) : json(res, 404, { error: '找不到该画面母题。' });
        return true;
      }
      case 'GET /api/drawing/k2/characters': json(res, 200, k2Library.searchCharacters({
        q: url.searchParams.get('q') || '',
        work: url.searchParams.get('work') || '',
        limit: url.searchParams.get('limit'),
        offset: url.searchParams.get('offset'),
      })); return true;
      case 'GET /api/drawing/k2/character': {
        const item = k2Library.getCharacter(id);
        item ? json(res, 200, item) : json(res, 404, { error: '找不到该角色档案。' });
        return true;
      }
      case 'GET /api/drawing/k2/outfits': json(res, 200, k2Library.searchOutfits({
        q: url.searchParams.get('q') || '',
        cat: url.searchParams.get('cat') || '',
        limit: url.searchParams.get('limit'),
      })); return true;
      case 'POST /api/drawing/k2/assemble': json(res, 200, k2Library.assembleK2Prompt(body || {})); return true;
      case 'GET /api/drawing/loras': json(res, 200, loraCatalog.list()); return true;
      case 'POST /api/drawing/loras/meta': json(res, 200, { lora: loraCatalog.updateMeta(body) }); return true;
      case 'POST /api/drawing/loras/import': json(res, 201, { lora: await loraCatalog.importFromModelScope(body, responseSignal(res)) }); return true;
      case 'POST /api/drawing/loras/chat-binding': json(res, 200, loraCatalog.bindChatCharacter(body)); return true;
      case 'POST /api/drawing/start': json(res, 202, drawing.start(body)); return true;
      case 'POST /api/drawing/compare/plan':
        if (!drawingComparison) { json(res, 501, { error: '对照实验未启用。' }); return true; }
        json(res, 200, drawingComparison.plan(body)); return true;
      case 'POST /api/drawing/compare/start':
        if (!drawingComparison) { json(res, 501, { error: '对照实验未启用。' }); return true; }
        json(res, 202, drawingComparison.start(body)); return true;
      case 'GET /api/drawing/compare/status':
        if (!drawingComparison) { json(res, 501, { error: '对照实验未启用。' }); return true; }
        json(res, 200, id ? drawingComparison.status(id) : drawingComparison.latest()); return true;
      case 'POST /api/drawing/compare/cancel':
        if (!drawingComparison) { json(res, 501, { error: '对照实验未启用。' }); return true; }
        json(res, 200, await drawingComparison.cancel(body.id)); return true;
      case 'POST /api/drawing/compare/retry-slot':
        if (!drawingComparison) { json(res, 501, { error: '对照实验未启用。' }); return true; }
        json(res, 202, drawingComparison.retrySlot(body.id, body.slotIndex)); return true;
      case 'POST /api/drawing/compare/save-slot':
        if (!drawingComparison) { json(res, 501, { error: '对照实验未启用。' }); return true; }
        json(res, 200, await drawingComparison.saveSlot(body.id, body.slotIndex)); return true;
      case 'GET /api/drawing/drafts': {
        const items = drawing.drafts();
        json(res, 200, url.searchParams.get('details') === '1' ? { items, warnings: drawing.draftWarnings?.() || [] } : items);
        return true;
      }
      case 'POST /api/drawing/discard': json(res, 200, drawing.discard(body.id)); return true;
      case 'POST /api/drawing/save': json(res, 200, await drawing.save(body.id)); return true;
      case 'POST /api/drawing/cancel': json(res, 200, await drawing.cancel(body.id)); return true;
      case 'GET /api/drawing/latest': json(res, 200, drawing.latest()); return true;
      case 'GET /api/drawing/status': json(res, 200, drawing.status(id)); return true;
      case 'GET /api/drawing/preview': {
        const frame = drawing.preview(id);
        if (!frame) { json(res, 404, { error: '等待采样预览。' }); return true; }
        res.writeHead(200, { 'Content-Type': frame.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(frame.bytes);
        return true;
      }
      default: json(res, 404, { error: '找不到绘图工作台操作。' }); return true;
    }
  }

  return { handleThumb, handle };
}
