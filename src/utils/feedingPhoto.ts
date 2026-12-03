import {
  applyCrossMidnightRollover,
  PaperLogDraft,
  PaperLogItemType,
} from './paperLogParser';

export interface ProcessedFeedingPhoto {
  /** Compact JPEG data URL suitable for local preview and persisting in localStorage */
  previewDataUrl: string;
  /** Compressed JPEG Base64 (longest edge <= 1280px, quality 0.8) ready for /api/recognize */
  recognizeDataUrl: string;
  /** Real capture time (HH:mm) parsed from JPEG EXIF DateTimeOriginal if present */
  exifTime: string | null;
}

interface ApiRecognizedItem {
  date?: unknown;
  dayOffset?: unknown;
  time?: unknown;
  type?: unknown;
  amountMl?: unknown;
  durationMin?: unknown;
  count?: unknown;
  itemName?: unknown;
  dosage?: unknown;
  note?: unknown;
}

export interface RecognizeFeedingPhotoResult {
  drafts: PaperLogDraft[];
  /** Date recognized from the paper log (YYYY-MM-DD), or null if no date was written */
  detectedDate: string | null;
}

const VALID_TYPES = new Set<PaperLogItemType>([
  'formula',
  'breast_bottle',
  'breast_direct',
  'poop',
  'pee',
  'supplement',
  'water',
]);

/**
 * Extracts HH:mm from a JPEG file's EXIF DateTimeOriginal / DateTime tag (if present).
 * Pure client-side binary scan of the first 128 KB; returns null if unavailable.
 */
export async function extractExifTimeFromFile(file: File): Promise<string | null> {
  try {
    const slice = file.slice(0, 131072);
    const buffer = await slice.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let text = '';
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      text += c >= 32 && c <= 126 ? String.fromCharCode(c) : ' ';
    }
    const matches = text.match(
      /\b(20\d{2}):(0[1-9]|1[0-2]):(0[1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):([0-5]\d):([0-5]\d)\b/g
    );
    if (!matches || matches.length === 0) return null;
    const chosen = matches[matches.length > 1 ? 1 : 0];
    const timePart = chosen.split(' ')[1];
    return timePart ? timePart.slice(0, 5) : null;
  } catch {
    return null;
  }
}

const MAX_RECOGNIZE_DATA_URL_CHARS = 3_200_000; // ~2.4 MB binary, safely below Vercel 4.5 MB body & Zhipu 5 MB limits
const MAX_STORAGE_PREVIEW_CHARS = 320_000; // ~240 KB binary, crisp for zooming while lightweight for sharded sync

