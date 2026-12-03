import type { IncomingMessage, ServerResponse } from 'node:http';

const ZHIPU_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const PRIMARY_VISION_MODEL = 'glm-4.6v-flash';
const FALLBACK_VISION_MODEL = 'glm-4v-flash';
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
  return `请仔细识别这张手写宝宝喂养日记（常见为印刷表格本，也可能是手写纸条），严格按表格的物理分区与竖线列边界逐行转写为紧凑 JSON。

【一、顶部日期】
查看左上角/顶部「日期」栏手写日期（如 11.29、11月29日、2026.11.29）。参考日期 ${referenceDate}（参考年 ${refYear}）仅用于补全缺省年份；若纸面完全没写日期则省略 d 字段，切勿编造。

【二、「喂养」区（独立时间轴，请严格区分左右两列！）】
印刷表「喂养」区的「人工喂养(毫升)」分为左右两列：
- **左列是「母乳」** -> 填入 "b"（瓶喂母乳毫升数，如 130、150、110）
- **右列是「配方」** -> 填入 "f"（配方奶毫升数，如 140、130；如果写了 "+25"、"+60"，代表母乳喂完后又加了配方奶，去掉加号填入 "f":25、"f":60）
- **混合喂养同一行**：例如 11:30 左列母乳写了 150、右列配方写了 +25，必须在 feed 同一项里同时写 {"t":"11:30","b":150,"f":25}！
- **单列喂养**：只写了左列母乳（右列空白）-> 只写 "b"，不写 "f"；左列空白、只写了右列配方（如 18:13 右列 140，3:45 右列 130）-> 只写 "f"，不写 "b"！请务必看准竖线对齐，绝不能把母乳和配方搞混！
- 亲喂分钟数写进 "dr"；右侧「睡眠时间记录」忽略。
- **跳过全天合计行**：底部某行（如第11行）若「时间」格为空且母乳/配方格写了全天总和（如 540、355），这是合计行，**严禁放进 feed**！
- 跨午夜：若喂养从白天/晚上记到次日凌晨（如 21:15 之后出现 3:45），给次日凌晨行加 "o":1；起始当天省略 o。

【三、「尿布」区（大便、小便各自独立从当天开始计时！）】
印刷表「尿布」分为左右两大块：
- **左半区「大便」**（时间 | 性状 | 颜色 | 量）：有填写的行放入 poop 数组，把性状/颜色/量拼进备注 "m"（如 {"t":"17:40","m":"半稠 黄绿 多"}）。
- **右半区「小便」**（时间 | 小便打✓）：每一行有时间或打勾 ✓ 就放入 pee 数组（如 {"t":"07:40"},{"t":"11:00"},...,{"t":"03:20","o":1}）。
- **关键规则**：大便区和小便区都是**各自从起始当天重新开始记的**！绝对不要受上面喂养区凌晨记录影响而把白天的大便/小便标成次日！只有该列**自身内部**从晚上（如 21:15）跨过 00:00 到次日凌晨（如 3:20）时，才给那条凌晨记录加 "o":1。

【四、「补充」区（营养素与饮水，7列横向网格，严禁漏认打勾！）】
表头从左到右常为：AD | D3 | DHA | 益生菌 | 水 | 铁剂 | 乳糖酶。
下面「完成情况（时间或者打✓）」有若干空行，请**逐列对齐竖线**检查每一列正下方的格子：
- **只要某列下方写了时间（如 AD 下写了 9:15）、打了勾（✓ 或 √）、或写了数字/毫升数（如 水 下写了 30 或 30ml）**，就表示已补充，必须加入 supp 数组！
- 写了时间则加 "t"（如 {"n":"AD","t":"09:15"}）；只打了 ✓ 没写时间则省略 "t"（如 {"n":"DHA"}）；水写了毫升数填 "v"（如 {"n":"水","v":30}）；同一列有多行打勾/时间则每格输出一条。
- **完全空白的列不要输出**！

【五、忽略「卫生」区】
底部的「卫生」行（洗脸、洗澡、游泳、洗屁屁）不是喂养/大小便/营养素，全部忽略。

【输出要求】
严格仅输出一行合法紧凑 JSON，不要 Markdown 代码块、不要解释文字、不要输出 null 或空字符串字段：
{"d":"2026-11-29","feed":[{"t":"08:40","b":130},{"t":"11:30","b":150,"f":25},{"t":"18:13","f":140},{"t":"03:45","o":1,"f":130}],"poop":[{"t":"17:40","m":"半稠 黄绿 多"}],"pee":[{"t":"07:40"},{"t":"11:00"},{"t":"03:20","o":1}],"supp":[{"n":"AD","t":"09:15"},{"n":"DHA"}]}`;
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
    } else {
      cleaned = cleaned.slice(firstBrace);
    }
  } else if (firstBracket !== -1) {
    const lastBracket = cleaned.lastIndexOf(']');
    if (lastBracket >= firstBracket) {
      cleaned = cleaned.slice(firstBracket, lastBracket + 1);
    } else {
      cleaned = cleaned.slice(firstBracket);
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

function scanBalancedObjectsInArray(source: string, startIdx: number): unknown[] {
  const results: unknown[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === ']' && depth === 0) {
      break;
    } else if (ch === '{') {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && objStart !== -1) {
          const slice = source.slice(objStart, i + 1).replace(/,\s*([}\]])/g, '$1');
          try {
            const parsedObj = JSON.parse(slice);
            if (parsedObj && typeof parsedObj === 'object') {
              results.push(parsedObj);
            }
          } catch {
            // skip malformed element
          }
          objStart = -1;
        }
      }
    }
  }

  return results;
}

