import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.mjs';
import { GalleryDB } from '../server/db.mjs';
import { GalleryScanner, ThumbnailService } from '../server/scanner.mjs';
import { AssetsKB } from '../server/assets-kb.mjs';
import { createGalleryHttpServer } from '../server/http-server.mjs';
import { parseSearchQuery } from '../server/metadata.mjs';
import { buildMiniDag } from '../server/workflows-kb.mjs';
import { GalleryAnalytics } from '../server/analytics.mjs';

test('buildMiniDag produces layered stages and directed edges', () => {
  const wf = {
    nodes: [
      { id: 1, type: 'CheckpointLoaderSimple', widgets_values: ['krea2.safetensors'] },
      { id: 2, type: 'LoraLoader', widgets_values: ['style.safetensors', 0.7, 0.7] },
      { id: 3, type: 'CLIPTextEncode', widgets_values: ['sunset'] },
      { id: 4, type: 'KSampler', widgets_values: [123, 'fixed', 20, 4, 'euler', 'normal', 1] },
      { id: 5, type: 'SaveImage', widgets_values: ['out'] },
    ],
    links: [
      [1, 1, 0, 2, 0, 'MODEL'],
      [2, 2, 0, 4, 0, 'MODEL'],
      [3, 3, 0, 4, 1, 'CONDITIONING'],
      [4, 4, 0, 5, 0, 'IMAGE'],
    ],
  };
  const dag = buildMiniDag(wf);
  assert.equal(dag.nodes.length, 5);
  assert.equal(dag.edges.length, 4);
  assert.deepEqual(dag.models.checkpoint, ['krea2.safetensors']);
  assert.equal(dag.loras[0].name, 'style.safetensors');
  assert.equal(dag.nodes.find((n) => n.id === '1').stage, 0);
  assert.equal(dag.nodes.find((n) => n.id === '2').stage, 1);
  assert.equal(dag.nodes.find((n) => n.id === '4').stage, 3);
  assert.equal(dag.nodes.find((n) => n.id === '5').stage, 4);
});

test('parseSearchQuery parses structured tokens, quoted spaces, and excludes', () => {
  const q = parseSearchQuery('portrait model:"Krea 2 Turbo" lora:"shiny pantyhose 2" tag:"my tag" -watermark steps:>20 cfg:<=4.5 ratio:portrait rating:>=4 fav:1');
  assert.deepEqual(q.terms, ['portrait']);
  assert.deepEqual(q.excludes, ['watermark']);
  assert.deepEqual(q.models, ['Krea 2 Turbo']);
  assert.deepEqual(q.loras, ['shiny pantyhose 2']);
  assert.deepEqual(q.tags, ['my tag']);
  assert.equal(q.ratio, 'portrait');
  assert.equal(q.minRating, 4);
  assert.equal(q.favorite, true);
  assert.deepEqual(q.stepsCmp, { op: '>', value: 20 });
  assert.deepEqual(q.cfgCmp, { op: '<=', value: 4.5 });
});

