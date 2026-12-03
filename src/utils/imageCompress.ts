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

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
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
  maxEdge = 1080,
  quality = 0.78
): Promise<string> => {
  const raw = await readFileAsDataUrl(file);
  return compressImageDataUrl(raw, maxEdge, quality, 120_000);
};

/**
 * 按单张图片体积做温和瘦身（由于云端同步已改为每张图片独立分片上传，
 * 不再因历史照片数量增多而把纸质喂养记录压糊到 440px，确保字迹始终清晰可辨）。
 */
export const compressPlanetStatePhotos = async (
  state: PlanetAppState
): Promise<{ state: PlanetAppState; compressed: boolean }> => {
  let changed = false;

  const nextDiaries = await Promise.all(
    (state.diaries || []).map(async (entry) => {
      if (!Array.isArray(entry.photos) || entry.photos.length === 0) return entry;
      const nextPhotos = await Promise.all(
        entry.photos.map(async (src) => {
          const out = await compressImageDataUrl(src, 1080, 0.78, 180_000);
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
          const out = await compressImageDataUrl(src, 1080, 0.78, 180_000);
          if (out !== src) changed = true;
          return out;
        })
      );
      return { ...item, casePhotos: nextPhotos };
    })
  );

  // 纸质喂养记录包含密集手写数字，保留最高 1280px 清晰度，仅压缩超过 ~250KB 的超大原图
  const nextFeedings = await Promise.all(
    (state.feedings || []).map(async (item) => {
      if (typeof item.photoUrl !== 'string' || !item.photoUrl.startsWith('data:image/')) {
        return item;
      }
      const out = await compressImageDataUrl(item.photoUrl, 1280, 0.82, 330_000);
      if (out !== item.photoUrl) {
        changed = true;
        return { ...item, photoUrl: out };
      }
      return item;
    })
  );

  if (!changed) {
    return { state, compressed: false };
  }

  return {
    state: {
      ...state,
      diaries: nextDiaries,
      illnesses: nextIllnesses,
      feedings: nextFeedings,
    },
    compressed: true,
  };
};
