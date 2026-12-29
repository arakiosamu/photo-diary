#!/usr/bin/env node
/**
 * ママからのコメントを、日付を指定してGoogleドライブに保存する（中継 gas/Code.gs の save を使う。中継のコードは変えない）。
 *
 *   PHOTO_DIARY_RELAY_URL=https://script.google.com/macros/s/…/exec \
 *   PHOTO_DIARY_RELAY_TOKEN=合言葉 \
 *   node scripts/put-comment.mjs --date 2026-12-27 --text-file comment.txt
 *
 * オプション:
 *   --date YYYY-MM-DD   コメントの日（必須）
 *   --text-file PATH    コメントの文面のファイル（UTF-8。「-」なら標準入力）
 *   --text '文面'        文面をそのまま渡す（--text-file の代わり）
 *   --image PATH        写真を足す（JPEG か PNG。4回まで。今ある写真の後ろに足す。1日4枚まで）
 *   --remove-images     その日の写真を全部外す（--image と一緒なら、入れ替える）
 *   --delete            その日のコメントを消す（文面も写真も）
 *   --show              その日のコメントを表示するだけ（書き込まない）
 *
 * 文面を渡さずに --image / --remove-images だけなら、文面はそのまま。文面だけ渡すと、写真はそのまま（消えない）。
 * 写真は向きを直し（EXIF の Orientation）、長辺 1600px に縮めた JPEG にして送る（位置情報などの EXIF は入らない）。
 *
 * ドライブの「写真日記」フォルダの 0000-00-00.json に、全部の日のコメントをまとめて置く（形は src/comments.ts）。
 * 写真は1枚ずつ、暦にない日付の置き場（src/comments.ts の commentPhotoDate。月+72/84、日+0/40）に置く。
 * 書く前にドライブの最新を読み、その日の分だけを変えて保存し、読み直して確かめる。
 * URL と合言葉は環境変数で渡す（リポジトリやコマンドの履歴に残さないため、引数では受け取らない）。
 */
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const COMMENTS_DATE = '0000-00-00';
export const MAX_COMMENT_CHARS = 2000;
/** src/comments.ts と同じ */
export const MAX_COMMENT_PHOTOS = 4;
export const COMMENT_PHOTO_EDGE = 1600;
export const COMMENT_PHOTO_KIND = 'photo-diary-comment-photo';

/** src/comments.ts の commentPhotoDate と同じ（slot 1〜4 → 月+72/+84、日+0/+40） */
export function commentPhotoDate(date, slot) {
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_COMMENT_PHOTOS) throw new Error(`コメントの写真の置き場が正しくありません: ${slot}`);
  const m = Number(date.slice(5, 7)) + (slot <= 2 ? 72 : 84);
  const d = Number(date.slice(8, 10)) + (slot % 2 === 0 ? 40 : 0);
  return `${date.slice(0, 4)}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** src/comments.ts の parseCommentPhotos と同じ */
export function parseCommentPhotos(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const { slot, width, height } = p;
    if (!Number.isInteger(slot) || slot < 1 || slot > MAX_COMMENT_PHOTOS || seen.has(slot)) continue;
    seen.add(slot);
    out.push({ slot, width: typeof width === 'number' && width > 0 ? width : 0, height: typeof height === 'number' && height > 0 ? height : 0 });
    if (out.length >= MAX_COMMENT_PHOTOS) break;
  }
  return out;
}

export function isYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? '')) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** src/comments.ts の normalizeComment と同じ */
export function normalizeComment(raw) {
  return String(raw).replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
}

export function parseArgs(argv) {
  const out = { date: null, text: null, textFile: null, delete: false, show: false, images: [], removeImages: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} の後に値がありません`);
      return argv[++i];
    };
    if (a === '--date') out.date = next();
    else if (a === '--text') out.text = next();
    else if (a === '--text-file') out.textFile = next();
    else if (a === '--image') out.images.push(next());
    else if (a === '--remove-images') out.removeImages = true;
    else if (a === '--delete') out.delete = true;
    else if (a === '--show') out.show = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error(`知らないオプションです: ${a}`);
  }
  if (out.images.length > MAX_COMMENT_PHOTOS) throw new Error(`--image は${MAX_COMMENT_PHOTOS}回までです。`);
  return out;
}

async function call(relay, action, payload, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(relay.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: relay.token, action, ...payload }),
      redirect: 'follow',
    });
  } catch (e) {
    throw new Error(`中継に届きませんでした: ${e?.message ?? e}`);
  }
  let j;
  try {
    j = await res.json();
  } catch {
    throw new Error(`中継の返事を読めませんでした（HTTP ${res.status}）。URL（…/exec）を確かめてください。`);
  }
  if (!j.ok) throw new Error(j.error === 'unauthorized' ? '合言葉が違います。' : `中継でエラーが起きました: ${j.error}`);
  return j;
}

