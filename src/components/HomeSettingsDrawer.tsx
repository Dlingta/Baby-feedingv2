import React, { useRef } from 'react';
import {
  Baby,
  BookHeart,
  ChevronRight,
  Cloud,
  HeartPulse,
  KeyRound,
  Milk,
  RefreshCw,
  Settings,
  Sparkles,
  Sprout,
  Users,
  X,
} from 'lucide-react';
import { ModuleTab, PlanetAppState } from '../types/planet';
import { calculatePlanetAge, getTodayDateStr } from '../data/initialData';
import { PWAInstallButton } from './PWAInstallButton';

interface HomeSettingsDrawerProps {
  open: boolean;
  state: PlanetAppState;
  currentRecorder: string;
  cloudSyncLabel?: string;
  familyCode?: string;
  isSyncingSupabase?: boolean;
  onChangeCurrentRecorder: (recorder: string) => void;
  onManualSupabaseSync?: () => void;
  onOpenFamilyCodeModal?: () => void;
  onClose: () => void;
  onNavigate: (tab: ModuleTab) => void;
}

export const HomeSettingsDrawer: React.FC<HomeSettingsDrawerProps> = ({
  open,
  state,
  currentRecorder,
  cloudSyncLabel,
  familyCode,
  isSyncingSupabase = false,
  onChangeCurrentRecorder,
  onManualSupabaseSync,
  onOpenFamilyCodeModal,
  onClose,
  onNavigate,
}) => {
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const babyName = state.profile.name.trim();
  const ageInfo = calculatePlanetAge(state.profile.birthDate, getTodayDateStr());
  const sexLabel =
    state.profile.gender === 'boy'
      ? '男宝'
      : state.profile.gender === 'girl'
      ? '女宝'
      : '小星尘';

  const shouldCloseForDelta = (dx: number, dy: number) =>
    dx > 40 && Math.abs(dx) > Math.abs(dy) * 1.2;

  const handleTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    dragStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const start = dragStartRef.current;
    const t = e.touches[0];
    if (!start || !t) return;
    if (shouldCloseForDelta(t.clientX - start.x, t.clientY - start.y)) {
      dragStartRef.current = null;
      onClose();
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    if (shouldCloseForDelta(t.clientX - start.x, t.clientY - start.y)) {
      onClose();
    }
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch') return;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (e.pointerType === 'touch') return;
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!start) return;
    if (shouldCloseForDelta(e.clientX - start.x, e.clientY - start.y)) {
      onClose();
    }
  };

  const handleGo = (tab: ModuleTab) => {
    onClose();
    onNavigate(tab);
  };

  return (
    <div
      aria-hidden={!open}
      className={`absolute inset-0 z-50 overflow-hidden transition-opacity duration-300 ${
        open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`}
    >
      {/* 半透明星空遮罩 */}
      <button
        type="button"
        tabIndex={open ? 0 : -1}
        aria-label="关闭设置抽屉"
        onClick={onClose}
        className="absolute inset-0 h-full w-full bg-[#04091c]/62 backdrop-blur-[2px]"
      />

      {/* 右侧滑出星际设置抽屉 */}
      <aside
        role="dialog"
        aria-label="星球设置侧栏"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        className={`absolute inset-y-0 right-0 flex w-[80%] max-w-[308px] flex-col justify-between rounded-l-[24px] border-l border-white/15 bg-gradient-to-b from-[#112250] via-[#0c183c] to-[#08112b] px-4 pt-safe pb-safe shadow-[-16px_0_42px_rgba(2,6,20,0.75)] transition-transform duration-300 ease-out ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto no-scrollbar pt-2 pb-4">
          {/* 抽屉顶栏 */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Sparkles className="h-4 w-4 text-amber-300" />
              <h2 className="typo-nav-title text-[#fffaf0]">
                星际设置
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="收起侧栏"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-white/10 text-indigo-100 transition-colors hover:bg-white/20 active:scale-90"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* 宝宝档案速览卡 */}
          <div className="diary-paper-card px-2 py-2 text-[#2d251e]">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[20px] bg-amber-100 text-amber-700 shadow-inner">
                <Baby className="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate typo-section-title text-[#1d2b4f]">
                  {babyName || '未知漫游者'}
                </div>
                <div className="mt-0.5 typo-meta text-[#786858]">
                  {state.profile.birthDate
                    ? `${sexLabel} · 已登陆第 ${ageInfo?.days ?? 1} 天`
                    : '尚未完善宝宝档案'}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => handleGo('settings')}
              className="mt-3.5 flex min-h-[44px] w-full items-center justify-between rounded-[20px] bg-gradient-to-b from-[#ffe25e] via-[#facc34] to-[#f1a819] px-4 py-2.5 typo-item-title text-[#241b09] shadow-[0_6px_16px_rgba(244,179,30,0.36)] transition-transform hover:brightness-105 active:scale-[0.98]"
            >
              <span className="flex items-center gap-2">
                <Settings className="h-4 w-4" />
                <span>宝宝档案与云端同步设置</span>
              </span>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {/* 家庭暗号与一键云端同步刷新 */}
          <div className="rounded-[20px] border border-white/12 bg-[#16295c]/65 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 typo-meta font-medium text-indigo-100">
                <KeyRound className="h-3.5 w-3.5 text-amber-300" />
                <span>家庭暗号</span>
              </span>
              {cloudSyncLabel && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-400/15 px-2 py-0.5 text-[10px] text-sky-200">
                  <Cloud className="h-3 w-3" />
                  <span>{cloudSyncLabel}</span>
                </span>
              )}
            </div>
            <div className="flex items-center justify-between gap-2 rounded-xl bg-[#0e1d44]/75 px-3 py-2 text-xs">
              <span className="truncate font-semibold text-amber-200">
                {familyCode || '尚未设置暗号'}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {onOpenFamilyCodeModal && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenFamilyCodeModal();
                    }}
                    className="rounded-lg border border-white/15 bg-white/10 px-2 py-1 text-[11px] font-medium text-indigo-100 hover:bg-white/20 active:scale-95"
                  >
                    {familyCode ? '修改' : '设置'}
                  </button>
                )}
                {onManualSupabaseSync && (
                  <button
                    type="button"
                    disabled={isSyncingSupabase}
                    onClick={() => onManualSupabaseSync()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#fde074] px-2.5 py-1 text-[11px] font-bold text-[#182848] active:scale-95 disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3 w-3 ${isSyncingSupabase ? 'animate-spin' : ''}`} />
                    <span>{isSyncingSupabase ? '同步中' : '同步刷新'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 本机领航员身份快速切换 */}
          <div className="rounded-[20px] border border-white/12 bg-[#16295c]/65 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 typo-meta font-medium text-indigo-100">
                <Users className="h-3.5 w-3.5 text-amber-300" />
                <span>本机喂养人身份</span>
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {state.profile.recorders.map((rec) => {
                const active = rec === currentRecorder;
                return (
                  <button
                    key={rec}
                    type="button"
                    onClick={() => onChangeCurrentRecorder(rec)}
                    className={`rounded-full px-3 py-1 text-[11.5px] font-semibold transition-all active:scale-95 ${
                      active
                        ? 'bg-[#fde074] text-[#182848] shadow-2xs'
                        : 'border border-white/12 bg-white/8 text-indigo-100/85 hover:bg-white/15'
                    }`}
                  >
                    {rec}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 快捷直达区 */}
          <div className="flex flex-col gap-2.5">
            <div className="px-1 typo-meta font-medium tracking-wider text-indigo-200/75">
              星球快捷入口
            </div>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleGo('diary')}
                className="flex flex-col items-start gap-1.5 rounded-[20px] border border-white/12 bg-[#16295c]/65 p-3 text-left shadow-[0_6px_16px_rgba(3,8,24,0.3)] transition-colors hover:bg-[#1c3470]/75 active:scale-95"
              >
                <BookHeart className="h-5 w-5 text-amber-300" />
                <span className="typo-item-title text-[#fffaf0]">星光碎片</span>
                <span className="typo-badge text-indigo-200/75">
                  已记 {state.diaries.length} 篇
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleGo('feeding')}
                className="flex flex-col items-start gap-1.5 rounded-[20px] border border-white/12 bg-[#16295c]/65 p-3 text-left shadow-[0_6px_16px_rgba(3,8,24,0.3)] transition-colors hover:bg-[#1c3470]/75 active:scale-95"
              >
                <Milk className="h-5 w-5 text-sky-300" />
                <span className="typo-item-title text-[#fffaf0]">能量喂养</span>
                <span className="typo-badge text-indigo-200/75">
                  共 {state.feedings.length} 条
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleGo('growth')}
                className="flex flex-col items-start gap-1.5 rounded-[20px] border border-white/12 bg-[#16295c]/65 p-3 text-left shadow-[0_6px_16px_rgba(3,8,24,0.3)] transition-colors hover:bg-[#1c3470]/75 active:scale-95"
              >
                <Sprout className="h-5 w-5 text-emerald-300" />
                <span className="typo-item-title text-[#fffaf0]">观测坐标</span>
                <span className="typo-badge text-indigo-200/75">
                  共 {state.growths.length} 次测量
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleGo('health')}
                className="flex flex-col items-start gap-1.5 rounded-[20px] border border-white/12 bg-[#16295c]/65 p-3 text-left shadow-[0_6px_16px_rgba(3,8,24,0.3)] transition-colors hover:bg-[#1c3470]/75 active:scale-95"
              >
                <HeartPulse className="h-5 w-5 text-rose-300" />
                <span className="typo-item-title text-[#fffaf0]">治愈工坊</span>
                <span className="typo-badge text-indigo-200/75">
                  疫苗与生病记录
                </span>
              </button>
            </div>
          </div>

          {/* 添加到主屏幕 / PWA 安装入口（独立模式下自动隐藏） */}
          <PWAInstallButton compact />
        </div>

        {/* 底部手势提示 */}
        <div className="pt-2 text-center text-[11px] text-indigo-200/60">
          向右滑动或点击空白处返回星球首页
        </div>
      </aside>
    </div>
  );
};
