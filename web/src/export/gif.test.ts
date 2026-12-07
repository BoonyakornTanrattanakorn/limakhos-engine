import { describe, expect, it } from "vitest";
import { encodeGif, lzwEncode, lzwMinCodeSize } from "./gif";

/** Reference LZW decoder used to verify the encoder. */
function lzwDecode(data: Uint8Array, minCodeSize: number, expectedLength: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let table: number[][] = [];
  const reset = () => {
    table = [];
    for (let i = 0; i < clear; i++) table[i] = [i];
    table[clear] = [];
    table[eoi] = [];
    codeSize = minCodeSize + 1;
  };
  reset();
  const out: number[] = [];
  let bitPos = 0;
  let prev: number[] | null = null;
  const read = (): number => {
    let code = 0;
    for (let i = 0; i < codeSize; i++) {
      const byte = data[bitPos >> 3] ?? 0;
      code |= ((byte >> (bitPos & 7)) & 1) << i;
      bitPos++;
    }
    return code;
  };
  while (out.length < expectedLength + 1 && bitPos < data.length * 8) {
    const code = read();
    if (code === clear) {
      reset();
      prev = null;
      continue;
    }
    if (code === eoi) break;
    let entry: number[];
    if (code < table.length) entry = table[code];
    else if (prev) entry = [...prev, prev[0]];
    else throw new Error("bad code");
    out.push(...entry);
    if (prev) {
      table.push([...prev, entry[0]]);
      if (table.length === 1 << codeSize && codeSize < 12) codeSize++;
    }
    prev = entry;
  }
  return Uint8Array.from(out);
}

describe("lzwEncode", () => {
  const roundTrip = (indices: Uint8Array, colors: number) => {
    const min = lzwMinCodeSize(colors);
    const decoded = lzwDecode(lzwEncode(indices, min), min, indices.length);
    expect(Array.from(decoded)).toEqual(Array.from(indices));
  };

  it("round-trips a short run", () => {
    roundTrip(Uint8Array.from([0, 0, 0, 1, 1, 0, 2, 3]), 4);
  });

  it("round-trips pseudo-random data that fills and resets the 4096-entry table", () => {
    let seed = 12345;
    const data = new Uint8Array(60_000);
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      data[i] = (seed >> 16) % 16;
    }
    roundTrip(data, 16);
  });

  it("round-trips long single-colour runs", () => {
    roundTrip(new Uint8Array(100_000).fill(1), 2);
  });

  it("picks the minimum code size from the colour count", () => {
    expect(lzwMinCodeSize(2)).toBe(2);
    expect(lzwMinCodeSize(4)).toBe(2);
    expect(lzwMinCodeSize(5)).toBe(3);
    expect(lzwMinCodeSize(256)).toBe(8);
  });
});

describe("encodeGif", () => {
  const palette = [
    [0, 0, 0],
    [255, 255, 255],
    [255, 0, 0],
  ] as const;

  it("writes a valid GIF89a container", () => {
    const frame = new Uint8Array(4 * 3).fill(1);
    const gif = encodeGif({ width: 4, height: 3, palette, frames: [frame, frame], delaysCs: [50, 100] });
    expect(String.fromCharCode(...gif.slice(0, 6))).toBe("GIF89a");
    expect(gif[6] | (gif[7] << 8)).toBe(4);
    expect(gif[8] | (gif[9] << 8)).toBe(3);
    expect(gif[gif.length - 1]).toBe(0x3b);
    // Two image descriptors.
    expect(Array.from(gif).filter((b) => b === 0x2c).length).toBeGreaterThanOrEqual(2);
  });

  it("rejects mismatching frames and bad palettes", () => {
    expect(() =>
      encodeGif({ width: 2, height: 2, palette, frames: [new Uint8Array(3)], delaysCs: [10] }),
    ).toThrow();
    expect(() =>
      encodeGif({ width: 2, height: 2, palette: [[0, 0, 0]], frames: [], delaysCs: [] }),
    ).toThrow();
  });
});
