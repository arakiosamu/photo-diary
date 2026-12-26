/**
 * フォントファイルの小さな道具。
 * TrueType Collection（.ttc。ヒラギノ明朝など、1つのファイルに複数の書体）から、1書体を単独のフォントとして取り出す。
 */

/** TTC か */
export function isCollection(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && bytes[0] === 0x74 && bytes[1] === 0x74 && bytes[2] === 0x63 && bytes[3] === 0x66; // 'ttcf'
}

/** TTC の index 番目の書体を、単独の OpenType / TrueType にする */
export function collectionFace(bytes: Uint8Array, index: number): Uint8Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(8);
  if (index < 0 || index >= count) throw new Error('書体の番号が範囲の外です');
  const off = dv.getUint32(12 + index * 4);
  const num = dv.getUint16(off + 4);
  const tables: { tag: number; sum: number; o: number; len: number }[] = [];
  for (let i = 0; i < num; i++) {
    const r = off + 12 + i * 16;
    tables.push({ tag: dv.getUint32(r), sum: dv.getUint32(r + 4), o: dv.getUint32(r + 8), len: dv.getUint32(r + 12) });
  }
  let size = 12 + num * 16;
  for (const t of tables) size += (t.len + 3) & ~3;
  const out = new Uint8Array(size);
  const od = new DataView(out.buffer);
  out.set(bytes.subarray(off, off + 12), 0);
  let p = 12 + num * 16;
  tables.forEach((t, i) => {
    const r = 12 + i * 16;
    od.setUint32(r, t.tag);
    od.setUint32(r + 4, t.sum);
    od.setUint32(r + 8, p);
    od.setUint32(r + 12, t.len);
    out.set(bytes.subarray(t.o, t.o + t.len), p);
    p += (t.len + 3) & ~3;
  });
  return out;
}

/** 書体の PostScript 名（name テーブルの ID 6）。読めなければ null */
export function postScriptName(face: Uint8Array): string | null {
  const dv = new DataView(face.buffer, face.byteOffset, face.byteLength);
  const num = dv.getUint16(4);
  for (let i = 0; i < num; i++) {
    const r = 12 + i * 16;
    if (String.fromCharCode(face[r], face[r + 1], face[r + 2], face[r + 3]) !== 'name') continue;
    const base = dv.getUint32(r + 8);
    const count = dv.getUint16(base + 2);
    const strings = base + dv.getUint16(base + 4);
    for (let k = 0; k < count; k++) {
      const rec = base + 6 + k * 12;
      const platform = dv.getUint16(rec);
      const nameId = dv.getUint16(rec + 6);
      if (nameId !== 6) continue;
      const len = dv.getUint16(rec + 8);
      const o = strings + dv.getUint16(rec + 10);
      let s = '';
      if (platform === 3 || platform === 0) for (let j = 0; j < len; j += 2) s += String.fromCharCode(dv.getUint16(o + j));
      else for (let j = 0; j < len; j++) s += String.fromCharCode(face[o + j]);
      if (s) return s;
    }
  }
  return null;
}

/** フォントファイル（単独でも TTC でも）から、PostScript 名の書体を取り出す。見つからなければ null */
export function faceByPostScriptName(bytes: Uint8Array, name: string): Uint8Array | null {
  if (!isCollection(bytes)) return postScriptName(bytes) === name ? bytes : null;
  const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8);
  for (let i = 0; i < count; i++) {
    const face = collectionFace(bytes, i);
    if (postScriptName(face) === name) return face;
  }
  return null;
}
