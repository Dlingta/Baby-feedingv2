import React, { useEffect, useRef, useState } from 'react';
import {
  BabyProfile,
  CoPilotParticipant,
  DiaryEntry,
  FeedingRecord,
  GrowthRecord,
  IllnessRecord,
  MedicationRecord,
  ModuleTab,
  PlanetAppState,
  ScreenCode,
  VaccineBrandOrigin,
  VaccineDose,
  VaccineFundingType,
} from './types/planet';
import { createInitialAppState, getTodayDateStr } from './data/initialData';
import { mergeWithClinicVaccineCatalog } from './data/vaccineCatalog';
import { BottomNav } from './components/BottomNav';
import { HomeSettingsDrawer } from './components/HomeSettingsDrawer';
import { PreviewWidthPreset, PrototypeSidebar } from './components/PrototypeSidebar';
import { HomeScreen } from './screens/HomeScreen';
import { DiaryScreen, DiaryViewMode } from './screens/DiaryScreen';
import { FeedingScreen, FeedingViewMode } from './screens/FeedingScreen';
import { GrowthScreen, GrowthViewMode } from './screens/GrowthScreen';
import { HealthScreen, HealthViewMode } from './screens/HealthScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { OfflineIndicator } from './components/PWAInstallButton';
import { FamilyCodeModal } from './components/FamilyCodeModal';
import { useViewportSafeArea } from './hooks/useViewportSafeArea';
import {
  CloudKitAccountStatus,
  cloudKitBridge,
  hapticSuccess,
  hapticTap,
  initNativeIOSChrome,
  isNativeIOSApp,
} from './native/iosBridge';
import { mergePlanetStates } from './utils/stateMerge';
import {
  computeStateDiff,
  detachPhotosFromState,
  getStoredFamilyCode,
  getSupabaseEnvDiagnostics,
  hydrateRemotePayload,
  isSupabaseConfigured,
  normalizeFamilyCode,
  pullFamilySync,
  pushFamilySync,
  saveStoredFamilyCode,
  subscribeFamilySync,
} from './lib/supabaseSync';

const STORAGE_KEY = 'planet_feeding_prototype_state_v1';
const DEVICE_RECORDER_KEY = 'planet_device_recorder_v1';

// 9:16 移动端预览尺寸映射（内框净尺寸 375×667 / 390×694 / 430×764，外加桌面边框 12px）
const PREVIEW_FRAME_CLASS: Record<PreviewWidthPreset, string> = {
  375: 'lg:w-[387px] lg:h-[679px]',
  390: 'lg:w-[402px] lg:h-[706px]',
  430: 'lg:w-[442px] lg:h-[776px]',
};

const normalizeAssetPath = (url: string): string =>
  url.startsWith('/assets/') ? `.${url}` : url;

const normalizeStateAssetPaths = (appState: PlanetAppState): PlanetAppState => ({
  ...appState,
  diaries: Array.isArray(appState.diaries)
    ? appState.diaries.map((d) => ({
        ...d,
        photos: Array.isArray(d.photos) ? d.photos.map(normalizeAssetPath) : d.photos,
      }))
    : appState.diaries,
  illnesses: Array.isArray(appState.illnesses)
    ? appState.illnesses.map((item) => ({
        ...item,
        casePhotos: Array.isArray(item.casePhotos)
          ? item.casePhotos.map(normalizeAssetPath)
          : item.casePhotos,
      }))
    : appState.illnesses,
  feedings: Array.isArray(appState.feedings)
    ? appState.feedings.map((item) =>
        typeof item.photoUrl === 'string'
          ? { ...item, photoUrl: normalizeAssetPath(item.photoUrl) }
          : item
      )
    : appState.feedings,
});

const sortDiariesDesc = (diaries: DiaryEntry[]): DiaryEntry[] =>
  [...diaries].sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    if (dateCmp !== 0) return dateCmp;
    const tsB = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
    const tsA = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
    return tsB - tsA || b.id.localeCompare(a.id);
  });

const hydrateRemoteState = (remote: PlanetAppState): PlanetAppState => {
  const normalized = normalizeStateAssetPaths(remote);
  const todayStr = getTodayDateStr();
  return {
    ...normalized,
    checklist: Array.isArray(normalized.checklist) ? normalized.checklist : [],
    diaries: Array.isArray(normalized.diaries) ? sortDiariesDesc(normalized.diaries) : [],
    feedings: Array.isArray(normalized.feedings) ? normalized.feedings : [],
    growths: Array.isArray(normalized.growths) ? normalized.growths : [],
    vaccines: mergeWithClinicVaccineCatalog(
      Array.isArray(normalized.vaccines) ? normalized.vaccines : [],
      todayStr
    ),
    illnesses: Array.isArray(normalized.illnesses) ? normalized.illnesses : [],
    medications: Array.isArray(normalized.medications) ? normalized.medications : [],
  };
};

