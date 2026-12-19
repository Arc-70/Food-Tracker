// Photo handling: fix orientation, shrink and re-encode as JPEG.

async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return await createImageBitmap(file);
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function encode(source, maxSide, quality) {
  const w0 = source.width, h0 = source.height;
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w0 * scale);
  canvas.height = Math.round(h0 * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', quality));
  return blobToBase64(blob);
}

// For reading: large enough for small label text.
export async function preparePhoto(file) {
  const bmp = await decode(file);
  const base64 = await encode(bmp, 2000, 0.88);
  bmp.close?.();
  return { base64, mime: 'image/jpeg' };
}

// For storing in the repo: smaller.
export async function shrinkForStorage(photo) {
  const img = await base64ToBitmap(photo.base64, photo.mime);
  return encode(img, 1280, 0.72);
}

export async function base64ToBitmap(base64, mime = 'image/jpeg') {
  const bin = atob(base64);
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return createImageBitmap(new Blob([bytes], { type: mime }));
}

export function dataUrl(photo) {
  return `data:${photo.mime || 'image/jpeg'};base64,${photo.base64}`;
}
