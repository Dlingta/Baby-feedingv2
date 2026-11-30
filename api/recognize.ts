import type { IncomingMessage, ServerResponse } from 'node:http';

const ZHIPU_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const ZHIPU_MODEL = 'glm-4v-flash';
const MAX_IMAGE_DATA_URL_LENGTH = 6 * 1024 * 1024; // ~4.5 MB binary after base64

const VALID_TYPES = new Set([
  'formula',
  'breast_bottle',
  'breast_direct',
  'poop',
  'pee',
  'supplement',
  'water',
] as const);

type RecognizedRecordType =
  | 'formula'
  | 'breast_bottle'
  | 'breast_direct'
  | 'poop'
  | 'pee'
  | 'supplement'
  | 'water';

export interface RecognizedPaperRecord {
  date: string | null;
  dayOffset: number;
  time: string;
  type: RecognizedRecordType;
  amountMl: number | null;
  durationMin: number | null;
  count: number | null;
  itemName: string | null;
  dosage: string | null;
  note: string;
}

function getDefaultReferenceDate(): string {
  // Default to Asia/Shanghai (UTC+8) date string YYYY-MM-DD
  const nowUtc8 = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const y = nowUtc8.getUTCFullYear();
  const m = String(nowUtc8.getUTCMonth() + 1).padStart(2, '0');
  const d = String(nowUtc8.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftYmd(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const ry = dt.getUTCFullYear();
  const rm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const rd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ry}-${rm}-${rd}`;
}

function diffDaysYmd(baseDate: string, targetDate: string): number {
  const [by, bm, bd] = baseDate.split('-').map((n) => parseInt(n, 10));
  const [ty, tm, td] = targetDate.split('-').map((n) => parseInt(n, 10));
  const ms = Date.UTC(ty, tm - 1, td) - Date.UTC(by, bm - 1, bd);
  return Math.round(ms / 86_400_000);
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10));
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function buildRecognitionPrompt(referenceDate: string): string {
  const refYear = referenceDate.slice(0, 4);
  return `请仔细识别图片中保姆或家人手写的纸质宝宝喂养记录，按纸面上从上到下的书写顺序，完整提取三大类事件：①喂养（配方奶/母乳/亲喂）、②大小便（大便/小便）、③营养素与饮水（AD/D3/DHA/益生菌/铁剂/乳糖酶/喝水等）。如果同一行同时写了喂奶、大小便或营养剂（例如“9:00 配方120 + 乳糖酶 + 尿”），请拆分成多条独立记录。

【日期与跨凌晨规则（非常重要）】
1. 请务必先仔细扫描整张纸的顶部、左上角、右上角、页眉、标题行、日期栏以及每一行开头，寻找手写日期（例如：“11月25日”、“11.25”、“11/25”、“11-25”、“25号”、“25日”、“周三 11.25”、“2026.11.25”等）。
2. 今天参考日期仅用于补全缺失的年份或月份（参考日期：${referenceDate}，参考年份：${refYear}）。若纸面只写了月和日（如 11.25），年份补全为 YYYY-MM-DD；如果纸面上确实完全没有写任何日期，sheetDate 和 date 必须填 null，绝对不要编造或照抄参考日期！
3. 纸质记录常从某天早上（如 08:00/09:00）一直记到深夜（22:00/23:30），再跨过午夜 00:00 记到次日凌晨（如 00:30、02:00、04:30、06:00）。当时间从晚上跨过 00:00 进入次日凌晨时，请将这些凌晨条目的 dayOffset 设为 1（若已知 sheetDate，同时将 date 顺延加 1 天）；起始当天条目 dayOffset 设为 0。

【营养素与饮水专项识别（切勿遗漏）】
- 请特别留意行内、行尾、页眉、角落或汇总栏里手写或打勾（✓）的营养剂与喝水记录：
  · 维生素AD（常写为 AD、伊可新、维AD）-> type:"supplement", itemName:"维生素AD"
  · 维生素D3（常写为 D3、VD、维D、星鲨/Ddrops）-> type:"supplement", itemName:"维生素D3"
  · DHA（常写为 DHA、藻油）-> type:"supplement", itemName:"DHA"
  · 益生菌（常写为 益生菌、妈咪爱、拜奥、康萃乐）-> type:"supplement", itemName:"益生菌"
  · 铁剂（常写为 铁剂、铁、补铁、右旋糖酐铁）-> type:"supplement", itemName:"铁剂"
  · 乳糖酶（常写为 乳糖酶、滴乳糖酶）-> type:"supplement", itemName:"乳糖酶"
  · 其他补剂（如 钙、锌、西甲硅油、维C 等）-> type:"supplement", itemName 填具体名称
  · 喝水/喂水（常写为 水、温水、喝水、白开水、喂水 20ml）-> type:"water", amountMl 填毫升数（未写具体数字填 null）
- 如果某个营养素写在角落或汇总栏且旁边没有写具体时间，time 填 null，dayOffset 填 0。

请严格仅返回如下 JSON 对象格式，不要输出任何其他解释文字：
{
  "sheetDate": null,
  "records": [
    {
      "date": null,
      "dayOffset": 0,
      "time": "09:00",
      "type": "formula",
      "amountMl": 120,
      "durationMin": null,
      "count": null,
      "itemName": null,
      "dosage": null,
      "note": ""
    }
  ]
}
字段说明：
- sheetDate: 纸面识别到的起始日期 "YYYY-MM-DD"，完全没写日期填 null
- date: 该条记录对应的 "YYYY-MM-DD"，跨凌晨次日记录加 1 天；纸面没写日期填 null
- dayOffset: 0 表示起始当天，1 表示跨过午夜进入次日凌晨
- time: 24小时制 "HH:mm"（注意区分下午/晚上/凌晨；若角落打勾补剂无具体时间可填 null）
- type: formula(配方奶) | breast_bottle(瓶喂母乳) | breast_direct(亲喂) | poop(大便) | pee(小便) | supplement(营养素/补剂) | water(喝水/温水)
- amountMl: 配方奶/瓶喂母乳/喝水填毫升数字，其余为 null
- durationMin: 仅亲喂填分钟数，其余为 null
- count: 仅大小便填次数（未写默认 1），其余为 null
- itemName: 仅 supplement 填名称（如 "维生素AD"、"维生素D3"、"DHA"、"益生菌"、"铁剂"、"乳糖酶"），其余为 null
- dosage: 仅 supplement 填剂量（如 "1粒"、"1袋"、"4滴"、"1次"），其余为 null
- note: 可选备注如“吐奶”“偏稀”`;
}

interface VercelLikeRequest extends IncomingMessage {
  body?: unknown;
}

interface VercelLikeResponse extends ServerResponse {
  status?: (code: number) => VercelLikeResponse;
  json?: (body: unknown) => void;
}

function sendJson(res: VercelLikeResponse, statusCode: number, payload: unknown): void {
  res.setHeader('Cache-Control', 'no-store');
  if (typeof res.status === 'function') {
    const statusRes = res.status(statusCode);
    if (typeof statusRes.json === 'function') {
      statusRes.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: VercelLikeRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object') {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body) as Record<string, unknown>;
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_IMAGE_DATA_URL_LENGTH + 64 * 1024) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

/**
 * Strips Markdown code blocks (```json ... ```) and accidental inline JS comments
 * before parsing the model response into clean JSON (object or array).
 */
function cleanModelJsonText(rawContent: string): string {
  let cleaned = rawContent
    .trim()
    .replace(/^```(?:json|JSON)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  // Extract outer JSON object or array depending on which starts first
  const firstBrace = cleaned.indexOf('{');
  const firstBracket = cleaned.indexOf('[');
  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    const lastBrace = cleaned.lastIndexOf('}');
    if (lastBrace >= firstBrace) {
      cleaned = cleaned.slice(firstBrace, lastBrace + 1);
    }
  } else if (firstBracket !== -1) {
    const lastBracket = cleaned.lastIndexOf(']');
    if (lastBracket >= firstBracket) {
      cleaned = cleaned.slice(firstBracket, lastBracket + 1);
    }
  }

  // Strip accidental single-line comments outside quoted strings
  cleaned = cleaned.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*/g, (match) =>
    match.startsWith('"') ? match : ''
  );

  // Strip trailing commas before ] or }
  cleaned = cleaned.replace(/,\s*([}\]])/g, '$1').trim();

  return cleaned;
}

