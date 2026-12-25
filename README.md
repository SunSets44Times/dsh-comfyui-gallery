# ComfyUI Gallery v2 (Antigravity Plugin + Standalone Web App)

一个轻量、开箱即用的 **ComfyUI 本地出图图库与 AI 审片工作台**，同时支持：
- **Antigravity 插件（MCP App）**：在 Antigravity 左侧栏全页或对话侧边栏中直接打开交互式图库，一键把图片、A/B 对比差异、LoRA 或模型信息附带给 AI 助手，并提供 6 个只读/检索 MCP 工具。
- **独立本地网页版（Standalone Web App）**：不依赖 Antigravity 也能直接启动本地网页（默认 `http://127.0.0.1:8789`）在任意浏览器中使用。

---

## 核心特性

- **SQLite FTS5 秒级全文检索**：支持结构化查询语法（如 `model:flux lora:style -watermark steps:>20 cfg:<=4.5 ratio:portrait rating:>=4 fav:1`）。
- **无损元数据解析**：自动读取 ComfyUI PNG/WebP 内嵌 `prompt` / `workflow` 及旁挂 JSON，解析正负向提示词、采样器、CFG、步数、Seed、底模与 LoRA 权重。
- **高效审片与整理**：等高瀑布流 / 卡片视图切换、全键盘缩放灯箱、星级评分、收藏、审核状态（已通过 / 待审 / 淘汰）、自定义合集（Boards）、可撤销安全回收站。
- **A/B 卷帘与词级 Diff 对比**：支持多图参数与提示词逐词差异高亮对比，并可将差异直接发给 AI 分析。
- **工作流拓扑图与关联出图**：自动扫描 `ComfyUI/user/default/workflows/`，展示节点阶段拓扑与关联历史出图。
- **模型与 LoRA 库**：无需额外脚本即可自动直扫 `ComfyUI/models/`（自动读取旁挂 `.civitai.info` / `.json` 触发词与 `.preview.png` 预览图），并统计每个模型/LoRA 在图库中的实际使用次数与吃灰体积；同时也兼容自定义 `inventory.json` 与 YAML 知识库（`kb/`）。
- **ComfyUI 实时联动**：通过 WebSocket 自动追踪生图队列进度，出图完成后自动增量入库；支持从已有图一键微调参数直接提交到 ComfyUI 重新生成。
- **可选增强能力**：支持本地 WD14 ONNX 与 ComfyUI Florence-2 反推、主色调提取、产出日历热力图与数据洞察。

---

## 环境要求

