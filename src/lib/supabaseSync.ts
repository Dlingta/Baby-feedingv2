import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { PlanetAppState } from '../types/planet';
import { compressPlanetStatePhotos } from '../utils/imageCompress';

export const FAMILY_CODE_STORAGE_KEY = 'planet_family_code_v1';
const UPLOADED_HASHES_KEY_PREFIX = 'planet_synced_photo_hashes_v1:';
const TABLE_NAME = 'family_sync';
const PHOTO_REF_PREFIX = 'sync-img://';
const PHOTO_ROW_DELIMITER = '::img::';

const sanitizeEnvValue = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^["']|["']$/g, '').trim();
};

const normalizeSupabaseUrl = (raw: string): string => {
  const cleaned = sanitizeEnvValue(raw);
  if (!cleaned) return '';

  // 兼容误填 Supabase 控制台地址：https://supabase.com/dashboard/project/<ref>/...
  const dashboardMatch = cleaned.match(
    /^https?:\/\/(?:app\.)?supabase\.com\/dashboard\/project\/([a-z0-9]+)/i
  );
  if (dashboardMatch?.[1]) {
    return `https://${dashboardMatch[1]}.supabase.co`;
  }

  const withProtocol = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  try {
    const parsed = new URL(withProtocol);
    // 仅保留协议与域名（origin），自动去除误粘贴的 /rest/v1、/project 等多余路径
    return parsed.origin;
  } catch {
    return cleaned.replace(/\/+$/, '');
  }
};

const supabaseUrl = normalizeSupabaseUrl(import.meta.env.VITE_SUPABASE_URL || '');
const supabaseAnonKey = sanitizeEnvValue(import.meta.env.VITE_SUPABASE_ANON_KEY);

let cachedClient: SupabaseClient | null = null;

// 进程内图片内容缓存（hash -> data:image/...），避免重复压缩、重复上传和重复下载
const photoDataCache = new Map<string, string>();
const uploadedHashCacheByCode = new Map<string, Set<string>>();

export interface SupabaseEnvDiagnostics {
  isUrlEmpty: boolean;
  isKeyEmpty: boolean;
  configured: boolean;
}

export const getSupabaseEnvDiagnostics = (): SupabaseEnvDiagnostics => {
  const isUrlEmpty = supabaseUrl.length === 0;
  const isKeyEmpty = supabaseAnonKey.length === 0;
  return {
    isUrlEmpty,
    isKeyEmpty,
    configured: !isUrlEmpty && !isKeyEmpty,
  };
};

export const isSupabaseConfigured = (): boolean => getSupabaseEnvDiagnostics().configured;

export const getSupabaseClient = (): SupabaseClient | null => {
  if (!isSupabaseConfigured()) return null;
  if (!cachedClient) {
    cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      realtime: {
        params: {
          eventsPerSecond: 4,
        },
      },
    });
  }
  return cachedClient;
};

export const normalizeFamilyCode = (raw: string): string => raw.trim().slice(0, 40);

export const getStoredFamilyCode = (): string => {
  try {
    const saved = localStorage.getItem(FAMILY_CODE_STORAGE_KEY);
    return saved ? normalizeFamilyCode(saved) : '';
  } catch {
    return '';
  }
};

export const saveStoredFamilyCode = (code: string): string => {
  const normalized = normalizeFamilyCode(code);
  try {
    if (normalized) {
      localStorage.setItem(FAMILY_CODE_STORAGE_KEY, normalized);
    } else {
      localStorage.removeItem(FAMILY_CODE_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return normalized;
};

// 快速稳定的内容指纹（双 32 位 FNV-1a + 长度），同一张照片永远生成相同 hash
export const hashPhotoDataUrl = (src: string): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ ((i & 0xff) + 17);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}-${src.length.toString(36)}`;
};

const getUploadedHashesForCode = (code: string): Set<string> => {
  let set = uploadedHashCacheByCode.get(code);
  if (set) return set;
  set = new Set<string>();
  try {
    const raw = localStorage.getItem(`${UPLOADED_HASHES_KEY_PREFIX}${code}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        parsed.forEach((h) => {
          if (typeof h === 'string' && h) set!.add(h);
        });
      }
    }
  } catch {
    // ignore
  }
  uploadedHashCacheByCode.set(code, set);
  return set;
};

