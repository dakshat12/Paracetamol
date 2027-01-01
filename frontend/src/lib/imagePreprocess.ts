/**
 * Client-side prescription image preprocessing:
 * - Supports JPG, PNG, WebP, HEIC/HEIF (and passes PDFs through unchanged).
 * - Corrects JPEG EXIF orientation (1..8) so rotated phone photos are upright.
 * - Downscales so the longest side is at most MAX_LONGEST_SIDE_PX (1800 px).
 * - Compresses to under TARGET_MAX_BYTES (~1.5 MB) before upload.
 * - Never throws uncaught exceptions that could crash or reload the page.
 */

export const MAX_LONGEST_SIDE_PX = 1800;
export const TARGET_MAX_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5 MB
export const RAW_MAX_INPUT_BYTES = 25 * 1024 * 1024; // Accept up to 25 MB phone photos before downscaling

export interface PreprocessedFileResult {
  ok: boolean;
  file?: File;
  previewUrl?: string | null;
  originalBytes: number;
  processedBytes: number;
  width?: number;
  height?: number;
  wasCompressed: boolean;
  wasHeicPassThrough?: boolean;
  error?: string;
}

export function isHeicFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  return (
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    name.endsWith('.heic') ||
    name.endsWith('.heif')
  );
}

export function isSupportedPrescriptionFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  if (
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    mime === 'image/png' ||
    mime === 'image/webp' ||
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    mime === 'application/pdf'
  ) {
    return true;
  }
  return (
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg') ||
    name.endsWith('.png') ||
    name.endsWith('.webp') ||
    name.endsWith('.heic') ||
    name.endsWith('.heif') ||
    name.endsWith('.pdf')
  );
}

/**
 * Parse JPEG EXIF Orientation tag (0x0112) from raw bytes.
 * Returns 1 (normal) if not a JPEG or no EXIF orientation tag is present.
 */
export function readJpegExifOrientation(buffer: ArrayBuffer): number {
  const view = new DataView(buffer);
  if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) {
    return 1;
  }
  let offset = 2;
  const length = view.byteLength;
  while (offset + 4 <= length) {
    const marker = view.getUint16(offset, false);
    offset += 2;
    if (marker === 0xffe1) {
      // APP1 EXIF segment
      if (offset + 8 > length) return 1;
      const exifHeader = view.getUint32(offset + 2, false);
      if (exifHeader !== 0x45786966) {
        return 1;
      }
      const tiffStart = offset + 8;
      if (tiffStart + 8 > length) return 1;
      const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
      const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
      const ifdStart = tiffStart + firstIfdOffset;
      if (ifdStart + 2 > length) return 1;
      const entries = view.getUint16(ifdStart, littleEndian);
      for (let i = 0; i < entries; i++) {
        const entryOffset = ifdStart + 2 + i * 12;
        if (entryOffset + 12 > length) break;
        const tag = view.getUint16(entryOffset, littleEndian);
        if (tag === 0x0112) {
          const val = view.getUint16(entryOffset + 8, littleEndian);
          return val >= 1 && val <= 8 ? val : 1;
        }
      }
      return 1;
    } else if ((marker & 0xff00) !== 0xff00) {
      break;
    } else {
      const size = view.getUint16(offset, false);
      if (size < 2) break;
      offset += size;
    }
  }
  return 1;
}

function applyExifCanvasTransform(
  ctx: CanvasRenderingContext2D,
  orientation: number,
  width: number,
  height: number,
): void {
  switch (orientation) {
    case 2:
      ctx.transform(-1, 0, 0, 1, width, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, width, height);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, height);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, height, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, height, width);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, width);
      break;
    default:
      break;
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    } catch {
      resolve(null);
    }
  });
}

function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image in browser.'));
    };
    img.src = url;
  });
}