/**
 * Resilient JSON parser: handles both complete JSON and truncated responses
 * across either sectioned (`{d, feed, poop, pee, supp}`) or flat (`{d, r}`) schemas.
 */
function parseModelJsonResilient(rawContent: string): unknown | null {
  const cleaned = cleanModelJsonText(rawContent);
  try {
    return JSON.parse(cleaned);
  } catch {
    // Fall through to truncated-JSON recovery
  }

  const dateMatch = cleaned.match(/"(?:d|sheetDate|date)"\s*:\s*"([^"]+)"/);
  const salvagedDate = dateMatch ? dateMatch[1] : null;

  // Try recovering sectioned arrays (feed / poop / pee / supp)
  const extractNamedArray = (keyPattern: string): unknown[] => {
    const re = new RegExp(`"(?:${keyPattern})"\\s*:\\s*\\[`);
    const m = cleaned.match(re);
    if (!m || typeof m.index !== 'number') return [];
    return scanBalancedObjectsInArray(cleaned, m.index + m[0].length);
  };

  const feed = extractNamedArray('feed|feedings');
  const poop = extractNamedArray('poop|poops');
  const pee = extractNamedArray('pee|pees');
  const supp = extractNamedArray('supp|supplements');

  if (feed.length > 0 || poop.length > 0 || pee.length > 0 || supp.length > 0) {
    return { d: salvagedDate, feed, poop, pee, supp };
  }

  // Fallback: recover flat `r` / `records` array
  const flatArr = extractNamedArray('r|records');
  if (flatArr.length > 0) {
    return { sheetDate: salvagedDate, records: flatArr };
  }

  const firstBracket = cleaned.indexOf('[');
  if (firstBracket !== -1) {
    const bareArr = scanBalancedObjectsInArray(cleaned, firstBracket + 1);
    if (bareArr.length > 0) {
      return { sheetDate: salvagedDate, records: bareArr };
    }
  }

  return null;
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
  if (!rawStr || /^(null|none|unknown|未知|无|✓|√|✔)$/i.test(rawStr)) return null;
  const isPm = /(?:下午|午后|傍晚|晚上|夜间|pm)/i.test(rawStr);
  const isMidnight = /(?:凌晨|半夜)/i.test(rawStr);
  const normalized = rawStr
    .replace(/[：.点时=]/g, ':')
    .replace(/半/g, ':30')
    .replace(/分/g, '');
  const match = normalized.match(/(\d{1,2}):(\d{1,2})/);
  if (!match) {
    const hourOnly = normalized.match(/^(\d{1,2})$/);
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
  if (/铁剂|补铁|右旋糖酐铁|铁滴|^铁$/i.test(combined)) return '铁剂';
  if (/DHA|藻油/i.test(combined)) return 'DHA';
  if (/维生素?\s*AD|伊可新|\bAD\b/i.test(combined)) return '维生素AD';
  if (/维生素?\s*D3|\bD3\b|\bVD\b|维D|星鲨|Ddrops/i.test(combined)) return '维生素D3';
  if (/钙/i.test(combined)) return '钙剂';
  if (/锌/i.test(combined)) return '锌剂';
  if (/西甲硅油/i.test(combined)) return '西甲硅油';
  const cleaned = typeof rawName === 'string' ? rawName.trim().slice(0, 24) : '';
  return cleaned || '维生素AD';
}