export default function App() {
  useViewportSafeArea();

  const [state, setState] = useState<PlanetAppState>(() => {
    const todayStr = getTodayDateStr();
    const freshInit = createInitialAppState(todayStr);

    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as PlanetAppState;
        if (parsed && parsed.profile && Array.isArray(parsed.vaccines)) {
          const isLegacyDate = (dateStr?: string) =>
            Boolean(dateStr && (dateStr.startsWith('2025-10-') || dateStr.startsWith('2025-11-')));

          // 若仍为旧版未编辑过的默认宝宝档案，清空默认占位名并更新基准生日；若用户已填写则完整保留
          if (
            parsed.profile.name === '小星尘' &&
            parsed.profile.birthDate === '2025-10-08'
          ) {
            parsed.profile = {
              ...parsed.profile,
              name: '',
              planetName: '未知漫游者的登陆手帐',
              birthDate: freshInit.profile.birthDate,
            };
          }

          // 若仍保留旧版占位日记示例图或旧基准日期，平滑升级为新版手绘日记与实时日期
          if (Array.isArray(parsed.diaries)) {
            const legacyPaths = new Set([
              './assets/extracted/orange_cat.png',
              './assets/aistudio/____f8d9ecf9.png',
              './assets/aistudio/___f4298ab8.png',
            ]);
            parsed.diaries = parsed.diaries
              .map((d) => {
                const normalizedPhotos = Array.isArray(d.photos)
                  ? d.photos.map(normalizeAssetPath)
                  : d.photos;
                const fresh = freshInit.diaries.find((init) => init.id === d.id);
                if (!fresh) return { ...d, photos: normalizedPhotos };
                if (normalizedPhotos?.[0] && legacyPaths.has(normalizedPhotos[0])) {
                  return fresh;
                }
                return {
                  ...d,
                  photos: normalizedPhotos,
                  date: isLegacyDate(d.date) ? fresh.date : d.date,
                  reflection: d.reflection || fresh.reflection,
                };
              })
              .sort((a, b) => {
                const dateCmp = b.date.localeCompare(a.date);
                if (dateCmp !== 0) return dateCmp;
                const tsB = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
                const tsA = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
                return tsB - tsA || b.id.localeCompare(a.id);
              });
          }

          // 若本地缓存仍是旧版默认喂养数据（未包含营养品示例），平滑补充最新默认示例
          if (Array.isArray(parsed.feedings)) {
            if (
              parsed.feedings.some((f) => f.id === 'feed-1' && f.time === '06:30') &&
              !parsed.feedings.some((f) => f.type === 'supplement')
            ) {
              const customFeedings = parsed.feedings.filter(
                (f) => !['feed-1', 'feed-2', 'feed-3', 'feed-4', 'feed-5'].includes(f.id)
              );
              parsed.feedings = [
                ...freshInit.feedings.slice(0, 5),
                ...customFeedings,
              ];
            }
            parsed.feedings = parsed.feedings.map((f) => {
              const fresh = freshInit.feedings.find((init) => init.id === f.id);
              if (fresh && isLegacyDate(f.date)) {
                return { ...f, date: fresh.date };
              }
              return f;
            });
          }

          if (Array.isArray(parsed.growths)) {
            parsed.growths = parsed.growths.map((g) => {
              const fresh = freshInit.growths.find((init) => init.id === g.id);
              if (fresh && isLegacyDate(g.date)) {
                return { ...g, date: fresh.date };
              }
              return g;
            });
          }

          if (Array.isArray(parsed.illnesses)) {
            const isLegacyCareSeed =
              parsed.illnesses.every((i) => !i.diseaseName) &&
              (parsed.illnesses.some((i) => i.title === '多喝水' || i.title === '退烧药') ||
                (parsed.illnesses.length === 2 &&
                  parsed.illnesses.some((i) => i.id === 'ill-1' && i.time === '22:40')));
            if (isLegacyCareSeed) {
              parsed.illnesses = freshInit.illnesses;
            } else {
              parsed.illnesses = parsed.illnesses.map((i) => {
                const fresh = freshInit.illnesses.find((init) => init.id === i.id);
                if (fresh && isLegacyDate(i.date)) {
                  return { ...i, date: fresh.date };
                }
                return i;
              });
            }
          }

          const migratedVaccines = parsed.vaccines.map((v) => {
            const fresh = freshInit.vaccines.find((init) => init.id === v.id);
            if (fresh && isLegacyDate(v.inoculatedDate)) {
              return { ...v, inoculatedDate: fresh.inoculatedDate };
            }
            return v;
          });
          parsed.vaccines = mergeWithClinicVaccineCatalog(migratedVaccines, getTodayDateStr());
          if (!Array.isArray(parsed.medications)) {
            parsed.medications = [];
          }

          return parsed;
        }
      }
    } catch {
      // ignore storage errors
    }
    return freshInit;
  });

  const [activeTab, setActiveTab] = useState<ModuleTab>(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash : '';
    return hash.startsWith('#/growth/') ? 'growth' : 'home';
  });
  const [homeForceEmpty, setHomeForceEmpty] = useState(false);
  const [diaryMode, setDiaryMode] = useState<DiaryViewMode>('list');
  const [feedingMode, setFeedingMode] = useState<FeedingViewMode>('timeline');
  const [feedingSelectedDate, setFeedingSelectedDate] = useState<string>(() => getTodayDateStr());
  const [growthMode, setGrowthMode] = useState<GrowthViewMode>(() => {
    const hash = typeof window !== 'undefined' ? window.location.hash : '';
    if (hash === '#/growth/assessment') return 'assessment';
    if (hash === '#/growth/entry') return 'entry';
    return 'overview';
  });
  const [healthMode, setHealthMode] = useState<HealthViewMode>('vaccine');
  const [activeSheetDoseId, setActiveSheetDoseId] = useState<string | null>(null);
  const [showSlotTag, setShowSlotTag] = useState(false);
  const [previewWidth, setPreviewWidth] = useState<PreviewWidthPreset>(390);
  const [isSettingsDrawerOpen, setIsSettingsDrawerOpen] = useState(false);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);

  // 每台 iPhone 独立保存「本机默认喂养人」身份（不随 iCloud 数据同步被覆盖）
  const [currentRecorder, setCurrentRecorder] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(DEVICE_RECORDER_KEY);
      if (saved && saved.trim()) return saved.trim();
    } catch {
      // ignore
    }
    return state.profile.recorders[0] || '妈妈';
  });

  // Apple Native CloudKit 家庭共享状态
  const [cloudStatus, setCloudStatus] = useState<CloudKitAccountStatus>({
    available: false,
    status: isNativeIOSApp() ? 'couldNotDetermine' : 'webPreview',
    role: 'owner',
    userRecordId: '',
  });
  const [coPilots, setCoPilots] = useState<CoPilotParticipant[]>([]);
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const suppressNextPushRef = useRef(false);
  const cloudReadyRef = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  // Supabase 多手机云端同步（家庭暗号 + Realtime 监听）
  const supabaseConfigured = isSupabaseConfigured();
  const [familyCode, setFamilyCode] = useState<string>(() => getStoredFamilyCode());
  const [showFamilyCodeModal, setShowFamilyCodeModal] = useState<boolean>(
    () => !getStoredFamilyCode()
  );
  const [isSubmittingFamilyCode, setIsSubmittingFamilyCode] = useState(false);
  const [familyCodeError, setFamilyCodeError] = useState<string | null>(null);
  const [isSyncingSupabase, setIsSyncingSupabase] = useState(false);
  const [supabaseLastSyncedAt, setSupabaseLastSyncedAt] = useState<string | null>(null);
  const [supabaseLastSyncSummary, setSupabaseLastSyncSummary] = useState<string | null>(null);
  const [supabaseRealtimeConnected, setSupabaseRealtimeConnected] = useState(false);
  const [supabaseToast, setSupabaseToast] = useState<string | null>(null);
  const suppressNextSupabasePushRef = useRef(false);
  const initialPullDoneForCodeRef = useRef<string | null>(null);
  const lastPushedUpdatedAtRef = useRef<string | null>(null);
  const lastSyncedStateRef = useRef<PlanetAppState | null>(null);
  const syncEpochRef = useRef(0);
  const hasPendingLocalPushRef = useRef(false);
  const supabaseToastTimerRef = useRef<number | null>(null);

  const showSupabaseToast = (msg: string) => {
    setSupabaseToast(msg);
    if (supabaseToastTimerRef.current) {
      window.clearTimeout(supabaseToastTimerRef.current);
    }
    supabaseToastTimerRef.current = window.setTimeout(() => {
      setSupabaseToast((cur) => (cur === msg ? null : cur));
    }, 3200);
  };

  useEffect(() => {
    try {
      localStorage.setItem(DEVICE_RECORDER_KEY, currentRecorder);
    } catch {
      // ignore
    }
  }, [currentRecorder]);

  // 确保本机身份仍在家庭记录人名单中
  useEffect(() => {
    if (
      state.profile.recorders.length > 0 &&
      !state.profile.recorders.includes(currentRecorder)
    ) {
      setCurrentRecorder(state.profile.recorders[0]);
    }
  }, [state.profile.recorders, currentRecorder]);

  // 实时同步滚动视口高度到 --app-viewport-h，确保首屏严格满屏且不露出下一板块局部内容
  useEffect(() => {
    const el = scrollViewportRef.current;
    if (!el) return;

    const updateHeight = () => {
      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) {
        el.style.setProperty('--app-viewport-h', `${h}px`);
      }
    };

    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(el);
    window.addEventListener('resize', updateHeight);
    window.addEventListener('orientationchange', updateHeight);
    window.addEventListener('pageshow', updateHeight);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateHeight);
      window.removeEventListener('orientationchange', updateHeight);
      window.removeEventListener('pageshow', updateHeight);
    };
  }, [previewWidth, activeTab, diaryMode, feedingMode, growthMode, healthMode]);

  // 切换页面或子视图时自动回到顶部并收起首页侧滑抽屉
  useEffect(() => {
    setIsSettingsDrawerOpen(false);
    if (scrollViewportRef.current) {
      scrollViewportRef.current.scrollTo({ top: 0 });
    }
  }, [activeTab, diaryMode, feedingMode, growthMode, healthMode, homeForceEmpty]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Safari localStorage 接近 5MB 上限时，先将大图转为轻量引用再保存，确保喂养/日记等文字记录绝不丢失
      try {
        const { lightweightState } = detachPhotosFromState(state);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(lightweightState));
      } catch {
        // ignore storage quota errors
      }
    }
  }, [state]);

  // 原生 iOS App 启动初始化：状态栏样式 + CloudKit 静默检查、拉取与推送订阅
  useEffect(() => {
    void initNativeIOSChrome();
    if (!isNativeIOSApp()) return;

    let unsubRemote = () => {};
    let cancelled = false;

    const pullAndRefresh = async () => {
      setIsSyncingCloud(true);
      try {
        const status = await cloudKitBridge.getAccountStatus();
        if (cancelled) return;
        setCloudStatus(status);
        cloudReadyRef.current = status.available;

        if (!status.available) return;

        const [pulled, participantRes] = await Promise.all([
          cloudKitBridge.pullLatest(),
          cloudKitBridge.getParticipants(),
        ]);
        if (cancelled) return;
        setCoPilots(participantRes.participants || []);

        if (pulled.found && pulled.state) {
          suppressNextPushRef.current = true;
          setState((prev) => mergePlanetStates(prev, normalizeStateAssetPaths(pulled.state!)).state);
          setLastSyncedAt(new Date().toISOString());
        }
      } catch {
        // silent offline resilience
      } finally {
        if (!cancelled) setIsSyncingCloud(false);
      }
    };

    void (async () => {
      await pullAndRefresh();
      await cloudKitBridge.registerSubscriptions();
      unsubRemote = await cloudKitBridge.onRemoteUpdate(() => {
        void pullAndRefresh();
      });
    })();

    const handleVisible = () => {
      if (document.visibilityState === 'visible') {
        void pullAndRefresh();
      }
    };
    document.addEventListener('visibilitychange', handleVisible);

    return () => {
      cancelled = true;
      unsubRemote();
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, []);

  // 原生 iOS App 下本地数据发生变更时，防抖静默推送到私人/共享 iCloud
  useEffect(() => {
    if (!isNativeIOSApp() || !cloudReadyRef.current) return;
    if (suppressNextPushRef.current) {
      suppressNextPushRef.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      void cloudKitBridge
        .pushSnapshot(stateRef.current, currentRecorder)
        .then((res) => {
          if (res.synced) {
            setLastSyncedAt(res.updatedAt || new Date().toISOString());
          }
        })
        .catch(() => {});
    }, 1200);

    return () => window.clearTimeout(timer);
  }, [state, currentRecorder]);

  // Supabase：页面打开 / 切换暗号时增量拉取云端数据，并开启 Realtime 实时监听 + 切回前台智能合并
  useEffect(() => {
    if (!familyCode || !supabaseConfigured) {
      setSupabaseRealtimeConnected(false);
      return;
    }

    let cancelled = false;

    const isRemoteOlderThanLastPush = (remoteUpdatedAt: string | null): boolean => {
      if (!remoteUpdatedAt || !lastPushedUpdatedAtRef.current) return false;
      if (remoteUpdatedAt === lastPushedUpdatedAtRef.current) return true;
      const remoteMs = Date.parse(remoteUpdatedAt);
      const localMs = Date.parse(lastPushedUpdatedAtRef.current);
      return Number.isFinite(remoteMs) && Number.isFinite(localMs) && remoteMs <= localMs;
    };

    const pullLatest = async (opts: {
      pushIfEmpty: boolean;
      showSyncing: boolean;
      isInitialAttach: boolean;
    }) => {
      // 若本机有尚未完成上传的新修改/刚恢复的备份，跳过自动拉取避免覆盖
      if (!opts.pushIfEmpty && hasPendingLocalPushRef.current) {
        return;
      }
      const startEpoch = syncEpochRef.current;
      if (opts.showSyncing) setIsSyncingSupabase(true);
      try {
        const pulled = await pullFamilySync(familyCode, stateRef.current);
        if (cancelled) return;
        // 如果在拉取期间用户进行了导入备份或编辑操作，丢弃此次过期的拉取结果
        if (syncEpochRef.current !== startEpoch || hasPendingLocalPushRef.current) {
          initialPullDoneForCodeRef.current = familyCode;
          return;
        }
        if (pulled.found && pulled.data) {
          const remoteHydrated = hydrateRemoteState(pulled.data);
          if (!isRemoteOlderThanLastPush(pulled.updatedAt)) {
            // 始终与本机记录按 ID + updatedAt 无损合并，防止本机离线新增/刚补录的记录在刷新时被云端旧快照覆盖
            const merged = mergePlanetStates(stateRef.current, remoteHydrated);
            const nextState = merged.state;
            const localDiff = computeStateDiff(stateRef.current, nextState);
            const cloudDiff = computeStateDiff(remoteHydrated, nextState);

            if (localDiff.hasChanges) {
              suppressNextSupabasePushRef.current = true;
              stateRef.current = nextState;
              setState(nextState);
              setSupabaseLastSyncSummary(
                `增量拉取：${localDiff.summaryText}${
                  pulled.downloadedPhotoCount > 0 ? `（新图 ${pulled.downloadedPhotoCount} 张）` : ''
                }`
              );
            }

            // 如果本机有云端尚未收录的记录，自动轻量化补传到云端
            if (cloudDiff.hasChanges) {
              const stamp = new Date().toISOString();
              lastPushedUpdatedAtRef.current = stamp;
              const pushRes = await pushFamilySync(familyCode, nextState, stamp);
              if (cancelled) return;
              const synced = pushRes.optimizedState || nextState;
              if (pushRes.optimizedState) {
                suppressNextSupabasePushRef.current = true;
                stateRef.current = pushRes.optimizedState;
                setState(pushRes.optimizedState);
              }
              lastSyncedStateRef.current = synced;
              hasPendingLocalPushRef.current = false;
              setSupabaseLastSyncedAt(stamp);
            } else {
              lastSyncedStateRef.current = nextState;
              setSupabaseLastSyncedAt(pulled.updatedAt || new Date().toISOString());
            }
          } else {
            lastSyncedStateRef.current = stateRef.current;
            setSupabaseLastSyncedAt(pulled.updatedAt || new Date().toISOString());
          }
          initialPullDoneForCodeRef.current = familyCode;
        } else if (opts.pushIfEmpty) {
          const stamp = new Date().toISOString();
          lastPushedUpdatedAtRef.current = stamp;
          const res = await pushFamilySync(familyCode, stateRef.current, stamp);
          if (cancelled) return;
          const synced = res.optimizedState || stateRef.current;
          if (res.optimizedState) {
            suppressNextSupabasePushRef.current = true;
            stateRef.current = res.optimizedState;
            setState(res.optimizedState);
          }
          lastSyncedStateRef.current = synced;
          hasPendingLocalPushRef.current = false;
          setSupabaseLastSyncedAt(stamp);
          setSupabaseLastSyncSummary(
            `已初始化同步（文本 ${res.corePayloadKb}KB，新图 ${res.uploadedPhotoCount} 张）`
          );
          initialPullDoneForCodeRef.current = familyCode;
        } else {
          initialPullDoneForCodeRef.current = familyCode;
        }
      } catch {
        // 离线或短暂网络抖动时保留本机缓存，不中断页面使用
      } finally {
        if (!cancelled && opts.showSyncing) {
          setIsSyncingSupabase(false);
        }
      }
    };

    if (initialPullDoneForCodeRef.current !== familyCode) {
      void pullLatest({ pushIfEmpty: true, showSyncing: true, isInitialAttach: true });
    }

    const unsubscribeRealtime = subscribeFamilySync(familyCode, {
      onRemoteData: ({ data, updatedAt }) => {
        if (cancelled) return;
        if (hasPendingLocalPushRef.current || isRemoteOlderThanLastPush(updatedAt)) {
          return;
        }
        const startEpoch = syncEpochRef.current;
        void hydrateRemotePayload(familyCode, data, stateRef.current)
          .then(({ data: hydratedData, downloadedPhotoCount }) => {
            if (cancelled || syncEpochRef.current !== startEpoch || hasPendingLocalPushRef.current) {
              return;
            }
            const remoteHydrated = hydrateRemoteState(hydratedData);
            const merged = mergePlanetStates(stateRef.current, remoteHydrated);
            const diff = computeStateDiff(stateRef.current, merged.state);
            if (!diff.hasChanges) return;

            suppressNextSupabasePushRef.current = true;
            stateRef.current = merged.state;
            lastSyncedStateRef.current = merged.state;
            setState(merged.state);
            setSupabaseLastSyncedAt(updatedAt || new Date().toISOString());
            const summary = `家人更新：${diff.summaryText}${
              downloadedPhotoCount > 0 ? `（新图 ${downloadedPhotoCount} 张）` : ''
            }`;
            setSupabaseLastSyncSummary(summary);
            showSupabaseToast(`已实时合并${summary}`);
          })
          .catch(() => {});
      },
      onStatusChange: (connected) => {
        if (!cancelled) setSupabaseRealtimeConnected(connected);
      },
    });

    const handleVisible = () => {
      if (document.visibilityState === 'visible') {
        void pullLatest({ pushIfEmpty: false, showSyncing: false, isInitialAttach: false });
      }
    };
    document.addEventListener('visibilitychange', handleVisible);

    return () => {
      cancelled = true;
      unsubscribeRealtime();
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, [familyCode, supabaseConfigured]);

  // Supabase：每次本地变动时仅比对增量，跳过无变化同步、跳过历史老照片，只上传新变更与新图片
  useEffect(() => {
    if (!familyCode || !supabaseConfigured) return;
    if (initialPullDoneForCodeRef.current !== familyCode) return;
    if (suppressNextSupabasePushRef.current) {
      suppressNextSupabasePushRef.current = false;
      return;
    }

    const diff = computeStateDiff(lastSyncedStateRef.current, stateRef.current);
    if (!diff.hasChanges) {
      return;
    }

    syncEpochRef.current += 1;
    hasPendingLocalPushRef.current = true;

    const timer = window.setTimeout(() => {
      const stamp = new Date().toISOString();
      lastPushedUpdatedAtRef.current = stamp;
      const currentSnapshot = stateRef.current;
      void pushFamilySync(familyCode, currentSnapshot, stamp)
        .then((res) => {
          hasPendingLocalPushRef.current = false;
          const syncedState = res.optimizedState || currentSnapshot;
          if (res.optimizedState) {
            suppressNextSupabasePushRef.current = true;
            stateRef.current = res.optimizedState;
            setState(res.optimizedState);
          }
          lastSyncedStateRef.current = syncedState;
          setSupabaseLastSyncedAt(res.updatedAt);
          const photoHint =
            res.uploadedPhotoCount > 0
              ? `，新图 ${res.uploadedPhotoCount} 张`
              : res.skippedPhotoCount > 0
              ? `，${res.skippedPhotoCount} 张老图免重传`
              : '';
          setSupabaseLastSyncSummary(
            `轻量同步：${diff.summaryText}${photoHint}（${res.corePayloadKb}KB）`
          );
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : '自动同步到云端失败';
          showSupabaseToast(`云端保存失败：${msg}`);
        });
    }, 450);

    return () => window.clearTimeout(timer);
  }, [state, familyCode, supabaseConfigured]);

  // 计算当前处于 15 个设计视图中的哪一个编号
  const getCurrentScreenCode = (): ScreenCode => {
    if (activeTab === 'home') {
      return !state.profile.birthDate || homeForceEmpty ? '1.2' : '1.1';
    }
    if (activeTab === 'diary') {
      if (diaryMode === 'form') return '2.3';
      if (diaryMode === 'empty' || state.diaries.length === 0) return '2.2';
      return '2.1';
    }
    if (activeTab === 'feeding') {
      if (feedingMode === 'form') return '3.3';
      if (feedingMode === 'empty') return '3.2';
      return '3.1';
    }
    if (activeTab === 'growth') {
      if (growthMode === 'assessment') return '4.2';
      if (growthMode === 'entry') return '4.3';
      return '4.1';
    }
    if (activeTab === 'health') {
      if (healthMode === 'vaccine_sheet') return '5.2';
      if (healthMode === 'illness') return '5.3';
      if (healthMode === 'illness_form') return '5.4';
      return '5.1';
    }
    return '6.1';
  };

  // 从桌面原型索引侧栏直达 15 个指定页面状态
  const handleSelectScreenCode = (code: ScreenCode) => {
    setHomeForceEmpty(false);
    switch (code) {
      case '1.1':
        setActiveTab('home');
        setHomeForceEmpty(false);
        break;
      case '1.2':
        setActiveTab('home');
        setHomeForceEmpty(true);
        break;
      case '2.1':
        setActiveTab('diary');
        setDiaryMode('list');
        break;
      case '2.2':
        setActiveTab('diary');
        setDiaryMode('empty');
        break;
      case '2.3':
        setActiveTab('diary');
        setDiaryMode('form');
        break;
      case '3.1':
        setActiveTab('feeding');
        setFeedingMode('timeline');
        break;
      case '3.2':
        setActiveTab('feeding');
        setFeedingMode('empty');
        break;
      case '3.3':
        setActiveTab('feeding');
        setFeedingMode('form');
        break;
      case '4.1':
        setActiveTab('growth');
        setGrowthMode('overview');
        break;
      case '4.2':
        setActiveTab('growth');
        setGrowthMode('assessment');
        break;
      case '4.3':
        setActiveTab('growth');
        setGrowthMode('entry');
        break;
      case '5.1':
        setActiveTab('health');
        setHealthMode('vaccine');
        break;
      case '5.2': {
        const nextVac =
          state.vaccines.find((v) => v.status === 'next') || state.vaccines[3] || state.vaccines[0];
        setActiveSheetDoseId(nextVac.id);
        setActiveTab('health');
        setHealthMode('vaccine_sheet');
        break;
      }
      case '5.3':
        setActiveTab('health');
        setHealthMode('illness');
        break;
      case '5.4':
        setActiveTab('health');
        setHealthMode('illness_form');
        break;
      case '6.1':
        setActiveTab('settings');
        break;
    }
  };

  const handleNavigateTab = (tab: ModuleTab) => {
    hapticTap();
    setHomeForceEmpty(false);
    setActiveTab(tab);
    if (tab === 'diary') {
      if (diaryMode === 'detail' || (diaryMode === 'empty' && state.diaries.length > 0)) {
        setDiaryMode('list');
      }
    }
    if (tab === 'feeding' && feedingMode === 'empty') {
      setFeedingMode('timeline');
    }
    if (tab === 'growth' && growthMode === 'entry') {
      setGrowthMode('overview');
    }
    if (tab === 'health' && healthMode === 'vaccine_sheet') {
      setHealthMode('vaccine');
    }
    if (tab === 'health' && healthMode === 'medication_form') {
      setHealthMode('medication');
    }
  };

  const stampMeta = (
    prev: PlanetAppState,
    deletedId?: string
  ): PlanetAppState['syncMeta'] => {
    const now = new Date().toISOString();
    const deletedIds = { ...(prev.syncMeta?.deletedIds || {}) };
    if (deletedId) {
      deletedIds[deletedId] = now;
    }
    return {
      schemaVersion: 2,
      updatedAt: now,
      updatedBy: currentRecorder,
      deletedIds,
    };
  };

  // 数据修改 Handlers（统一记录 updatedAt 与删除墓碑，保障多台 iPhone 离线合并安全）
  const handleToggleChecklist = (id: string) => {
    hapticTap();
    const now = new Date().toISOString();
    setState((prev) => ({
      ...prev,
      checklist: prev.checklist.map((item) =>
        item.id === id ? { ...item, completed: !item.completed, updatedAt: now } : item
      ),
      syncMeta: stampMeta(prev),
    }));
  };

  const handleSaveDiary = (entry: DiaryEntry) => {
    hapticSuccess();
    const stamped: DiaryEntry = { ...entry, updatedAt: new Date().toISOString() };
    setState((prev) => {
      const exists = prev.diaries.some((d) => d.id === stamped.id);
      const merged = exists
        ? prev.diaries.map((d) => (d.id === stamped.id ? stamped : d))
        : [stamped, ...prev.diaries];
      const nextDiaries = [...merged].sort((a, b) => {
        const dateCmp = b.date.localeCompare(a.date);
        if (dateCmp !== 0) return dateCmp;
        const tsB = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
        const tsA = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
        return tsB - tsA || b.id.localeCompare(a.id);
      });
      return { ...prev, diaries: nextDiaries, syncMeta: stampMeta(prev) };
    });
  };

  const handleDeleteDiary = (id: string) => {
    hapticTap();
    setState((prev) => ({
      ...prev,
      diaries: prev.diaries.filter((d) => d.id !== id),
      syncMeta: stampMeta(prev, id),
    }));
  };

  const handleAddFeeding = (record: FeedingRecord) => {
    hapticSuccess();
    const stamped: FeedingRecord = {
      ...record,
      recorder: record.recorder || currentRecorder,
      updatedAt: new Date().toISOString(),
    };
    setState((prev) => ({
      ...prev,
      feedings: [stamped, ...prev.feedings],
      syncMeta: stampMeta(prev),
    }));
  };

  const handleAddFeedings = (records: FeedingRecord[]) => {
    if (records.length === 0) return;
    hapticSuccess();
    const now = new Date().toISOString();
    const stamped = records.map((r) => ({
      ...r,
      recorder: r.recorder || currentRecorder,
      updatedAt: now,
    }));
    setState((prev) => ({
      ...prev,
      feedings: [...stamped, ...prev.feedings],
      syncMeta: stampMeta(prev),
    }));
  };

  const handleUpdateFeeding = (record: FeedingRecord) => {
    hapticSuccess();
    const stamped: FeedingRecord = {
      ...record,
      recorder: record.recorder || currentRecorder,
      updatedAt: new Date().toISOString(),
    };
    setState((prev) => ({
      ...prev,
      feedings: prev.feedings.map((f) => (f.id === stamped.id ? stamped : f)),
      syncMeta: stampMeta(prev),
    }));
  };

  const handleDeleteFeeding = (id: string) => {
    hapticTap();
    setState((prev) => ({
      ...prev,
      feedings: prev.feedings.filter((f) => f.id !== id),
      syncMeta: stampMeta(prev, id),
    }));
  };

  const handleSaveGrowth = (record: GrowthRecord) => {
    hapticSuccess();
    const now = new Date().toISOString();
    const stamped: GrowthRecord = {
      ...record,
      recorder: record.recorder || currentRecorder,
      updatedAt: now,
    };
    setState((prev) => {
      const exists = prev.growths.some((g) => g.id === stamped.id);
      const nextGrowths = exists
        ? prev.growths.map((g) => (g.id === stamped.id ? stamped : g))
        : [...prev.growths, stamped];
      return {
        ...prev,
        growths: nextGrowths.sort((a, b) => a.date.localeCompare(b.date)),
        syncMeta: stampMeta(prev),
      };
    });
  };

  const handleDeleteGrowth = (id: string) => {
    hapticTap();
    setState((prev) => ({
      ...prev,
      growths: prev.growths.filter((g) => g.id !== id),
      syncMeta: stampMeta(prev, id),
    }));
  };

  const handleConfirmVaccine = (
    doseId: string,
    date: string,
    note: string,
    brandOrigin?: VaccineBrandOrigin,
    fundingType?: VaccineFundingType,
    extra?: {
      selectedOptionId?: string;
      selectedOptionLabel?: string;
      brandName?: string;
      pricePaid?: string;
    }
  ) => {
    hapticSuccess();
    const now = new Date().toISOString();
    setState((prev) => {
      const updated = prev.vaccines.map((v) =>
        v.id === doseId
          ? {
              ...v,
              status: 'activated' as const,
              inoculatedDate: date,
              brandOrigin: brandOrigin || v.brandOrigin || '国产',
              fundingType: fundingType || v.fundingType || (v.planCategory === 'optional' ? '自费' : '免费'),
              selectedOptionId: extra?.selectedOptionId ?? v.selectedOptionId,
              selectedOptionLabel: extra?.selectedOptionLabel ?? v.selectedOptionLabel,
              brandName: extra?.brandName !== undefined ? extra.brandName : v.brandName,
              pricePaid: extra?.pricePaid !== undefined ? extra.pricePaid : v.pricePaid,
              note,
              updatedAt: now,
            }
          : v
      );
      // 自动顺延下一针高亮
      const hasNext = updated.some((v) => v.status === 'next');
      if (!hasNext) {
        const firstLockedIdx = updated.findIndex((v) => v.status === 'locked');
        if (firstLockedIdx !== -1) {
          updated[firstLockedIdx] = { ...updated[firstLockedIdx], status: 'next' };
        }
      }
      return { ...prev, vaccines: updated, syncMeta: stampMeta(prev) };
    });
  };

  const handleResetVaccine = (doseId: string) => {
    hapticTap();
    const now = new Date().toISOString();
    setState((prev) => {
      const updated = prev.vaccines.map((v) =>
        v.id === doseId
          ? {
              ...v,
              status: 'locked' as const,
              inoculatedDate: undefined,
              selectedOptionId: undefined,
              selectedOptionLabel: undefined,
              brandOrigin: undefined,
              brandName: undefined,
              fundingType: undefined,
              pricePaid: undefined,
              note: undefined,
              updatedAt: now,
            }
          : v
      );
      // 确保第一个非 activated 的成为 next
      const firstUnactivated = updated.findIndex((v) => v.status !== 'activated');
      const normalized = updated.map((v, idx) => {
        if (v.status === 'activated') return v;
        return { ...v, status: idx === firstUnactivated ? ('next' as const) : ('locked' as const) };
      });
      return { ...prev, vaccines: normalized, syncMeta: stampMeta(prev) };
    });
  };

  const handleAddIllness = (record: IllnessRecord) => {
    hapticSuccess();
    const stamped: IllnessRecord = {
      ...record,
      recorder: record.recorder || currentRecorder,
      updatedAt: new Date().toISOString(),
    };
    setState((prev) => {
      const exists = prev.illnesses.some((item) => item.id === stamped.id);
      const merged = exists
        ? prev.illnesses.map((item) => (item.id === stamped.id ? stamped : item))
        : [stamped, ...prev.illnesses];
      const sorted = [...merged].sort(
        (a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time)
      );
      return {
        ...prev,
        illnesses: sorted,
        syncMeta: stampMeta(prev),
      };
    });
  };

  const handleToggleIllnessHandled = (id: string) => {
    hapticTap();
    const now = new Date().toISOString();
    setState((prev) => ({
      ...prev,
      illnesses: prev.illnesses.map((item) =>
        item.id === id ? { ...item, handled: !item.handled, updatedAt: now } : item
      ),
      syncMeta: stampMeta(prev),
    }));
  };

  const handleDeleteIllness = (id: string) => {
    hapticTap();
    setState((prev) => ({
      ...prev,
      illnesses: prev.illnesses.filter((i) => i.id !== id),
      syncMeta: stampMeta(prev, id),
    }));
  };

  const handleSaveMedication = (record: MedicationRecord) => {
    hapticSuccess();
    const stamped: MedicationRecord = {
      ...record,
      recorder: record.recorder || currentRecorder,
      updatedAt: new Date().toISOString(),
    };
    setState((prev) => {
      const currentList = prev.medications || [];
      const exists = currentList.some((item) => item.id === stamped.id);
      const merged = exists
        ? currentList.map((item) => (item.id === stamped.id ? stamped : item))
        : [stamped, ...currentList];
      const sorted = [...merged].sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          (b.updatedAt || '').localeCompare(a.updatedAt || '')
      );
      return {
        ...prev,
        medications: sorted,
        syncMeta: stampMeta(prev),
      };
    });
  };

  const handleDeleteMedication = (id: string) => {
    hapticTap();
    setState((prev) => ({
      ...prev,
      medications: (prev.medications || []).filter((m) => m.id !== id),
      syncMeta: stampMeta(prev, id),
    }));
  };

  const handleUpdateProfile = (profile: BabyProfile) => {
    setHomeForceEmpty(false);
    setState((prev) => ({ ...prev, profile, syncMeta: stampMeta(prev) }));
  };

  const pushStateImmediatelyToSupabase = async (
    nextState: PlanetAppState,
    successToast: string
  ) => {
    if (!familyCode || !supabaseConfigured) return;
    syncEpochRef.current += 1;
    hasPendingLocalPushRef.current = true;
    setIsSyncingSupabase(true);
    try {
      const stamp = new Date().toISOString();
      lastPushedUpdatedAtRef.current = stamp;
      const res = await pushFamilySync(familyCode, nextState, stamp);
      const synced = res.optimizedState || nextState;
      if (res.optimizedState) {
        suppressNextSupabasePushRef.current = true;
        stateRef.current = res.optimizedState;
        setState(res.optimizedState);
      }
      lastSyncedStateRef.current = synced;
      initialPullDoneForCodeRef.current = familyCode;
      hasPendingLocalPushRef.current = false;
      setSupabaseLastSyncedAt(stamp);
      setSupabaseLastSyncSummary(
        `已上传同步（新图 ${res.uploadedPhotoCount} 张，跳过老图 ${res.skippedPhotoCount} 张，文本 ${res.corePayloadKb}KB）`
      );
      showSupabaseToast(successToast);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '同步到云端失败';
      showSupabaseToast(`本机已更新，但上传云端失败：${msg}`);
    } finally {
      setIsSyncingSupabase(false);
    }
  };

  const handleImportState = (incomingState: PlanetAppState) => {
    const hydrated = hydrateRemoteState({
      ...incomingState,
      syncMeta: stampMeta(incomingState),
    });
    syncEpochRef.current += 1;
    suppressNextSupabasePushRef.current = true;
    stateRef.current = hydrated;
    setHomeForceEmpty(false);
    setState(hydrated);
    void pushStateImmediatelyToSupabase(hydrated, '已解冻备份并同步上传至云端');
  };

  const handleMergeIncomingState = (incomingState: PlanetAppState) => {
    const normalized = hydrateRemoteState(incomingState);
    const merged = mergePlanetStates(stateRef.current, normalized);
    const stampedState: PlanetAppState = {
      ...merged.state,
      syncMeta: stampMeta(merged.state),
    };
    syncEpochRef.current += 1;
    suppressNextSupabasePushRef.current = true;
    stateRef.current = stampedState;
    setHomeForceEmpty(false);
    setState(stampedState);
    void pushStateImmediatelyToSupabase(stampedState, '已合并记录并同步上传至云端');
    return {
      addedFeedings: merged.addedFeedings,
      addedDiaries: merged.addedDiaries,
      addedGrowths: merged.addedGrowths,
      addedIllnesses: merged.addedIllnesses,
    };
  };

  const handleInviteCoPilot = async (): Promise<string> => {
    const title = stateRef.current.profile.planetName || '未知漫游者的登陆手帐';
    const res = await cloudKitBridge.inviteCoPilot(title, stateRef.current);
    if (res.mode === 'cloudkit') {
      const participantRes = await cloudKitBridge.getParticipants();
      setCoPilots(participantRes.participants || []);
      return '已呼出 iOS 原生 iCloud 家庭共享面板，发送给爸爸或家人后点开即可实时同步';
    }
    if (res.mode === 'share-file') {
      return '已呼出系统分享面板，家人收到后点击「合并家人同步包」即可无损合并';
    }
    return '已生成家庭同步包（JSON），发送给家人合并即可；在 Xcode 打包 iOS App 后将直连苹果原生 iCloud 共享';
  };

  const handleSyncNow = async (): Promise<string> => {
    if (!isNativeIOSApp()) {
      return '当前为网页预览模式；通过 Xcode 安装至 iPhone 后即可直接与私人 iCloud 同步';
    }
    setIsSyncingCloud(true);
    try {
      const status = await cloudKitBridge.getAccountStatus();
      setCloudStatus(status);
      cloudReadyRef.current = status.available;
      if (!status.available) {
        return '尚未检测到本机 iCloud 账号，请在 iPhone「设置 → Apple ID → iCloud」开启';
      }

      const pulled = await cloudKitBridge.pullLatest();
      let workingState = stateRef.current;
      let addedSummary = '';
      if (pulled.found && pulled.state) {
        const merged = mergePlanetStates(workingState, normalizeStateAssetPaths(pulled.state));
        workingState = merged.state;
        suppressNextPushRef.current = true;
        setState(workingState);
        const total =
          merged.addedFeedings +
          merged.addedDiaries +
          merged.addedGrowths +
          merged.addedIllnesses;
        if (total > 0) {
          addedSummary = `，已合并家人新增的 ${total} 条记录`;
        }
      }

      await cloudKitBridge.pushSnapshot(workingState, currentRecorder);
      const participantRes = await cloudKitBridge.getParticipants();
      setCoPilots(participantRes.participants || []);
      setLastSyncedAt(new Date().toISOString());
      return `iCloud 同步完成${addedSummary}`;
    } finally {
      setIsSyncingCloud(false);
    }
  };

  // 设置或修改家庭暗号：立即从 Supabase 拉取覆盖（若云端尚无此暗号，则将当前本机记录初始化上传）
  const handleChangeFamilyCode = async (rawCode: string): Promise<string> => {
    const code = normalizeFamilyCode(rawCode);
    if (!code) {
      throw new Error('请输入有效的家庭暗号');
    }

    setIsSubmittingFamilyCode(true);
    setFamilyCodeError(null);
    setIsSyncingSupabase(true);
    try {
      if (!supabaseConfigured) {
        saveStoredFamilyCode(code);
        setFamilyCode(code);
        setShowFamilyCodeModal(false);
        const diag = getSupabaseEnvDiagnostics();
        const msg = `已保存暗号「${code}」，未检测到云端配置（URL是否为空:${diag.isUrlEmpty}，KEY是否为空:${diag.isKeyEmpty}）`;
        showSupabaseToast(msg);
        return msg;
      }

      const pulled = await pullFamilySync(code, stateRef.current);
      saveStoredFamilyCode(code);
      if (pulled.found && pulled.data) {
        const remoteHydrated = hydrateRemoteState(pulled.data);
        suppressNextSupabasePushRef.current = true;
        initialPullDoneForCodeRef.current = code;
        stateRef.current = remoteHydrated;
        lastSyncedStateRef.current = remoteHydrated;
        setState(remoteHydrated);
        setSupabaseLastSyncedAt(pulled.updatedAt || new Date().toISOString());
        setSupabaseLastSyncSummary(
          `已连接并增量加载${
            pulled.downloadedPhotoCount > 0 ? `（新图 ${pulled.downloadedPhotoCount} 张）` : ''
          }`
        );
        setFamilyCode(code);
        setShowFamilyCodeModal(false);
        const msg = `已连接家庭暗号「${code}」，并拉取云端最新记录`;
        showSupabaseToast(msg);
        return msg;
      }

      const stamp = new Date().toISOString();
      lastPushedUpdatedAtRef.current = stamp;
      const res = await pushFamilySync(code, stateRef.current, stamp);
      const synced = res.optimizedState || stateRef.current;
      if (res.optimizedState) {
        suppressNextSupabasePushRef.current = true;
        stateRef.current = res.optimizedState;
        setState(res.optimizedState);
      }
      lastSyncedStateRef.current = synced;
      initialPullDoneForCodeRef.current = code;
      setSupabaseLastSyncedAt(stamp);
      setSupabaseLastSyncSummary(
        `已创建家庭云空间（文本 ${res.corePayloadKb}KB，新图 ${res.uploadedPhotoCount} 张）`
      );
      setFamilyCode(code);
      setShowFamilyCodeModal(false);
      const msg = `已创建家庭云空间「${code}」，当前记录已上传同步`;
      showSupabaseToast(msg);
      return msg;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '连接云端失败，请检查网络或配置';
      setFamilyCodeError(errMsg);
      throw new Error(errMsg);
    } finally {
      setIsSubmittingFamilyCode(false);
      setIsSyncingSupabase(false);
    }
  };

  // 手动点击「智能增量同步」：双向按记录 ID 与时间戳无损合并（不盲目覆盖，仅传新变动与新照片）
  const handleManualSupabaseSync = async (): Promise<string> => {
    if (!familyCode) {
      setShowFamilyCodeModal(true);
      return '请先输入家庭暗号开启云端同步';
    }
    if (!supabaseConfigured) {
      const diag = getSupabaseEnvDiagnostics();
      const msg = `待配置环境变量（URL是否为空:${diag.isUrlEmpty}，KEY是否为空:${diag.isKeyEmpty}）`;
      showSupabaseToast(msg);
      return msg;
    }

    setIsSyncingSupabase(true);
    try {
      const startEpoch = syncEpochRef.current;
      const pulled = await pullFamilySync(familyCode, stateRef.current);
      if (syncEpochRef.current !== startEpoch) {
        return '检测到本机刚发生更新，已保留本机最新数据';
      }

      if (pulled.found && pulled.data) {
        const remoteHydrated = hydrateRemoteState(pulled.data);
        const merged = mergePlanetStates(stateRef.current, remoteHydrated);
        const localDiffFromMerged = computeStateDiff(stateRef.current, merged.state);
        const cloudDiffFromMerged = computeStateDiff(remoteHydrated, merged.state);

        if (localDiffFromMerged.hasChanges) {
          suppressNextSupabasePushRef.current = true;
          stateRef.current = merged.state;
          setState(merged.state);
        }

        // 若本机也有云端尚未收录的新记录，轻量回传增量差异，保证两台手机完全对齐且互不覆盖
        if (cloudDiffFromMerged.hasChanges || hasPendingLocalPushRef.current) {
          const stamp = new Date().toISOString();
          lastPushedUpdatedAtRef.current = stamp;
          const res = await pushFamilySync(familyCode, merged.state, stamp);
          const synced = res.optimizedState || merged.state;
          if (res.optimizedState) {
            suppressNextSupabasePushRef.current = true;
            stateRef.current = res.optimizedState;
            setState(res.optimizedState);
          }
          lastSyncedStateRef.current = synced;
          initialPullDoneForCodeRef.current = familyCode;
          hasPendingLocalPushRef.current = false;
          setSupabaseLastSyncedAt(stamp);
          const summary = `双向增量合并完成：上传 ${cloudDiffFromMerged.summaryText}${
            res.uploadedPhotoCount > 0 ? `，新图 ${res.uploadedPhotoCount} 张` : ''
          }（${res.corePayloadKb}KB）`;
          setSupabaseLastSyncSummary(summary);
          showSupabaseToast(summary);
          return summary;
        }

        lastSyncedStateRef.current = merged.state;
        initialPullDoneForCodeRef.current = familyCode;
        setSupabaseLastSyncedAt(pulled.updatedAt || new Date().toISOString());

        if (localDiffFromMerged.hasChanges) {
          const summary = `增量同步完成：已合并 ${localDiffFromMerged.summaryText}${
            pulled.downloadedPhotoCount > 0 ? `（新图 ${pulled.downloadedPhotoCount} 张）` : ''
          }`;
          setSupabaseLastSyncSummary(summary);
          showSupabaseToast(summary);
          return summary;
        }

        const msg = '两边数据已是最新一致，无需传输';
        setSupabaseLastSyncSummary('数据已是最新一致（0 变更）');
        showSupabaseToast(msg);
        return msg;
      }

      const stamp = new Date().toISOString();
      lastPushedUpdatedAtRef.current = stamp;
      const res = await pushFamilySync(familyCode, stateRef.current, stamp);
      const synced = res.optimizedState || stateRef.current;
      if (res.optimizedState) {
        suppressNextSupabasePushRef.current = true;
        stateRef.current = res.optimizedState;
        setState(res.optimizedState);
      }
      lastSyncedStateRef.current = synced;
      initialPullDoneForCodeRef.current = familyCode;
      hasPendingLocalPushRef.current = false;
      setSupabaseLastSyncedAt(stamp);
      const msg = `云端暂无记录，已上传当前数据（文本 ${res.corePayloadKb}KB，新图 ${res.uploadedPhotoCount} 张）`;
      setSupabaseLastSyncSummary(msg);
      showSupabaseToast(msg);
      return msg;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '增量同步失败，请检查网络后重试';
      showSupabaseToast(msg);
      throw new Error(msg);
    } finally {
      setIsSyncingSupabase(false);
    }
  };

  // 手动强制将当前手机数据上传覆盖云端（用于解冻本地备份后主动同步给其他手机，历史照片自动免重传）
  const handleForcePushToSupabase = async (): Promise<string> => {
    if (!familyCode) {
      setShowFamilyCodeModal(true);
      return '请先设置家庭暗号后再上传';
    }
    if (!supabaseConfigured) {
      const diag = getSupabaseEnvDiagnostics();
      const msg = `待配置环境变量（URL是否为空:${diag.isUrlEmpty}，KEY是否为空:${diag.isKeyEmpty}）`;
      showSupabaseToast(msg);
      return msg;
    }

    syncEpochRef.current += 1;
    setIsSyncingSupabase(true);
    try {
      const stamp = new Date().toISOString();
      lastPushedUpdatedAtRef.current = stamp;
      const res = await pushFamilySync(familyCode, stateRef.current, stamp);
      const synced = res.optimizedState || stateRef.current;
      if (res.optimizedState) {
        suppressNextSupabasePushRef.current = true;
        stateRef.current = res.optimizedState;
        setState(res.optimizedState);
      }
      lastSyncedStateRef.current = synced;
      initialPullDoneForCodeRef.current = familyCode;
      hasPendingLocalPushRef.current = false;
      setSupabaseLastSyncedAt(stamp);
      const msg = `已覆盖同步至云端（新图 ${res.uploadedPhotoCount} 张，${res.skippedPhotoCount} 张老图免重传，文本 ${res.corePayloadKb}KB）`;
      setSupabaseLastSyncSummary(msg);
      showSupabaseToast(msg);
      return msg;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '上传本机数据失败，请稍后重试';
      showSupabaseToast(msg);
      throw new Error(msg);
    } finally {
      setIsSyncingSupabase(false);
    }
  };

  const handleQuickOpenVaccine = (dose: VaccineDose) => {
    setActiveSheetDoseId(dose.id);
    setActiveTab('health');
    setHealthMode('vaccine_sheet');
  };

  const handleResetDemo = () => {
    localStorage.removeItem(STORAGE_KEY);
    setState(createInitialAppState(getTodayDateStr()));
    setHomeForceEmpty(false);
    setActiveTab('home');
    setDiaryMode('list');
    setFeedingMode('timeline');
    setGrowthMode('overview');
    setHealthMode('vaccine');
  };

  const currentScreenCode = getCurrentScreenCode();

  return (
    <div className="app-root-shell relative flex w-full max-w-full overflow-hidden bg-[#050b1c] text-slate-100 lg:static lg:overflow-x-clip">
      {/* 桌面端 16 页原型状态索引侧栏 */}
      <PrototypeSidebar
        activeScreen={currentScreenCode}
        showSlotTag={showSlotTag}
        previewWidth={previewWidth}
        onSelectPreviewWidth={setPreviewWidth}
        onSelectScreen={handleSelectScreenCode}
        onToggleSlotTag={() => setShowSlotTag((v) => !v)}
        onResetDemo={handleResetDemo}
      />

      {/* 主画布区：iPhone/移动端 100% 铺满物理屏幕无底部留白，桌面端居中呈现 9:16 手机交互画布 */}
      <main className="flex h-full min-w-0 max-w-full flex-1 items-stretch justify-center overflow-hidden lg:h-auto lg:items-center lg:p-5">
        <div
          className={`relative flex h-full w-full min-w-0 max-w-[480px] flex-col overflow-hidden cosmic-canvas transition-[width,height] duration-200 ${PREVIEW_FRAME_CLASS[previewWidth]} lg:max-w-none lg:max-h-[calc(100dvh-2.5rem)] lg:rounded-[40px] lg:border-[6px] lg:border-[#1c2c58] lg:shadow-[0_28px_80px_rgba(0,0,0,0.75)]`}
        >
          <OfflineIndicator />
          {supabaseToast && (
            <div
              role="status"
              aria-live="polite"
              className="pointer-events-none absolute inset-x-4 top-[max(calc(var(--header-top-pad,14px)+4px),14px)] z-[65] flex justify-center"
            >
              <div className="rounded-full border border-amber-200/45 bg-[#122452]/92 px-3.5 py-1.5 text-xs font-semibold text-[#fff7df] shadow-[0_10px_24px_rgba(3,8,24,0.55)] backdrop-blur-md">
                {supabaseToast}
              </div>
            </div>
          )}
          {/* 垂直滚动内容区（严禁横向溢出） */}
          <div
            ref={scrollViewportRef}
            className="app-scroll-viewport no-scrollbar relative min-w-0 w-full flex-1 overflow-y-auto overflow-x-clip overscroll-y-contain"
          >
            {activeTab === 'home' && (
              <HomeScreen
                state={state}
                forceEmptyState={homeForceEmpty}
                showSlotTag={showSlotTag}
                familyCode={familyCode}
                isSyncingCloud={isSyncingSupabase}
                realtimeConnected={supabaseRealtimeConnected}
                onNavigate={handleNavigateTab}
                onToggleChecklist={handleToggleChecklist}
                onQuickOpenVaccine={handleQuickOpenVaccine}
                onOpenSettingsDrawer={() => setIsSettingsDrawerOpen(true)}
                onManualSyncRefresh={() => {
                  hapticTap();
                  void handleManualSupabaseSync().catch(() => {});
                }}
              />
            )}

            {activeTab === 'diary' && (
              <DiaryScreen
                state={state}
                currentRecorder={currentRecorder}
                mode={diaryMode}
                showSlotTag={showSlotTag}
                onChangeMode={setDiaryMode}
                onBackHome={() => handleNavigateTab('home')}
                onSaveDiary={handleSaveDiary}
                onDeleteDiary={handleDeleteDiary}
              />
            )}

            {activeTab === 'feeding' && (
              <FeedingScreen
                state={state}
                currentRecorder={currentRecorder}
                mode={feedingMode}
                selectedDate={feedingSelectedDate}
                onChangeSelectedDate={setFeedingSelectedDate}
                showSlotTag={showSlotTag}
                onChangeMode={setFeedingMode}
                onBackHome={() => handleNavigateTab('home')}
                onAddFeeding={handleAddFeeding}
                onAddFeedings={handleAddFeedings}
                onUpdateFeeding={handleUpdateFeeding}
                onDeleteFeeding={handleDeleteFeeding}
              />
            )}

            {activeTab === 'growth' && (
              <GrowthScreen
                state={state}
                mode={growthMode}
                onChangeMode={setGrowthMode}
                onBackHome={() => handleNavigateTab('home')}
                onOpenSettings={() => handleNavigateTab('settings')}
                onSaveGrowth={handleSaveGrowth}
                onDeleteGrowth={handleDeleteGrowth}
              />
            )}

            {activeTab === 'health' && (
              <HealthScreen
                state={state}
                currentRecorder={currentRecorder}
                mode={healthMode}
                activeSheetDoseId={activeSheetDoseId}
                showSlotTag={showSlotTag}
                onChangeMode={setHealthMode}
                onBackHome={() => handleNavigateTab('home')}
                onConfirmVaccine={handleConfirmVaccine}
                onResetVaccine={handleResetVaccine}
                onAddIllness={handleAddIllness}
                onToggleIllnessHandled={handleToggleIllnessHandled}
                onDeleteIllness={handleDeleteIllness}
                onSaveMedication={handleSaveMedication}
                onDeleteMedication={handleDeleteMedication}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsScreen
                state={state}
                currentRecorder={currentRecorder}
                cloudStatus={cloudStatus}
                coPilots={coPilots}
                isSyncingCloud={isSyncingCloud}
                lastSyncedAt={lastSyncedAt}
                familyCode={familyCode}
                supabaseConfigured={supabaseConfigured}
                isSyncingSupabase={isSyncingSupabase}
                supabaseLastSyncedAt={supabaseLastSyncedAt}
                supabaseLastSyncSummary={supabaseLastSyncSummary}
                supabaseRealtimeConnected={supabaseRealtimeConnected}
                onChangeFamilyCode={handleChangeFamilyCode}
                onManualSupabaseSync={handleManualSupabaseSync}
                onForcePushToSupabase={handleForcePushToSupabase}
                onBackHome={() => handleNavigateTab('home')}
                onChangeCurrentRecorder={setCurrentRecorder}
                onUpdateProfile={handleUpdateProfile}
                onImportState={handleImportState}
                onMergeState={handleMergeIncomingState}
                onInviteCoPilot={handleInviteCoPilot}
                onSyncNow={handleSyncNow}
              />
            )}
          </div>

          {/* 固定底部星尘主导航栏 (在日记详情/编辑页、喂养键盘录入页、成长录入页与治愈工坊表单页沉浸隐藏) */}
          {!(
            (activeTab === 'diary' && (diaryMode === 'detail' || diaryMode === 'form')) ||
            (activeTab === 'feeding' && feedingMode === 'form') ||
            (activeTab === 'growth' && growthMode === 'entry') ||
            (activeTab === 'health' &&
              (healthMode === 'vaccine_sheet' ||
                healthMode === 'illness_form' ||
                healthMode === 'medication_form'))
          ) && (
            <BottomNav
              activeTab={activeTab}
              onSelectTab={handleNavigateTab}
              showSlotTag={showSlotTag}
            />
          )}
          {/* 首页左滑呼出的右侧星际设置抽屉（严格约束在手机视口框架内） */}
          <HomeSettingsDrawer
            open={isSettingsDrawerOpen && activeTab === 'home'}
            state={state}
            currentRecorder={currentRecorder}
            familyCode={familyCode}
            isSyncingSupabase={isSyncingSupabase}
            cloudSyncLabel={
              familyCode
                ? supabaseConfigured
                  ? supabaseRealtimeConnected
                    ? '实时同步中'
                    : '云端已连接'
                  : '待配置云端'
                : '未设家庭暗号'
            }
            onChangeCurrentRecorder={setCurrentRecorder}
            onManualSupabaseSync={() => {
              hapticTap();
              void handleManualSupabaseSync().catch(() => {});
            }}
            onOpenFamilyCodeModal={() => {
              setFamilyCodeError(null);
              setShowFamilyCodeModal(true);
            }}
            onClose={() => setIsSettingsDrawerOpen(false)}
            onNavigate={handleNavigateTab}
          />

          {/* 首次打开或未设置家庭暗号时的极简云同步弹窗 */}
          <FamilyCodeModal
            open={showFamilyCodeModal}
            initialCode={familyCode}
            supabaseConfigured={supabaseConfigured}
            isSubmitting={isSubmittingFamilyCode}
            errorText={familyCodeError}
            allowSkip
            onConfirm={async (code) => {
              try {
                await handleChangeFamilyCode(code);
              } catch {
                // error message is shown inline via familyCodeError
              }
            }}
            onSkip={() => setShowFamilyCodeModal(false)}
          />
        </div>
      </main>
    </div>
  );
}
