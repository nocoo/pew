import { describe, expect, it } from "bun:test";
import { computeCenterCropRect, validateLogoImage } from "../logo-image";

function makePngHeader(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(24);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.set([0x00, 0x00, 0x00, 0x0d], 8);
  buf.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(buf.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

function makeJpegHeader(width: number, height: number, sofMarker = 0xc0): Uint8Array {
  const buf = new Uint8Array(2 + 4 + 11 + 2);
  const view = new DataView(buf.buffer);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  // APP0 segment (length 2)
  buf[2] = 0xff;
  buf[3] = 0xe0;
  view.setUint16(4, 2, false);
  // SOF segment (length 9: 2 length + 1 precision + 2 height + 2 width + 2 tail)
  buf[6] = 0xff;
  buf[7] = sofMarker;
  view.setUint16(8, 9, false);
  buf[10] = 8;
  view.setUint16(11, height, false);
  view.setUint16(13, width, false);
  // EOI
  buf[17] = 0xff;
  buf[18] = 0xd9;
  return buf;
}

describe("validateLogoImage", () => {
  it("accepts valid PNG headers", () => {
    expect(validateLogoImage(makePngHeader(256, 256))).toEqual({
      mime: "image/png",
      width: 256,
      height: 256,
    });
  });

  it("accepts valid baseline and progressive JPEG headers", () => {
    expect(validateLogoImage(makeJpegHeader(256, 128, 0xc0))).toEqual({
      mime: "image/jpeg",
      width: 256,
      height: 128,
    });
    expect(validateLogoImage(makeJpegHeader(512, 512, 0xc2))).toEqual({
      mime: "image/jpeg",
      width: 512,
      height: 512,
    });
  });

  it("skips standalone restart markers and padding bytes in JPEG", () => {
    const buf = new Uint8Array([
      0xff, 0xd8, 0xff, 0xff, 0xd0, 0xff, 0xc0, 0x00, 0x09, 0x08, 0x00, 0x40, 0x00, 0x20, 0x00,
      0x00,
    ]);
    expect(validateLogoImage(buf)).toEqual({
      mime: "image/jpeg",
      width: 32,
      height: 64,
    });
  });

  it("rejects empty, truncated, or non-image buffers", () => {
    expect(validateLogoImage(new Uint8Array(0))).toBeNull();
    expect(validateLogoImage(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
    expect(validateLogoImage(makePngHeader(10, 10).slice(0, 20))).toBeNull();
    expect(validateLogoImage(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
    expect(validateLogoImage(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00]))).toBeNull();
    expect(validateLogoImage(new Uint8Array([0xff, 0xd8, 0xff, 0xff]))).toBeNull();
    expect(validateLogoImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBeNull();
    expect(validateLogoImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01]))).toBeNull();
    expect(validateLogoImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x99]))).toBeNull();
    expect(
      validateLogoImage(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x04, 0, 0])),
    ).toBeNull();
  });

  it("rejects PNG without IHDR chunk", () => {
    const buf = makePngHeader(256, 256);
    buf[12] = 0x58;
    expect(validateLogoImage(buf)).toBeNull();
  });

  it("rejects zero or oversized dimensions", () => {
    expect(validateLogoImage(makePngHeader(0, 256))).toBeNull();
    expect(validateLogoImage(makePngHeader(256, 0))).toBeNull();
    expect(validateLogoImage(makePngHeader(4097, 10))).toBeNull();
    expect(validateLogoImage(makeJpegHeader(4097, 10))).toBeNull();
  });
});

describe("computeCenterCropRect", () => {
  it("computes centered square crop for landscape, portrait, and square images", () => {
    expect(computeCenterCropRect(400, 200)).toEqual({ sx: 100, sy: 0, size: 200 });
    expect(computeCenterCropRect(200, 400)).toEqual({ sx: 0, sy: 100, size: 200 });
    expect(computeCenterCropRect(256, 256)).toEqual({ sx: 0, sy: 0, size: 256 });
  });
});
