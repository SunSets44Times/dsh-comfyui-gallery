import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
const version = pkg.version || '2.0.0';

const distIndex = path.join(appRoot, 'web', 'dist', 'index.html');
const distApp = path.join(appRoot, 'web', 'dist', 'app.html');
if (!fs.existsSync(distIndex) && !fs.existsSync(distApp)) {
  console.error('Error: web/dist/index.html not found. Run `npm run build` or `vite build` first.');
  process.exit(1);
}
if (fs.existsSync(distIndex)) {
  fs.copyFileSync(distIndex, distApp);
}

const outRoot = path.join(appRoot, 'dist-plugin');
const stageDir = path.join(outRoot, 'comfyui-gallery');
const zipPath = path.join(outRoot, `comfyui-gallery-v${version}.zip`);

fs.rmSync(stageDir, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(stageDir, { recursive: true });

function copyFileRel(relSrc, relDst = relSrc) {
  const src = path.join(appRoot, relSrc);
  const dst = path.join(stageDir, relDst);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required file: ${relSrc}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function copyDirFiltered(relSrc, relDst = relSrc, filter = () => true) {
  const srcRoot = path.join(appRoot, relSrc);
  const dstRoot = path.join(stageDir, relDst);
  const walk = (srcDir, dstDir) => {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const s = path.join(srcDir, entry.name);
      const d = path.join(dstDir, entry.name);
      const rel = path.relative(appRoot, s).replace(/\\/g, '/');
      if (!filter(rel, entry)) continue;
      if (entry.isDirectory()) walk(s, d);
      else if (entry.isFile()) fs.copyFileSync(s, d);
    }
  };
  walk(srcRoot, dstRoot);
}

// 1. Plugin manifests, docs, launchers, icon
for (const file of [
  'plugin.json',
  'mcp_config.json',
  'config.example.json',
  'README.md',
  'LICENSE',
  'start-web.bat',
  'start-web.sh',
  'assets/logo.svg',
  'web/dist/app.html',
]) {
  copyFileRel(file);
}

// 2. Minimal runtime package.json (only server runtime deps)
const runtimePkg = {
  name: 'comfyui-gallery',
  version,
  private: true,
  type: 'module',
  license: pkg.license || 'MIT',
  description: pkg.description,
  engines: pkg.engines || { node: '>=22.5.0' },
  scripts: {
    serve: 'node --no-warnings=ExperimentalWarning server/standalone.mjs',
    mcp: 'node --no-warnings=ExperimentalWarning server/mcp-entry.mjs',
  },
  dependencies: {
    yaml: pkg.dependencies?.yaml || '^2.7.0',
  },
};
fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify(runtimePkg, null, 2) + '\n', 'utf8');

// 3. Backend JS & optional Python helper scripts
copyDirFiltered('server', 'server', (rel) => rel.endsWith('.mjs') || !path.extname(rel));
copyDirFiltered('scripts', 'scripts', (rel) => rel.endsWith('.py'));

// 4. Only pure-JS runtime dependency: yaml (zero native bindings, ~680 KB)
const yamlSrc = path.join(appRoot, 'node_modules', 'yaml');
if (!fs.existsSync(yamlSrc)) {
  console.error('Error: node_modules/yaml not found. Run `npm install` first.');
  process.exit(1);
}
copyDirFiltered('node_modules/yaml', 'node_modules/yaml', (rel) => !rel.includes('/.github/'));

// 5. Privacy & hardcoded path audit on staged text files
const FORBIDDEN_PATTERNS = [
  /[A-Z]:\\Users\\[^\\]+\\/i,
  /\/Users\/[^/\s]+\//,
  /\/home\/[^/\s]+\//,
  /civitaiApiKey/i,
];
const TEXT_EXTS = new Set(['.js', '.mjs', '.json', '.md', '.py', '.bat', '.sh', '.svg', '.txt']);
const leaks = [];
const auditWalk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      auditWalk(full);
    } else if (entry.isFile() && TEXT_EXTS.has(path.extname(entry.name).toLowerCase())) {
      const text = fs.readFileSync(full, 'utf8');
      for (const re of FORBIDDEN_PATTERNS) {
        if (re.test(text)) leaks.push(`${path.relative(stageDir, full)} matched ${re}`);
      }
    }
  }
};
auditWalk(stageDir);
if (leaks.length) {
  console.error('Privacy check FAILED! Forbidden patterns found in staged bundle:');
  for (const l of leaks) console.error('  -', l);
  process.exit(1);
}

// 6. Create zip archive containing top-level `comfyui-gallery/` folder
if (process.platform === 'win32') {
  const psCmd = `$ProgressPreference = 'SilentlyContinue'; Compress-Archive -Path '${stageDir.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -CompressionLevel Optimal -Force`;
  const res = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], { stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status || 1);
} else {
  const res = spawnSync('zip', ['-r', '-9', zipPath, 'comfyui-gallery'], { cwd: outRoot, stdio: 'inherit' });
  if (res.status !== 0) process.exit(res.status || 1);
}

const zipKb = (fs.statSync(zipPath).size / 1024).toFixed(1);
console.log(`Packaged self-contained plugin -> ${zipPath} (${zipKb} KB)`);
