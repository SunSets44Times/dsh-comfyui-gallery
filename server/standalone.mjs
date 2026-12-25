#!/usr/bin/env node
import { loadConfig } from './config.mjs';
import { GalleryDB } from './db.mjs';
import { GalleryScanner, ThumbnailService } from './scanner.mjs';
import { AssetsKB } from './assets-kb.mjs';
import { WorkflowsKB } from './workflows-kb.mjs';
import { ComfyLiveBridge } from './comfy-live.mjs';
import { DualInterrogator } from './interrogate.mjs';
import { GalleryAnalytics } from './analytics.mjs';
import { createGalleryHttpServer } from './http-server.mjs';

const config = loadConfig();
const db = new GalleryDB(config);
const thumbs = new ThumbnailService(config, db);
const kb = new AssetsKB(config, db);
const workflows = new WorkflowsKB(config, db);
const scanner = new GalleryScanner(config, db);
const comfyLive = new ComfyLiveBridge(config, db, scanner);
const interrogator = new DualInterrogator(config, db);
const analytics = new GalleryAnalytics(config, db, kb);
const httpSrv = createGalleryHttpServer({ config, db, scanner, thumbs, kb, workflows, comfyLive, interrogator, analytics });

const origin = await httpSrv.listen(config.standalonePort);
console.log(`ComfyUI Gallery v2 (Standalone) listening on ${origin}`);
comfyLive.start();
scanner.scan().then((res) => console.log(`Initial scan complete: ${res.total} images (${res.added} new)`));

function shutdown() {
  httpSrv.server.close();
  comfyLive.close();
  analytics.close();
  scanner.close();
  thumbs.close();
  db.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