const markHashesUploaded = (code: string, hashes: string[]): void => {
  if (hashes.length === 0) return;
  const set = getUploadedHashesForCode(code);
  let added = false;
  for (const h of hashes) {
    if (!set.has(h)) {
      set.add(h);
      added = true;
    }
  }
  if (!added) return;
  try {
    localStorage.setItem(`${UPLOADED_HASHES_KEY_PREFIX}${code}`, JSON.stringify(Array.from(set)));
  } catch {
    // ignore
  }
};

const makePhotoRowKey = (familyCode: string, hash: string): string =>
  `${familyCode}${PHOTO_ROW_DELIMITER}${hash}`;

const extractPhotoHashFromRef = (value: string): string | null =>
  value.startsWith(PHOTO_REF_PREFIX) ? value.slice(PHOTO_REF_PREFIX.length) : null;

const indexStatePhotosIntoCache = (state?: PlanetAppState | null): void => {
  if (!state) return;
  for (const entry of state.diaries || []) {
    for (const src of entry.photos || []) {
      if (typeof src === 'string' && src.startsWith('data:image/')) {
        photoDataCache.set(hashPhotoDataUrl(src), src);
      }
    }
  }
  for (const item of state.illnesses || []) {
    for (const src of item.casePhotos || []) {
      if (typeof src === 'string' && src.startsWith('data:image/')) {
        photoDataCache.set(hashPhotoDataUrl(src), src);
      }
    }
  }
  for (const item of state.feedings || []) {
    if (typeof item.photoUrl === 'string' && item.photoUrl.startsWith('data:image/')) {
      photoDataCache.set(hashPhotoDataUrl(item.photoUrl), item.photoUrl);
    }
  }
};

// 将状态中的 base64 图片剥离为极轻量的 sync-img://<hash> 引用，并收集图片映射表
export const detachPhotosFromState = (
  state: PlanetAppState
): { lightweightState: PlanetAppState; photoMap: Map<string, string> } => {
  const photoMap = new Map<string, string>();

  const toRef = (src: string): string => {
    if (!src.startsWith('data:image/')) return src;
    const hash = hashPhotoDataUrl(src);
    photoMap.set(hash, src);
    photoDataCache.set(hash, src);
    return `${PHOTO_REF_PREFIX}${hash}`;
  };

  const lightweightState: PlanetAppState = {
    ...state,
    diaries: (state.diaries || []).map((entry) => ({
      ...entry,
      photos: Array.isArray(entry.photos) ? entry.photos.map(toRef) : entry.photos,
    })),
    illnesses: (state.illnesses || []).map((item) => ({
      ...item,
      casePhotos: Array.isArray(item.casePhotos) ? item.casePhotos.map(toRef) : item.casePhotos,
    })),
    feedings: (state.feedings || []).map((item) =>
      typeof item.photoUrl === 'string' && item.photoUrl.startsWith('data:image/')
        ? { ...item, photoUrl: toRef(item.photoUrl) }
        : item
    ),
  };

  return { lightweightState, photoMap };
};

// 收集远程状态里所有需要还原的图片 hash
const collectPhotoRefs = (state: PlanetAppState): Set<string> => {
  const refs = new Set<string>();
  for (const entry of state.diaries || []) {
    for (const src of entry.photos || []) {
      if (typeof src === 'string') {
        const hash = extractPhotoHashFromRef(src);
        if (hash) refs.add(hash);
      }
    }
  }
  for (const item of state.illnesses || []) {
    for (const src of item.casePhotos || []) {
      if (typeof src === 'string') {
        const hash = extractPhotoHashFromRef(src);
        if (hash) refs.add(hash);
      }
    }
  }
  for (const item of state.feedings || []) {
    if (typeof item.photoUrl === 'string') {
      const hash = extractPhotoHashFromRef(item.photoUrl);
      if (hash) refs.add(hash);
    }
  }
  return refs;
};