function isWaterSupplementName(rawName: unknown): boolean {
  if (typeof rawName !== 'string') return false;
  return /^(水|喝水|饮水|温水|白开水|喂水|water)$/i.test(rawName.trim());
}

function toPositiveNumber(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean') return null;
  const num = typeof raw === 'number' ? raw : parseFloat(String(raw).replace(/[^\d.]/g, ''));
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num < min || num > max) return null;
  return Math.round(num);
}

function normalizeRecordType(raw: unknown): RecognizedRecordType | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  if (VALID_TYPES.has(key as RecognizedRecordType)) {
    return key as RecognizedRecordType;
  }
  if (/^(配方奶?|奶粉|牛奶|milk|f)$/.test(key)) return 'formula';
  if (/^(母乳瓶喂|瓶喂母乳|瓶喂|母乳|breast|bb|b)$/.test(key)) return 'breast_bottle';
  if (/^(亲喂|母乳亲喂|bd|dr)$/.test(key)) return 'breast_direct';
  if (/^(大便|便便|拉屎|拉粑粑|粑粑|poop|p)$/.test(key)) return 'poop';
  if (/^(小便|尿|尿尿|嘘嘘|pee|u)$/.test(key)) return 'pee';
  if (/^(喝水|饮水|温水|白开水|喂水|水|water|w)$/.test(key)) return 'water';
  if (/^(营养素|营养剂|补剂|维生素|ad|d3|dha|益生菌|铁剂|乳糖酶|supp|s)$/.test(key)) {
    return 'supplement';
  }
  return null;
}

function parseExplicitDayOffset(rec: Record<string, unknown>): number | null {
  if (rec.isNextDay === true) return 1;
  const rawOffset = rec.dayOffset ?? rec.o;
  if (typeof rawOffset === 'number' && Number.isInteger(rawOffset)) {
    return Math.min(2, Math.max(0, rawOffset));
  }
  if (typeof rawOffset === 'string' && /^\d+$/.test(rawOffset.trim())) {
    return Math.min(2, Math.max(0, parseInt(rawOffset.trim(), 10)));
  }
  return null;
}

