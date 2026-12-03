import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Droplets,
  Image as ImageIcon,
  Loader2,
  Milk,
  Minus,
  Moon,
  Pencil,
  Pill,
  Plus,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import { FeedingRecord } from '../types/planet';
import { getCurrentTimeStr, getTodayDateStr } from '../data/initialData';
import {
  applyCrossMidnightRollover,
  COMMON_SUPPLEMENT_PRESETS,
  convertPaperDraftsToFeedingRecords,
  getPaperLogCategory,
  PAPER_LOG_TYPE_LIST,
  PAPER_LOG_TYPE_MAP,
  PaperLogCategory,
  PaperLogDraft,
  PaperLogItemType,
  shiftYmdDate,
  SupplementPreset,
} from '../utils/paperLogParser';

function shiftYmd(dateStr: string, deltaDays: number): string {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : getTodayDateStr();
  return shiftYmdDate(base, deltaDays);
}

const CATEGORY_TYPE_OPTIONS: Record<PaperLogCategory, PaperLogItemType[]> = {
  feeding: ['formula', 'breast_bottle', 'breast_direct'],
  diaper: ['poop', 'pee'],
  supplement: ['supplement', 'water'],
};

function matchesSupplementPreset(draft: PaperLogDraft, preset: SupplementPreset): boolean {
  if (preset.isWater) {
    return draft.type === 'water' || /水/.test(draft.itemName || '');
  }
  if (draft.type !== 'supplement') return false;
  const name = (draft.itemName || '').toUpperCase();
  if (preset.name === '维生素AD') return name.includes('AD') || name.includes('伊可新');
  if (preset.name === '维生素D3') return name.includes('D3') || name.includes('VD') || name.includes('维D');
  return name.includes(preset.name.toUpperCase()) || name.includes(preset.shortLabel.toUpperCase());
}

export type PaperScanSheetStatus = 'recognizing' | 'review' | 'error';

interface PaperLogScanSheetProps {
  open: boolean;
  status: PaperScanSheetStatus;
  selectedDate: string;
  detectedDate?: string | null;
  recorder: string;
  photoDataUrl: string | null;
  /** High-resolution photo used exclusively for sharp in-sheet preview & zoom */
  reviewPhotoDataUrl?: string | null;
  initialDrafts: PaperLogDraft[];
  errorMessage: string | null;
  onClose: () => void;
  onRetakeCamera: () => void;
  onPickAlbum: () => void;
  onSwitchToReview?: () => void;
  onConfirmImport: (records: FeedingRecord[], targetDate: string) => void;
}

