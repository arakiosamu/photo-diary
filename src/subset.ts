/**
 * HarfBuzz（hb-subset, WebAssembly）でフォントをサブセット化する。
 * @pdf-lib/fontkit のサブセット化は Noto Sans JP で一部の字形が抜けるため、
 * 使う文字だけの TrueType を先に作り、pdf-lib にはサブセットせずに埋め込む。
 */
type HbExports = {
  memory: WebAssembly.Memory;
  malloc(n: number): number;
  free(p: number): void;
  hb_blob_create(data: number, len: number, mode: number, user: number, destroy: number): number;
  hb_blob_destroy(b: number): void;
  hb_blob_get_length(b: number): number;
  hb_blob_get_data(b: number, lenPtr: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_destroy(f: number): void;
  hb_face_reference_blob(f: number): number;
  hb_set_add(set: number, cp: number): void;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_destroy(i: number): void;
  hb_subset_input_unicode_set(i: number): number;
  hb_subset_input_set_flags(i: number, flags: number): void;
  hb_subset_input_get_flags(i: number): number;
  hb_subset_or_fail(face: number, input: number): number;
};

const HB_MEMORY_MODE_WRITABLE = 2;
/** CFF のサブルーチンを展開する（fontkit が CID 形式の CFF の一部の字形を読めないため） */
const HB_SUBSET_FLAGS_DESUBROUTINIZE = 0x4;
/** 字形の番号を元のまま残す（CID で字形を選ぶ CFF のフォントで、番号＝CID を保つため） */
const HB_SUBSET_FLAGS_RETAIN_GIDS = 0x2;

export async function loadSubsetter(wasm: BufferSource): Promise<(font: Uint8Array, codepoints: Iterable<number>, opts?: { desubroutinize?: boolean; retainGids?: boolean }) => Uint8Array> {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const hb = instance.exports as unknown as HbExports;
  return (font, codepoints, opts = {}) => {
    const fontPtr = hb.malloc(font.byteLength);
    new Uint8Array(hb.memory.buffer).set(font, fontPtr);
    const blob = hb.hb_blob_create(fontPtr, font.byteLength, HB_MEMORY_MODE_WRITABLE, 0, 0);
    const face = hb.hb_face_create(blob, 0);
    hb.hb_blob_destroy(blob);
    const input = hb.hb_subset_input_create_or_fail();
    try {
      if (!input) throw new Error('hb_subset_input_create_or_fail');
      const set = hb.hb_subset_input_unicode_set(input);
      for (const cp of codepoints) hb.hb_set_add(set, cp);
      let flags = hb.hb_subset_input_get_flags(input);
      if (opts.desubroutinize) flags |= HB_SUBSET_FLAGS_DESUBROUTINIZE;
      if (opts.retainGids) flags |= HB_SUBSET_FLAGS_RETAIN_GIDS;
      if (flags !== hb.hb_subset_input_get_flags(input)) hb.hb_subset_input_set_flags(input, flags);
      const sub = hb.hb_subset_or_fail(face, input);
      if (!sub) throw new Error('フォントのサブセット化に失敗しました');
      const out = hb.hb_face_reference_blob(sub);
      const ptr = hb.hb_blob_get_data(out, 0);
      const len = hb.hb_blob_get_length(out);
      // メモリが伸びている可能性があるので、ここでビューを取り直す
      const bytes = new Uint8Array(hb.memory.buffer).slice(ptr, ptr + len);
      hb.hb_blob_destroy(out);
      hb.hb_face_destroy(sub);
      if (len === 0) throw new Error('フォントのサブセット化に失敗しました');
      return bytes;
    } finally {
      if (input) hb.hb_subset_input_destroy(input);
      hb.hb_face_destroy(face);
      hb.free(fontPtr);
    }
  };
}