function renderToJpeg(img: HTMLImageElement, maxDim: number, quality: number): string {
  const natW = img.naturalWidth || img.width || 1;
  const natH = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器画布初始化失败');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

function renderAdaptiveJpeg(
  img: HTMLImageElement,
  tiers: ReadonlyArray<[number, number]>,
  maxChars: number
): string {
  let last = '';
  for (const [maxDim, quality] of tiers) {
    last = renderToJpeg(img, maxDim, quality);
    if (last.length <= maxChars) {
      return last;
    }
  }
  return last;
}

/**
 * Prepares a photographed feeding log via Canvas:
 * - recognizeDataUrl: high-res up to 2048px (quality 0.92) for crisp handwritten OCR via /api/recognize
 * - previewDataUrl: clear 1280px JPEG (<= ~240 KB) for saved feeding-log reference & sharded cloud sync
 */
export async function processFeedingPhotoFile(file: File): Promise<ProcessedFeedingPhoto> {
  const exifTime = await extractExifTimeFromFile(file);
  const objectUrl = URL.createObjectURL(file);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取所选照片，请重新拍照或换一张图片'));
      el.src = objectUrl;
    });

    const recognizeDataUrl = renderAdaptiveJpeg(
      img,
      [
        [2048, 0.92],
        [1800, 0.88],
        [1600, 0.85],
        [1400, 0.82],
      ],
      MAX_RECOGNIZE_DATA_URL_CHARS
    );

    const previewDataUrl = renderAdaptiveJpeg(
      img,
      [
        [1280, 0.82],
        [1080, 0.76],
        [960, 0.72],
      ],
      MAX_STORAGE_PREVIEW_CHARS
    );

    return {
      previewDataUrl,
      recognizeDataUrl,
      exifTime,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function normalizeTimeStr(raw: unknown, fallbackTime: string): string {
  if (typeof raw !== 'string') return fallbackTime;
  const cleaned = raw.trim().replace(/[：.点时]/g, ':').replace(/分/g, '');
  const m = cleaned.match(/^(\d{1,2}):(\d{1,2})/);
  if (!m) return fallbackTime;
  const hh = Math.min(23, Math.max(0, parseInt(m[1], 10) || 0));
  const mm = Math.min(59, Math.max(0, parseInt(m[2], 10) || 0));
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function toSafeNum(raw: unknown, fallback: number, min: number, max: number): number {
  const num = typeof raw === 'number' ? raw : parseFloat(String(raw ?? '').replace(/[^\d.]/g, ''));
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * Calls the Vercel Serverless Function (/api/recognize) with the compressed JPEG Base64 image.
 * API key stays strictly on the server (process.env.ZHIPU_API_KEY).
 */
export async function recognizeFeedingPhotoViaApi(
  recognizeDataUrl: string,
  fallbackTime: string,
  referenceDate?: string
): Promise<RecognizeFeedingPhotoResult> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 50_000);

  try {
    const resp = await fetch('/api/recognize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        image: recognizeDataUrl,
        referenceDate,
      }),
      signal: controller.signal,
    });

    const rawText = await resp.text();
    let payload: unknown = null;
    try {
      payload = rawText ? JSON.parse(rawText) : null;
    } catch {
      payload = null;
    }

    if (!resp.ok) {
      const serverErr =
        payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
          ? (payload as { error: string }).error
          : `识别请求失败（HTTP ${resp.status}），请检查 Vercel 环境变量 ZHIPU_API_KEY 或网络后重试`;
      throw new Error(serverErr);
    }

    const list: ApiRecognizedItem[] = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as { records?: unknown }).records)
      ? ((payload as { records: ApiRecognizedItem[] }).records)
      : [];

    const batchTs = Date.now();
    const drafts: PaperLogDraft[] = [];
    let detectedDate: string | null = null;

    list.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rawType = typeof item.type === 'string' ? item.type.trim() : '';
      if (!VALID_TYPES.has(rawType as PaperLogItemType)) return;
      const type = rawType as PaperLogItemType;
      const itemDate =
        typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date.trim())
          ? item.date.trim()
          : undefined;
      if (itemDate && !detectedDate) {
        detectedDate = itemDate;
      }
      const time = normalizeTimeStr(item.time, fallbackTime);
      const note = typeof item.note === 'string' ? item.note.trim().slice(0, 80) : '';

      let value = 1;
      let itemName: string | undefined;
      let dosage: string | undefined;

      if (type === 'formula') {
        value = toSafeNum(item.amountMl, 120, 10, 450);
      } else if (type === 'breast_bottle') {
        value = toSafeNum(item.amountMl, 100, 10, 450);
      } else if (type === 'breast_direct') {
        value = toSafeNum(item.durationMin, 15, 1, 90);
      } else if (type === 'water') {
        value = toSafeNum(item.amountMl, 20, 5, 300);
        itemName = '饮水';
        dosage = `${value}ml`;
      } else if (type === 'supplement') {
        value = toSafeNum(item.count, 1, 1, 10);
        itemName =
          typeof item.itemName === 'string' && item.itemName.trim()
            ? item.itemName.trim().slice(0, 24)
            : '维生素AD';
        dosage =
          typeof item.dosage === 'string' && item.dosage.trim()
            ? item.dosage.trim().slice(0, 20)
            : '1次';
      } else {
        value = toSafeNum(item.count, 1, 1, 20);
      }

      const rawDayOffset =
        typeof item.dayOffset === 'number' && Number.isInteger(item.dayOffset)
          ? Math.max(0, Math.min(2, item.dayOffset))
          : undefined;

      drafts.push({
        id: `ai-paper-${batchTs}-${idx}`,
        date: itemDate,
        dayOffset: rawDayOffset,
        time,
        type,
        value,
        itemName,
        dosage,
        note,
      });
    });

    // 若后端已给出明确 dayOffset，保留后端分组；否则由前端兜底推断跨凌晨
    const hasServerOffsets = drafts.some((d) => typeof d.dayOffset === 'number');
    const normalizedDrafts = hasServerOffsets
      ? drafts.map((d) => ({ ...d, dayOffset: d.dayOffset ?? 0 }))
      : applyCrossMidnightRollover(drafts, detectedDate);

    return { drafts: normalizedDrafts, detectedDate };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('识别超时了，请检查网络或重新拍一张清晰一点的照片');
    }
    throw err instanceof Error ? err : new Error('拍照识别失败，请稍后重试');
  } finally {
    window.clearTimeout(timeoutId);
  }
}