export const PaperLogScanSheet: React.FC<PaperLogScanSheetProps> = ({
  open,
  status,
  selectedDate,
  detectedDate = null,
  recorder,
  photoDataUrl,
  reviewPhotoDataUrl = null,
  initialDrafts,
  errorMessage,
  onClose,
  onRetakeCamera,
  onPickAlbum,
  onSwitchToReview,
  onConfirmImport,
}) => {
  const displayPhotoUrl = reviewPhotoDataUrl || photoDataUrl;
  const [drafts, setDrafts] = useState<PaperLogDraft[]>(initialDrafts);
  const [importDate, setImportDate] = useState<string>(detectedDate || selectedDate);
  const [activeCategory, setActiveCategory] = useState<PaperLogCategory>('feeding');
  const [zoomPhoto, setZoomPhoto] = useState(false);

  useEffect(() => {
    if (!open) {
      setZoomPhoto(false);
      return;
    }
    const baseDate =
      detectedDate && /^\d{4}-\d{2}-\d{2}$/.test(detectedDate) ? detectedDate : selectedDate;
    setImportDate(baseDate);
    const hasExistingOffsets = initialDrafts.some((d) => typeof d.dayOffset === 'number');
    const prepared = hasExistingOffsets
      ? initialDrafts.map((d) => {
          const offset = d.dayOffset ?? 0;
          return { ...d, dayOffset: offset, date: shiftYmd(baseDate, offset) };
        })
      : applyCrossMidnightRollover(initialDrafts, baseDate);
    setDrafts(prepared);

    // 默认优先停留在「喂养」核对，若无喂养则自动跳到有条目的分类
    if (prepared.some((d) => getPaperLogCategory(d.type) === 'feeding')) {
      setActiveCategory('feeding');
    } else if (prepared.some((d) => getPaperLogCategory(d.type) === 'diaper')) {
      setActiveCategory('diaper');
    } else if (prepared.some((d) => getPaperLogCategory(d.type) === 'supplement')) {
      setActiveCategory('supplement');
    } else {
      setActiveCategory('feeding');
    }
  }, [open, initialDrafts, detectedDate, selectedDate]);

  const todayStr = getTodayDateStr();
  const yesterdayStr = useMemo(() => shiftYmd(todayStr, -1), [todayStr]);
  const dayBeforeYesterdayStr = useMemo(() => shiftYmd(todayStr, -2), [todayStr]);
  const nextImportDate = useMemo(() => shiftYmd(importDate, 1), [importDate]);

  const categorized = useMemo(() => {
    const feeding: PaperLogDraft[] = [];
    const diaper: PaperLogDraft[] = [];
    const supplement: PaperLogDraft[] = [];

    for (const d of drafts) {
      const cat = getPaperLogCategory(d.type);
      if (cat === 'feeding') feeding.push(d);
      else if (cat === 'diaper') diaper.push(d);
      else supplement.push(d);
    }

    const totalMilkMl = feeding.reduce(
      (sum, d) => sum + (d.type === 'formula' || d.type === 'breast_bottle' ? d.value || 0 : 0),
      0
    );
    const poopCount = diaper.reduce((sum, d) => sum + (d.type === 'poop' ? d.value || 1 : 0), 0);
    const peeCount = diaper.reduce((sum, d) => sum + (d.type === 'pee' ? d.value || 1 : 0), 0);
    const waterMl = supplement.reduce((sum, d) => sum + (d.type === 'water' ? d.value || 0 : 0), 0);

    return {
      feeding,
      diaper,
      supplement,
      totalMilkMl,
      poopCount,
      peeCount,
      waterMl,
    };
  }, [drafts]);

  const dateBreakdown = useMemo(() => {
    let day0Count = 0;
    let nextDayCount = 0;
    for (const d of drafts) {
      if ((d.dayOffset ?? 0) > 0) nextDayCount += 1;
      else day0Count += 1;
    }
    return {
      day0Count,
      nextDayCount,
      hasCrossMidnight: nextDayCount > 0,
    };
  }, [drafts]);

  const visibleDrafts =
    activeCategory === 'feeding'
      ? categorized.feeding
      : activeCategory === 'diaper'
      ? categorized.diaper
      : categorized.supplement;

  if (!open) return null;

  const handleChangeImportDate = (nextDate: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;
    setImportDate(nextDate);
    // 修改起始日期时，保留每条记录的跨凌晨偏移（当日 -> nextDate，次日 -> nextDate + 1）
    setDrafts((prev) =>
      prev.map((item) => {
        const offset = item.dayOffset ?? 0;
        return {
          ...item,
          dayOffset: offset,
          date: shiftYmd(nextDate, offset),
        };
      })
    );
  };

  const handleToggleRowNextDay = (id: string) => {
    setDrafts((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const nextOffset = (item.dayOffset ?? 0) > 0 ? 0 : 1;
        return {
          ...item,
          dayOffset: nextOffset,
          date: shiftYmd(importDate, nextOffset),
        };
      })
    );
  };

  const handleUpdateDraft = (id: string, patch: Partial<PaperLogDraft>) => {
    setDrafts((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const nextType = patch.type ?? item.type;
        let nextValue = patch.value ?? item.value;
        let nextItemName = patch.itemName !== undefined ? patch.itemName : item.itemName;
        let nextDosage = patch.dosage !== undefined ? patch.dosage : item.dosage;

        // 跨单位切换类型时自动切换到该类型合理默认值
        if (patch.type && patch.type !== item.type) {
          const prevUnit = PAPER_LOG_TYPE_MAP[item.type].unit;
          const nextMeta = PAPER_LOG_TYPE_MAP[patch.type];
          if (prevUnit !== nextMeta.unit) {
            nextValue = nextMeta.defaultValue;
          }
          if (patch.type === 'supplement' && !nextItemName) {
            nextItemName = '维生素AD';
            nextDosage = nextDosage || '1粒';
          } else if (patch.type === 'water') {
            nextItemName = '饮水';
            nextDosage = `${nextValue}ml`;
          }
        }

        const nextOffset = patch.dayOffset ?? item.dayOffset ?? 0;
        const nextDate = patch.date ?? shiftYmd(importDate, nextOffset);

        return {
          ...item,
          ...patch,
          dayOffset: nextOffset,
          date: nextDate,
          type: nextType,
          value: nextValue,
          itemName: nextItemName,
          dosage: nextDosage,
        };
      })
    );
  };

  const handleStepValue = (draft: PaperLogDraft, delta: number) => {
    const meta = PAPER_LOG_TYPE_MAP[draft.type];
    const next = Math.min(meta.max, Math.max(meta.min, (draft.value || 0) + delta * meta.step));
    handleUpdateDraft(draft.id, {
      value: next,
      ...(draft.type === 'water' ? { dosage: `${next}ml` } : {}),
    });
  };

  const handleDeleteDraft = (id: string) => {
    setDrafts((prev) => prev.filter((item) => item.id !== id));
  };

  const handleAddManualDraft = (targetCat: PaperLogCategory = activeCategory) => {
    const listForCat =
      targetCat === 'feeding'
        ? categorized.feeding
        : targetCat === 'diaper'
        ? categorized.diaper
        : categorized.supplement;
    const lastDraft = listForCat.length > 0 ? listForCat[listForCat.length - 1] : null;
    const lastTime = lastDraft ? lastDraft.time : getCurrentTimeStr();
    const inheritedOffset = lastDraft?.dayOffset ?? 0;

    let newDraft: PaperLogDraft;
    if (targetCat === 'diaper') {
      newDraft = {
        id: `paper-manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: shiftYmd(importDate, inheritedOffset),
        dayOffset: inheritedOffset,
        time: lastTime,
        type: 'poop',
        value: 1,
        note: '',
      };
    } else if (targetCat === 'supplement') {
      newDraft = {
        id: `paper-manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: shiftYmd(importDate, 0),
        dayOffset: 0,
        time: lastTime,
        type: 'supplement',
        value: 1,
        itemName: '维生素AD',
        dosage: '1粒',
        note: '',
      };
    } else {
      newDraft = {
        id: `paper-manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: shiftYmd(importDate, inheritedOffset),
        dayOffset: inheritedOffset,
        time: lastTime,
        type: 'formula',
        value: 120,
        note: '',
      };
    }

    setDrafts((prev) => [...prev, newDraft]);
    setActiveCategory(targetCat);
    if (status === 'error' && onSwitchToReview) {
      onSwitchToReview();
    }
  };

  const handleQuickAddSupplementPreset = (preset: SupplementPreset) => {
    const fallbackTime =
      categorized.feeding[0]?.time || getCurrentTimeStr();
    const newDraft: PaperLogDraft = preset.isWater
      ? {
          id: `paper-supp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          date: shiftYmd(importDate, 0),
          dayOffset: 0,
          time: fallbackTime,
          type: 'water',
          value: preset.defaultWaterMl ?? 20,
          itemName: '饮水',
          dosage: `${preset.defaultWaterMl ?? 20}ml`,
          note: '',
        }
      : {
          id: `paper-supp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          date: shiftYmd(importDate, 0),
          dayOffset: 0,
          time: fallbackTime,
          type: 'supplement',
          value: 1,
          itemName: preset.name,
          dosage: preset.defaultDosage,
          note: '',
        };
    setDrafts((prev) => [...prev, newDraft]);
  };

  const handleConfirmSave = () => {
    if (drafts.length === 0) return;
    // 强制按当前选中的起始日期 + 每行跨天偏移生成准确日期，避免旧日期残留
    const finalizedDrafts = drafts.map((d) => {
      const offset = d.dayOffset ?? 0;
      return {
        ...d,
        dayOffset: offset,
        date: shiftYmd(importDate, offset),
      };
    });
    const records = convertPaperDraftsToFeedingRecords(
      finalizedDrafts,
      importDate,
      recorder,
      photoDataUrl
    );
    onConfirmImport(records, importDate);
  };

  const categoryTabs: {
    key: PaperLogCategory;
    label: string;
    count: number;
    icon: React.ReactNode;
  }[] = [
    {
      key: 'feeding',
      label: '喂养',
      count: categorized.feeding.length,
      icon: <Milk className="h-3.5 w-3.5" />,
    },
    {
      key: 'diaper',
      label: '大小便',
      count: categorized.diaper.length,
      icon: <Droplets className="h-3.5 w-3.5" />,
    },
    {
      key: 'supplement',
      label: '营养素',
      count: categorized.supplement.length,
      icon: <Pill className="h-3.5 w-3.5" />,
    },
  ];

  const manualAddLabel =
    activeCategory === 'feeding'
      ? '补录一条喂养'
      : activeCategory === 'diaper'
      ? '补录一条大小便'
      : '补录一条营养素';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#040a1d]/76 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="拍照识别纸质记录本"
      onClick={(e) => {
        if (e.target === e.currentTarget && status !== 'recognizing') {
          onClose();
        }
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92dvh] w-full max-w-[480px] flex-col overflow-hidden rounded-t-[28px] border-t-2 border-amber-200/50 bg-[#fbf4e4] text-[#182848] shadow-[0_-18px_50px_rgba(3,8,24,0.65)]"
      >
        {/* 顶部星空手绘风抽屉标题栏 */}
        <div className="relative shrink-0 bg-gradient-to-b from-[#11234f] to-[#1a3166] px-4 pb-3 pt-2.5 text-amber-50">
          <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-white/30" aria-hidden="true" />
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-300/20 text-amber-200">
                <Sparkles className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-[16px] font-bold tracking-wide text-[#fff8e7]">
                  {status === 'recognizing'
                    ? '正在识别纸质记录本'
                    : status === 'error'
                    ? '识别遇到一点小状况'
                    : `分类核对识别结果（共 ${drafts.length} 条）`}
                </h2>
                <p className="truncate text-[11px] text-indigo-100/80">
                  {status === 'recognizing'
                    ? 'AI 正在分类辨认喂奶、大小便与 AD/D3/DHA/益生菌/铁剂/乳糖酶/饮水'
                    : status === 'error'
                    ? '可重新拍照、换相册照片或直接手动补录'
                    : dateBreakdown.hasCrossMidnight
                    ? `将导入至 ${importDate.slice(5).replace('-', '.')} 及次日 ${nextImportDate.slice(5).replace('-', '.')} · 按三大类逐项核对`
                    : `将导入至 ${importDate.replace(/-/g, '.')} · 按喂养/大小便/营养素逐类核对`}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/12 text-amber-100 transition-transform hover:bg-white/20 active:scale-90"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>

          {/* 核对态顶部常驻：三大类分段切换 Tab（先核对喂养 -> 再核对大小便 -> 最后核对营养素） */}
          {status === 'review' && (
            <div className="mt-3 grid grid-cols-3 gap-1.5 rounded-2xl border border-white/12 bg-[#0d1c42]/75 p-1">
              {categoryTabs.map((tab, i) => {
                const active = activeCategory === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveCategory(tab.key)}
                    className={`flex items-center justify-center gap-1 rounded-xl py-1.5 text-[12.5px] font-bold transition-all active:scale-95 ${
                      active
                        ? 'bg-gradient-to-b from-[#fde074] to-[#f4bd36] text-[#182848] shadow-[0_2px_10px_rgba(249,207,76,0.45)]'
                        : 'text-indigo-100/85 hover:bg-white/8'
                    }`}
                  >
                    <span className="opacity-85">{i + 1}.</span>
                    {tab.icon}
                    <span>{tab.label}</span>
                    <span
                      className={`ml-0.5 rounded-full px-1.5 py-0.2 font-typewriter text-[10.5px] tabular-nums ${
                        active
                          ? 'bg-[#182848]/14 text-[#182848]'
                          : 'bg-white/12 text-amber-200'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 状态一：温馨识别加载中 */}
        {status === 'recognizing' && (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 pb-[max(env(safe-area-inset-bottom,24px),28px)] pt-6 text-center">
            {displayPhotoUrl && (
              <div className="relative w-full max-w-[240px] overflow-hidden rounded-[20px] border-2 border-[#e5d2ab] bg-[#f4ead4] shadow-md">
                <img
                  src={displayPhotoUrl}
                  alt="正在识别的纸质喂养记录"
                  className="max-h-48 w-full object-cover opacity-90"
                />
                <div className="absolute inset-0 flex items-center justify-center bg-[#12234d]/28 backdrop-blur-[1px]">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#fde074] text-[#182848] shadow-[0_0_20px_rgba(253,224,116,0.75)]">
                    <Loader2 className="h-6 w-6 animate-spin" />
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-[16px] font-bold text-[#182848]">
                {!displayPhotoUrl && <Loader2 className="h-4.5 w-4.5 animate-spin text-[#d97706]" />}
                <span>正在努力辨认纸质记录中…</span>
              </div>
              <p className="text-[12.5px] leading-relaxed text-[#726352]">
                正在自动归类喂养、大小便以及 AD / D3 / DHA / 益生菌 / 铁剂 / 乳糖酶 / 喝水记录
              </p>
            </div>
          </div>
        )}

        {/* 状态二：识别失败 / 友好兜底重试 */}
        {status === 'error' && (
          <div className="flex-1 space-y-4 overflow-y-auto px-4 pb-[max(env(safe-area-inset-bottom,18px),22px)] pt-4">
            {displayPhotoUrl && (
              <div className="relative overflow-hidden rounded-[18px] border border-[#dfd0b1] bg-[#f4ead4]">
                <img
                  src={displayPhotoUrl}
                  alt="已拍摄的纸质喂养记录"
                  className="max-h-44 w-full object-contain"
                />
                <button
                  type="button"
                  onClick={() => setZoomPhoto(true)}
                  className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-[#182848]/80 px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                  <span>放大</span>
                </button>
              </div>
            )}

            <div className="flex items-start gap-2.5 rounded-[18px] border border-rose-200 bg-rose-50 px-3.5 py-3 text-[13px] leading-relaxed text-rose-800">
              <AlertCircle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-rose-500" />
              <span>{errorMessage || '没能看清纸面上的字迹，建议光线充足、平拍再试一次。'}</span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={onRetakeCamera}
                className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-[16px] bg-gradient-to-b from-[#fde074] to-[#f4bd36] px-4 py-2.5 text-[14px] font-bold text-[#182848] shadow-[0_6px_16px_rgba(244,189,54,0.35)] active:scale-95"
              >
                <Camera className="h-4 w-4" />
                <span>重新拍照</span>
              </button>
              <button
                type="button"
                onClick={onPickAlbum}
                className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-[16px] border border-[#decba7] bg-[#fffaf0] px-4 py-2.5 text-[14px] font-semibold text-[#182848] active:scale-95"
              >
                <ImageIcon className="h-4 w-4 text-[#8c6426]" />
                <span>相册选图</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleAddManualDraft('feeding')}
              className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-[15px] border border-dashed border-[#c7b089] bg-[#fffaf0] px-3 py-2 text-[13px] font-semibold text-[#5b4d3e] active:scale-98"
            >
              <Plus className="h-4 w-4 text-[#d97706]" />
              <span>直接手动补录一条</span>
            </button>
          </div>
        )}

        {/* 状态三：按三大类分组的可编辑核对列表 */}
        {status === 'review' && (
          <>
            <div className="flex-1 space-y-2.5 overflow-y-auto px-4 pb-3 pt-3">
              {/* 纸面起始日期选择器 */}
              <div className="rounded-[18px] border border-[#e3d2b1] bg-[#fffdf7] px-3 py-2.5 shadow-[0_3px_10px_rgba(120,90,40,0.06)]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-[#182848]">
                    <Calendar className="h-3.5 w-3.5 text-[#d97706]" />
                    <span>纸面起始日期</span>
                  </div>
                  {detectedDate && importDate === detectedDate ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-bold text-amber-800">
                      <Sparkles className="h-3 w-3" />
                      <span>已识别纸面日期</span>
                    </span>
                  ) : !detectedDate ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-700">
                      未识出纸面日期，请核对
                    </span>
                  ) : (
                    <span className="text-[11px] font-semibold text-[#9a6318]">
                      已手动改为补录日期
                    </span>
                  )}
                </div>

                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 rounded-xl border border-[#e2d2b4] bg-[#f7eedc] px-1 py-0.5">
                    <button
                      type="button"
                      onClick={() => handleChangeImportDate(shiftYmd(importDate, -1))}
                      aria-label="前一天"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-[#5b4d3e] hover:bg-white/60 active:scale-90"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>

                    <label className="relative cursor-pointer px-1.5 font-typewriter text-[13.5px] font-bold text-[#182848] tabular-nums">
                      <span>{importDate.replace(/-/g, '.')}</span>
                      <input
                        type="date"
                        value={importDate}
                        onChange={(e) => {
                          if (e.target.value) {
                            handleChangeImportDate(e.target.value);
                          }
                        }}
                        className="absolute inset-0 cursor-pointer opacity-0"
                      />
                    </label>

                    <button
                      type="button"
                      onClick={() => handleChangeImportDate(shiftYmd(importDate, 1))}
                      aria-label="后一天"
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-[#5b4d3e] hover:bg-white/60 active:scale-90"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    {[
                      { label: '前天', value: dayBeforeYesterdayStr },
                      { label: '昨天', value: yesterdayStr },
                      { label: '今天', value: todayStr },
                    ].map((opt) => {
                      const active = importDate === opt.value;
                      return (
                        <button
                          key={opt.label}
                          type="button"
                          onClick={() => handleChangeImportDate(opt.value)}
                          className={`rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-all active:scale-95 ${
                            active
                              ? 'border-[#e8a81c] bg-gradient-to-b from-[#fde074] to-[#f4bd36] text-[#182848] shadow-2xs'
                              : 'border-[#e2d2b4] bg-[#fffaf0] text-[#6d5f4d]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 跨凌晨次日自动分配提示 */}
                {dateBreakdown.hasCrossMidnight && (
                  <div className="mt-2 flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/80 px-2.5 py-1.5 text-[11.5px] font-medium text-indigo-900">
                    <Moon className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                    <span>
                      已识别跨凌晨：{dateBreakdown.day0Count} 条归入{' '}
                      <strong className="font-typewriter">{importDate.slice(5).replace('-', '.')}</strong>，
                      {dateBreakdown.nextDayCount} 条自动归入次日{' '}
                      <strong className="font-typewriter">{nextImportDate.slice(5).replace('-', '.')}</strong>
                    </span>
                  </div>
                )}
              </div>

              {/* 原图缩略对照条 + 重拍入口 */}
              {displayPhotoUrl && (
                <div className="flex items-center justify-between gap-2 rounded-[16px] border border-[#e3d2b1] bg-[#fffaf0] px-3 py-2">
                  <button
                    type="button"
                    onClick={() => setZoomPhoto(true)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left active:scale-[0.99]"
                  >
                    <img
                      src={displayPhotoUrl}
                      alt="纸质本原图缩略图"
                      className="h-9 w-9 shrink-0 rounded-lg border border-[#dcc9a4] object-cover"
                    />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-bold text-[#182848]">
                        对照纸质原图核对
                      </div>
                      <div className="truncate text-[11px] text-[#7c6e5c]">
                        轻点可放大查看，存入后也支持单条随时修改
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={onRetakeCamera}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#decba7] bg-[#f4ead4] px-2.5 py-1 text-[11.5px] font-semibold text-[#182848] active:scale-95"
                  >
                    <Camera className="h-3.5 w-3.5 text-[#8c6426]" />
                    <span>重拍</span>
                  </button>
                </div>
              )}

              {/* 当前大类统计摘要条 */}
              {activeCategory === 'feeding' && (
                <div className="flex items-center justify-between rounded-[14px] border border-amber-200/80 bg-amber-50/70 px-3 py-1.5 text-[12px] font-semibold text-[#784b10]">
                  <span>喂养核对 · 共 {categorized.feeding.length} 顿</span>
                  <span className="font-typewriter tabular-nums">
                    奶量合计 {categorized.totalMilkMl} ml
                  </span>
                </div>
              )}

              {activeCategory === 'diaper' && (
                <div className="flex items-center justify-between rounded-[14px] border border-sky-200/80 bg-sky-50/70 px-3 py-1.5 text-[12px] font-semibold text-[#0e5a78]">
                  <span>大小便核对 · 共 {categorized.diaper.length} 条</span>
                  <span className="font-typewriter tabular-nums">
                    大便 {categorized.poopCount} 次 · 小便 {categorized.peeCount} 次
                  </span>
                </div>
              )}

              {/* 营养素大类专属：常用营养剂 & 饮水打卡核对清单（一眼看出是否补到位，未识别到的 1 键补加） */}
              {activeCategory === 'supplement' && (
                <div className="rounded-[18px] border border-violet-200/90 bg-violet-50/65 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12.5px] font-bold text-[#4c1d95]">
                      <Pill className="h-3.5 w-3.5 text-violet-600" />
                      <span>每日营养素与饮水到位核对</span>
                    </div>
                    {categorized.waterMl > 0 && (
                      <span className="font-typewriter text-[11px] font-bold text-blue-700 tabular-nums">
                        饮水 {categorized.waterMl}ml
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-violet-800/75">
                    带 ✓ 表示已从纸面识别到；如有漏识或额外补充，点一下标签即可快速补录
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {COMMON_SUPPLEMENT_PRESETS.map((preset) => {
                      const matchedCount = categorized.supplement.filter((d) =>
                        matchesSupplementPreset(d, preset)
                      ).length;
                      const isChecked = matchedCount > 0;
                      return (
                        <button
                          key={preset.name}
                          type="button"
                          onClick={() => handleQuickAddSupplementPreset(preset)}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-bold transition-all active:scale-95 ${
                            isChecked
                              ? 'border-emerald-300 bg-emerald-100 text-emerald-800 shadow-2xs'
                              : 'border-violet-200 bg-white text-[#5b4d3e] hover:border-violet-300'
                          }`}
                        >
                          {isChecked ? (
                            <Check className="h-3.5 w-3.5 stroke-[2.8] text-emerald-600" />
                          ) : (
                            <Plus className="h-3 w-3 text-violet-500" />
                          )}
                          <span>{preset.shortLabel}</span>
                          {matchedCount > 1 && (
                            <span className="font-typewriter text-[10.5px] text-emerald-700">
                              ×{matchedCount}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 当前分类下的卡片列表 */}
              {visibleDrafts.length === 0 ? (
                <div className="rounded-[20px] border border-dashed border-[#d8c49f] bg-[#fffaf0] px-4 py-6 text-center">
                  <p className="text-[13.5px] font-semibold text-[#4e4234]">
                    {activeCategory === 'feeding'
                      ? '本页暂未识别到喂养记录'
                      : activeCategory === 'diaper'
                      ? '本页暂未识别到大小便记录'
                      : '本页暂未识别到营养素或喝水记录'}
                  </p>
                  <p className="mt-1 text-[11.5px] text-[#847563]">
                    {activeCategory === 'supplement'
                      ? '可直接点上方 AD / D3 / DHA / 益生菌 / 铁剂 / 乳糖酶 / 喝水 标签一键补加'
                      : '如果纸面上有手写漏识，可点击下方按钮手动补录'}
                  </p>
                  {drafts.length === 0 && (
                    <div className="mt-3 flex justify-center gap-2">
                      <button
                        type="button"
                        onClick={onRetakeCamera}
                        className="inline-flex items-center gap-1 rounded-full bg-[#f9cf4c] px-3.5 py-1.5 text-[12.5px] font-bold text-[#182848]"
                      >
                        <Camera className="h-3.5 w-3.5" />
                        <span>重新拍照</span>
                      </button>
                      <button
                        type="button"
                        onClick={onPickAlbum}
                        className="inline-flex items-center gap-1 rounded-full border border-[#decba7] bg-[#f4ead4] px-3.5 py-1.5 text-[12.5px] font-semibold text-[#182848]"
                      >
                        <ImageIcon className="h-3.5 w-3.5" />
                        <span>相册选图</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                visibleDrafts.map((draft, idx) => {
                  const meta = PAPER_LOG_TYPE_MAP[draft.type];
                  const isNextDay = (draft.dayOffset ?? 0) > 0;
                  const draftDate = shiftYmd(importDate, draft.dayOffset ?? 0);
                  const allowedTypes = CATEGORY_TYPE_OPTIONS[activeCategory];

                  return (
                    <div
                      key={draft.id}
                      className={`rounded-[20px] border p-3 shadow-[0_4px_12px_rgba(120,90,40,0.08)] ${
                        isNextDay
                          ? 'border-indigo-200/90 bg-[#f6f8ff]'
                          : 'border-[#e3d2b1] bg-[#fffdf7]'
                      }`}
                    >
                      {/* 第 1 行：序号 + 当日/次日一键切换 + 时间选择 + 删除 */}
                      <div className="mb-2.5 flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`flex h-5.5 w-5.5 items-center justify-center rounded-full font-typewriter text-[11px] font-bold ${
                              isNextDay
                                ? 'bg-indigo-700 text-indigo-100'
                                : 'bg-[#182848] text-amber-200'
                            }`}
                          >
                            {idx + 1}
                          </span>

                          <button
                            type="button"
                            onClick={() => handleToggleRowNextDay(draft.id)}
                            title="点击在当日与次日之间切换"
                            className={`inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[11.5px] font-bold tabular-nums transition-all active:scale-95 ${
                              isNextDay
                                ? 'border-indigo-300 bg-indigo-100 text-indigo-800'
                                : 'border-[#e2d2b4] bg-[#fff5df] text-[#7c5318]'
                            }`}
                          >
                            {isNextDay && <Moon className="h-3 w-3 shrink-0" />}
                            <span>{isNextDay ? '次日' : '当日'}</span>
                            <span className="font-typewriter">
                              {draftDate.slice(5).replace('-', '.')}
                            </span>
                          </button>

                          <label className="inline-flex items-center gap-1.5 rounded-xl border border-[#e2d2b4] bg-[#f7eedc] px-2.5 py-1 text-[13px] font-bold text-[#182848]">
                            <Clock className="h-3.5 w-3.5 text-[#7a6953]" />
                            <input
                              type="time"
                              value={draft.time}
                              onChange={(e) => {
                                if (e.target.value) {
                                  handleUpdateDraft(draft.id, { time: e.target.value });
                                }
                              }}
                              className="bg-transparent font-typewriter text-[14px] font-bold text-[#182848] tabular-nums focus:outline-none"
                            />
                          </label>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleDeleteDraft(draft.id)}
                          aria-label="删除这条记录"
                          className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11.5px] font-semibold text-rose-600 transition-transform active:scale-95"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>删除</span>
                        </button>
                      </div>

                      {/* 第 2 行：仅展示当前大类相关的子类型胶囊，核对清爽不杂乱 */}
                      <div className="mb-2.5 flex flex-wrap gap-1.5">
                        {PAPER_LOG_TYPE_LIST.filter((opt) => allowedTypes.includes(opt.type)).map(
                          (opt) => {
                            const isActive = draft.type === opt.type;
                            return (
                              <button
                                key={opt.type}
                                type="button"
                                onClick={() =>
                                  handleUpdateDraft(draft.id, {
                                    type: opt.type as PaperLogItemType,
                                  })
                                }
                                className={`rounded-full border px-2.5 py-1 text-[12px] font-semibold transition-all active:scale-95 ${
                                  isActive
                                    ? `${opt.activeChipClass} shadow-xs`
                                    : 'border-[#e3d3b4] bg-[#f8f1e2] text-[#5e5142] hover:bg-[#f2e6cf]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          }
                        )}
                      </div>

                      {/* 第 3 行：营养素名称/剂量 或 奶量/时长/次数/喝水量 步进器 */}
                      {draft.type === 'supplement' ? (
                        <div className="space-y-2 rounded-2xl border border-[#ece0c7] bg-[#faf3e3] p-2.5">
                          <div className="flex flex-wrap gap-1">
                            {COMMON_SUPPLEMENT_PRESETS.filter((p) => !p.isWater).map((preset) => {
                              const active = draft.itemName === preset.name;
                              return (
                                <button
                                  key={preset.name}
                                  type="button"
                                  onClick={() =>
                                    handleUpdateDraft(draft.id, {
                                      itemName: preset.name,
                                      dosage: draft.dosage || preset.defaultDosage,
                                    })
                                  }
                                  className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-all active:scale-95 ${
                                    active
                                      ? 'border-violet-500 bg-violet-600 text-white'
                                      : 'border-[#dfd0b1] bg-white text-[#5e5142]'
                                  }`}
                                >
                                  {preset.shortLabel}
                                </button>
                              );
                            })}
                          </div>
                          <div className="grid grid-cols-[1.35fr_0.85fr] gap-2">
                            <input
                              type="text"
                              value={draft.itemName ?? ''}
                              onChange={(e) =>
                                handleUpdateDraft(draft.id, { itemName: e.target.value })
                              }
                              placeholder="营养素名称（如维生素AD）"
                              className="rounded-xl border border-[#dfd0b1] bg-white px-2.5 py-1.5 text-[13px] font-bold text-[#182848] focus:border-violet-400 focus:outline-none"
                            />
                            <input
                              type="text"
                              value={draft.dosage ?? ''}
                              onChange={(e) =>
                                handleUpdateDraft(draft.id, { dosage: e.target.value })
                              }
                              placeholder="剂量如 1粒/1袋"
                              className="rounded-xl border border-[#dfd0b1] bg-white px-2.5 py-1.5 text-[13px] font-bold text-[#182848] focus:border-violet-400 focus:outline-none"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#ece0c7] bg-[#faf3e3] px-3 py-2">
                          <span className="text-[12.5px] font-semibold text-[#5b4d3e]">
                            {draft.type === 'breast_direct'
                              ? '亲喂时长'
                              : draft.type === 'poop' || draft.type === 'pee'
                              ? '记录次数'
                              : draft.type === 'water'
                              ? '喝水量'
                              : '本次奶量'}
                          </span>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleStepValue(draft, -1)}
                              aria-label="减少数值"
                              className="flex h-7 w-7 items-center justify-center rounded-full border border-[#dcc9a4] bg-white text-[#182848] shadow-2xs active:scale-90"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>

                            <input
                              type="number"
                              inputMode="numeric"
                              min={meta.min}
                              max={meta.max}
                              value={draft.value === 0 ? '' : draft.value}
                              onChange={(e) => {
                                const raw = e.target.value;
                                if (raw === '') {
                                  handleUpdateDraft(draft.id, { value: 0 });
                                  return;
                                }
                                const parsed = parseInt(raw, 10);
                                if (Number.isFinite(parsed) && parsed >= 0) {
                                  const nextVal = Math.min(meta.max, parsed);
                                  handleUpdateDraft(draft.id, {
                                    value: nextVal,
                                    ...(draft.type === 'water' ? { dosage: `${nextVal}ml` } : {}),
                                  });
                                }
                              }}
                              onBlur={() => {
                                if (!draft.value || draft.value < meta.min) {
                                  handleUpdateDraft(draft.id, {
                                    value: meta.defaultValue,
                                    ...(draft.type === 'water'
                                      ? { dosage: `${meta.defaultValue}ml` }
                                      : {}),
                                  });
                                }
                              }}
                              className="w-[62px] rounded-xl border border-[#dfd0b1] bg-white px-2 py-1 text-center font-typewriter text-[16px] font-bold text-[#182848] tabular-nums focus:border-[#f2b830] focus:outline-none"
                            />

                            <span className="min-w-[30px] text-[12.5px] font-bold text-[#6e5f4d]">
                              {meta.unit}
                            </span>

                            <button
                              type="button"
                              onClick={() => handleStepValue(draft, 1)}
                              aria-label="增加数值"
                              className="flex h-7 w-7 items-center justify-center rounded-full border border-[#dcc9a4] bg-white text-[#182848] shadow-2xs active:scale-90"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}

                      {/* 第 4 行：备注输入 */}
                      <div className="mt-2 flex items-center gap-1.5 rounded-xl border border-[#ece0c7] bg-[#fffaf0] px-2.5 py-1.5">
                        <Pencil className="h-3.5 w-3.5 shrink-0 text-[#9c8a72]" />
                        <input
                          type="text"
                          value={draft.note ?? ''}
                          onChange={(e) => handleUpdateDraft(draft.id, { note: e.target.value })}
                          placeholder="备注（可选，如吐奶、偏稀、滴入奶中）"
                          className="w-full bg-transparent text-[13px] text-[#182848] placeholder:text-[#a89a88] focus:outline-none"
                        />
                      </div>
                    </div>
                  );
                })
              )}

              {/* 分类流转引导按钮：核对完喂养 -> 大小便 -> 营养素 */}
              {activeCategory === 'feeding' && (
                <button
                  type="button"
                  onClick={() => setActiveCategory('diaper')}
                  className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-[#decba7] bg-[#fffaf0] py-2.5 text-[13px] font-bold text-[#182848] transition-transform active:scale-98"
                >
                  <span>下一步：去核对大小便（{categorized.diaper.length} 条）</span>
                  <ArrowRight className="h-4 w-4 text-[#d97706]" />
                </button>
              )}

              {activeCategory === 'diaper' && (
                <button
                  type="button"
                  onClick={() => setActiveCategory('supplement')}
                  className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-[#decba7] bg-[#fffaf0] py-2.5 text-[13px] font-bold text-[#182848] transition-transform active:scale-98"
                >
                  <span>下一步：去核对营养素与饮水（{categorized.supplement.length} 条）</span>
                  <ArrowRight className="h-4 w-4 text-[#7c3aed]" />
                </button>
              )}
            </div>

            {/* 底部固定按钮栏：当前分类补录 + 确认全部存入 */}
            <div className="shrink-0 space-y-2 border-t border-[#e7d8bc] bg-[#f8efe0] px-4 pb-[max(env(safe-area-inset-bottom,16px),18px)] pt-3">
              <button
                type="button"
                onClick={() => handleAddManualDraft(activeCategory)}
                className="flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-[15px] border border-dashed border-[#c7b089] bg-[#fffaf0] px-3 py-1.5 text-[13px] font-semibold text-[#182848] transition-transform active:scale-98"
              >
                <Plus className="h-4 w-4 text-[#d97706]" />
                <span>{manualAddLabel}</span>
              </button>

              <button
                type="button"
                disabled={drafts.length === 0}
                onClick={handleConfirmSave}
                className="flex min-h-[48px] w-full flex-col items-center justify-center rounded-[18px] border-2 border-[#fff2b8] bg-gradient-to-b from-[#fde074] via-[#f9ca44] to-[#f1b429] px-5 py-2 text-[#182848] shadow-[0_8px_20px_rgba(244,189,54,0.4)] transition-transform hover:brightness-105 active:scale-[0.98] disabled:opacity-45"
              >
                <span className="inline-flex items-center gap-1.5 text-[15px] font-bold leading-tight">
                  <Check className="h-4.5 w-4.5 stroke-[2.8]" />
                  <span>确认全部存入（共 {drafts.length} 条）</span>
                </span>
                <span className="mt-0.5 text-[10.5px] font-semibold text-[#5b4312]">
                  喂养 {categorized.feeding.length} · 大小便 {categorized.diaper.length} · 营养素与水{' '}
                  {categorized.supplement.length}
                </span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* 全屏放大查看原图 */}
      {zoomPhoto && displayPhotoUrl && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/88 p-4 backdrop-blur-xs"
          onClick={(e) => {
            e.stopPropagation();
            setZoomPhoto(false);
          }}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setZoomPhoto(false);
            }}
            aria-label="关闭原图预览"
            className="absolute right-4 top-[var(--header-top-pad,calc(env(safe-area-inset-top,0px)+20px))] flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-md active:scale-90"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={displayPhotoUrl}
            alt="纸质喂养本原图"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[82vh] max-w-full rounded-2xl border border-white/15 object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
};