- **必需**：[Node.js](https://nodejs.org/) **≥ 22.5.0**（使用内置 `node:sqlite`，零原生 C++ 编译依赖）。
- **可选**：Python 3 + `Pillow`（用于生成缓存 WebP 缩略图与主色调分析；若未安装，图库会自动回退为直接显示原图，不影响使用）。

---

## 安装方式 1：作为 Antigravity 插件使用（推荐，开箱即用）

1. 前往 [Releases](https://github.com/SunSets44Times/dsh-comfyui-gallery/releases) 下载最新的 `comfyui-gallery-v2.0.0.zip`（已内置预构建前端与全部运行时依赖，**无需 `npm install`**）。
2. 将压缩包解压到 Antigravity 的插件目录：
   - **Windows**：`%USERPROFILE%\.gemini\config\plugins\comfyui-gallery\`
   - **macOS / Linux**：`~/.gemini/config/plugins/comfyui-gallery/`
   - 解压后请确认目录结构为 `.../plugins/comfyui-gallery/plugin.json`（不要多套一层目录）。
3. 配置 ComfyUI 路径（若你的 ComfyUI 安装在常见路径如 `~/ComfyUI`、`D:\ComfyUI`、`D:\ComfyUI_windows_portable\ComfyUI` 等，插件会自动探测；否则按下方 [配置说明](#配置说明) 指定路径）。
4. 在 Antigravity 的 **Customizations / Plugins** 页面启用 **ComfyUI 图库**，随后即可从左侧栏、侧边栏 `+` 菜单或直接对 AI 说「打开 ComfyUI 图库」启动。

---

## 安装方式 2：作为独立网页版运行

1. 下载并解压 `comfyui-gallery-v2.0.0.zip` 到任意目录（例如你的 `ComfyUI` 同级目录下，程序会自动探测相邻的 `ComfyUI/` 目录与便携版 Python）。
2. 运行启动脚本：
   - **Windows**：双击 `start-web.bat`
   - **macOS / Linux**：执行 `bash start-web.sh`
   - 或命令行直接运行：`node --no-warnings=ExperimentalWarning server/standalone.mjs`
3. 浏览器打开 `http://127.0.0.1:8789`。

---

## 配置说明

插件按以下优先级读取配置：**环境变量 > `<数据目录>/config.json` > 自动探测**。

### 方式 A：通过 `mcp_config.json` 环境变量（适合 Antigravity 插件）

打开插件目录下的 `mcp_config.json`，在 `env` 中按需补充：

```json
{
  "mcpServers": {
    "gallery": {
      "command": "node",
      "args": [
        "--no-warnings=ExperimentalWarning",
        "${PLUGIN_ROOT}/server/mcp-entry.mjs"
      ],
      "env": {
        "COMFYUI_GALLERY_CACHE_DIR": "${PLUGIN_DATA}",
        "COMFYUI_ROOT": "D:/ComfyUI_windows_portable/ComfyUI",
        "COMFYUI_BASE_URL": "http://127.0.0.1:8188"
      }
    }
  }
}
```

### 方式 B：通过 `config.json`（适合独立网页版或持久化配置）

在数据目录（独立版默认 `~/.comfyui-gallery/config.json`，插件版为 `${PLUGIN_DATA}/config.json`）创建配置文件，参考仓库根目录的 [`config.example.json`](./config.example.json)：

```json
{
  "comfyRoot": "D:/ComfyUI_windows_portable/ComfyUI",
  "roots": [
    "D:/ComfyUI_windows_portable/ComfyUI/output"
  ],
  "comfyBaseUrl": "http://127.0.0.1:8188",
  "standalonePort": 8789,
  "python": ""
}
```

### 支持的环境变量一览

| 环境变量 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `COMFYUI_ROOT` | ComfyUI 根目录（含 `output/`、`models/`、`user/`） | 自动探测常见路径 |
| `COMFYUI_OUTPUT_DIRS` | 要扫描的图片输出目录（多目录用 `;`（Win）或 `:`（Unix）分隔） | `<COMFYUI_ROOT>/output` |
| `COMFYUI_BASE_URL` | ComfyUI 服务地址（用于实时队列、一键复用、Florence-2） | `http://127.0.0.1:8188` |
| `COMFYUI_PYTHON` | Python 可执行文件路径（用于 WebP 缩略图、调色板、WD14） | 自动探测 ComfyUI 内置 Python / 系统 Python |
| `COMFYUI_GALLERY_PORT` | 独立网页版监听端口（占用时自动切换空闲端口） | `8789` |
| `COMFYUI_GALLERY_CACHE_DIR` | SQLite 索引、缩略图与回收站存储目录 | `~/.comfyui-gallery`（插件版 `${PLUGIN_DATA}`） |
| `COMFYUI_INVENTORY_JSON` | 可选：外部模型台账 JSON 路径（未配置时自动直扫 `models/`） | 空 |
| `COMFYUI_KB_ROOT` | 可选：外部 LoRA YAML 知识库目录（未配置时自动直扫 `models/loras/`） | 空 |

---

## 提供的 MCP 工具

| 工具名 | 作用 |
| :--- | :--- |
| `open_gallery` | 在 Antigravity 侧边栏或全页视图打开交互式图库界面 |
| `gallery_search` | 按关键词/高级语法、收藏、审核状态或目录检索图库图片 |
| `gallery_get_image` | 读取指定图片的完整元数据、提示词、模型、LoRA 与采样参数 |
| `gallery_list_loras` | 检索本地 LoRA 列表、底模、触发词、推荐权重与图库使用次数 |
| `gallery_get_lora` | 查看指定 LoRA 的完整卡片、本地预览图路径与图库实测样图 |
| `gallery_list_models` | 检索本地大模型（checkpoints / diffusion_models / unet / vae / controlnet 等）及使用统计 |

---

## 从源码开发与打包

```bash
git clone https://github.com/SunSets44Times/dsh-comfyui-gallery.git
cd dsh-comfyui-gallery
npm install

# 类型检查与测试
npm run typecheck
npm test

# 构建前端并生成可分享的开箱即用插件 ZIP（输出到 dist-plugin/）
npm run package
```

---

## License

[MIT](./LICENSE)
