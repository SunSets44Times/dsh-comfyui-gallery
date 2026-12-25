import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { APP_ROOT, httpError } from './config.mjs';

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function revealInFolder(filePath) {
  const target = path.resolve(filePath);
  return new Promise((resolve, reject) => {
    const child =
      process.platform === 'win32'
        ? spawn('explorer.exe', [`/select,"${target.replace(/"/g, '')}"`], {
            detached: true,
            stdio: 'ignore',
            windowsVerbatimArguments: true,
          })
        : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', process.platform === 'darwin' ? ['-R', target] : [path.dirname(target)], {
            detached: true,
            stdio: 'ignore',
          });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve({ ok: true, path: target });
    });
  });
}

async function readJsonBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > limit) {
        body = '';
        reject(httpError(413, '请求体过大'));
      } else {
        body += chunk;
      }
    });
    req.on('error', reject);
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try { resolve(JSON.parse(body)); } catch { reject(httpError(400, 'JSON 格式错误')); }
    });
  });
}

export function createGalleryHttpServer({ config, db, scanner, thumbs, kb, workflows, comfyLive, interrogator, analytics }) {
  const sseClients = new Set();
  const appHtmlPath = path.join(APP_ROOT, 'web', 'dist', 'app.html');

  function emit(event, payload) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try { res.write(msg); } catch { sseClients.delete(res); }
    }
  }

  scanner.emit = emit;
  if (comfyLive) comfyLive.emit = emit;
  if (analytics) analytics.emit = emit;

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, If-None-Match, Accept');
    res.setHeader('Access-Control-Expose-Headers', 'ETag, Content-Type, Content-Length');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const send = (status, data, contentType = 'application/json; charset=utf-8') => {
      const body = typeof data === 'string' ? data : JSON.stringify(data);
      res.writeHead(status, {
        'content-type': contentType,
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    };

    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = url.pathname;

      // Standalone Web App entrypoint
      if ((pathname === '/' || pathname === '/index.html') && req.method === 'GET') {
        if (!fs.existsSync(appHtmlPath)) {
          return send(503, '前端尚未构建，请先运行 npm run build', 'text/plain; charset=utf-8');
        }
        const html = fs
          .readFileSync(appHtmlPath, 'utf8')
          .replaceAll('__INJECTED_GALLERY_ORIGIN__', '')
          .replaceAll('__INJECTED_STANDALONE_URL__', '');
        return send(200, html, 'text/html; charset=utf-8');
      }

      if (!pathname.startsWith('/api/')) {
        throw httpError(404, '接口不存在');
      }
      const route = pathname.slice('/api'.length);
      const q = Object.fromEntries(url.searchParams);

      if (route === '/events' && req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(`event: ready\ndata: ${JSON.stringify(scanner.status())}\n\n`);
        if (comfyLive) res.write(`event: comfy\ndata: ${JSON.stringify(comfyLive.status())}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (route === '/health' && req.method === 'GET') {
        const facets = db.getFacets();
        return send(200, {
          ok: true,
          version: '2.0.0',
          comfyRoot: config.comfyRoot,
          configPath: config.configPath,
          roots: config.roots,
          total: facets.total,
          indexed: facets.indexed,
          trashCount: facets.trashCount,
          scanner: scanner.status(),
        });
      }

      if (route === '/list' && req.method === 'GET') {
        if (Date.now() - scanner.lastScan > config.scanIntervalMs && !scanner.scanPromise) {
          scanner.scan().catch(() => {});
        }
        const result = db.listAssets(q);
        return send(200, { ...result, scanner: scanner.status() });
      }

      if (route === '/tree' && req.method === 'GET') {
        return send(200, { tree: db.getDirectoryTree(), roots: config.roots });
      }

      if (route === '/facets' && req.method === 'GET') {
        return send(200, { ...db.getFacets(), scanner: scanner.status() });
      }

      if (route === '/item' && req.method === 'GET') {
        return send(200, db.getAssetDetail(q.id));
      }

      if (route === '/raw' && req.method === 'GET') {
        return send(200, db.getRawData(q.id, q.kind), 'text/plain; charset=utf-8');
      }

      if ((route === '/file' || route === '/thumb') && ['GET', 'HEAD'].includes(req.method)) {
        const row = db.db.prepare('SELECT path, deleted_at FROM assets WHERE id = ?').get(q.id);
        let filename;
        let contentType;
        if (route === '/thumb') {
          try {
            filename = await thumbs.getForAsset(q.id);
            contentType = 'image/webp';
          } catch {
            // Gracefully serve original image if Python/Pillow is not installed
            if (row?.deleted_at !== null && row?.deleted_at !== undefined) {
              filename = db.getTrashFile(q.id);
            } else {
              filename = db.resolveAssetFile(q.id).real;
            }
            contentType = MIME[path.extname(filename).toLowerCase()] || 'application/octet-stream';
          }
        } else if (row?.deleted_at !== null && row?.deleted_at !== undefined) {
          filename = db.getTrashFile(q.id);
          contentType = MIME[path.extname(filename).toLowerCase()] || 'application/octet-stream';
        } else {
          const resolved = db.resolveAssetFile(q.id);
          filename = resolved.real;
          contentType = MIME[path.extname(resolved.path).toLowerCase()] || 'application/octet-stream';
        }
        const stat = fs.statSync(filename);
        const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
        const headers = {
          'content-type': contentType,
          'cache-control': 'public, max-age=86400',
          'x-content-type-options': 'nosniff',
          etag,
          'last-modified': stat.mtime.toUTCString(),
        };
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, headers);
          return res.end();
        }
        res.writeHead(200, { ...headers, 'content-length': stat.size });
        if (req.method === 'HEAD') return res.end();
        await pipeline(fs.createReadStream(filename), res);
        return;
      }

      if (route === '/refresh' && (req.method === 'POST' || req.method === 'GET')) {
        const resScan = await scanner.scan();
        return send(200, resScan);
      }

      if (route === '/index/start' && req.method === 'POST') {
        return send(202, scanner.startFullIndex());
      }

      if (route === '/index/cancel' && req.method === 'POST') {
        return send(200, scanner.cancelIndex());
      }

      if (route === '/marks' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : [];
        const result = db.updateAssetMarks(ids, body.patch || body);
        emit('marks', { ids });
        return send(200, result);
      }

      if (route === '/boards' && req.method === 'GET') {
        return send(200, { boards: db.listBoards() });
      }

      if (route === '/boards' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const created = db.createBoard(body.name, body.color);
        emit('boards', { action: 'create', board: created });
        return send(201, created);
      }

      if (route === '/boards/delete' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = db.deleteBoard(body.id);
        emit('boards', { action: 'delete', id: body.id });
        return send(200, out);
      }

      if (route === '/boards/items' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = db.setBoardItems(body.boardId, body.ids, body.action || 'add');
        emit('boards', { action: body.action || 'add', boardId: body.boardId });
        return send(200, out);
      }

      if (route === '/trash' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = await db.moveToTrash(body.ids || []);
        emit('trash', { action: 'move', count: out.trashed.length });
        return send(200, out);
      }

      if (route === '/trash/restore' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = await db.restoreFromTrash(body.ids || []);
        emit('trash', { action: 'restore', count: out.restored.length });
        return send(200, out);
      }

      if (route === '/trash/purge' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = await db.purgeTrash(Array.isArray(body.ids) && body.ids.length ? body.ids : null);
        emit('trash', { action: 'purge', count: out.purged });
        return send(200, out);
      }

      if (route === '/reveal' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const file = db.resolveAssetFile(body.id);
        return send(200, await revealInFolder(file.real));
      }

      if (route === '/models' && req.method === 'GET') {
        return send(200, kb.listModels(q));
      }

      if (route === '/loras' && req.method === 'GET') {
        return send(200, kb.listLoras(q));
      }

      if (route === '/loras/item' && req.method === 'GET') {
        return send(200, kb.getLoraDetail(q.id || q.q || '', Number(q.maxSamples) || 12));
      }

      if (route === '/loras/profile' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return send(200, await kb.updateLoraProfile(body.id, body.patch || body));
      }

      if (route === '/recipes/export' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const detail = db.getAssetDetail(body.assetId);
        return send(200, await kb.exportRecipeDraft(detail, body));
      }

      if (route === '/workflows' && req.method === 'GET' && workflows) {
        return send(200, await workflows.list(q));
      }

      if (route === '/workflows/item' && req.method === 'GET' && workflows) {
        return send(200, await workflows.detail(q.id));
      }

      if (route === '/comfy/status' && req.method === 'GET' && comfyLive) {
        return send(200, comfyLive.status());
      }

      if (route === '/reuse/prepare' && req.method === 'POST' && comfyLive) {
        const body = await readJsonBody(req);
        return send(200, comfyLive.prepareReuse(body.id));
      }

      if (route === '/reuse/submit' && req.method === 'POST' && comfyLive) {
        const body = await readJsonBody(req);
        return send(202, await comfyLive.submitReuse(body));
      }

      if (route === '/interrogate/tools' && req.method === 'GET' && interrogator) {
        return send(200, await interrogator.tools());
      }

      if (route === '/interrogate/run' && req.method === 'POST' && interrogator) {
        const body = await readJsonBody(req);
        const engine = body.engine === 'florence2' ? 'florence2' : 'wd14';
        const out = engine === 'florence2'
          ? await interrogator.runFlorence2(body.id, body.options || {})
          : await interrogator.runWd14(body.id, body.options || {});
        return send(200, out);
      }

      if (route === '/calendar' && req.method === 'GET' && analytics) {
        return send(200, analytics.getCalendar(Number(q.days) || 365));
      }

      if (route === '/analytics' && req.method === 'GET' && analytics) {
        return send(200, analytics.getInsights());
      }

      if (route === '/palette/start' && req.method === 'POST' && analytics) {
        const body = await readJsonBody(req);
        return send(202, analytics.startPaletteBackfill(Number(body.limit) || 600));
      }

      if (route === '/loras/preview' && ['GET', 'HEAD'].includes(req.method)) {
        const detail = kb.getLoraDetail(q.id || '', 0);
        const idx = Math.max(0, Number(q.i) || 0);
        const previewFile = detail.previewPaths[idx];
        if (!previewFile) throw httpError(404, '暂无预览图');
        let outFile = previewFile;
        let outMime = MIME[path.extname(previewFile).toLowerCase()] || 'application/octet-stream';
        try {
          outFile = await thumbs.getForArbitraryFile(previewFile);
          outMime = 'image/webp';
        } catch { /* fallback to original preview image */ }
        const stat = fs.statSync(outFile);
        res.writeHead(200, {
          'content-type': outMime,
          'content-length': stat.size,
          'cache-control': 'public, max-age=86400',
        });
        if (req.method === 'HEAD') return res.end();
        await pipeline(fs.createReadStream(outFile), res);
        return;
      }

      throw httpError(404, '接口不存在');
    } catch (err) {
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      const status = err.status || (err.code === 'ENOENT' ? 404 : 500);
      if (status === 500) console.error('[gallery-http]', err);
      send(status, { error: status === 500 ? '图库内部错误，请查看日志' : err.message });
    }
  });

  async function listen(preferredPort = 0) {
    const tryListen = (port) =>
      new Promise((resolve, reject) => {
        const onErr = (err) => reject(err);
        server.once('error', onErr);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', onErr);
          const addr = server.address();
          resolve(`http://127.0.0.1:${addr.port}`);
        });
      });

    if (preferredPort) {
      try {
        return await tryListen(preferredPort);
      } catch (err) {
        if (err.code !== 'EADDRINUSE') throw err;
      }
    }
    return tryListen(0);
  }

  return { server, listen, emit };
}