/** ドライブにある全部の日のコメント（{ 'YYYY-MM-DD': { text, updatedAt, photos? } }） */
export async function getComments(relay, fetchImpl = fetch) {
  const r = await call(relay, 'get', { date: COMMENTS_DATE }, fetchImpl);
  const src = r.entry && typeof r.entry === 'object' ? r.entry.comments : null;
  const out = {};
  if (src && typeof src === 'object') {
    for (const [d, v] of Object.entries(src)) {
      if (!isYmd(d)) continue;
      const text = typeof v === 'string' ? v : typeof v?.text === 'string' ? v.text : '';
      const t = normalizeComment(text);
      const photos = parseCommentPhotos(v?.photos);
      if (t || photos.length) out[d] = { text: t, updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : '', ...(photos.length ? { photos } : {}) };
    }
  }
  return out;
}

/**
 * その日のコメントを変える。ドライブの最新を読んでから、その日だけを変えて保存し、読み直して確かめる。
 *   text … 文面（null・undefined なら今の文面のまま。'' なら文面を消す）
 *   images … 足す写真（{ bytes: JPEG, width, height }。processImage で縮めたもの）。今ある写真の後ろに足す
 *   removeImages … 今ある写真を外す
 * 文面も写真もなくなれば、その日のコメントを消す。保存後のその日のコメント（消したら null）を返す。
 * 送る順: 新しい写真（使っていない置き場へ）→ 0000-00-00.json → 外した写真の置き場をゴミ箱へ。
 */
export async function updateComment(relay, date, { text, images = [], removeImages = false } = {}, { fetchImpl = fetch, now = new Date() } = {}) {
  if (!isYmd(date)) throw new Error(`日付の形が正しくありません（YYYY-MM-DD）: ${date}`);
  const t = text === null || text === undefined ? null : normalizeComment(text);
  if (t !== null && Array.from(t).length > MAX_COMMENT_CHARS) throw new Error(`コメントが長すぎます（${MAX_COMMENT_CHARS}字まで）。`);
  const all = await getComments(relay, fetchImpl);
  const cur = all[date];
  const prev = cur?.photos ?? [];
  const kept = removeImages ? [] : prev;
  if (kept.length + images.length > MAX_COMMENT_PHOTOS) {
    throw new Error(`写真は1日${MAX_COMMENT_PHOTOS}枚までです（いま${kept.length}枚、足すのは${images.length}枚）。入れ替える時は --remove-images も付けてください。`);
  }
  const used = new Set(kept.map((p) => p.slot));
  const prevSlots = prev.map((p) => p.slot);
  const free = [1, 2, 3, 4].filter((s) => !used.has(s));
  const order = [...free.filter((s) => !prevSlots.includes(s)), ...free.filter((s) => prevSlots.includes(s))];
  const photos = kept.map((p) => ({ ...p }));
  for (const [i, img] of images.entries()) {
    const slot = order[i];
    await call(relay, 'save', {
      date: commentPhotoDate(date, slot),
      entry: { app: 'photo-diary', kind: COMMENT_PHOTO_KIND, version: 1, of: date, slot, text: '' },
      photo: Buffer.from(img.bytes).toString('base64'),
    }, fetchImpl);
    photos.push({ slot, width: img.width, height: img.height });
  }
  const newText = t ?? cur?.text ?? '';
  if (newText || photos.length) all[date] = { text: newText, updatedAt: now.toISOString(), ...(photos.length ? { photos } : {}) };
  else delete all[date];
  const comments = {};
  for (const d of Object.keys(all).sort()) comments[d] = all[d];
  await call(relay, 'save', { date: COMMENTS_DATE, entry: { app: 'photo-diary', kind: 'comments', version: 1, date: COMMENTS_DATE, text: '', comments } }, fetchImpl);
  const keep = new Set(all[date]?.photos?.map((p) => p.slot) ?? []);
  for (const slot of prevSlots) if (!keep.has(slot)) await call(relay, 'delete', { date: commentPhotoDate(date, slot) }, fetchImpl);
  const check = (await getComments(relay, fetchImpl))[date] ?? null;
  const want = all[date] ?? null;
  if ((check?.text ?? null) !== (want?.text ?? null) || (check?.photos?.length ?? 0) !== (want?.photos?.length ?? 0)) {
    throw new Error('保存したあとに読み直したら、内容が違いました。もう一度実行してください。');
  }
  return check;
}