test('SQLite FTS5 scan, marks, boards, and reversible trash lifecycle', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cg2-test-'));
  const imgRoot = path.join(tmp, 'output');
  const cacheDir = path.join(tmp, 'cache');
  fs.mkdirSync(imgRoot, { recursive: true });

  // Write minimal 1x1 PNG
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
    'hex',
  );
  const sampleA = path.join(imgRoot, 'krea2_sunset_01.png');
  const sampleB = path.join(imgRoot, 'anima_night_02.png');
  fs.writeFileSync(sampleA, pngBytes);
  fs.writeFileSync(sampleB, pngBytes);
  fs.writeFileSync(
    sampleA.replace(/\.png$/, '.json'),
    JSON.stringify({ positive: 'golden hour sunset portrait, cinematic lighting', negative: 'watermark' }),
  );

  const config = loadConfig({ cacheDir, roots: [imgRoot] });
  const db = new GalleryDB(config);
  const thumbs = new ThumbnailService(config, db);
  const kb = new AssetsKB(config, db);
  const scanner = new GalleryScanner(config, db);
  const srv = createGalleryHttpServer({ config, db, scanner, thumbs, kb });

  try {
    const scanRes = await scanner.scan();
    assert.equal(scanRes.total, 2);

    // Trigger metadata indexing
    const listed = db.listAssets({});
    assert.equal(listed.total, 2);
    const idA = listed.items.find((i) => i.name === 'krea2_sunset_01.png').id;
    db.indexAssetMetadata(idA);

    // Search via FTS5
    const hit = db.listAssets({ q: 'sunset -watermark' });
    assert.equal(hit.total, 1);
    assert.equal(hit.items[0].name, 'krea2_sunset_01.png');

    // Marks & Boards
    db.updateAssetMarks([idA], { favorite: true, rating: 5, reviewStatus: 'approved', tags: ['hero', 'sunset'] });
    const board = db.createBoard('精选测试', '#10b981');
    db.setBoardItems(board.id, [idA], 'add');

    const filtered = db.listAssets({ board: board.id, favorite: '1', rating: '4', reviewStatus: 'approved' });
    assert.equal(filtered.total, 1);
    assert.deepEqual(filtered.items[0].tags.sort(), ['hero', 'sunset']);

    // Move to Trash -> verify file moved out of output, hidden from list, visible in trashed list
    const trashRes = await db.moveToTrash([idA]);
    assert.equal(trashRes.trashed.length, 1);
    assert.equal(fs.existsSync(sampleA), false);
    assert.equal(db.listAssets({}).total, 1);
    assert.equal(db.listAssets({ trashed: '1' }).total, 1);

    // Restore from Trash -> verify original file & sidecar are back
    const restRes = await db.restoreFromTrash([idA]);
    assert.equal(restRes.restored.length, 1);
    assert.equal(fs.existsSync(sampleA), true);
    assert.equal(fs.existsSync(sampleA.replace(/\.png$/, '.json')), true);
    assert.equal(db.listAssets({}).total, 2);

    // HTTP health check
    const origin = await srv.listen(0);
    const health = await fetch(`${origin}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.total, 2);
  } finally {
    srv.server.close();
    scanner.close();
    thumbs.close();
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Direct model/LoRA directory scan fallback and thumbnail fallback without Python', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cg2-portable-'));
  const comfyRoot = path.join(tmp, 'ComfyUI');
  const outDir = path.join(comfyRoot, 'output');
  const ckptDir = path.join(comfyRoot, 'models', 'checkpoints');
  const loraDir = path.join(comfyRoot, 'models', 'loras', 'style');
  const cacheDir = path.join(tmp, 'cache');
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(ckptDir, { recursive: true });
  fs.mkdirSync(loraDir, { recursive: true });

  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
    'hex',
  );
  fs.writeFileSync(path.join(outDir, 'sample.png'), pngBytes);
  fs.writeFileSync(path.join(ckptDir, 'flux1_dev_fp8.safetensors'), Buffer.alloc(1024));
  fs.writeFileSync(path.join(loraDir, 'cinematic_glow.safetensors'), Buffer.alloc(512));
  fs.writeFileSync(path.join(loraDir, 'cinematic_glow.preview.png'), pngBytes);
  fs.writeFileSync(
    path.join(loraDir, 'cinematic_glow.civitai.info'),
    JSON.stringify({
      name: 'Cinematic Glow',
      baseModel: 'Flux.1 D',
      trainedWords: ['cinematic_glow', 'volumetric'],
      description: '<p>Soft cinema lighting</p>',
    }),
  );

  const config = loadConfig({
    cacheDir,
    comfyRoot,
    roots: [outDir],
    python: 'nonexistent-python-binary-for-test',
    inventoryPath: '',
    kbRoot: '',
  });
  const db = new GalleryDB(config);
  const thumbs = new ThumbnailService(config, db);
  const kb = new AssetsKB(config, db);
  const scanner = new GalleryScanner(config, db);
  const srv = createGalleryHttpServer({ config, db, scanner, thumbs, kb });

  try {
    await scanner.scan();
    const models = kb.listModels({ category: 'all' });
    assert.equal(models.total, 2);
    assert.ok(models.items.some((m) => m.name === 'flux1_dev_fp8.safetensors' && m.arch === 'Flux1'));

    const loras = kb.listLoras({});
    assert.equal(loras.total, 1);
    assert.equal(loras.items[0].displayName, 'Cinematic Glow');
    assert.equal(loras.items[0].baseModel, 'Flux.1 D');
    assert.deepEqual(loras.items[0].triggers, ['cinematic_glow', 'volumetric']);
    assert.equal(loras.items[0].previewCount, 1);

    const origin = await srv.listen(0);
    const listed = db.listAssets({});
    const thumbRes = await fetch(`${origin}/api/thumb?id=${encodeURIComponent(listed.items[0].id)}`);
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers.get('content-type'), 'image/png');

    const prevRes = await fetch(`${origin}/api/loras/preview?id=${encodeURIComponent(loras.items[0].id)}&i=0`);
    assert.equal(prevRes.status, 200);
    assert.equal(prevRes.headers.get('content-type'), 'image/png');
  } finally {
    srv.server.close();
    scanner.close();
    thumbs.close();
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