export async function preprocessPrescriptionFile(
  file: File,
): Promise<PreprocessedFileResult> {
  const originalBytes = file.size;

  if (!file || originalBytes === 0) {
    return {
      ok: false,
      originalBytes: 0,
      processedBytes: 0,
      wasCompressed: false,
      error: 'The selected file is empty. Please pick a clear photo or PDF.',
    };
  }

  if (!isSupportedPrescriptionFile(file)) {
    return {
      ok: false,
      originalBytes,
      processedBytes: 0,
      wasCompressed: false,
      error: 'Only JPG, PNG, WebP, HEIC images and PDF files are supported.',
    };
  }

  if (originalBytes > RAW_MAX_INPUT_BYTES) {
    return {
      ok: false,
      originalBytes,
      processedBytes: 0,
      wasCompressed: false,
      error: 'This file is over 25 MB. Please take a closer photo or choose a smaller file.',
    };
  }

  // Pass PDFs through untouched (enforcing 5 MB cap)
  if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
    if (originalBytes > 5 * 1024 * 1024) {
      return {
        ok: false,
        originalBytes,
        processedBytes: 0,
        wasCompressed: false,
        error: 'PDF is too large. Please upload a PDF under 5 MB.',
      };
    }
    return {
      ok: true,
      file,
      previewUrl: null,
      originalBytes,
      processedBytes: originalBytes,
      wasCompressed: false,
    };
  }

  // Try decoding and preprocessing image in-browser
  try {
    let sourceWidth = 0;
    let sourceHeight = 0;
    let drawSource: CanvasImageSource;
    let orientation = 1;
    let bitmapToClose: ImageBitmap | null = null;

    if (typeof createImageBitmap === 'function') {
      try {
        // Modern browsers automatically apply EXIF orientation with imageOrientation: 'from-image'
        const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        bitmapToClose = bmp;
        sourceWidth = bmp.width;
        sourceHeight = bmp.height;
        drawSource = bmp;
        orientation = 1; // Already oriented
      } catch {
        // Fallback to HTMLImageElement + manual EXIF orientation
        const buf = await file.slice(0, 131072).arrayBuffer();
        orientation = readJpegExifOrientation(buf);
        const img = await loadImageElement(file);
        sourceWidth = img.naturalWidth || img.width;
        sourceHeight = img.naturalHeight || img.height;
        drawSource = img;
      }
    } else {
      const buf = await file.slice(0, 131072).arrayBuffer();
      orientation = readJpegExifOrientation(buf);
      const img = await loadImageElement(file);
      sourceWidth = img.naturalWidth || img.width;
      sourceHeight = img.naturalHeight || img.height;
      drawSource = img;
    }

    const longest = Math.max(sourceWidth, sourceHeight);
    const scale = longest > MAX_LONGEST_SIDE_PX ? MAX_LONGEST_SIDE_PX / longest : 1;
    const drawW = Math.max(1, Math.round(sourceWidth * scale));
    const drawH = Math.max(1, Math.round(sourceHeight * scale));
    const swapsAxes = orientation >= 5 && orientation <= 8;
    const canvasW = swapsAxes ? drawH : drawW;
    const canvasH = swapsAxes ? drawW : drawH;

    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmapToClose?.close();
      throw new Error('Canvas 2D context unavailable.');
    }

    // White background so transparent PNGs / rotated edges don't turn black in JPEG
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.save();
    applyExifCanvasTransform(ctx, orientation, drawW, drawH);
    ctx.drawImage(drawSource, 0, 0, drawW, drawH);
    ctx.restore();
    bitmapToClose?.close();

    // Compress to JPEG under TARGET_MAX_BYTES (~1.5 MB)
    const qualities = [0.85, 0.76, 0.66, 0.55];
    let bestBlob: Blob | null = null;
    for (const q of qualities) {
      const candidate = await canvasToBlob(canvas, 'image/jpeg', q);
      if (!candidate) continue;
      bestBlob = candidate;
      if (candidate.size <= TARGET_MAX_BYTES) break;
    }

    if (!bestBlob) {
      throw new Error('Could not encode processed image.');
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'prescription';
    const processedFile = new File([bestBlob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
    const previewUrl = URL.createObjectURL(processedFile);

    return {
      ok: true,
      file: processedFile,
      previewUrl,
      originalBytes,
      processedBytes: processedFile.size,
      width: canvasW,
      height: canvasH,
      wasCompressed: processedFile.size < originalBytes || scale < 1 || isHeicFile(file),
    };
  } catch {
    // If browser cannot decode HEIC (e.g. Chrome on Windows/Android), pass HEIC to server for pillow-heif conversion
    if (isHeicFile(file) && originalBytes <= 5 * 1024 * 1024) {
      return {
        ok: true,
        file,
        previewUrl: null,
        originalBytes,
        processedBytes: originalBytes,
        wasCompressed: false,
        wasHeicPassThrough: true,
      };
    }
    return {
      ok: false,
      originalBytes,
      processedBytes: 0,
      wasCompressed: false,
      error:
        'Could not process this image in your browser. Try a JPG, PNG, or WebP photo, or take a new photo.',
    };
  }
}
