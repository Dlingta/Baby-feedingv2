import React, { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Minus,
  Pencil,
  Plus,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import { FeedingRecord } from '../types/planet';
import { COMMON_SUPPLEMENT_PRESETS, shiftYmdDate } from '../utils/paperLogParser';

type EditFeedingKind =
  | 'formula'
  | 'breast_bottle'
  | 'breast_direct'
  | 'poop'
  | 'pee'
  | 'solids'
  | 'supplement';

interface KindOption {
  kind: EditFeedingKind;
  label: string;
  activeClass: string;
  unit?: string;
  defaultValue?: number;
  min?: number;
  max?: number;
  step?: number;
}

const KIND_OPTIONS: KindOption[] = [
  {
    kind: 'formula',
    label: '配方奶',
    activeClass: 'bg-gradient-to-b from-[#fde074] to-[#f4bd36] text-[#182848] border-[#e8a81c]',
    unit: 'ml',
    defaultValue: 120,
    min: 5,
    max: 450,
    step: 10,
  },
  {
    kind: 'breast_bottle',
    label: '瓶喂母乳',
    activeClass: 'bg-[#38bdf8] text-white border-[#0284c7]',
    unit: 'ml',
    defaultValue: 100,
    min: 5,
    max: 450,
    step: 10,
  },
  {
    kind: 'breast_direct',
    label: '亲喂',
    activeClass: 'bg-[#ec4899] text-white border-[#be185d]',
    unit: '分钟',
    defaultValue: 15,
    min: 1,
    max: 90,
    step: 5,
  },
  {
    kind: 'poop',
    label: '大便',
    activeClass: 'bg-[#b45309] text-white border-[#92400e]',
    unit: '次',
    defaultValue: 1,
    min: 1,
    max: 15,
    step: 1,
  },
  {
    kind: 'pee',
    label: '小便',
    activeClass: 'bg-[#0891b2] text-white border-[#0e7490]',
    unit: '次',
    defaultValue: 1,
    min: 1,
    max: 20,
    step: 1,
  },
  {
    kind: 'solids',
    label: '辅食',
    activeClass: 'bg-[#65a30d] text-white border-[#4d7c0f]',
  },
  {
    kind: 'supplement',
    label: '营养品',
    activeClass: 'bg-[#7c3aed] text-white border-[#6d28d9]',
  },
];

const KIND_MAP: Record<EditFeedingKind, KindOption> = KIND_OPTIONS.reduce(
  (acc, item) => {
    acc[item.kind] = item;
    return acc;
  },
  {} as Record<EditFeedingKind, KindOption>
);

function inferEditKind(record: FeedingRecord): EditFeedingKind {
  if (record.type === 'breast') {
    return record.amountMl && record.amountMl > 0 ? 'breast_bottle' : 'breast_direct';
  }
  return record.type;
}

interface FeedingEditSheetProps {
  record: FeedingRecord | null;
  referencePhotoUrl?: string | null;
  recorders: string[];
  onClose: () => void;
  onSave: (updated: FeedingRecord) => void;
  onDelete: (id: string) => void;
}

export const FeedingEditSheet: React.FC<FeedingEditSheetProps> = ({
  record,
  referencePhotoUrl,
  recorders,
  onClose,
  onSave,
  onDelete,
}) => {
  const [date, setDate] = useState('');
  const [time, setTime] = useState('08:00');
  const [kind, setKind] = useState<EditFeedingKind>('formula');
  const [numValue, setNumValue] = useState<number>(120);
  const [breastSide, setBreastSide] = useState<'left' | 'right' | 'both'>('both');
  const [foodName, setFoodName] = useState('');
  const [foodAmount, setFoodAmount] = useState('');
  const [recorder, setRecorder] = useState('妈妈');
  const [note, setNote] = useState('');
  const [zoomPhoto, setZoomPhoto] = useState(false);

  useEffect(() => {
    if (!record) {
      setZoomPhoto(false);
      return;
    }
    const inferred = inferEditKind(record);
    setDate(record.date);
    setTime(record.time || '08:00');
    setKind(inferred);
    if (inferred === 'formula') {
      setNumValue(record.amountMl ?? 120);
    } else if (inferred === 'breast_bottle') {
      setNumValue(record.amountMl ?? 100);
    } else if (inferred === 'breast_direct') {
      setNumValue(record.durationMin ?? 15);
    } else if (inferred === 'poop' || inferred === 'pee') {
      setNumValue(record.count ?? 1);
    } else {
      setNumValue(120);
    }
    setBreastSide(record.breastSide || 'both');
    setFoodName(record.foodName || (inferred === 'supplement' ? '维生素AD' : '菠菜泥'));
    setFoodAmount(record.foodAmount || (inferred === 'supplement' ? '1粒' : '30g'));
    setRecorder(record.recorder || recorders[0] || '妈妈');
    setNote(record.note || '');
    setZoomPhoto(false);
  }, [record, recorders]);

  if (!record) return null;

  const meta = KIND_MAP[kind];
  const isFoodKind = kind === 'solids' || kind === 'supplement';
  const photoToShow = record.photoUrl || referencePhotoUrl || null;
  const recorderOptions = Array.from(
    new Set([...(recorders || []), recorder].filter((r) => Boolean(r && r.trim())))
  );

  const handleSelectKind = (nextKind: EditFeedingKind) => {
    if (nextKind === kind) return;
    const prevUnit = KIND_MAP[kind].unit;
    const nextMeta = KIND_MAP[nextKind];
    setKind(nextKind);
    if (nextMeta.unit && nextMeta.unit !== prevUnit && nextMeta.defaultValue !== undefined) {
      setNumValue(nextMeta.defaultValue);
    }
    if (nextKind === 'solids' && !foodName.trim()) {
      setFoodName('菠菜泥');
      setFoodAmount('30g');
    } else if (nextKind === 'supplement' && !foodName.trim()) {
      setFoodName('维生素AD');
      setFoodAmount('1粒');
    }
  };

  const handleStep = (delta: number) => {
    if (!meta.step || meta.min === undefined || meta.max === undefined) return;
    setNumValue((prev) => Math.min(meta.max!, Math.max(meta.min!, (prev || 0) + delta * meta.step!)));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : record.date;
    const safeTime = /^\d{2}:\d{2}$/.test(time) ? time : record.time;
    const trimmedNote = note.trim() || undefined;

    const base: FeedingRecord = {
      id: record.id,
      date: safeDate,
      time: safeTime,
      type: 'formula',
      recorder: recorder || '妈妈',
      note: trimmedNote,
      photoUrl: record.photoUrl,
      updatedAt: new Date().toISOString(),
    };

    if (kind === 'formula') {
      onSave({
        ...base,
        type: 'formula',
        amountMl: Math.max(1, Math.round(numValue || 120)),
      });
      return;
    }

    if (kind === 'breast_bottle') {
      onSave({
        ...base,
        type: 'breast',
        amountMl: Math.max(1, Math.round(numValue || 100)),
      });
      return;
    }

    if (kind === 'breast_direct') {
      onSave({
        ...base,
        type: 'breast',
        breastSide,
        durationMin: Math.max(1, Math.round(numValue || 15)),
      });
      return;
    }

    if (kind === 'poop' || kind === 'pee') {
      onSave({
        ...base,
        type: kind,
        count: Math.max(1, Math.round(numValue || 1)),
      });
      return;
    }

    onSave({
      ...base,
      type: kind,
      foodName: foodName.trim() || (kind === 'supplement' ? '维生素AD' : '米粉'),
      foodAmount: foodAmount.trim() || (kind === 'supplement' ? '1粒' : '30g'),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#040a1d]/76 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="修改喂养记录"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88dvh] w-full max-w-[480px] flex-col overflow-hidden rounded-t-[28px] border-t-2 border-amber-200/50 bg-[#fbf4e4] text-[#182848] shadow-[0_-18px_50px_rgba(3,8,24,0.65)]"
      >
        {/* 顶部星空标题栏 */}
        <div className="relative shrink-0 bg-gradient-to-b from-[#11234f] to-[#1a3166] px-4 pb-3.5 pt-2.5 text-amber-50">
          <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-white/30" aria-hidden="true" />
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-300/20 text-amber-200">
                <Pencil className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-[16px] font-bold tracking-wide text-[#fff8e7]">
                  修改这条喂养记录
                </h2>
                <p className="truncate text-[11px] text-indigo-100/80">
                  可调整日期、时间、类型、奶量或备注，保存后自动同步云端
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭修改弹窗"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/12 text-amber-100 transition-transform hover:bg-white/20 active:scale-90"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* 内容编辑区 */}
        <div className="flex-1 space-y-3 overflow-y-auto px-4 pb-4 pt-3.5">
          {/* 若当天留有纸质记录本原图，方便直接点开放大核对 */}
          {photoToShow && (
            <button
              type="button"
              onClick={() => setZoomPhoto(true)}
              className="flex w-full items-center justify-between gap-2.5 rounded-[16px] border border-[#e3d2b1] bg-[#fffaf0] px-3 py-2 text-left transition-transform active:scale-[0.99]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <img
                  src={photoToShow}
                  alt="当天纸质记录本原图"
                  className="h-9 w-9 shrink-0 rounded-lg border border-[#dcc9a4] object-cover"
                />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-bold text-[#182848]">
                    对照当天纸质原图核对
                  </div>
                  <div className="truncate text-[11px] text-[#7c6e5c]">
                    轻点可全屏放大查看原始手写记录
                  </div>
                </div>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#decba7] bg-[#f4ead4] px-2.5 py-1 text-[11px] font-semibold text-[#182848]">
                <ZoomIn className="h-3 w-3 text-[#8c6426]" />
                <span>放大</span>
              </span>
            </button>
          )}

          {/* 日期 + 时间行 */}
          <div className="grid grid-cols-[1.25fr_0.95fr] gap-2">
            <div className="rounded-[18px] border border-[#e3d2b1] bg-[#fffdf7] px-2.5 py-2">
              <div className="mb-1 flex items-center gap-1 text-[11.5px] font-bold text-[#6e5f4d]">
                <Calendar className="h-3.5 w-3.5 text-[#d97706]" />
                <span>归属日期</span>
              </div>
              <div className="flex items-center justify-between gap-0.5 rounded-xl border border-[#e2d2b4] bg-[#f7eedc] px-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setDate((d) => shiftYmdDate(d, -1))}
                  aria-label="前一天"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-[#5b4d3e] hover:bg-white/60 active:scale-90"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <label className="relative cursor-pointer px-0.5 font-typewriter text-[13px] font-bold text-[#182848] tabular-nums">
                  <span>{date.replace(/-/g, '.')}</span>
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => {
                      if (e.target.value) setDate(e.target.value);
                    }}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setDate((d) => shiftYmdDate(d, 1))}
                  aria-label="后一天"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-[#5b4d3e] hover:bg-white/60 active:scale-90"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="rounded-[18px] border border-[#e3d2b1] bg-[#fffdf7] px-2.5 py-2">
              <div className="mb-1 flex items-center gap-1 text-[11.5px] font-bold text-[#6e5f4d]">
                <Clock className="h-3.5 w-3.5 text-[#d97706]" />
                <span>记录时间</span>
              </div>
              <label className="flex h-[34px] items-center justify-center rounded-xl border border-[#e2d2b4] bg-[#f7eedc] px-2">
                <input
                  type="time"
                  value={time}
                  onChange={(e) => {
                    if (e.target.value) setTime(e.target.value);
                  }}
                  required
                  className="w-full bg-transparent text-center font-typewriter text-[14.5px] font-bold text-[#182848] tabular-nums focus:outline-none"
                />
              </label>
            </div>
          </div>

          {/* 类型切换胶囊 */}
          <div className="rounded-[18px] border border-[#e3d2b1] bg-[#fffdf7] p-3">
            <div className="mb-2 text-[12px] font-bold text-[#5b4d3e]">记录类型</div>
            <div className="flex flex-wrap gap-1.5">
              {KIND_OPTIONS.map((opt) => {
                const isActive = kind === opt.kind;
                return (
                  <button
                    key={opt.kind}
                    type="button"
                    onClick={() => handleSelectKind(opt.kind)}
                    className={`rounded-full border px-2.5 py-1 text-[12px] font-semibold transition-all active:scale-95 ${
                      isActive
                        ? `${opt.activeClass} shadow-xs`
                        : 'border-[#e3d3b4] bg-[#f8f1e2] text-[#5e5142] hover:bg-[#f2e6cf]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* 亲喂左右侧选择 */}
            {kind === 'breast_direct' && (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#ece0c7] bg-[#faf3e3] px-3 py-1.5">
                <span className="text-[12px] font-semibold text-[#5b4d3e]">亲喂侧别</span>
                <div className="flex items-center gap-1">
                  {[
                    { id: 'left' as const, label: '左侧' },
                    { id: 'both' as const, label: '双侧' },
                    { id: 'right' as const, label: '右侧' },
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setBreastSide(s.id)}
                      className={`rounded-lg px-2.5 py-1 text-[11.5px] font-bold ${
                        breastSide === s.id
                          ? 'bg-[#ec4899] text-white'
                          : 'bg-white text-[#6d6256] border border-[#e2d2b4]'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 数值步进器 或 辅食/营养品输入框 */}
            {isFoodKind ? (
              <div className="mt-2.5 space-y-2">
                {kind === 'supplement' && (
                  <div className="flex flex-wrap gap-1.5">
                    {COMMON_SUPPLEMENT_PRESETS.map((preset) => {
                      const active = foodName === preset.name;
                      return (
                        <button
                          key={preset.name}
                          type="button"
                          onClick={() => {
                            setFoodName(preset.name);
                            setFoodAmount(preset.defaultDosage);
                          }}
                          className={`rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold transition-all active:scale-95 ${
                            active
                              ? 'border-violet-500 bg-violet-600 text-white'
                              : 'border-[#dfd0b1] bg-[#faf3e3] text-[#5e5142]'
                          }`}
                        >
                          {preset.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="grid grid-cols-[1.3fr_0.9fr] gap-2">
                  <input
                    type="text"
                    value={foodName}
                    onChange={(e) => setFoodName(e.target.value)}
                    placeholder={kind === 'supplement' ? '营养素名称（如维生素AD）' : '辅食名称'}
                    className="rounded-xl border border-[#dfd0b1] bg-[#faf3e3] px-3 py-2 text-[13.5px] font-semibold text-[#182848] focus:border-[#f2b830] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={foodAmount}
                    onChange={(e) => setFoodAmount(e.target.value)}
                    placeholder={kind === 'supplement' ? '如 1粒/1袋/20ml' : '如 30g'}
                    className="rounded-xl border border-[#dfd0b1] bg-[#faf3e3] px-3 py-2 text-[13.5px] font-semibold text-[#182848] focus:border-[#f2b830] focus:outline-none"
                  />
                </div>
              </div>
            ) : (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-2xl border border-[#ece0c7] bg-[#faf3e3] px-3 py-2">
                <span className="text-[12.5px] font-semibold text-[#5b4d3e]">
                  {kind === 'breast_direct'
                    ? '亲喂时长'
                    : kind === 'poop' || kind === 'pee'
                    ? '记录次数'
                    : '本次奶量'}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleStep(-1)}
                    aria-label="减少数值"
                    className="flex h-8 w-8 items-center justify-center rounded-full border border-[#dcc9a4] bg-white text-[#182848] shadow-2xs active:scale-90"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={meta.min}
                    max={meta.max}
                    value={numValue === 0 ? '' : numValue}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '') {
                        setNumValue(0);
                        return;
                      }
                      const parsed = parseInt(raw, 10);
                      if (Number.isFinite(parsed) && parsed >= 0) {
                        setNumValue(Math.min(meta.max ?? 450, parsed));
                      }
                    }}
                    onBlur={() => {
                      if (!numValue || (meta.min !== undefined && numValue < meta.min)) {
                        setNumValue(meta.defaultValue ?? 1);
                      }
                    }}
                    className="w-[68px] rounded-xl border border-[#dfd0b1] bg-white px-2 py-1 text-center font-typewriter text-[16px] font-bold text-[#182848] tabular-nums focus:border-[#f2b830] focus:outline-none"
                  />
                  <span className="min-w-[30px] text-[12.5px] font-bold text-[#6e5f4d]">
                    {meta.unit}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleStep(1)}
                    aria-label="增加数值"
                    className="flex h-8 w-8 items-center justify-center rounded-full border border-[#dcc9a4] bg-white text-[#182848] shadow-2xs active:scale-90"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 喂养人与备注 */}
          <div className="space-y-2.5 rounded-[18px] border border-[#e3d2b1] bg-[#fffdf7] p-3">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-[12px] font-bold text-[#5b4d3e]">喂养人</span>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                {recorderOptions.map((rec) => {
                  const active = recorder === rec;
                  return (
                    <button
                      key={rec}
                      type="button"
                      onClick={() => setRecorder(rec)}
                      className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold transition-all active:scale-95 ${
                        active
                          ? 'border-[#e0a82e] bg-[#fde074] text-[#182848]'
                          : 'border-[#e0d2b8] bg-[#faf2e1] text-[#6d6256]'
                      }`}
                    >
                      {rec}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-1.5 rounded-xl border border-[#ece0c7] bg-[#fffaf0] px-2.5 py-1.5">
              <Pencil className="h-3.5 w-3.5 shrink-0 text-[#9c8a72]" />
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="备注（可选，如吐奶、偏稀）"
                className="w-full bg-transparent text-[13px] text-[#182848] placeholder:text-[#a89a88] focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* 底部操作栏：删除 + 保存修改 */}
        <div className="flex shrink-0 items-center gap-2.5 border-t border-[#e7d8bc] bg-[#f8efe0] px-4 pb-[max(env(safe-area-inset-bottom,16px),18px)] pt-3">
          <button
            type="button"
            onClick={() => {
              onDelete(record.id);
              onClose();
            }}
            className="flex min-h-[46px] shrink-0 items-center justify-center gap-1 rounded-[16px] border border-rose-200 bg-rose-50 px-4 py-2.5 text-[13.5px] font-semibold text-rose-600 transition-transform active:scale-95"
          >
            <Trash2 className="h-4 w-4" />
            <span>删除</span>
          </button>

          <button
            type="submit"
            className="flex min-h-[46px] flex-1 items-center justify-center gap-1.5 rounded-[18px] border-2 border-[#fff2b8] bg-gradient-to-b from-[#fde074] via-[#f9ca44] to-[#f1b429] px-5 py-2.5 text-[15px] font-bold text-[#182848] shadow-[0_8px_20px_rgba(244,189,54,0.38)] transition-transform hover:brightness-105 active:scale-[0.98]"
          >
            <Check className="h-4.5 w-4.5 stroke-[2.8]" />
            <span>保存修改</span>
          </button>
        </div>
      </form>

      {/* 全屏放大查看原图 */}
      {zoomPhoto && photoToShow && (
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
            src={photoToShow}
            alt="纸质喂养本原图"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[82vh] max-w-full rounded-2xl border border-white/15 object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
};