// 用本地缓存 + 刚拉取的图片数据将 sync-img://<hash> 还原回可渲染图片
const rehydratePhotosInState = (
  state: PlanetAppState,
  resolvedPhotos: Map<string, string>
): PlanetAppState => {
  const resolveSrc = (src: string): string => {
    const hash = extractPhotoHashFromRef(src);
    if (!hash) return src;
    return resolvedPhotos.get(hash) || photoDataCache.get(hash) || src;
  };

  return {
    ...state,
    diaries: (state.diaries || []).map((entry) => ({
      ...entry,
      photos: Array.isArray(entry.photos) ? entry.photos.map(resolveSrc) : entry.photos,
    })),
    illnesses: (state.illnesses || []).map((item) => ({
      ...item,
      casePhotos: Array.isArray(item.casePhotos) ? item.casePhotos.map(resolveSrc) : item.casePhotos,
    })),
    feedings: (state.feedings || []).map((item) =>
      typeof item.photoUrl === 'string' ? { ...item, photoUrl: resolveSrc(item.photoUrl) } : item
    ),
  };
};

interface FamilySyncRow {
  family_code: string;
  data: PlanetAppState | null;
  updated_at: string | null;
}

interface PhotoSyncRow {
  family_code: string;
  data: { kind?: string; src?: string } | null;
}

export interface PullFamilySyncResult {
  found: boolean;
  data: PlanetAppState | null;
  updatedAt: string | null;
  downloadedPhotoCount: number;
}

export interface PushFamilySyncResult {
  updatedAt: string;
  optimizedState?: PlanetAppState;
  uploadedPhotoCount: number;
  skippedPhotoCount: number;
  corePayloadKb: number;
}

export interface StateDiffSummary {
  hasChanges: boolean;
  changedLabels: string[];
  summaryText: string;
}

const stripSyncMetaForCompare = (state: PlanetAppState) => {
  const { lightweightState } = detachPhotosFromState(state);
  return {
    profile: lightweightState.profile,
    checklist: lightweightState.checklist,
    diaries: lightweightState.diaries,
    feedings: lightweightState.feedings,
    growths: lightweightState.growths,
    vaccines: lightweightState.vaccines,
    illnesses: lightweightState.illnesses,
    medications: lightweightState.medications || [],
  };
};

// 计算相对上一次已同步快照的精确增量变动，用于跳过无效同步与展示轻量化同步摘要
export const computeStateDiff = (
  prev: PlanetAppState | null,
  next: PlanetAppState
): StateDiffSummary => {
  if (!prev) {
    return {
      hasChanges: true,
      changedLabels: ['初始化同步'],
      summaryText: '全量初始化同步',
    };
  }

  const a = stripSyncMetaForCompare(prev);
  const b = stripSyncMetaForCompare(next);
  const changedLabels: string[] = [];

  if (JSON.stringify(a.profile) !== JSON.stringify(b.profile)) {
    changedLabels.push('宝宝档案');
  }
  if (JSON.stringify(a.feedings) !== JSON.stringify(b.feedings)) {
    const delta = b.feedings.length - a.feedings.length;
    changedLabels.push(delta > 0 ? `喂养 +${delta} 条` : delta < 0 ? `喂养删 ${Math.abs(delta)} 条` : '喂养记录');
  }
  if (JSON.stringify(a.diaries) !== JSON.stringify(b.diaries)) {
    const delta = b.diaries.length - a.diaries.length;
    changedLabels.push(delta > 0 ? `日记 +${delta} 篇` : delta < 0 ? `日记删 ${Math.abs(delta)} 篇` : '日记内容');
  }
  if (JSON.stringify(a.growths) !== JSON.stringify(b.growths)) {
    const delta = b.growths.length - a.growths.length;
    changedLabels.push(delta > 0 ? `成长 +${delta} 条` : '成长坐标');
  }
  if (JSON.stringify(a.vaccines) !== JSON.stringify(b.vaccines)) {
    changedLabels.push('疫苗护盾');
  }
  if (JSON.stringify(a.illnesses) !== JSON.stringify(b.illnesses)) {
    const delta = b.illnesses.length - a.illnesses.length;
    changedLabels.push(delta > 0 ? `生病护理 +${delta} 条` : '生病护理');
  }
  if (JSON.stringify(a.medications) !== JSON.stringify(b.medications)) {
    const delta = b.medications.length - a.medications.length;
    changedLabels.push(delta > 0 ? `用药记录 +${delta} 条` : '用药过敏');
  }
  if (JSON.stringify(a.checklist) !== JSON.stringify(b.checklist)) {
    changedLabels.push('早教清单');
  }

  return {
    hasChanges: changedLabels.length > 0,
    changedLabels,
    summaryText: changedLabels.length > 0 ? changedLabels.join('、') : '数据无变化',
  };
};

