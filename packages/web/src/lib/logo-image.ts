export const MAX_LOGO_FILE_SIZE = 2 * 1024 * 1024;
export const MAX_LOGO_DIMENSION = 4096;
export const MAX_LOGO_PIXELS = 16_777_216;
export const LOGO_OUTPUT_SIZE = 256;
export const LOGO_JPEG_QUALITY = 0.8;

export type LogoImageMime = "image/jpeg" | "image/png";

export interface ValidatedLogoImage {
  mime: LogoImageMime;
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function isPng(buf: Uint8Array): boolean {
  if (buf.length < 24) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (buf[i] !== PNG_SIGNATURE[i]) return false;
  }
  return buf[12] === 0x49 && buf[13] === 0x48 && buf[14] === 0x44 && buf[15] === 0x52;
}

function parsePngDimensions(buf: Uint8Array): { width: number; height: number } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function parseJpegDimensions(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    return null;
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 2;
  while (offset + 1 < buf.length) {
    while (offset < buf.length && buf[offset] === 0xff) {
      offset++;
    }
    if (offset >= buf.length) return null;
    const marker = buf[offset];
    if (marker === undefined) return null;
    offset++;

    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (offset + 2 > buf.length) return null;
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > buf.length) return null;

    if (isJpegSofMarker(marker)) {
      if (segmentLength < 7) return null;
      const height = view.getUint16(offset + 3, false);
      const width = view.getUint16(offset + 5, false);
      return { width, height };
    }

    offset += segmentLength;
  }
  return null;
}

function areValidDimensions(width: number, height: number): boolean {
  return (
    width >= 1 &&
    height >= 1 &&
    width <= MAX_LOGO_DIMENSION &&
    height <= MAX_LOGO_DIMENSION &&
    width * height <= MAX_LOGO_PIXELS
  );
}

export function validateLogoImage(buf: Uint8Array): ValidatedLogoImage | null {
  if (isPng(buf)) {
    const { width, height } = parsePngDimensions(buf);
    return areValidDimensions(width, height) ? { mime: "image/png", width, height } : null;
  }

  const jpeg = parseJpegDimensions(buf);
  if (jpeg && areValidDimensions(jpeg.width, jpeg.height)) {
    return { mime: "image/jpeg", width: jpeg.width, height: jpeg.height };
  }

  return null;
}

export function computeCenterCropRect(
  srcWidth: number,
  srcHeight: number,
): { sx: number; sy: number; size: number } {
  const size = Math.min(srcWidth, srcHeight);
  return {
    sx: Math.floor((srcWidth - size) / 2),
    sy: Math.floor((srcHeight - size) / 2),
    size,
  };
}