/**
 * その日のコメントの文面を入れる（text が空なら文面を消す。写真はそのまま。文面も写真もなければその日を消す）。
 * 保存後のその日の文面（その日のコメントがなくなったら null）を返す。
 */
export async function putComment(relay, date, text, opts = {}) {
  const got = await updateComment(relay, date, { text: text ?? '' }, opts);
  return got ? got.text : null;
}

// ---------- 写真を縮める（Node だけで。jpeg-js と @pdf-lib/upng を使う） ----------

/** JPEG の EXIF の Orientation（1〜8。なければ 1） */
export function jpegOrientation(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let p = 2;
  while (p + 4 <= bytes.length && bytes[p] === 0xff) {
    const marker = bytes[p + 1];
    const len = (bytes[p + 2] << 8) | bytes[p + 3];
    if (marker === 0xda) break;
    if (marker === 0xe1 && bytes[p + 4] === 0x45 && bytes[p + 5] === 0x78 && bytes[p + 6] === 0x69 && bytes[p + 7] === 0x66) {
      const t = p + 10;
      const le = bytes[t] === 0x49;
      const u16 = (o) => (le ? bytes[t + o] | (bytes[t + o + 1] << 8) : (bytes[t + o] << 8) | bytes[t + o + 1]);
      const u32 = (o) => (le ? (bytes[t + o] | (bytes[t + o + 1] << 8) | (bytes[t + o + 2] << 16)) + bytes[t + o + 3] * 2 ** 24 : bytes[t + o] * 2 ** 24 + ((bytes[t + o + 1] << 16) | (bytes[t + o + 2] << 8) | bytes[t + o + 3]));
      const ifd = u32(4);
      const n = u16(ifd);
      for (let i = 0; i < n; i++) {
        const e = ifd + 2 + i * 12;
        if (u16(e) === 0x0112) {
          const v = u16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    p += 2 + len;
  }
  return 1;
}

/** 長辺を maxEdge に（拡大はしない） */
export function fitSize(w, h, maxEdge = COMMENT_PHOTO_EDGE) {
  const s = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** RGBA を面積の平均で縮める */
function shrink(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return src;
  const out = new Uint8Array(dw * dh * 4);
  const fx = sw / dw;
  const fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * fy);
    const y1 = Math.max(y0 + 1, Math.min(sh, Math.floor((y + 1) * fy)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * fx);
      const x1 = Math.max(x0 + 1, Math.min(sw, Math.floor((x + 1) * fx)));
      let r = 0, g = 0, b = 0, a = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * sw + x0) * 4;
        for (let xx = x0; xx < x1; xx++, i += 4) { r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3]; }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * dw + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
    }
  }
  return out;
}

/** EXIF の向き（1〜8）どおりに回す・裏返す。回した後の幅と高さも返す */
export function orient(src, w, h, o) {
  if (o === 1) return { data: src, width: w, height: h };
  const swap = o >= 5;
  const W = swap ? h : w;
  const H = swap ? w : h;
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // 表示の (x, y) が、元の画素のどこか
      let sx, sy;
      switch (o) {
        case 2: sx = w - 1 - x; sy = y; break;
        case 3: sx = w - 1 - x; sy = h - 1 - y; break;
        case 4: sx = x; sy = h - 1 - y; break;
        case 5: sx = y; sy = x; break;
        case 6: sx = y; sy = h - 1 - x; break;
        case 7: sx = w - 1 - y; sy = h - 1 - x; break;
        case 8: sx = w - 1 - y; sy = x; break;
        default: sx = x; sy = y;
      }
      const i = (sy * w + sx) * 4;
      const j = (y * W + x) * 4;
      out[j] = src[i]; out[j + 1] = src[i + 1]; out[j + 2] = src[i + 2]; out[j + 3] = src[i + 3];
    }
  }
  return { data: out, width: W, height: H };
}

/**
 * 写真のファイル（JPEG・PNG）を、向きを直して長辺 maxEdge px に縮めた JPEG にする。EXIF（位置情報など）は入らない。
 * 透明なところは白にする。{ bytes, width, height } を返す。
 */