export const isValidPlanetState = (value: unknown): value is PlanetAppState => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<PlanetAppState>;
  return Boolean(
    candidate.profile &&
      typeof candidate.profile === 'object' &&
      Array.isArray(candidate.diaries) &&
      Array.isArray(candidate.feedings) &&
      Array.isArray(candidate.growths) &&
      Array.isArray(candidate.vaccines)
  );
};

const formatSupabaseError = (rawMessage: string | undefined, fallback: string): string => {
  const msg = (rawMessage || '').trim();
  if (!msg) return fallback;
  if (/invalid path specified in request url/i.test(msg)) {
    return 'VITE_SUPABASE_URL 地址格式有误，请填 Supabase 的 Project URL（形如 https://xxx.supabase.co，不要带 /rest/v1 或控制台后缀）';
  }
  if (/row-level security/i.test(msg)) {
    return 'Supabase 表 family_sync 开启了 RLS 权限拦截，请为 family_sync 表放行 anon 读写策略或关闭 RLS';
  }
  if (/relation .* does not exist|could not find the table/i.test(msg)) {
    return '未在 Supabase 数据库中找到 public.family_sync 表，请确认表名与字段已创建';
  }
  if (/invalid api key|invalid jwt|apikey/i.test(msg)) {
    return 'VITE_SUPABASE_ANON_KEY 无效，请核对 Supabase 的 Publishable / anon Key';
  }
  if (/statement timeout/i.test(msg)) {
    return '单次写入耗时超时，请稍后重试（已启用图片独立分片增量同步）';
  }
  return msg;
};

// 仅按需拉取本机缺失的图片分片（单批最多 5 张，彻底避免超时与重复下载）
const fetchMissingPhotoRows = async (
  client: SupabaseClient,
  familyCode: string,
  missingHashes: string[]
): Promise<Map<string, string>> => {
  const fetched = new Map<string, string>();
  if (missingHashes.length === 0) return fetched;

  const CHUNK_SIZE = 5;
  for (let i = 0; i < missingHashes.length; i += CHUNK_SIZE) {
    const chunk = missingHashes.slice(i, i + CHUNK_SIZE);
    const keys = chunk.map((h) => makePhotoRowKey(familyCode, h));
    const { data, error } = await client
      .from(TABLE_NAME)
      .select('family_code, data')
      .in('family_code', keys);

    if (error) {
      throw new Error(formatSupabaseError(error.message, '拉取新照片分片失败'));
    }

    for (const row of (data || []) as PhotoSyncRow[]) {
      const src = row.data?.src;
      if (typeof src === 'string' && src.startsWith('data:image/')) {
        const prefix = `${familyCode}${PHOTO_ROW_DELIMITER}`;
        const hash = row.family_code.startsWith(prefix)
          ? row.family_code.slice(prefix.length)
          : hashPhotoDataUrl(src);
        fetched.set(hash, src);
        photoDataCache.set(hash, src);
      }
    }
  }

  if (fetched.size > 0) {
    markHashesUploaded(familyCode, Array.from(fetched.keys()));
  }
  return fetched;
};

