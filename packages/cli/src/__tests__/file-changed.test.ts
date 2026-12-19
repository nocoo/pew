import { describe, it, expect } from "bun:test";
import { fileUnchanged, isInodeReused } from "../utils/file-changed.js";

describe("fileUnchanged", () => {
  const curr = {
    inode: 100,
    mtimeMs: 1709827200000,
    size: 4096,
    ctimeMs: 1709827200500,
    birthtimeMs: 1709827000000,
  };

  it("returns false when prev is undefined (first scan)", () => {
    expect(fileUnchanged(undefined, curr)).toBe(false);
  });

  it("returns true when all tracked fields match", () => {
    const prev = { ...curr };
    expect(fileUnchanged(prev, curr)).toBe(true);
  });

  it("returns true for legacy cursor lacking ctimeMs/birthtimeMs when inode+mtime+size match", () => {
    const prev = { inode: 100, mtimeMs: 1709827200000, size: 4096 };
    expect(fileUnchanged(prev, curr)).toBe(true);
  });

  it("returns false when inode differs (file replaced)", () => {
    const prev = { ...curr, inode: 999 };
    expect(fileUnchanged(prev, curr)).toBe(false);
  });

  it("returns false when mtimeMs differs (file modified)", () => {
    const prev = { ...curr, mtimeMs: 1709827100000 };
    expect(fileUnchanged(prev, curr)).toBe(false);
  });

  it("returns false when size differs (content changed)", () => {
    const prev = { ...curr, size: 2048 };
    expect(fileUnchanged(prev, curr)).toBe(false);
  });

  it("returns false when ctimeMs differs even if inode+mtimeMs+size match", () => {
    const prev = { ...curr, ctimeMs: 1709827200100 };
    expect(fileUnchanged(prev, curr)).toBe(false);
  });

  it("returns false when positive birthtimeMs differs (inode reuse)", () => {
    const prev = { ...curr, birthtimeMs: 1709826000000 };
    expect(fileUnchanged(prev, curr)).toBe(false);
  });

  it("ignores non-positive birthtimeMs on filesystems without birth time", () => {
    const prev = { ...curr, birthtimeMs: 0 };
    expect(fileUnchanged(prev, { ...curr, birthtimeMs: 0 })).toBe(true);
  });

  it("returns false when prev.mtimeMs is undefined (old cursor format)", () => {
    const prev = { inode: 100, size: 4096 };
    expect(fileUnchanged(prev, curr)).toBe(false);
  });

  it("returns false when prev.size is undefined (old cursor format)", () => {
    const prev = { inode: 100, mtimeMs: 1709827200000 };
    expect(fileUnchanged(prev, curr)).toBe(false);
  });

  it("returns false when both mtimeMs and size are undefined (old cursor)", () => {
    const prev = { inode: 100 };
    expect(fileUnchanged(prev, curr)).toBe(false);
  });
});

describe("isInodeReused", () => {
  const curr = {
    inode: 100,
    mtimeMs: 1709827200000,
    size: 4096,
    ctimeMs: 1709827200500,
    birthtimeMs: 1709827000000,
  };

  it("returns true when inode matches and positive birthtimeMs differs", () => {
    expect(isInodeReused({ inode: 100, birthtimeMs: 1709826000000 }, curr)).toBe(true);
  });

  it("returns false when inode differs, birthtimeMs matches, or birthtimeMs is absent/zero", () => {
    expect(isInodeReused({ inode: 101, birthtimeMs: 1709826000000 }, curr)).toBe(false);
    expect(isInodeReused({ inode: 100, birthtimeMs: curr.birthtimeMs }, curr)).toBe(false);
    expect(isInodeReused({ inode: 100, birthtimeMs: 0 }, curr)).toBe(false);
    expect(isInodeReused({ inode: 100 }, curr)).toBe(false);
    expect(isInodeReused(undefined, curr)).toBe(false);
  });
});