export async function processImage(bytes, { maxEdge = COMMENT_PHOTO_EDGE, quality = 85 } = {}) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let rgba, w, h, o = 1;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  let jpeg;
  try {
    jpeg = (await import('jpeg-js')).default;
  } catch {
    throw new Error('写真を縮めるのに jpeg-js が要ります。リポジトリで npm ci（または npm install）をしてから実行してください。');
  }
  if (isJpeg) {
    const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024, maxResolutionInMP: 200 });
    rgba = img.data; w = img.width; h = img.height;
    o = jpegOrientation(buf);
  } else if (isPng) {
    const m = await import('@pdf-lib/upng');
    const UPNG = m.default?.default ?? m.default;
    const img = UPNG.decode(buf);
    rgba = new Uint8Array(UPNG.toRGBA8(img)[0]); w = img.width; h = img.height;
  } else {
    throw new Error('写真は JPEG か PNG にしてください（HEIC などは、写真アプリで JPEG に書き出してから）。');
  }
  // 先に縮めてから回す（回すのは小さい画像で）
  const swap = o >= 5;
  const fit = fitSize(swap ? h : w, swap ? w : h, maxEdge);
  const small = shrink(rgba, w, h, swap ? fit.height : fit.width, swap ? fit.width : fit.height);
  const r = orient(small, swap ? fit.height : fit.width, swap ? fit.width : fit.height, o);
  // 透明なところは白に
  const d = r.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a !== 255) { const k = a / 255; d[i] = d[i] * k + 255 * (1 - k); d[i + 1] = d[i + 1] * k + 255 * (1 - k); d[i + 2] = d[i + 2] * k + 255 * (1 - k); d[i + 3] = 255; }
  }
  const out = jpeg.encode({ data: d, width: r.width, height: r.height }, quality);
  return { bytes: new Uint8Array(out.data), width: r.width, height: r.height };
}

export function relayFromEnv(env = process.env) {
  const url = env.PHOTO_DIARY_RELAY_URL;
  const token = env.PHOTO_DIARY_RELAY_TOKEN;
  if (!url || !token) throw new Error('環境変数 PHOTO_DIARY_RELAY_URL（中継の …/exec の URL）と PHOTO_DIARY_RELAY_TOKEN（合言葉）を入れてください。');
  if (!/^https:\/\//.test(url)) throw new Error('PHOTO_DIARY_RELAY_URL は https:// で始まる URL にしてください。');
  return { url, token };
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = fetch, readText = (p) => readFileSync(p === '-' ? 0 : p, 'utf8'), readBytes = (p) => new Uint8Array(readFileSync(p)), log = console.log } = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    log('使い方: node scripts/put-comment.mjs --date YYYY-MM-DD [--text-file PATH | --text 文面] [--image PATH（4回まで）] [--remove-images] | --delete | --show');
    return 0;
  }
  if (!isYmd(args.date)) throw new Error('--date YYYY-MM-DD を指定してください。');
  const relay = relayFromEnv(env);
  if (args.show) {
    const c = (await getComments(relay, fetchImpl))[args.date];
    log(c ? `${c.text || '（文面なし）'}${c.photos?.length ? `\n（写真${c.photos.length}枚）` : ''}` : '（この日のコメントはありません）');
    return 0;
  }
  let text = null;
  if (args.delete) text = '';
  else if (args.textFile !== null) text = readText(args.textFile);
  else if (args.text !== null) text = args.text;
  else if (!args.images.length && !args.removeImages) throw new Error('--text-file PATH か --text 文面 か --image PATH か --remove-images か --delete を指定してください。');
  if (!args.delete && text !== null && !normalizeComment(text)) throw new Error('コメントが空です（消す時は --delete）。');
  if (args.delete && args.images.length) throw new Error('--delete と --image は一緒に使えません。');
  // 写真は送る前に全部縮めておく（読めない写真があれば、何も書き込まずに止める）
  const images = [];
  for (const p of args.images) {
    try {
      images.push(await processImage(readBytes(p)));
    } catch (e) {
      throw new Error(`${p}: ${e?.message ?? e}`);
    }
  }
  const saved = await updateComment(relay, args.date, { text, images, removeImages: args.removeImages || args.delete }, { fetchImpl });
  if (!saved) log(`${args.date} のコメントを消しました。`);
  else log(`${args.date} のコメントを保存しました（${Array.from(saved.text).length}字、写真${saved.photos?.length ?? 0}枚）。`);
  return 0;
}

/** このファイルを直接実行したか（/var → /private/var のような別名のパスから実行しても合うように、本当のパスで比べる） */
export function isMain(argv1 = process.argv[1], selfUrl = import.meta.url) {
  if (!argv1) return false;
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  return real(fileURLToPath(selfUrl)) === real(argv1);
}

if (isMain()) {
  main().then((code) => process.exit(code), (e) => {
    console.error(`エラー: ${e?.message ?? e}`);
    process.exit(1);
  });
}
