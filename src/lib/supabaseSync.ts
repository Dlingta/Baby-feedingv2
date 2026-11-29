import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { PlanetAppState } from '../types/planet';
import { compressPlanetStatePhotos } from '../utils/imageCompress';

export const FAMILY_CODE_STORAGE_KEY = 'planet_family_code_v1';
const TABLE_NAME = 'family_sync';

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

interface FamilySyncRow {
  family_code: string;
  data: PlanetAppState | null;
  updated_at: string | null;
}

export interface PullFamilySyncResult {
  found: boolean;
  data: PlanetAppState | null;
  updatedAt: string | null;
}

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
    return '云端写入超时（通常是日记/病历照片原图体积过大导致），正在自动压缩图片后重试；若仍超时请减少单篇高清大图数量';
  }
  return msg;
};

export const pullFamilySync = async (familyCode: string): Promise<PullFamilySyncResult> => {
  const client = getSupabaseClient();
  const code = normalizeFamilyCode(familyCode);
  if (!client || !code) {
    return { found: false, data: null, updatedAt: null };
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
    return { found: false, data: null, updatedAt: data?.updated_at ?? null };
  }

  return {
    found: true,
    data: data.data,
    updatedAt: data.updated_at || new Date().toISOString(),
  };
};

export const pushFamilySync = async (
  familyCode: string,
  state: PlanetAppState,
  updatedAt?: string
): Promise<{ updatedAt: string; optimizedState?: PlanetAppState }> => {
  const client = getSupabaseClient();
  const code = normalizeFamilyCode(familyCode);
  const stamp = updatedAt || new Date().toISOString();

  if (!client || !code) {
    return { updatedAt: stamp };
  }

  // 自动压缩大体积 base64 照片，防止超过 Supabase 默认 3 秒 statement_timeout
  const { state: payloadState, compressed } = await compressPlanetStatePhotos(state);

  const { error } = await client.from(TABLE_NAME).upsert(
    {
      family_code: code,
      data: payloadState,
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
