import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..');

export const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export function encodeId(filePath) {
  return Buffer.from(filePath, 'utf8').toString('base64url');
}

export function decodeId(id) {
  if (typeof id !== 'string' || id.length > 16384 || !/^[\w-]+$/.test(id)) {
    throw httpError(400, '无效的资产 ID');
  }
  const decoded = Buffer.from(id, 'base64url').toString('utf8');
  if (encodeId(decoded) !== id || decoded.includes('\0') || !path.isAbsolute(decoded)) {
    throw httpError(400, '无效的资产 ID');
  }
  return path.resolve(decoded);
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function isWithin(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function dirExists(p) {
  if (!p) return false;
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function fileExists(p) {
  if (!p) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function resolveDefaultCacheDir() {
  const primary = path.join(os.homedir(), '.comfyui-gallery');
  const legacy = path.join(os.homedir(), '.dsh-comfyui-gallery');
  if (fileExists(path.join(primary, 'gallery.db'))) return primary;
  if (fileExists(path.join(legacy, 'gallery.db'))) return legacy;
  return primary;
}

function isLikelyComfyRoot(dir) {
  if (!dirExists(dir)) return false;
  return (
    dirExists(path.join(dir, 'output')) ||
    dirExists(path.join(dir, 'models')) ||
    fileExists(path.join(dir, 'main.py'))
  );
}

function detectComfyRoot() {
  const home = os.homedir();
  const candidates = [
    path.resolve(APP_ROOT, '..', 'ComfyUI'),
    path.resolve(APP_ROOT, '..'),
    path.join(home, 'ComfyUI'),
    path.join(home, 'Documents', 'ComfyUI'),
    path.join(home, 'Desktop', 'ComfyUI'),
  ];
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\ComfyUI',
      'D:\\ComfyUI',
      'E:\\ComfyUI',
      'C:\\ComfyUI_windows_portable\\ComfyUI',
      'D:\\ComfyUI_windows_portable\\ComfyUI',
      'E:\\ComfyUI_windows_portable\\ComfyUI',
    );
  } else {
    candidates.push(
      path.join(home, 'Applications', 'ComfyUI'),
      '/opt/ComfyUI',
    );
  }
  for (const dir of candidates) {
    if (isLikelyComfyRoot(dir)) return path.resolve(dir);
  }
  return '';
}

function detectPython(comfyRoot) {
  const candidates = [];
  if (comfyRoot) {
    if (process.platform === 'win32') {
      candidates.push(
        path.join(comfyRoot, '..', 'python', 'python.exe'),
        path.join(comfyRoot, '..', 'python_embeded', 'python.exe'),
        path.join(comfyRoot, 'venv', 'Scripts', 'python.exe'),
        path.join(comfyRoot, '.venv', 'Scripts', 'python.exe'),
      );
    } else {
      candidates.push(
        path.join(comfyRoot, 'venv', 'bin', 'python'),
        path.join(comfyRoot, '.venv', 'bin', 'python'),
        path.join(comfyRoot, '..', 'venv', 'bin', 'python'),
      );
    }
  }
  const hit = candidates.find((p) => fileExists(p));
  return hit || (process.platform === 'win32' ? 'python' : 'python3');
}

function parseEnvDirs(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(overrides = {}) {
  const cacheDir = path.resolve(
    overrides.cacheDir ||
      process.env.COMFYUI_GALLERY_CACHE_DIR ||
      resolveDefaultCacheDir(),
  );
  const configPath = path.join(cacheDir, 'config.json');
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[gallery-config] config.json:', err.message);
  }
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(path.join(cacheDir, 'settings.json'), 'utf8'));
  } catch {
    /* optional */
  }

  const merged = { ...saved, ...overrides, cacheDir };
  const rawComfyRoot =
    overrides.comfyRoot ||
    process.env.COMFYUI_ROOT ||
    saved.comfyRoot ||
    detectComfyRoot();
  const comfyRoot = rawComfyRoot ? path.resolve(rawComfyRoot) : '';

  const defaultRoots = comfyRoot ? [path.join(comfyRoot, 'output')] : [];
  const extraRoots = Array.isArray(merged.extraRoots) ? merged.extraRoots : [];
  const registryRoots = Array.isArray(merged.registryRoots)
    ? merged.registryRoots.flatMap((p) =>
        typeof p === 'string' ? [path.join(p, 'output'), path.join(p, 'ComfyUI', 'output')] : [],
      )
    : [];
  const envRoots = parseEnvDirs(process.env.COMFYUI_OUTPUT_DIRS);

  const rawRoots = Array.isArray(overrides.roots)
    ? overrides.roots
    : envRoots.length
      ? envRoots
      : Array.isArray(saved.roots)
        ? saved.roots
        : [...defaultRoots, ...extraRoots, ...registryRoots];

  const roots = [
    ...new Set(
      rawRoots
        .filter((p) => typeof p === 'string' && path.isAbsolute(p))
        .map((p) => path.resolve(p)),
    ),
  ].filter(dirExists);

  const realRoots = roots.map((root) => ({ root, real: fs.realpathSync(root) }));

  const python =
    overrides.python ||
    process.env.COMFYUI_PYTHON ||
    saved.python ||
    detectPython(comfyRoot);

  return {
    ...merged,
    cacheDir,
    configPath,
    dbPath: path.join(cacheDir, 'gallery.db'),
    thumbDir: path.join(cacheDir, 'thumbs'),
    trashDir: path.join(cacheDir, '.trash'),
    legacyIndexPath: path.join(cacheDir, 'index.json'),
    legacyLibraryPath: path.join(cacheDir, 'library.json'),
    comfyRoot,
    inventoryPath:
      overrides.inventoryPath ||
      process.env.COMFYUI_INVENTORY_JSON ||
      saved.inventoryPath ||
      '',
    kbRoot:
      overrides.kbRoot ||
      process.env.COMFYUI_KB_ROOT ||
      saved.kbRoot ||
      '',
    comfyBaseUrl: String(
      overrides.comfyBaseUrl ||
        process.env.COMFYUI_BASE_URL ||
        merged.comfyBaseUrl ||
        merged.comfyuiBaseUrl ||
        'http://127.0.0.1:8188',
    ).replace(/\/+$/, ''),
    standalonePort: Number(process.env.COMFYUI_GALLERY_PORT || merged.standalonePort || 8789),
    roots,
    realRoots,
    python,
    thumbMax: Math.min(2048, Math.max(64, Number(merged.thumbMax) || 480)),
    pageSize: Math.min(200, Math.max(20, Number(merged.pageSize) || 80)),
    scanIntervalMs: Math.min(3600000, Math.max(5000, Number(merged.scanIntervalMs) || 30000)),
    workflowFromImages: typeof settings.workflowFromImages === 'boolean' ? settings.workflowFromImages : false,
  };
}
