/*
 * imageUtil — load a user image, downscale it (so IndexedDB + the exported PDF
 * stay small), and capture the encoded bytes for pdf-lib embedding.
 *
 * mime rule: JPEG sources re-encode to JPEG q0.82 (photos); everything else
 * (PNG/WebP/GIF, which may carry alpha) re-encodes to PNG.
 */
export interface LoadedImage {
  dataUrl: string; // for Fabric image src
  base64: string; // raw base64 (no data: prefix) for export embedding
  mime: 'image/png' | 'image/jpeg';
  width: number; // natural px after downscale
  height: number;
}

export async function fileToDownscaledImage(file: File, maxEdge = 1600): Promise<LoadedImage> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageEl(url);
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, w, h);

    const isJpeg = file.type === 'image/jpeg' || file.type === 'image/jpg';
    const mime: LoadedImage['mime'] = isJpeg ? 'image/jpeg' : 'image/png';
    const dataUrl = isJpeg ? canvas.toDataURL('image/jpeg', 0.82) : canvas.toDataURL('image/png');
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    return { dataUrl, base64, mime, width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImageEl(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image'));
    img.src = src;
  });
}

export function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
