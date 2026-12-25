export type ReviewStatus = 'none' | 'approved' | 'review' | 'rejected';

export interface PaletteInfo {
  hex: string[];
  bucket: string;
}

export interface AssetItem {
  id: string;
  name: string;
  dir: string;
  sub: string;
  size: number;
  mtime: number;
  w: number;
  h: number;
  aspectRatio: number;
  hasMeta: boolean;
  excerpt: string;
  favorite: boolean;
  rating: number;
  reviewStatus: ReviewStatus;
  seed?: string | null;
  steps?: number | null;
  cfg?: number | null;
  sampler?: string | null;
  tags: string[];
  boards: string[];
  deletedAt?: number | null;
  palette?: PaletteInfo | null;
  stackKey?: string;
  stackCount?: number;
}

export interface LoraUsage {
  node?: string;
  title?: string;
  name: string;
  strength?: number | string | null;
  strengthClip?: number | string | null;
}

export interface SamplingInfo {
  seed?: string | number | null;
  steps?: number | null;
  cfg?: number | null;
  samplerName?: string | null;
  scheduler?: string | null;
  denoise?: number | null;
}

export interface AssetDetail {
  id: string;
  path: string;
  name: string;
  dir: string;
  sub: string;
  size: number;
  mtime: number;
  width?: number | null;
  height?: number | null;
  aspectRatio?: number | null;
  hasMetadata: boolean;
  positive: string;
  negative: string;
  models: Record<string, string[]>;
  loras: LoraUsage[];
  sampling: SamplingInfo;
  samplingChains: Array<Record<string, unknown>>;
  sizeNote: { width?: number; height?: number; batch?: number };
  nodes: Array<{ id: string; type: string; title: string; values: string[] }>;
  groups: string[];
  wfSig: string;
  uiSig: string;
  wfTitle: string;
  favorite: boolean;
  rating: number;
  reviewStatus: ReviewStatus;
  note: string;
  tags: string[];
  boards: Array<{ id: string; name: string; color: string }>;
  wd14Text: string;
  florenceText: string;
  deletedAt?: number | null;
}

export interface DirNode {
  name: string;
  path: string;
  count: number;
  children: DirNode[];
}

export interface Board {
  id: string;
  name: string;
  color: string;
  count: number;
  created_at?: number;
}

export interface Facets {
  total: number;
  indexed: number;
  withMeta: number;
  favorites: number;
  rated: number;
  reviewCounts: { approved: number; review: number; rejected: number };
  trashCount: number;
  models: Array<{ name: string; count: number }>;
  loras: Array<{ name: string; count: number }>;
  tags: Array<{ name: string; count: number }>;
  boards: Board[];
  scanner?: {
    scanning: boolean;
    lastScan: number;
    index: { state: string; total: number; completed: number; errors: number };
  };
}

export interface LoraListItem {
  id: string;
  filename: string;
  displayName: string;
  relativePath: string;
  baseModel: string;
  type: string | null;
  slot: string | null;
  status: string;
  hasProfile: boolean;
  triggers: string[];
  tags: string[];
  recommendedWeight: number | null;
  testedWeightRange: [number, number] | null;
  visualFeatures: string[];
  summary: string;
  gb: number;
  usageCount: number;
  sampleAssetId?: string | null;
  previewCount: number;
  firstPreview: string | null;
}

export interface LoraDetailCard {
  id: string;
  name: string;
  filename: string;
  relativePath: string;
  path: string;
  baseModel: string;
  type: string | null;
  slot: string | null;
  status: string;
  hasProfile: boolean;
  yamlPath?: string | null;
  triggers: string[];
  civitaiRecommendedWeight: number | null;
  recommendedWeight: number | null;
  testedWeightRange: [number, number] | null;
  visualFeatures: string[];
  strengths: string[];
  weaknesses: string[];
  compatibleLoras: string[];
  conflictingLoras: string[];
  visualReview: {
    source?: string;
    reviewed_at?: string;
    confidence?: string;
    artifacts_seen?: string[];
    summary?: string;
  } | null;
  recommendedParams: Record<string, unknown> | null;
  tags: string[];
  notes: string;
  callRef: string;
  previewPaths: string[];
  galleryUsage: {
    totalMatches: number;
    usedWithModels: Array<{ model: string; count: number }>;
    samples: Array<{
      id: string;
      name: string;
      path: string;
      size?: string;
      favorite: boolean;
      rating: number;
      strengthModel?: number | null;
      strengthClip?: number | null;
      positive: string;
      mtime: number;
    }>;
  };
}

export interface ModelInventoryItem {
  name: string;
  rel: string;
  cat: string;
  arch: string;
  train_base: string;
  quant: string;
  gb: number;
  note: string;
  sha256: string;
  absPath: string;
  usageCount: number;
}

export interface ComfyLiveStatus {
  connected: boolean;
  queueRemaining: number;
  runningPromptId: string | null;
  currentNode: string | null;
  progressValue: number;
  progressMax: number;
  lastFinishedAt: number | null;
  baseUrl?: string;
}

export interface DagNode {
  id: string;
  type: string;
  title: string;
  label: string;
  stage: number;
  category: string;
  role: string;
  params: Array<[string, string]>;
  muted?: boolean;
}

export interface DagEdge {
  from: string;
  to: string;
  type: string;
}

export interface WorkflowItem {
  id: string;
  path: string;
  rel: string;
  name: string;
  folder: string;
  title: string;
  mtime: number;
  size: number;
  uiSig: string;
  nodeCount: number;
  loraCount: number;
  checkpoint: string;
  imageCount: number;
  exampleId: string | null;
  lastImageMtime: number | null;
  health: 'ok' | 'error' | 'skipped' | 'untested' | 'unknown';
  healthInfo: {
    status: string;
    baseModel?: string;
    elapsedSec?: number | null;
    errorKind?: string;
    errorMessage?: string;
    ranAt?: string;
  };
}

export interface WorkflowDetail extends WorkflowItem {
  dag: {
    nodes: DagNode[];
    edges: DagEdge[];
    models: Record<string, string[]>;
    loras: Array<{ name: string; strengthModel?: number; strengthClip?: number }>;
  };
  images: Array<{ id: string; name: string; mtime: number; w?: number; h?: number; excerpt: string }>;
  rawText: string;
}

export interface AnalyticsData {
  overview: {
    totalImages: number;
    totalImageGb: number;
    withMeta: number;
    favorites: number;
    highRated: number;
    approved: number;
    colorIndexed: number;
    totalModelGb: number;
    dustModelGb: number;
    dustCount: number;
  };
  ratios: { portrait: number; landscape: number; square: number };
  samplers: Array<{ name: string; count: number; highScore: number }>;
  topModels: Array<{ name: string; count: number }>;
  topLoras: Array<{ name: string; count: number; avgStrength: number | null }>;
  cooccurrence: Array<{ loraA: string; loraB: string; count: number }>;
  storageByCategory: Array<{ cat: string; count: number; gb: number; dustGb: number; dustCount: number }>;
  dustTop: Array<{ name: string; cat: string; arch: string; gb: number; rel: string }>;
  colorBuckets: Array<{ bucket: string; count: number }>;
  paletteJob: { state: string; total: number; completed: number } | null;
}