function formatValidYmd(year: number, month: number, day: number, referenceYear: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 2020 || year > referenceYear + 1) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function normalizeDate(raw: unknown, referenceDate: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw
    .trim()
    .replace(/日期\s*[:：]?\s*/g, '')
    .replace(/(?:星期|周)[一二三四五六日天末]/g, ' ')
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!trimmed || /^(null|none|unknown|未知|无|YYYY-MM-DD)$/i.test(trimmed)) return null;

  const [refYear, refMonth, refDay] = referenceDate.split('-').map((n) => parseInt(n, 10));

  // 1) YYYY-MM-DD / YYYY.M.D / YYYY/M/D / YYYY年M月D日
  const fullMatch = trimmed.match(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*[日号]?/);
  if (fullMatch) {
    return formatValidYmd(
      parseInt(fullMatch[1], 10),
      parseInt(fullMatch[2], 10),
      parseInt(fullMatch[3], 10),
      refYear
    );
  }

  // 2) M月D日 / M.D / M/D / M-D (infer year, rolling back a year if > 45 days in the future)
  const mdMatch = trimmed.match(/(?:^|\s)(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*[日号]?(?:\s|$)/);
  if (mdMatch) {
    const month = parseInt(mdMatch[1], 10);
    const day = parseInt(mdMatch[2], 10);
    let candidate = formatValidYmd(refYear, month, day, refYear);
    if (candidate && diffDaysYmd(referenceDate, candidate) > 45) {
      candidate = formatValidYmd(refYear - 1, month, day, refYear) || candidate;
    }
    return candidate;
  }

  // 3) Day-only: "25日" / "25号"
  const dayOnlyMatch = trimmed.match(/^(\d{1,2})\s*[日号]$/);
  if (dayOnlyMatch) {
    const day = parseInt(dayOnlyMatch[1], 10);
    let year = refYear;
    let month = refMonth;
    if (day > refDay + 2) {
      month -= 1;
      if (month < 1) {
        month = 12;
        year -= 1;
      }
    }
    return formatValidYmd(year, month, day, refYear);
  }

  return null;
}