interface IntermediateRecord {
  stream: 'feeding' | 'poop' | 'pee' | 'supplement';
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

/**
 * Computes cross-midnight dayOffset INDEPENDENTLY for a single table/stream
 * (e.g. Feeding table, Poop column, or Pee column) so an early-morning feeding at 03:45
 * NEVER pushes daytime Poop (17:40) or daytime Pee (07:40..21:15) into Day +1!
 */
function resolveStreamOffsets(
  items: IntermediateRecord[],
  baseDate: string | null
): RecognizedPaperRecord[] {
  let currentOffset = 0;
  let prevMins: number | null = null;
  let maxMinsInCurrentDay = -1;

  return items.map((item) => {
    // 营养素/饮水（表格底部「补充」区）默认始终归属起始当天
    if (item.stream === 'supplement') {
      const rowOffset = item.explicitOffset === 1 && item.hasExplicitTime && timeToMinutes(item.time) < 6 * 60 ? 1 : 0;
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

    // 防止模型把白天时段（>= 06:00 且此前该表尚未进入傍晚）的大便/小便误标 o:1
    const explicitOffsetValid =
      item.explicitOffset !== null &&
      item.explicitOffset > currentOffset &&
      (mins < 7 * 60 || maxMinsInCurrentDay >= 15 * 60);

    if (!advancedThisRow && explicitOffsetValid && item.explicitOffset !== null) {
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
}

function normalizeSectionedPayload(
  parsedObj: Record<string, unknown>,
  referenceDate: string
): RecognizedPaperRecord[] {
  const baseDate = normalizeDate(parsedObj.sheetDate ?? parsedObj.d ?? parsedObj.date, referenceDate);

  const feedArr = Array.isArray(parsedObj.feed)
    ? parsedObj.feed
    : Array.isArray(parsedObj.feedings)
    ? parsedObj.feedings
    : [];
  const poopArr = Array.isArray(parsedObj.poop)
    ? parsedObj.poop
    : Array.isArray(parsedObj.poops)
    ? parsedObj.poops
    : [];
  const peeArr = Array.isArray(parsedObj.pee)
    ? parsedObj.pee
    : Array.isArray(parsedObj.pees)
    ? parsedObj.pees
    : [];
  const suppArr = Array.isArray(parsedObj.supp)
    ? parsedObj.supp
    : Array.isArray(parsedObj.supplements)
    ? parsedObj.supplements
    : [];

  const feedingItems: IntermediateRecord[] = [];
  let runningBreastSum = 0;
  let runningFormulaSum = 0;

  for (const rawItem of feedArr.slice(0, 30)) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const rec = rawItem as Record<string, unknown>;
    const rawDate = normalizeDate(rec.date ?? rec.d, referenceDate);
    const explicitOffset = parseExplicitDayOffset(rec);
    const parsedTime = normalizeTimeNullable(rec.time ?? rec.t);
    const hasExplicitTime = parsedTime !== null;
    const note = typeof (rec.note ?? rec.m) === 'string' ? String(rec.note ?? rec.m).trim().slice(0, 80) : '';

    const breastMl = toPositiveNumber(rec.b ?? rec.breastMl ?? rec.breast ?? rec.breast_bottle, 5, 1200);
    const formulaMl = toPositiveNumber(rec.f ?? rec.formulaMl ?? rec.formula, 5, 1200);
    const directMin = toPositiveNumber(rec.dr ?? rec.durationMin ?? rec.breast_direct, 1, 90);

    // 过滤底部全天奶量合计行（如第 11 行无时间且数值为上面各行之和，或单笔 > 450ml）
    const looksLikeTotalRow =
      !hasExplicitTime &&
      ((breastMl !== null && (breastMl > 360 || (runningBreastSum > 0 && Math.abs(breastMl - runningBreastSum) <= 20))) ||
        (formulaMl !== null && (formulaMl > 360 || (runningFormulaSum > 0 && Math.abs(formulaMl - runningFormulaSum) <= 20))));
    if (looksLikeTotalRow) continue;

    // 如果单笔本身超过 450ml（正常婴儿单顿不可能超过 450ml），也视为误读的合计行忽略
    const safeBreastMl = breastMl !== null && breastMl <= 450 ? breastMl : null;
    const safeFormulaMl = formulaMl !== null && formulaMl <= 450 ? formulaMl : null;

    if (safeBreastMl === null && safeFormulaMl === null && directMin === null) continue;

    const time = parsedTime ?? '09:00';
    const isMixed = safeBreastMl !== null && safeFormulaMl !== null;

    if (safeBreastMl !== null) {
      runningBreastSum += safeBreastMl;
      feedingItems.push({
        stream: 'feeding',
        rawDate,
        explicitOffset,
        hasExplicitTime,
        time,
        type: 'breast_bottle',
        amountMl: safeBreastMl,
        durationMin: null,
        count: null,
        itemName: null,
        dosage: null,
        note,
      });
    }

    if (safeFormulaMl !== null) {
      runningFormulaSum += safeFormulaMl;
      feedingItems.push({
        stream: 'feeding',
        rawDate,
        explicitOffset,
        hasExplicitTime,
        time,
        type: 'formula',
        amountMl: safeFormulaMl,
        durationMin: null,
        count: null,
        itemName: null,
        dosage: null,
        note: isMixed ? (note ? `母乳后补配方 · ${note}` : '母乳后补配方') : note,
      });
    }

    if (directMin !== null && safeBreastMl === null && safeFormulaMl === null) {
      feedingItems.push({
        stream: 'feeding',
        rawDate,
        explicitOffset,
        hasExplicitTime,
        time,
        type: 'breast_direct',
        amountMl: null,
        durationMin: directMin,
        count: null,
        itemName: null,
        dosage: null,
        note,
      });
    }
  }

  const poopItems: IntermediateRecord[] = [];
  for (const rawItem of poopArr.slice(0, 20)) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const rec = rawItem as Record<string, unknown>;
    const parsedTime = normalizeTimeNullable(rec.time ?? rec.t);
    const noteParts = [
      typeof rec.m === 'string' ? rec.m.trim() : '',
      typeof rec.note === 'string' ? rec.note.trim() : '',
      typeof rec.texture === 'string' ? rec.texture.trim() : '',
      typeof rec.color === 'string' ? rec.color.trim() : '',
      typeof rec.amount === 'string' ? rec.amount.trim() : '',
    ].filter(Boolean);
    const note = Array.from(new Set(noteParts)).join(' ').slice(0, 80);
    if (!parsedTime && !note) continue;
    poopItems.push({
      stream: 'poop',
      rawDate: normalizeDate(rec.date ?? rec.d, referenceDate),
      explicitOffset: parseExplicitDayOffset(rec),
      hasExplicitTime: parsedTime !== null,
      time: parsedTime ?? '12:00',
      type: 'poop',
      amountMl: null,
      durationMin: null,
      count: toPositiveNumber(rec.count ?? rec.v, 1, 15) ?? 1,
      itemName: null,
      dosage: null,
      note,
    });
  }

  const peeItems: IntermediateRecord[] = [];
  for (const rawItem of peeArr.slice(0, 25)) {
    if (!rawItem) continue;
    if (typeof rawItem === 'string') {
      const parsedTime = normalizeTimeNullable(rawItem);
      if (!parsedTime) continue;
      peeItems.push({
        stream: 'pee',
        rawDate: null,
        explicitOffset: null,
        hasExplicitTime: true,
        time: parsedTime,
        type: 'pee',
        amountMl: null,
        durationMin: null,
        count: 1,
        itemName: null,
        dosage: null,
        note: '',
      });
      continue;
    }
    if (typeof rawItem !== 'object') continue;
    const rec = rawItem as Record<string, unknown>;
    const parsedTime = normalizeTimeNullable(rec.time ?? rec.t);
    const note = typeof (rec.note ?? rec.m) === 'string' ? String(rec.note ?? rec.m).trim().slice(0, 80) : '';
    const count = toPositiveNumber(rec.count ?? rec.v, 1, 20) ?? 1;
    if (!parsedTime && count <= 0) continue;
    peeItems.push({
      stream: 'pee',
      rawDate: normalizeDate(rec.date ?? rec.d, referenceDate),
      explicitOffset: parseExplicitDayOffset(rec),
      hasExplicitTime: parsedTime !== null,
      time: parsedTime ?? '12:00',
      type: 'pee',
      amountMl: null,
      durationMin: null,
      count,
      itemName: null,
      dosage: null,
      note,
    });
  }

  const suppItems: IntermediateRecord[] = [];
  for (const rawItem of suppArr.slice(0, 25)) {
    if (!rawItem) continue;
    if (typeof rawItem === 'string') {
      const trimmed = rawItem.trim();
      if (!trimmed) continue;
      if (isWaterSupplementName(trimmed)) {
        suppItems.push({
          stream: 'supplement',
          rawDate: null,
          explicitOffset: 0,
          hasExplicitTime: false,
          time: '09:00',
          type: 'water',
          amountMl: 20,
          durationMin: null,
          count: null,
          itemName: '饮水',
          dosage: '20ml',
          note: '',
        });
      } else {
        const itemName = normalizeSupplementName(trimmed, '');
        suppItems.push({
          stream: 'supplement',
          rawDate: null,
          explicitOffset: 0,
          hasExplicitTime: false,
          time: '09:00',
          type: 'supplement',
          amountMl: null,
          durationMin: null,
          count: null,
          itemName,
          dosage: itemName === '益生菌' ? '1袋' : itemName === '乳糖酶' || itemName === '铁剂' ? '1次' : '1粒',
          note: '',
        });
      }
      continue;
    }

    if (typeof rawItem !== 'object') continue;
    const rec = rawItem as Record<string, unknown>;
    const rawName = rec.n ?? rec.itemName ?? rec.name ?? rec.k ?? rec.type;
    const note = typeof (rec.note ?? rec.m) === 'string' ? String(rec.note ?? rec.m).trim().slice(0, 80) : '';
    const parsedTime = normalizeTimeNullable(rec.time ?? rec.t);
    const time = parsedTime ?? '09:00';

    if (isWaterSupplementName(rawName) || rec.k === 'water' || rec.type === 'water') {
      const amountMl = toPositiveNumber(rec.v ?? rec.amountMl, 5, 300) ?? 20;
      suppItems.push({
        stream: 'supplement',
        rawDate: null,
        explicitOffset: 0,
        hasExplicitTime: parsedTime !== null,
        time,
        type: 'water',
        amountMl,
        durationMin: null,
        count: null,
        itemName: '饮水',
        dosage: `${amountMl}ml`,
        note,
      });
    } else {
      const itemName = normalizeSupplementName(rawName, note);
      const rawDosageField = rec.g ?? rec.dosage;
      const rawDosage =
        typeof rawDosageField === 'string' && rawDosageField.trim() && !/^[✓√✔]$/.test(rawDosageField.trim())
          ? rawDosageField.trim().slice(0, 20)
          : null;
      const defaultDosage =
        itemName === '益生菌'
          ? '1袋'
          : itemName === '乳糖酶' || itemName === '铁剂'
          ? '1次'
          : '1粒';
      suppItems.push({
        stream: 'supplement',
        rawDate: null,
        explicitOffset: 0,
        hasExplicitTime: parsedTime !== null,
        time,
        type: 'supplement',
        amountMl: null,
        durationMin: null,
        count: null,
        itemName,
        dosage: rawDosage || defaultDosage,
        note,
      });
    }
  }

  return [
    ...resolveStreamOffsets(feedingItems, baseDate),
    ...resolveStreamOffsets(poopItems, baseDate),
    ...resolveStreamOffsets(peeItems, baseDate),
    ...resolveStreamOffsets(suppItems, baseDate),
  ];
}

function normalizeRecords(parsed: unknown, referenceDate: string): RecognizedPaperRecord[] {
  const parsedObj =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;

  // Prefer sectioned schema ({d, feed, poop, pee, supp})
  if (
    parsedObj &&
    (Array.isArray(parsedObj.feed) ||
      Array.isArray(parsedObj.feedings) ||
      Array.isArray(parsedObj.poop) ||
      Array.isArray(parsedObj.pee) ||
      Array.isArray(parsedObj.supp) ||
      Array.isArray(parsedObj.supplements))
  ) {
    return normalizeSectionedPayload(parsedObj, referenceDate);
  }

  // Fallback: flat array schema ({d/sheetDate, r/records} or [...])
  const sheetDate = parsedObj
    ? normalizeDate(parsedObj.sheetDate ?? parsedObj.d ?? parsedObj.date, referenceDate)
    : null;

  const arr = Array.isArray(parsed)
    ? parsed
    : parsedObj && Array.isArray(parsedObj.records)
    ? (parsedObj.records as unknown[])
    : parsedObj && Array.isArray(parsedObj.r)
    ? (parsedObj.r as unknown[])
    : null;

  if (!arr) return [];

  const feedingItems: IntermediateRecord[] = [];
  const poopItems: IntermediateRecord[] = [];
  const peeItems: IntermediateRecord[] = [];
  const suppItems: IntermediateRecord[] = [];

  for (const item of arr.slice(0, 60)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawTypeVal = rec.type ?? rec.k;
    const type = normalizeRecordType(rawTypeVal);
    if (!type) continue;

    const rawDate = normalizeDate(rec.date ?? rec.d, referenceDate);
    const explicitOffset = parseExplicitDayOffset(rec);
    const parsedTime = normalizeTimeNullable(rec.time ?? rec.t);
    const hasExplicitTime = parsedTime !== null;
    const time = parsedTime ?? '09:00';
    const rawNote = rec.note ?? rec.m;
    const note = typeof rawNote === 'string' ? rawNote.trim().slice(0, 80) : '';

    if (type === 'formula' || type === 'breast_bottle') {
      const amountMl = toPositiveNumber(rec.amountMl ?? rec.v, 5, 450);
      if (amountMl === null) continue;
      feedingItems.push({
        stream: 'feeding',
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
      const durationMin = toPositiveNumber(rec.durationMin ?? rec.v, 1, 90) ?? 15;
      feedingItems.push({
        stream: 'feeding',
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
      const amountMl = toPositiveNumber(rec.amountMl ?? rec.v, 5, 300) ?? 20;
      suppItems.push({
        stream: 'supplement',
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
      const rawItemName = rec.itemName ?? rec.n ?? (typeof rawTypeVal === 'string' ? rawTypeVal : null);
      const itemName = normalizeSupplementName(rawItemName, note);
      const rawDosageField = rec.dosage ?? rec.g;
      const rawDosage =
        typeof rawDosageField === 'string' && rawDosageField.trim()
          ? rawDosageField.trim().slice(0, 20)
          : null;
      const defaultDosage =
        itemName === '益生菌'
          ? '1袋'
          : itemName === '乳糖酶' || itemName === '铁剂'
          ? '1次'
          : '1粒';
      suppItems.push({
        stream: 'supplement',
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
    } else if (type === 'poop') {
      const count = toPositiveNumber(rec.count ?? rec.v, 1, 15) ?? 1;
      poopItems.push({
        stream: 'poop',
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
    } else {
      const count = toPositiveNumber(rec.count ?? rec.v, 1, 20) ?? 1;
      peeItems.push({
        stream: 'pee',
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

  const allItems = [...feedingItems, ...poopItems, ...peeItems, ...suppItems];
  if (allItems.length === 0) return [];
  const baseDate = sheetDate ?? allItems.find((r) => r.rawDate)?.rawDate ?? null;

  return [
    ...resolveStreamOffsets(feedingItems, baseDate),
    ...resolveStreamOffsets(poopItems, baseDate),
    ...resolveStreamOffsets(peeItems, baseDate),
    ...resolveStreamOffsets(suppItems, baseDate),
  ];
}

interface ZhipuCallResult {
  ok: boolean;
  status: number;
  textContent: string;
  errorDetail: string;
}

async function callZhipuVisionModel(
  apiKey: string,
  model: string,
  image: string,
  prompt: string,
  signal: AbortSignal
): Promise<ZhipuCallResult> {
  const isLegacy4vFlash = model === 'glm-4v-flash';
  const payload: Record<string, unknown> = {
    model,
    temperature: 0.1,
    max_tokens: isLegacy4vFlash ? 1024 : 2048,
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
            text: prompt,
          },
        ],
      },
    ],
  };

  // Disable verbose chain-of-thought on newer thinking-capable GLM vision models
  // to keep serverless latency fast (~3-6s) and return pure structured JSON in `content`.
  if (!isLegacy4vFlash && /4\.[1-9]v|4\.6v/i.test(model)) {
    payload.thinking = { type: 'disabled' };
  }

  const upstream = await fetch(ZHIPU_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  });

  const upstreamText = await upstream.text();
  if (!upstream.ok) {
    let errorDetail = '';
    try {
      const errJson = JSON.parse(upstreamText) as {
        error?: { message?: string; code?: string | number };
      };
      const msg = errJson?.error?.message?.trim();
      const code = errJson?.error?.code;
      if (msg) {
        errorDetail = code ? `（${code}: ${msg.slice(0, 80)}）` : `（${msg.slice(0, 80)}）`;
      }
    } catch {
      // ignore
    }
    return {
      ok: false,
      status: upstream.status,
      textContent: '',
      errorDetail,
    };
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

  return {
    ok: true,
    status: 200,
    textContent,
    errorDetail: '',
  };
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
  const timeoutId = setTimeout(() => controller.abort(), 42_000);

  const customModel = process.env.ZHIPU_VISION_MODEL?.trim();
  const modelCandidates = customModel
    ? [customModel]
    : [PRIMARY_VISION_MODEL, FALLBACK_VISION_MODEL];

  const prompt = buildRecognitionPrompt(referenceDate);

  try {
    let lastResult: ZhipuCallResult | null = null;
    let parsed: unknown = null;

    for (const model of modelCandidates) {
      const result = await callZhipuVisionModel(apiKey, model, image, prompt, controller.signal);
      lastResult = result;

      // Auth errors will fail on any model — abort immediately
      if (!result.ok && (result.status === 401 || result.status === 403)) {
        sendJson(res, 502, {
          error: '识图服务鉴权失败，请检查 Vercel 环境变量 ZHIPU_API_KEY 是否正确有效。',
        });
        return;
      }

      if (result.ok && result.textContent.trim()) {
        const candidateParsed = parseModelJsonResilient(result.textContent);
        if (candidateParsed) {
          parsed = candidateParsed;
          break;
        }
      }
    }

    if (!lastResult || !lastResult.ok) {
      const status = lastResult?.status ?? 502;
      const detail = lastResult?.errorDetail ?? '';
      let friendlyMsg = `识图服务暂时返回异常（HTTP ${status}）${detail}，请稍后重试。`;
      if (status === 429) {
        friendlyMsg = '识图请求过于频繁，请稍等几秒后再试。';
      }
      sendJson(res, 502, { error: friendlyMsg });
      return;
    }

    if (!lastResult.textContent.trim()) {
      sendJson(res, 200, []);
      return;
    }

    if (!parsed) {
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
