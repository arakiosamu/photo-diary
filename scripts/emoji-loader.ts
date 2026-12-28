// 見本・測る用: 絵文字の絵を public/emoji/ から読む（アプリはページから fetch する）
import { existsSync, readFileSync } from 'node:fs';

export async function loadEmojiFiles(keys: string[]): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  for (const k of keys) {
    const p = `public/emoji/${k}.png`;
    if (existsSync(p)) out.set(k, new Uint8Array(readFileSync(p)));
  }
  return out;
}
