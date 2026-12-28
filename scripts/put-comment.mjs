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
 *   --delete            その日のコメントを消す
 *   --show              その日のコメントを表示するだけ（書き込まない）
 *
 * ドライブの「写真日記」フォルダの 0000-00-00.json に、全部の日のコメントをまとめて置く（形は src/comments.ts）。
 * 書く前にドライブの最新を読み、その日の分だけを変えて保存し、読み直して確かめる。
 * URL と合言葉は環境変数で渡す（リポジトリやコマンドの履歴に残さないため、引数では受け取らない）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const COMMENTS_DATE = '0000-00-00';
export const MAX_COMMENT_CHARS = 2000;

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
  const out = { date: null, text: null, textFile: null, delete: false, show: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} の後に値がありません`);
      return argv[++i];
    };
    if (a === '--date') out.date = next();
    else if (a === '--text') out.text = next();
    else if (a === '--text-file') out.textFile = next();
    else if (a === '--delete') out.delete = true;
    else if (a === '--show') out.show = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error(`知らないオプションです: ${a}`);
  }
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

/** ドライブにある全部の日のコメント（{ 'YYYY-MM-DD': { text, updatedAt } }） */
export async function getComments(relay, fetchImpl = fetch) {
  const r = await call(relay, 'get', { date: COMMENTS_DATE }, fetchImpl);
  const src = r.entry && typeof r.entry === 'object' ? r.entry.comments : null;
  const out = {};
  if (src && typeof src === 'object') {
    for (const [d, v] of Object.entries(src)) {
      if (!isYmd(d)) continue;
      const text = typeof v === 'string' ? v : typeof v?.text === 'string' ? v.text : '';
      const t = normalizeComment(text);
      if (t) out[d] = { text: t, updatedAt: typeof v?.updatedAt === 'string' ? v.updatedAt : '' };
    }
  }
  return out;
}

/**
 * その日のコメントを入れる（text が空なら消す）。ドライブの最新を読んでから、その日だけを変えて保存し、読み直して確かめる。
 * 保存後のその日のコメント（消したら null）を返す。
 */
export async function putComment(relay, date, text, { fetchImpl = fetch, now = new Date() } = {}) {
  if (!isYmd(date)) throw new Error(`日付の形が正しくありません（YYYY-MM-DD）: ${date}`);
  const t = normalizeComment(text ?? '');
  if (Array.from(t).length > MAX_COMMENT_CHARS) throw new Error(`コメントが長すぎます（${MAX_COMMENT_CHARS}字まで）。`);
  const all = await getComments(relay, fetchImpl);
  if (t) all[date] = { text: t, updatedAt: now.toISOString() };
  else delete all[date];
  const comments = {};
  for (const d of Object.keys(all).sort()) comments[d] = all[d];
  await call(relay, 'save', { date: COMMENTS_DATE, entry: { app: 'photo-diary', kind: 'comments', version: 1, date: COMMENTS_DATE, text: '', comments } }, fetchImpl);
  const check = await getComments(relay, fetchImpl);
  const got = check[date]?.text ?? null;
  if (got !== (t || null)) throw new Error('保存したあとに読み直したら、内容が違いました。もう一度実行してください。');
  return got;
}

export function relayFromEnv(env = process.env) {
  const url = env.PHOTO_DIARY_RELAY_URL;
  const token = env.PHOTO_DIARY_RELAY_TOKEN;
  if (!url || !token) throw new Error('環境変数 PHOTO_DIARY_RELAY_URL（中継の …/exec の URL）と PHOTO_DIARY_RELAY_TOKEN（合言葉）を入れてください。');
  if (!/^https:\/\//.test(url)) throw new Error('PHOTO_DIARY_RELAY_URL は https:// で始まる URL にしてください。');
  return { url, token };
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = fetch, readText = (p) => readFileSync(p === '-' ? 0 : p, 'utf8'), log = console.log } = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    log('使い方: node scripts/put-comment.mjs --date YYYY-MM-DD (--text-file PATH | --text 文面 | --delete | --show)');
    return 0;
  }
  if (!isYmd(args.date)) throw new Error('--date YYYY-MM-DD を指定してください。');
  const relay = relayFromEnv(env);
  if (args.show) {
    const all = await getComments(relay, fetchImpl);
    log(all[args.date]?.text ?? '（この日のコメントはありません）');
    return 0;
  }
  let text;
  if (args.delete) text = '';
  else if (args.textFile !== null) text = readText(args.textFile);
  else if (args.text !== null) text = args.text;
  else throw new Error('--text-file PATH か --text 文面 か --delete を指定してください。');
  if (!args.delete && !normalizeComment(text)) throw new Error('コメントが空です（消す時は --delete）。');
  const saved = await putComment(relay, args.date, text, { fetchImpl });
  log(saved === null ? `${args.date} のコメントを消しました。` : `${args.date} のコメントを保存しました（${Array.from(saved).length}字）。`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => process.exit(code), (e) => {
    console.error(`エラー: ${e?.message ?? e}`);
    process.exit(1);
  });
}