export const hydrateRemotePayload = async (
  familyCode: string,
  remoteData: PlanetAppState,
  localState?: PlanetAppState | null
): Promise<{ data: PlanetAppState; downloadedPhotoCount: number }> => {
  const client = getSupabaseClient();
  const code = normalizeFamilyCode(familyCode);

  indexStatePhotosIntoCache(localState);
  indexStatePhotosIntoCache(remoteData);

  const refs = collectPhotoRefs(remoteData);
  if (refs.size === 0 || !client || !code) {
    return { data: remoteData, downloadedPhotoCount: 0 };
  }

  const missingHashes = Array.from(refs).filter((hash) => !photoDataCache.has(hash));
  const fetched = await fetchMissingPhotoRows(client, code, missingHashes);
  const hydrated = rehydratePhotosInState(remoteData, fetched);

  return {
    data: hydrated,
    downloadedPhotoCount: fetched.size,
  };
};

export const pullFamilySync = async (
  familyCode: string,
  localState?: PlanetAppState | null
): Promise<PullFamilySyncResult> => {
  const client = getSupabaseClient();
  const code = normalizeFamilyCode(familyCode);
  if (!client || !code) {
    return { found: false, data: null, updatedAt: null, downloadedPhotoCount: 0 };
  }

  const { data, error } = await client
    .from(TABLE_NAME)
    .select('family_code, data, updated_at')
    .eq('family_code', code)
    .maybeSingle<FamilySyncRow>();

  if (error) {
    throw new Error(formatSupabaseError(error.message, '拉取云端数据失败'));
  }

  if (!data || !isValidPlanetState(data.data)) {
    return {
      found: false,
      data: null,
      updatedAt: data?.updated_at ?? null,
      downloadedPhotoCount: 0,
    };
  }

  const hydrated = await hydrateRemotePayload(code, data.data, localState);

  return {
    found: true,
    data: hydrated.data,
    updatedAt: data.updated_at || new Date().toISOString(),
    downloadedPhotoCount: hydrated.downloadedPhotoCount,
  };
};

/**
 * 增量轻量化同步上传：
 * 1. 先压缩新原图，再按图片内容指纹剥离为独立分片（family_code::img::hash）；
 * 2. 已上传过的历史老照片跳过，仅上传本次新增的几张照片；
 * 3. 主记录仅保存纯文字数据 + 极短图片引用（通常仅 10~40 KB），秒级完成永不超时。
 */