function normalizeTimeNullable(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const rawStr = raw.trim();
  if (!rawStr || /^(null|none|unknown|未知|无)$/i.test(rawStr)) return null;
  const isPm = /(?:下午|午后|傍晚|晚上|夜间|pm)/i.test(rawStr);
  const isMidnight = /(?:凌晨|半夜)/i.test(rawStr);
  const normalized = rawStr
    .replace(/[：.点时]/g, ':')
    .replace(/半/g, ':30')
    .replace(/分/g, '');
  const match = normalized.match(/(\d{1,2}):(\d{1,2})/);
  if (!match) {
    const hourOnly = normalized.match(/(\d{1,2})/);
    if (!hourOnly) return null;
    let hh = Math.min(23, Math.max(0, parseInt(hourOnly[1], 10) || 0));
    if (isPm && hh >= 1 && hh <= 11) hh += 12;
    if (isMidnight && hh === 12) hh = 0;
    return `${String(hh).padStart(2, '0')}:00`;
  }
  let hh = Math.min(23, Math.max(0, parseInt(match[1], 10) || 0));
  const mm = Math.min(59, Math.max(0, parseInt(match[2], 10) || 0));
  if (isPm && hh >= 1 && hh <= 11) hh += 12;
  if (isMidnight && hh === 12) hh = 0;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function normalizeSupplementName(rawName: unknown, note: string): string {
  const combined = `${typeof rawName === 'string' ? rawName : ''} ${note}`.trim();
  if (/乳糖酶/i.test(combined)) return '乳糖酶';
  if (/益生菌|妈咪爱|拜奥|康萃乐|合生元/i.test(combined)) return '益生菌';
  if (/铁剂|补铁|右旋糖酐铁|铁滴/i.test(combined)) return '铁剂';
  if (/DHA|藻油/i.test(combined)) return 'DHA';
  if (/维生素?\s*AD|伊可新|\bAD\b/i.test(combined)) return '维生素AD';
  if (/维生素?\s*D3|\bD3\b|\bVD\b|维D|星鲨|Ddrops/i.test(combined)) return '维生素D3';
  if (/钙/i.test(combined)) return '钙剂';
  if (/锌/i.test(combined)) return '锌剂';
  if (/西甲硅油/i.test(combined)) return '西甲硅油';
  const cleaned = typeof rawName === 'string' ? rawName.trim().slice(0, 24) : '';
  return cleaned || '维生素AD';
}

function toPositiveNumber(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : parseFloat(String(raw).replace(/[^\d.]/g, ''));
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function parseExplicitDayOffset(rec: Record<string, unknown>): number | null {
  if (rec.isNextDay === true) return 1;
  if (typeof rec.dayOffset === 'number' && Number.isInteger(rec.dayOffset)) {
    return Math.min(2, Math.max(0, rec.dayOffset));
  }
  if (typeof rec.dayOffset === 'string' && /^\d+$/.test(rec.dayOffset.trim())) {
    return Math.min(2, Math.max(0, parseInt(rec.dayOffset.trim(), 10)));
  }
  return null;
}

function normalizeRecords(parsed: unknown, referenceDate: string): RecognizedPaperRecord[] {
  const sheetDate =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? normalizeDate((parsed as { sheetDate?: unknown; date?: unknown }).sheetDate ?? (parsed as { date?: unknown }).date, referenceDate)
      : null;

  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { records?: unknown }).records)
    ? (parsed as { records: unknown[] }).records
    : null;

  if (!arr) return [];

  interface IntermediateRecord {
    rawDate: string | null;
    explicitOffset: number | null;
    hasExplicitTime: boolean;
    time: string;
    type: RecognizedRecordType;
    amountMl: number | null;
    durationMin: number | null;
    count: number | null;
    itemName: string | null;
    dosage: string | null;
    note: string;
  }

  const intermediate: IntermediateRecord[] = [];

  for (const item of arr.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawType = typeof rec.type === 'string' ? rec.type.trim() : '';
    if (!VALID_TYPES.has(rawType as RecognizedRecordType)) continue;
    const type = rawType as RecognizedRecordType;

    const rawDate = normalizeDate(rec.date, referenceDate);
    const explicitOffset = parseExplicitDayOffset(rec);
    const parsedTime = normalizeTimeNullable(rec.time);
    const hasExplicitTime = parsedTime !== null;
    const time = parsedTime ?? '09:00';
    const note = typeof rec.note === 'string' ? rec.note.trim().slice(0, 80) : '';

    if (type === 'formula' || type === 'breast_bottle') {
      const amountMl = toPositiveNumber(rec.amountMl, 10, 450) ?? (type === 'formula' ? 120 : 100);
      intermediate.push({
        rawDate,
        explicitOffset,
        hasExplicitTime,
        time,
        type,
        amountMl,
        durationMin: null,
        count: null,
        itemName: null,
        dosage: null,
        note,
      });
    } else if (type === 'breast_direct') {
      const durationMin = toPositiveNumber(rec.durationMin, 1, 90) ?? 15;
      intermediate.push({
        rawDate,
        explicitOffset,
        hasExplicitTime,
        time,
        type,
        amountMl: null,
        durationMin,
        count: null,
        itemName: null,
        dosage: null,
        note,
      });
    } else if (type === 'water') {
      const amountMl = toPositiveNumber(rec.amountMl, 5, 300) ?? 20;
      intermediate.push({
        rawDate,
        explicitOffset,
        hasExplicitTime,
        time,
        type,
        amountMl,
        durationMin: null,
        count: null,
        itemName: '饮水',
        dosage: `${amountMl}ml`,
        note,
      });
    } else if (type === 'supplement') {
      const itemName = normalizeSupplementName(rec.itemName, note);
      const rawDosage =
        typeof rec.dosage === 'string' && rec.dosage.trim() ? rec.dosage.trim().slice(0, 20) : null;
      const defaultDosage =
        itemName === '益生菌'
          ? '1袋'
          : itemName === '乳糖酶' || itemName === '铁剂'
          ? '1次'
          : '1粒';
      intermediate.push({
        rawDate,
        explicitOffset,
        hasExplicitTime,
        time,
        type,
        amountMl: null,
        durationMin: null,
        count: null,
        itemName,
        dosage: rawDosage || defaultDosage,
        note,
      });
    } else {
      const count = toPositiveNumber(rec.count, 1, 20) ?? 1;
      intermediate.push({
        rawDate,
        explicitOffset,
        hasExplicitTime,
        time,
        type,
        amountMl: null,
        durationMin: null,
        count,
        itemName: null,
        dosage: null,
        note,
      });
    }
  }

  if (intermediate.length === 0) return [];

  // 基准日期：优先使用纸面顶部 sheetDate，否则取最先出现的手写日期
  const baseDate = sheetDate ?? intermediate.find((r) => r.rawDate)?.rawDate ?? null;

  // 跨凌晨（次日）自动推断：按书写顺序扫描，当时间从下午/深夜骤降到次日凌晨（00:00~10:59）时自动 +1 天
  let currentOffset = 0;
  let prevMins: number | null = null;
  let maxMinsInCurrentDay = -1;

  const result: RecognizedPaperRecord[] = intermediate.map((item) => {
    // 纸张角落/底部的无时间营养素打卡（如 AD ✓ DHA ✓）默认归入起始当天，不干扰跨凌晨推进
    if (!item.hasExplicitTime && (item.type === 'supplement' || item.type === 'water')) {
      const rowOffset = item.explicitOffset ?? 0;
      return {
        date: baseDate ? shiftYmd(baseDate, rowOffset) : null,
        dayOffset: rowOffset,
        time: item.time,
        type: item.type,
        amountMl: item.amountMl,
        durationMin: item.durationMin,
        count: item.count,
        itemName: item.itemName,
        dosage: item.dosage,
        note: item.note,
      };
    }

    const mins = timeToMinutes(item.time);
    let advancedThisRow = false;

    if (baseDate && item.rawDate) {
      const delta = diffDaysYmd(baseDate, item.rawDate);
      if (delta > currentOffset && delta <= 2) {
        currentOffset = delta;
        maxMinsInCurrentDay = mins;
        advancedThisRow = true;
      }
    }

    if (!advancedThisRow && item.explicitOffset !== null && item.explicitOffset > currentOffset) {
      currentOffset = Math.min(2, item.explicitOffset);
      maxMinsInCurrentDay = mins;
      advancedThisRow = true;
    }

    if (
      !advancedThisRow &&
      prevMins !== null &&
      currentOffset < 2 &&
      (maxMinsInCurrentDay >= 15 * 60 || prevMins >= 17 * 60) &&
      prevMins - mins >= 210 &&
      mins < 11 * 60
    ) {
      currentOffset += 1;
      maxMinsInCurrentDay = mins;
    }

    prevMins = mins;
    maxMinsInCurrentDay = Math.max(maxMinsInCurrentDay, mins);

    const effectiveDate = baseDate ? shiftYmd(baseDate, currentOffset) : null;

    return {
      date: effectiveDate,
      dayOffset: currentOffset,
      time: item.time,
      type: item.type,
      amountMl: item.amountMl,
      durationMin: item.durationMin,
      count: item.count,
      itemName: item.itemName,
      dosage: item.dosage,
      note: item.note,
    };
  });

  return result;
}

