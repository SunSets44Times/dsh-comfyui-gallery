import { randomUUID } from 'node:crypto';
import { safeJson } from './metadata.mjs';
import { httpError } from './config.mjs';

const EDITABLE_KEYS = new Set([
  'text', 'positive', 'negative', 'positive_prompt', 'negative_prompt',
  'seed', 'noise_seed', 'steps', 'cfg', 'cfg_scale', 'sampler_name',
  'scheduler', 'denoise', 'width', 'height', 'strength_model', 'strength_clip', 'strength',
]);

export class ComfyLiveBridge {
  constructor(config, db, scanner, emit) {
    this.config = config;
    this.db = db;
    this.scanner = scanner;
    this.emit = emit || (() => {});
    this.clientId = `gallery2-${randomUUID().slice(0, 10)}`;
    this.ws = null;
    this.reconnectTimer = null;
    this.closed = false;
    this.drafts = new Map();
    this.state = {
      connected: false,
      queueRemaining: 0,
      runningPromptId: null,
      currentNode: null,
      progressValue: 0,
      progressMax: 0,
      lastFinishedAt: null,
    };
  }

  start() {
    if (this.closed) return;
    this.connect();
  }

  wsUrl() {
    const base = this.config.comfyBaseUrl.replace(/^http/, 'ws');
    return `${base}/ws?clientId=${encodeURIComponent(this.clientId)}`;
  }

  connect() {
    if (this.closed || typeof WebSocket === 'undefined') return;
    try {
      const ws = new WebSocket(this.wsUrl());
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.state.connected = true;
        this.broadcast();
      });

      ws.addEventListener('message', (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        const { type, data } = msg;
        if (type === 'status') {
          this.state.queueRemaining = Number(data?.status?.exec_info?.queue_remaining || 0);
          this.broadcast();
        } else if (type === 'execution_start') {
          this.state.runningPromptId = data?.prompt_id || null;
          this.state.progressValue = 0;
          this.state.progressMax = 0;
          this.broadcast();
        } else if (type === 'executing') {
          this.state.currentNode = data?.node || null;
          if (!data?.node) {
            this.state.runningPromptId = null;
            this.state.progressValue = 0;
            this.state.progressMax = 0;
            this.state.lastFinishedAt = Date.now();
            // Trigger incremental scan so new images pop into the gallery immediately
            setTimeout(() => {
              this.scanner.scan().catch(() => {});
            }, 600);
          }
          this.broadcast();
        } else if (type === 'progress') {
          this.state.progressValue = Number(data?.value || 0);
          this.state.progressMax = Number(data?.max || 0);
          this.broadcast();
        } else if (type === 'executed') {
          this.state.lastFinishedAt = Date.now();
          setTimeout(() => {
            this.scanner.scan().catch(() => {});
          }, 500);
          this.broadcast();
        }
      });

      const scheduleReconnect = () => {
        if (this.ws === ws) this.ws = null;
        if (this.state.connected) {
          this.state.connected = false;
          this.state.currentNode = null;
          this.state.runningPromptId = null;
          this.broadcast();
        }
        if (!this.closed && !this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, 12000);
          this.reconnectTimer.unref?.();
        }
      };

      ws.addEventListener('close', scheduleReconnect);
      ws.addEventListener('error', () => {
        try { ws.close(); } catch { /* ignore */ }
      });
    } catch {
      if (!this.closed && !this.reconnectTimer) {
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, 15000);
        this.reconnectTimer.unref?.();
      }
    }
  }

  broadcast() {
    this.emit('comfy', { ...this.state });
  }

  status() {
    return { ...this.state, baseUrl: this.config.comfyBaseUrl };
  }

  // ---- Direct Reuse & Submit to ComfyUI HTTP API ----
  prepareReuse(assetId) {
    const detail = this.db.getAssetDetail(assetId);
    let graph = null;
    try {
      graph = safeJson(this.db.getRawData(assetId, 'prompt'));
    } catch { /* no API prompt */ }
    if (!graph || Array.isArray(graph) || !Object.values(graph).some((n) => n?.class_type)) {
      throw httpError(400, '这张图片未内嵌 API 工作流，无法直接复用提交');
    }
    const fields = [];
    for (const [nodeId, def] of Object.entries(graph)) {
      for (const [key, val] of Object.entries(def.inputs || {})) {
        if (EDITABLE_KEYS.has(key) && (typeof val === 'string' || typeof val === 'number')) {
          fields.push({
            node: nodeId,
            key,
            value: val,
            type: typeof val,
            multiline: typeof val === 'string' && /text|positive|negative/.test(key),
            isSeed: key === 'seed' || key === 'noise_seed',
            label: `#${nodeId} ${def._meta?.title || def.class_type} · ${key}`,
          });
        }
      }
    }
    const draftId = randomUUID();
    while (this.drafts.size >= 30) this.drafts.delete(this.drafts.keys().next().value);
    this.drafts.set(draftId, { assetId, graph, fields });
    return { draftId, name: detail.name, fields };
  }

  async submitReuse(body) {
    const draft = this.drafts.get(body?.draftId);
    if (!draft) throw httpError(404, '复用草稿已过期，请重新打开复用面板');
    const graph = structuredClone(draft.graph);
    for (const edit of body.edits || []) {
      const f = draft.fields.find((x) => x.node === edit.node && x.key === edit.key);
      if (!f) continue;
      let v = edit.value;
      if (f.type === 'number') {
        if (f.isSeed && typeof v === 'string' && /^\d+$/.test(v)) v = Number(v);
        else v = Number(v);
        if (!Number.isFinite(v)) throw httpError(400, `参数 ${f.label} 必须为有效数字`);
      }
      graph[f.node].inputs[f.key] = v;
    }

    let res;
    try {
      res = await fetch(`${this.config.comfyBaseUrl}/prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: graph, client_id: this.clientId }),
      });
    } catch (err) {
      throw httpError(503, `无法连接本地 ComfyUI (${this.config.comfyBaseUrl})：${err.message}`);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data.node_errors && Object.keys(data.node_errors).length > 0)) {
      const firstErr = data.node_errors ? Object.values(data.node_errors)[0]?.errors?.[0]?.message : null;
      throw httpError(400, `ComfyUI 拒绝提交：${firstErr || data.error?.message || res.status}`);
    }
    return { ok: true, promptId: data.prompt_id, number: data.number };
  }

  close() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}
