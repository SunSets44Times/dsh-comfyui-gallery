import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');
const pluginRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'comfyui-gallery');
const distIndex = path.join(appRoot, 'web', 'dist', 'index.html');
const distApp = path.join(appRoot, 'web', 'dist', 'app.html');

if (!fs.existsSync(distIndex)) {
  console.error('Error: web/dist/index.html not found. Run vite build first.');
  process.exit(1);
}

fs.copyFileSync(distIndex, distApp);
const kb = (fs.statSync(distApp).size / 1024).toFixed(1);
console.log(`Built ${distApp} (${kb} KB)`);

if (fs.existsSync(pluginRoot)) {
  const mcpConfigPath = path.join(pluginRoot, 'mcp_config.json');
  const nextConfig = {
    mcpServers: {
      gallery: {
        command: process.execPath,
        args: ['--no-warnings=ExperimentalWarning', path.join(appRoot, 'server', 'mcp-entry.mjs')],
      },
    },
  };
  fs.writeFileSync(mcpConfigPath, JSON.stringify(nextConfig, null, 2) + '\n', 'utf8');
  console.log(`Synced plugin mcp_config.json -> ${path.join(appRoot, 'server', 'mcp-entry.mjs')}`);
}