export const pushFamilySync = async (
  familyCode: string,
  state: PlanetAppState,
  updatedAt?: string
): Promise<PushFamilySyncResult> => {
  const client = getSupabaseClient();
  const code = normalizeFamilyCode(familyCode);
  const stamp = updatedAt || new Date().toISOString();

  if (!client || !code) {
    return {
      updatedAt: stamp,
      uploadedPhotoCount: 0,
      skippedPhotoCount: 0,
      corePayloadKb: 0,
    };
  }

  // 1. 压缩超大原图，控制单张照片在轻量高清范围（约 50~90KB）
  const { state: payloadState, compressed } = await compressPlanetStatePhotos(state);

  // 2. 剥离图片为内容寻址引用（sync-img://<hash>），主记录只留极轻量纯文本 JSON
  const { lightweightState, photoMap } = detachPhotosFromState(payloadState);
  const allHashes = Array.from(photoMap.keys());
  const localUploadedSet = getUploadedHashesForCode(code);
  const uncachedHashes = allHashes.filter((h) => !localUploadedSet.has(h));

  // 3. 若本机缓存未记录（如首次换机或清缓存），仅查主键名确认云端哪些图片已存在，避免重复传老图
  const existingInCloud = new Set<string>();
  if (uncachedHashes.length > 0) {
    const CHECK_CHUNK = 30;
    for (let i = 0; i < uncachedHashes.length; i += CHECK_CHUNK) {
      const chunk = uncachedHashes.slice(i, i + CHECK_CHUNK);
      const keys = chunk.map((h) => makePhotoRowKey(code, h));
      const { data: existingRows } = await client
        .from(TABLE_NAME)
        .select('family_code')
        .in('family_code', keys);
      const prefix = `${code}${PHOTO_ROW_DELIMITER}`;
      for (const row of (existingRows || []) as { family_code: string }[]) {
        if (row.family_code.startsWith(prefix)) {
          existingInCloud.add(row.family_code.slice(prefix.length));
        }
      }
    }
    if (existingInCloud.size > 0) {
      markHashesUploaded(code, Array.from(existingInCloud));
    }
  }

  const hashesToUpload = uncachedHashes.filter((h) => !existingInCloud.has(h));

  // 4. 逐批上传真正新增的图片分片（每张独立行，极快且不会超时）
  const UPLOAD_BATCH = 2;
  for (let i = 0; i < hashesToUpload.length; i += UPLOAD_BATCH) {
    const batch = hashesToUpload.slice(i, i + UPLOAD_BATCH);
    const rows = batch.map((hash) => ({
      family_code: makePhotoRowKey(code, hash),
      data: {
        kind: 'photo',
        src: photoMap.get(hash)!,
      },
      updated_at: stamp,
    }));

    const { error: photoErr } = await client
      .from(TABLE_NAME)
      .upsert(rows, { onConflict: 'family_code' });

    if (photoErr) {
      throw new Error(formatSupabaseError(photoErr.message, '上传新增照片失败'));
    }

    markHashesUploaded(code, batch);
  }

  // 5. 所有新照片就绪后，最后更新纯文本主记录（触发另一台手机 Realtime 增量拉取）
  const corePayloadKb = Math.max(
    1,
    Math.round(JSON.stringify(lightweightState).length / 1024)
  );
  const { error } = await client.from(TABLE_NAME).upsert(
    {
      family_code: code,
      data: lightweightState,
      updated_at: stamp,
    },
    { onConflict: 'family_code' }
  );

  if (error) {
    throw new Error(formatSupabaseError(error.message, '同步到云端失败'));
  }

  return {
    updatedAt: stamp,
    optimizedState: compressed ? payloadState : undefined,
    uploadedPhotoCount: hashesToUpload.length,
    skippedPhotoCount: allHashes.length - hashesToUpload.length,
    corePayloadKb,
  };
};

export const subscribeFamilySync = (
  familyCode: string,
  handlers: {
    onRemoteData: (payload: { data: PlanetAppState; updatedAt: string | null }) => void;
    onStatusChange?: (connected: boolean) => void;
  }
): (() => void) => {
  const client = getSupabaseClient();
  const code = normalizeFamilyCode(familyCode);
  if (!client || !code) {
    handlers.onStatusChange?.(false);
    return () => {};
  }

  const channelName = `family-sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const channel = client
    .channel(channelName)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: TABLE_NAME,
        filter: `family_code=eq.${code}`,
      },
      (payload) => {
        const nextRow = payload.new as Partial<FamilySyncRow> | undefined;
        if (nextRow && isValidPlanetState(nextRow.data)) {
          handlers.onRemoteData({
            data: nextRow.data,
            updatedAt: nextRow.updated_at || new Date().toISOString(),
          });
        }
      }
    )
    .subscribe((status) => {
      handlers.onStatusChange?.(status === 'SUBSCRIBED');
    });

  return () => {
    handlers.onStatusChange?.(false);
    void client.removeChannel(channel);
  };
};
