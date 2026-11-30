import { PlanetAppState } from '../types/planet';

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取图片文件'));
      }
    };
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });

export const compressImageDataUrl = (
  dataUrl: string,
  maxEdge = 900,
  quality = 0.72,
  minCompressChars = 80_000
): Promise<string> => {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !dataUrl.startsWith('data:image/') ||
    dataUrl.length <= minCompressChars
  ) {
    return Promise.resolve(dataUrl);
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const naturalW = img.naturalWidth || img.width;
        const naturalH = img.naturalHeight || img.height;
        if (!naturalW || !naturalH) {
          resolve(dataUrl);
          return;
        }

        const scale = Math.min(1, maxEdge / Math.max(naturalW, naturalH));
        const targetW = Math.max(1, Math.round(naturalW * scale));
        const targetH = Math.max(1, Math.round(naturalH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const compressed = canvas.toDataURL('image/jpeg', quality);
        resolve(compressed.length < dataUrl.length ? compressed : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
};

export const compressImageFile = async (
  file: File,
  maxEdge = 900,
  quality = 0.72
): Promise<string> => {
  const raw = await readFileAsDataUrl(file);
  return compressImageDataUrl(raw, maxEdge, quality, 60_000);
};

const runPhotoPass = async (
  state: PlanetAppState,
  maxEdge: number,
  quality: number,
  minCompressChars: number
): Promise<{ state: PlanetAppState; changed: boolean }> => {
  let changed = false;

  const nextDiaries = await Promise.all(
    (state.diaries || []).map(async (entry) => {
      if (!Array.isArray(entry.photos) || entry.photos.length === 0) return entry;
      const nextPhotos = await Promise.all(
        entry.photos.map(async (src) => {
          const out = await compressImageDataUrl(src, maxEdge, quality, minCompressChars);
          if (out !== src) changed = true;
          return out;
        })
      );
      return { ...entry, photos: nextPhotos };
    })
  );

  const nextIllnesses = await Promise.all(
    (state.illnesses || []).map(async (item) => {
      if (!Array.isArray(item.casePhotos) || item.casePhotos.length === 0) return item;
      const nextPhotos = await Promise.all(
        item.casePhotos.map(async (src) => {
          const out = await compressImageDataUrl(src, maxEdge, quality, minCompressChars);
          if (out !== src) changed = true;
          return out;
        })
      );
      return { ...item, casePhotos: nextPhotos };
    })
  );

  const nextFeedings = await Promise.all(
    (state.feedings || []).map(async (item) => {
      if (typeof item.photoUrl !== 'string' || !item.photoUrl.startsWith('data:image/')) {
        return item;
      }
      const out = await compressImageDataUrl(item.photoUrl, maxEdge, quality, minCompressChars);
      if (out !== item.photoUrl) {
        changed = true;
        return { ...item, photoUrl: out };
      }
      return item;
    })
  );

  if (!changed) {
    return { state, changed: false };
  }

  return {
    state: {
      ...state,
      diaries: nextDiaries,
      illnesses: nextIllnesses,
      feedings: nextFeedings,
    },
    changed: true,
  };
};

/**
 * 自动瘦身状态中的 base64 图片，确保整包 JSON 体积轻量，
 * 避免 Supabase 免费版单次 jsonb upsert 超过 3 秒 statement_timeout，同时避免 Safari localStorage 超限。
 */
export const compressPlanetStatePhotos = async (
  state: PlanetAppState,
  targetMaxJsonChars = 650_000
): Promise<{ state: PlanetAppState; compressed: boolean }> => {
  const initialSize = JSON.stringify(state).length;
  if (initialSize <= 220_000) {
    return { state, compressed: false };
  }

  let working = state;
  let anyChanged = false;

  const pass1 = await runPhotoPass(working, 880, 0.7, 55_000);
  working = pass1.state;
  anyChanged = anyChanged || pass1.changed;

  if (JSON.stringify(working).length > targetMaxJsonChars) {
    const pass2 = await runPhotoPass(working, 600, 0.56, 32_000);
    working = pass2.state;
    anyChanged = anyChanged || pass2.changed;
  }

  if (JSON.stringify(working).length > 1_200_000) {
    const pass3 = await runPhotoPass(working, 440, 0.46, 18_000);
    working = pass3.state;
    anyChanged = anyChanged || pass3.changed;
  }

  return { state: working, compressed: anyChanged };
};
