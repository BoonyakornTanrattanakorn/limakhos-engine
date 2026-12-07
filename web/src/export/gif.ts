/**
 * Minimal GIF89a encoder for indexed-colour animation frames (no dependencies).
 * Every frame covers the whole canvas and uses one shared global palette.
 */

export type Rgb = readonly [number, number, number];

export interface GifOptions {
  width: number;
  height: number;
  /** Global colour table, 2..256 entries. */
  palette: ReadonlyArray<Rgb>;
  /** Pixel palette indices, `width * height` per frame. */
  frames: ReadonlyArray<Uint8Array>;
  /** Display time per frame in hundredths of a second. */
  delaysCs: ReadonlyArray<number>;
  /** Number of loops; 0 = forever. */
  loop?: number;
}

class ByteSink {
  private buf = new Uint8Array(1024);
  length = 0;

  byte(b: number): void {
    if (this.length >= this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.length++] = b & 0xff;
  }

  word(w: number): void {
    this.byte(w);
    this.byte(w >> 8);
  }

  ascii(s: string): void {
    for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i));
  }

  bytes(b: ArrayLike<number>): void {
    for (let i = 0; i < b.length; i++) this.byte(b[i]);
  }

  result(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/** Smallest LZW minimum code size (2..8) able to represent `colors` indices. */
export function lzwMinCodeSize(colors: number): number {
  let bits = 2;
  while (1 << bits < colors) bits++;
  return bits;
}

/** GIF flavoured LZW compression of palette indices; returns the raw code stream bytes. */
export function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const out = new ByteSink();
  let bitBuf = 0;
  let bitCount = 0;
  let codeSize = minCodeSize + 1;

  const emit = (code: number) => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      out.byte(bitBuf & 0xff);
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  let dict = new Map<number, number>();
  let next = eoi + 1;
  emit(clear);
  if (indices.length === 0) {
    emit(eoi);
    if (bitCount > 0) out.byte(bitBuf & 0xff);
    return out.result();
  }

  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next - 1 === 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      dict = new Map();
      next = eoi + 1;
      codeSize = minCodeSize + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bitCount > 0) out.byte(bitBuf & 0xff);
  return out.result();
}

export function encodeGif(opts: GifOptions): Uint8Array {
  const { width, height, palette, frames } = opts;
  if (palette.length < 2 || palette.length > 256) throw new RangeError("palette must have 2..256 colours");
  if (width < 1 || height < 1 || width > 0xffff || height > 0xffff) throw new RangeError("bad GIF size");
  const px = width * height;
  for (const f of frames) {
    if (f.length !== px) throw new RangeError("frame size does not match the canvas");
  }

  let tableBits = 1;
  while (1 << tableBits < palette.length) tableBits++;
  const tableSize = 1 << tableBits;
  const minCode = lzwMinCodeSize(palette.length);

  const g = new ByteSink();
  g.ascii("GIF89a");
  g.word(width);
  g.word(height);
  g.byte(0x80 | ((tableBits - 1) << 4) | (tableBits - 1)); // global table, colour resolution, size
  g.byte(0); // background colour index
  g.byte(0); // pixel aspect ratio
  for (let i = 0; i < tableSize; i++) {
    const c = palette[i] ?? [0, 0, 0];
    g.byte(c[0]);
    g.byte(c[1]);
    g.byte(c[2]);
  }

  // Netscape looping extension.
  g.byte(0x21);
  g.byte(0xff);
  g.byte(11);
  g.ascii("NETSCAPE2.0");
  g.byte(3);
  g.byte(1);
  g.word(opts.loop ?? 0);
  g.byte(0);

  frames.forEach((frame, i) => {
    const delay = Math.max(2, Math.round(opts.delaysCs[i] ?? 100));
    g.byte(0x21); // graphic control extension
    g.byte(0xf9);
    g.byte(4);
    g.byte(0x04); // dispose: leave in place, no transparency
    g.word(delay);
    g.byte(0);
    g.byte(0);

    g.byte(0x2c); // image descriptor
    g.word(0);
    g.word(0);
    g.word(width);
    g.word(height);
    g.byte(0); // no local table, not interlaced

    g.byte(minCode);
    const data = lzwEncode(frame, minCode);
    for (let p = 0; p < data.length; p += 255) {
      const n = Math.min(255, data.length - p);
      g.byte(n);
      g.bytes(data.subarray(p, p + n));
    }
    g.byte(0);
  });

  g.byte(0x3b);
  return g.result();
}
