import React, { useEffect, useState } from 'react';
import { Cloud, KeyRound, Sparkles, X } from 'lucide-react';
import { getSupabaseEnvDiagnostics } from '../lib/supabaseSync';

interface FamilyCodeModalProps {
  open: boolean;
  initialCode?: string;
  supabaseConfigured: boolean;
  isSubmitting?: boolean;
  errorText?: string | null;
  allowSkip?: boolean;
  onConfirm: (code: string) => Promise<void> | void;
  onSkip?: () => void;
}

export const FamilyCodeModal: React.FC<FamilyCodeModalProps> = ({
  open,
  initialCode = '',
  supabaseConfigured,
  isSubmitting = false,
  errorText = null,
  allowSkip = true,
  onConfirm,
  onSkip,
}) => {
  const [code, setCode] = useState(initialCode);
  const [localError, setLocalError] = useState<string | null>(null);
  const envDiagnostics = getSupabaseEnvDiagnostics();

  useEffect(() => {
    if (open) {
      setCode(initialCode);
      setLocalError(null);
    }
  }, [open, initialCode]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) {
      setLocalError('请输入你们家的专属暗号');
      return;
    }
    if (trimmed.length < 2) {
      setLocalError('暗号请至少输入 2 个字符，方便辨识也不易撞车');
      return;
    }
    setLocalError(null);
    await onConfirm(trimmed);
  };

  const displayError = localError || errorText;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="设置家庭暗号"
      className="absolute inset-0 z-[70] flex items-center justify-center bg-[#040a1d]/76 px-4 backdrop-blur-[3px]"
    >
      <div className="paper-card relative w-full max-w-[348px] p-5 text-[#2d251e] shadow-[0_24px_60px_rgba(2,6,20,0.68)]">
        {allowSkip && onSkip && (
          <button
            type="button"
            onClick={onSkip}
            aria-label="暂不设置"
            className="absolute right-3.5 top-3.5 flex h-8 w-8 items-center justify-center rounded-full text-[#8b7a66] transition-colors hover:bg-[#efe3cb] hover:text-[#2d251e]"
          >
            <X className="h-4 w-4" />
          </button>
        )}

        <div className="flex items-center gap-2.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-amber-300/70 bg-gradient-to-br from-[#fff2b2] to-[#fbd363] text-[#241b09] shadow-xs">
            <KeyRound className="h-5 w-5" />
          </div>
          <div className="min-w-0 pr-6">
            <h2 className="typo-section-title text-[#1e2c4a]">设置家庭暗号</h2>
            <p className="mt-0.5 text-[11.5px] text-[#786858]">
              多台手机输入同一暗号，自动云端同步
            </p>
          </div>
        </div>

        <p className="mt-3 rounded-xl border border-[#e6d7be] bg-[#faf3e4]/85 px-3 py-2.5 text-[12px] leading-relaxed text-[#5e5143]">
          给小漫游者的手帐起一个专属暗号（例如宝宝小名+年份）。爸爸妈妈各自的手机输入同一个暗号后，喂养、日记、成长与疫苗记录都会实时同步。
        </p>

        <form onSubmit={handleSubmit} className="mt-3.5 space-y-3">
          <label className="block">
            <span className="flex items-center gap-1 text-xs font-semibold text-[#5e5143]">
              <Sparkles className="h-3.5 w-3.5 text-amber-600" />
              <span>自定义家庭暗号</span>
            </span>
            <input
              type="text"
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                if (localError) setLocalError(null);
              }}
              placeholder="例如：小团子2026 或 5201314"
              maxLength={40}
              autoFocus
              disabled={isSubmitting}
              className="mt-1.5 w-full rounded-xl border-2 border-[#d9c5a3] bg-white px-3.5 py-2.5 text-sm font-semibold text-[#1e2c4a] outline-none transition-colors focus:border-[#d6a335] disabled:opacity-60"
            />
          </label>

          {displayError && (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {displayError}
            </p>
          )}

          {!supabaseConfigured && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 text-[11px] leading-relaxed text-amber-900 space-y-1">
              <p className="flex items-start gap-1.5">
                <Cloud className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                <span>
                  检测到当前尚未配置云端环境变量，暗号将先保存在本机，配置好 Supabase 后会自动连接同步。
                </span>
              </p>
              <p className="font-typewriter text-[10.5px] text-amber-800 pl-5">
                URL是否为空: {String(envDiagnostics.isUrlEmpty)} ｜ KEY是否为空:{' '}
                {String(envDiagnostics.isKeyEmpty)}
              </p>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-[20px] bg-gradient-to-b from-[#ffe25e] via-[#facc34] to-[#f1a819] px-4 typo-cta text-[#241b09] shadow-[0_6px_18px_rgba(244,179,30,0.36)] transition-transform hover:brightness-105 active:scale-[0.98] disabled:opacity-60"
          >
            <Cloud className="h-4 w-4" />
            <span>{isSubmitting ? '正在连接家庭云空间…' : '开启云端同步'}</span>
          </button>

          {allowSkip && onSkip && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onSkip}
              className="w-full py-1.5 text-center text-xs font-medium text-[#7c6e5f] underline-offset-2 hover:text-[#2d251e] hover:underline"
            >
              稍后在「设置」里填写，先在本机使用
            </button>
          )}
        </form>
      </div>
    </div>
  );
};
