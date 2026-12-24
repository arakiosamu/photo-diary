import { openOutlineFont } from './hbfont';
import { LEGACY_MAPS, remapFont, type LegacyMapId, type LegacyPart } from './legacyKana';
import type { OutlineFont } from './textface';

export type BodyLegacy = { map: LegacyMapId; extra?: { bytes: Uint8Array; map: LegacyMapId } } | null;

/**
 * 本文のフォントを、字形の輪郭を取り出せる形で開く（PDF と画面のプレビューで同じもの）。
 * 古い Mac のかなフォントは対応表を通す。bytes が null なら null（Noto Sans JP だけで描く）。
 */
export async function openBodyOutline(bytes: Uint8Array | null, legacy: BodyLegacy | undefined): Promise<OutlineFont | null> {
  if (!bytes) return null;
  const outline = await openOutlineFont(bytes);
  if (!legacy) return outline;
  const parts: LegacyPart[] = [{ font: outline, map: LEGACY_MAPS[legacy.map] }];
  if (legacy.extra) parts.push({ font: await openOutlineFont(legacy.extra.bytes), map: LEGACY_MAPS[legacy.extra.map] });
  return remapFont(parts);
}