export default async function handler(
  req: VercelLikeRequest,
  res: VercelLikeResponse
): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: '仅支持 POST 请求' });
    return;
  }

  const apiKey = process.env.ZHIPU_API_KEY?.trim();
  if (!apiKey) {
    sendJson(res, 503, {
      error: '服务端尚未配置 ZHIPU_API_KEY 环境变量，请在 Vercel 项目设置中添加后重新部署。',
    });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    if (err instanceof Error && err.message === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, { error: '照片体积过大，请重新拍摄更清晰紧凑的画面。' });
      return;
    }
    sendJson(res, 400, { error: '请求体 JSON 格式无效。' });
    return;
  }

  const image = typeof body.image === 'string' ? body.image.trim() : '';
  if (!image || image.length > MAX_IMAGE_DATA_URL_LENGTH) {
    sendJson(res, 400, { error: '缺少有效图片数据或图片超过大小限制。' });
    return;
  }

  // Strictly require inline Base64 image data URL (prevents arbitrary external URL fetching)
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) {
    sendJson(res, 400, { error: '图片格式需为 Base64 JPEG/PNG/WebP 数据。' });
    return;
  }

  // Strictly validate optional referenceDate (YYYY-MM-DD) for inferring missing year on paper
  const rawRefDate = typeof body.referenceDate === 'string' ? body.referenceDate.trim() : '';
  const referenceDate = /^\d{4}-\d{2}-\d{2}$/.test(rawRefDate)
    ? rawRefDate
    : getDefaultReferenceDate();

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45_000);

  try {
    const upstream = await fetch(ZHIPU_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: ZHIPU_MODEL,
        temperature: 0.1,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: {
                  url: image,
                },
              },
              {
                type: 'text',
                text: buildRecognitionPrompt(referenceDate),
              },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });

    const upstreamText = await upstream.text();
    if (!upstream.ok) {
      let friendlyMsg = `识图服务暂时返回异常（HTTP ${upstream.status}），请稍后重试。`;
      if (upstream.status === 401 || upstream.status === 403) {
        friendlyMsg = '识图服务鉴权失败，请检查 Vercel 环境变量 ZHIPU_API_KEY 是否正确有效。';
      } else if (upstream.status === 429) {
        friendlyMsg = '识图请求过于频繁，请稍等几秒后再试。';
      }
      sendJson(res, 502, { error: friendlyMsg });
      return;
    }

    const upstreamJson = JSON.parse(upstreamText) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }>;
        };
      }>;
    };

    const rawContent = upstreamJson?.choices?.[0]?.message?.content;
    const textContent =
      typeof rawContent === 'string'
        ? rawContent
        : Array.isArray(rawContent)
        ? rawContent
            .map((part) => (typeof part?.text === 'string' ? part.text : ''))
            .join('\n')
        : '';

    if (!textContent.trim()) {
      sendJson(res, 200, []);
      return;
    }

    const cleanedJson = cleanModelJsonText(textContent);
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleanedJson);
    } catch {
      sendJson(res, 422, {
        error: '识别结果格式解析失败，请调整光线和拍摄角度后重试。',
      });
      return;
    }

    const records = normalizeRecords(parsed, referenceDate);
    sendJson(res, 200, records);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      sendJson(res, 504, { error: '识别超时，请检查网络或重新拍一张清晰照片再试。' });
      return;
    }
    sendJson(res, 500, { error: '识别服务请求失败，请稍后再试。' });
  } finally {
    clearTimeout(timeoutId);
  }
}
