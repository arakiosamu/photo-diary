#!/usr/bin/env python3
"""見本PDFが製本直送.com の入稿仕様（docs/print-spec.md）に合うかを自動で確かめる。

使い方: python3 scripts/check_pdf.py artifacts/sample.pdf --binding perfect --covers
必要なもの: poppler-utils（pdfinfo, pdffonts, pdfimages, pdftotext）, pypdf
"""
import argparse
import os
import re
import subprocess
import sys

from pypdf import PdfReader
from pypdf.generic import ContentStream

MM = 72 / 25.4
PAGE_W, PAGE_H = 154 * MM, 216 * MM
BLEED = 3 * MM
SAFE = 3 * MM  # 裁断線の内側3mm
TOL = 0.05 * MM
MIN_DPI = 300  # 依頼: 写真は印刷サイズで 300dpi 以上
EMOJI_MIN_DPI = 600  # 絵文字の絵（/PhotoDiaryEmoji の印のある画像）は印刷される大きさで 600dpi 以上
# 本文の余白（仕上がり 148x210mm に対して mm）。左綴じ: 本文の奇数ページはノドが左、偶数ページはノドが右
GUTTER, FORE, TOP, BOTTOM = 18, 12, 12, 14
TRIM_W, TRIM_H = 148, 210

errors: list[str] = []
warnings: list[str] = []
notes: list[str] = []


def fail(msg: str) -> None:
    errors.append(msg)


def run(*cmd: str) -> str:
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def close(a: float, b: float) -> bool:
    return abs(a - b) <= TOL


def check_boxes(reader: PdfReader) -> None:
    for i, page in enumerate(reader.pages, 1):
        mb = [float(v) for v in page.mediabox]
        if not (close(mb[0], 0) and close(mb[1], 0) and close(mb[2], PAGE_W) and close(mb[3], PAGE_H)):
            fail(f"p{i}: MediaBox {mb} が 154x216mm（塗り足し込み）ではない")
        tb = [float(v) for v in page.trimbox]
        want = [BLEED, BLEED, PAGE_W - BLEED, PAGE_H - BLEED]
        if not all(close(a, b) for a, b in zip(tb, want)):
            fail(f"p{i}: TrimBox {tb} が仕上がり 148x210mm（四辺3mm内側）ではない")
        bb = [float(v) for v in page.bleedbox]
        if not all(close(a, b) for a, b in zip(bb, mb)):
            fail(f"p{i}: BleedBox {bb} が MediaBox と違う")
    notes.append(f"ページサイズ: 全{len(reader.pages)}ページ 154x216mm（仕上がり148x210mm＋塗り足し3mm）、TrimBox/BleedBox あり")


def check_page_count(n: int, binding: str, covers: bool) -> None:
    body = n - (2 if covers else 0)
    if binding == "saddle":
        ok = 4 <= body <= 48 and body % 4 == 0
        rule = "中綴じ: 4〜48ページ、4の倍数"
    else:
        ok = covers and 20 <= body <= 500 and body % 2 == 0
        rule = "無線綴じ: 本文20〜500ページ、2の倍数（表紙・裏表紙を除く）"
    if not ok:
        fail(f"ページ数 {n}（本文{body}）が条件（{rule}）を満たさない")
    notes.append(f"ページ数: 全{n}ページ、本文{body}ページ（{rule}）")


def check_fonts(path: str, reader: PdfReader) -> None:
    out = run("pdffonts", path).splitlines()[2:]
    if not out:
        fail("フォントが見つからない")
    for line in out:
        cols = line.split()
        # 末尾から: object ID(2) uni sub emb
        emb, sub, uni = cols[-5], cols[-4], cols[-3]
        if emb != "yes":
            fail(f"フォントが埋め込まれていない: {line}")
        if uni != "yes":
            fail(f"ToUnicode がない（文字のコピーや検索ができない）: {line}")
        notes.append(f"フォント: {cols[0]} emb={emb} sub={sub}")
    # pypdf でも FontFile があることを確かめる
    for i, page in enumerate(reader.pages, 1):
        fonts = page.get("/Resources", {}).get("/Font", {})
        for name, ref in fonts.items():
            f = ref.get_object()
            descs = []
            if "/DescendantFonts" in f:
                descs = [d.get_object() for d in f["/DescendantFonts"]]
            else:
                descs = [f]
            for d in descs:
                fd = d.get("/FontDescriptor")
                if fd is None or not any(k in fd.get_object() for k in ("/FontFile", "/FontFile2", "/FontFile3")):
                    fail(f"p{i}: フォント {name} に埋め込みデータがない")


def mat_mul(a, b):
    return [
        a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
    ]


def image_placements(reader: PdfReader):
    """各ページの画像の配置（ページ番号, 名前, 画素幅, 画素高, 描画の外接矩形 pt）"""
    for i, page in enumerate(reader.pages, 1):
        xobjs = page.get("/Resources", {}).get("/XObject", {})
        if not xobjs:
            continue
        content = ContentStream(page.get_contents(), reader)
        ctm = [1, 0, 0, 1, 0, 0]
        stack = []
        for operands, op in content.operations:
            if op == b"q":
                stack.append(ctm)
            elif op == b"Q":
                ctm = stack.pop()
            elif op == b"cm":
                ctm = mat_mul([float(v) for v in operands], ctm)
            elif op == b"Do":
                name = operands[0]
                xo = xobjs[name].get_object()
                if xo.get("/Subtype") != "/Image":
                    continue
                pts = [(0, 0), (1, 0), (0, 1), (1, 1)]
                xs = [ctm[0] * x + ctm[2] * y + ctm[4] for x, y in pts]
                ys = [ctm[1] * x + ctm[3] * y + ctm[5] for x, y in pts]
                yield i, name, int(xo["/Width"]), int(xo["/Height"]), (min(xs), min(ys), max(xs), max(ys)), xo


def is_emoji(xo) -> bool:
    """本文の絵文字の絵か（src/emojiPdf.ts が画像の辞書に /PhotoDiaryEmoji true を付ける）。写真の確かめからは外す"""
    return bool(xo.get("/PhotoDiaryEmoji", False))


def emoji_object_ids(reader: PdfReader) -> set[int]:
    """絵文字の絵の画像のオブジェクト番号（pdfimages -list の object 列と突き合わせる）"""
    ids: set[int] = set()
    for page in reader.pages:
        xobjs = page.get("/Resources", {}).get("/XObject", {}) or {}
        for name in xobjs:
            ref = xobjs.raw_get(name)
            xo = ref.get_object()
            if xo.get("/Subtype") == "/Image" and is_emoji(xo) and hasattr(ref, "idnum"):
                ids.add(ref.idnum)
    return ids


def check_images(reader: PdfReader, covers: bool) -> None:
    lo = BLEED + SAFE
    count = 0
    min_dpi = None
    emoji_count = 0
    emoji_min_dpi = None
    emoji_kinds: set = set()
    n = len(reader.pages)
    for i, name, w, h, (x0, y0, x1, y1), xo in image_placements(reader):
        dpi_x = w / ((x1 - x0) / 72)
        dpi_y = h / ((y1 - y0) / 72)
        dpi = min(dpi_x, dpi_y)
        if is_emoji(xo):
            # 絵文字の絵: 写真と取り違えない。印刷される大きさで 600dpi 以上・透明マスクなし・安全域の中
            emoji_count += 1
            emoji_kinds.add(xo.indirect_reference.idnum if xo.indirect_reference else id(xo))
            emoji_min_dpi = dpi if emoji_min_dpi is None else min(emoji_min_dpi, dpi)
            if dpi < EMOJI_MIN_DPI:
                fail(f"p{i}: 絵文字の絵 {name} の実効解像度 {dpi:.0f}dpi が {EMOJI_MIN_DPI}dpi 未満")
            if "/SMask" in xo or "/Mask" in xo:
                fail(f"p{i}: 絵文字の絵 {name} に透明マスクがある")
            if x0 < lo - TOL or y0 < lo - TOL or x1 > PAGE_W - lo + TOL or y1 > PAGE_H - lo + TOL:
                fail(f"p{i}: 絵文字の絵 {name} が安全域（裁断線の内側3mm）からはみ出している")
            continue
        if covers and i in (1, n):
            # 表紙・裏表紙の素材は塗り足しまで全面に敷く
            label = "表紙" if i == 1 else "裏表紙"
            if x0 > TOL or y0 > TOL or x1 < PAGE_W - TOL or y1 < PAGE_H - TOL:
                fail(f"p{i}: {label}の素材が塗り足しまで届いていない")
            if dpi < MIN_DPI:
                warnings.append(f"p{i}: {label}の素材の実効解像度が {dpi:.0f}dpi（{MIN_DPI}dpi 未満。印刷するとぼやける）")
            else:
                notes.append(f"{label}: 素材 {w}x{h}px、実効 {dpi:.0f}dpi、塗り足しまで全面")
            continue
        count += 1
        min_dpi = dpi if min_dpi is None else min(min_dpi, dpi)
        if dpi < MIN_DPI:
            fail(f"p{i}: 写真 {name} の実効解像度 {dpi:.0f}dpi が {MIN_DPI}dpi 未満")
        if x0 < lo - TOL or y0 < lo - TOL or x1 > PAGE_W - lo + TOL or y1 > PAGE_H - lo + TOL:
            fail(f"p{i}: 写真 {name} が安全域（裁断線の内側3mm）からはみ出している")
        if "/SMask" in xo or "/Mask" in xo:
            fail(f"p{i}: 写真 {name} に透明マスクがある")
        cs = xo.get("/ColorSpace")
        if cs not in ("/DeviceRGB", "/DeviceGray", "/DeviceCMYK"):
            notes.append(f"p{i}: 写真の色空間 {cs}")
    # pdfimages の結果とも突き合わせる
    notes.append(f"写真: {count}枚、最小の実効解像度 {min_dpi:.0f}dpi（基準 {MIN_DPI}dpi）" if count else "写真: なし")
    if emoji_count:
        notes.append(f"絵文字の絵: {emoji_count}か所（{len(emoji_kinds)}種類）、最小の実効解像度 {emoji_min_dpi:.0f}dpi（基準 {EMOJI_MIN_DPI}dpi）。写真の確かめからは外した")


def check_pdfimages(path: str, n: int, covers: bool, emoji_ids: set[int]) -> None:
    lines = run("pdfimages", "-list", path).splitlines()[2:]
    for line in lines:
        cols = line.split()
        if covers and int(cols[0]) in (1, n):
            continue  # 表紙・裏表紙は check_images で警告として扱う
        if int(cols[10]) in emoji_ids:
            continue  # 絵文字の絵は check_images で 600dpi を確かめる
        xppi, yppi = int(cols[12]), int(cols[13])
        if min(xppi, yppi) < MIN_DPI:
            fail(f"pdfimages: p{cols[0]} の画像が {xppi}x{yppi}ppi")


def check_text_safe_area(path: str, n: int) -> None:
    html = run("pdftotext", "-bbox", path, "-")
    lo = BLEED + SAFE
    words = 0
    page = 0
    for line in html.splitlines():
        if "<page " in line:
            page += 1
            m = re.search(r'width="([\d.]+)" height="([\d.]+)"', line)
            pw, ph = float(m.group(1)), float(m.group(2))
            continue
        m = re.search(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*)</word>', line)
        if not m:
            continue
        words += 1
        x0, y0, x1, y1 = (float(m.group(k)) for k in range(1, 5))
        if x0 < lo - TOL or y0 < lo - TOL or x1 > pw - lo + TOL or y1 > ph - lo + TOL:
            fail(f"p{page}: 文字「{m.group(5)}」({x0:.1f},{y0:.1f})-({x1:.1f},{y1:.1f})pt が安全域の外")
    if words == 0:
        fail("文字が1つも見つからない")
    notes.append(f"文字: {words}語すべて安全域（裁断線の内側3mm＝用紙端から6mm）の中")


def check_outlined_glyphs(reader: PdfReader) -> None:
    """アウトラインにした字（Form XObject）が安全域の中にあるか。"""
    lo = BLEED + SAFE
    count = 0
    for i, page in enumerate(reader.pages, 1):
        xobjs = page.get("/Resources", {}).get("/XObject", {})
        if not xobjs:
            continue
        content = ContentStream(page.get_contents(), reader)
        ctm = [1, 0, 0, 1, 0, 0]
        stack = []
        for operands, op in content.operations:
            if op == b"q":
                stack.append(ctm)
            elif op == b"Q":
                ctm = stack.pop()
            elif op == b"cm":
                ctm = mat_mul([float(v) for v in operands], ctm)
            elif op == b"Do":
                xo = xobjs[operands[0]].get_object()
                if xo.get("/Subtype") != "/Form":
                    continue
                count += 1
                bx0, by0, bx1, by1 = (float(v) for v in xo["/BBox"])
                m = [float(v) for v in xo.get("/Matrix", [1, 0, 0, 1, 0, 0])]
                t = mat_mul(m, ctm)
                pts = [(bx0, by0), (bx1, by0), (bx0, by1), (bx1, by1)]
                xs = [t[0] * x + t[2] * y + t[4] for x, y in pts]
                ys = [t[1] * x + t[3] * y + t[5] for x, y in pts]
                if min(xs) < lo - TOL or min(ys) < lo - TOL or max(xs) > PAGE_W - lo + TOL or max(ys) > PAGE_H - lo + TOL:
                    fail(f"p{i}: アウトラインにした字 {operands[0]} が安全域の外 ({min(xs):.1f},{min(ys):.1f})-({max(xs):.1f},{max(ys):.1f})pt")
    if count:
        notes.append(f"アウトラインにした字: {count}字すべて安全域の中")


def form_placements(reader: PdfReader):
    """アウトラインにした字（Form XObject）の外接矩形（ページ番号, (x0, y0, x1, y1) pt）"""
    for i, page in enumerate(reader.pages, 1):
        xobjs = page.get("/Resources", {}).get("/XObject", {})
        if not xobjs:
            continue
        content = ContentStream(page.get_contents(), reader)
        ctm = [1, 0, 0, 1, 0, 0]
        stack = []
        for operands, op in content.operations:
            if op == b"q":
                stack.append(ctm)
            elif op == b"Q":
                ctm = stack.pop()
            elif op == b"cm":
                ctm = mat_mul([float(v) for v in operands], ctm)
            elif op == b"Do":
                xo = xobjs[operands[0]].get_object()
                if xo.get("/Subtype") != "/Form":
                    continue
                bx0, by0, bx1, by1 = (float(v) for v in xo["/BBox"])
                m = [float(v) for v in xo.get("/Matrix", [1, 0, 0, 1, 0, 0])]
                t = mat_mul(m, ctm)
                pts = [(bx0, by0), (bx1, by0), (bx0, by1), (bx1, by1)]
                xs = [t[0] * x + t[2] * y + t[4] for x, y in pts]
                ys = [t[1] * x + t[3] * y + t[5] for x, y in pts]
                yield i, (min(xs), min(ys), max(xs), max(ys))


def text_words(path: str):
    """pdftotext -bbox の語（ページ番号, 文字, (x0, y0, x1, y1) pt、PDF と同じく下が原点）"""
    html = run("pdftotext", "-bbox", path, "-")
    page = 0
    for line in html.splitlines():
        if "<page " in line:
            page += 1
            continue
        m = re.search(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*)</word>', line)
        if m:
            x0, y0, x1, y1 = (float(m.group(k)) for k in range(1, 5))
            yield page, m.group(5), (x0, PAGE_H - y1, x1, PAGE_H - y0)


def check_margins(path: str, reader: PdfReader, covers: bool) -> None:
    """本文ページの写真・文字が余白（ノド18・小口12・天12・地14mm）の内側にあるか。
    ページ番号（数字だけの語）は地の余白の中（安全域の内側）に置く。奇数ページはノドが左、偶数ページはノドが右。"""
    n = len(reader.pages)
    first = 2 if covers else 1
    last = n - 1 if covers else n
    items: dict[int, list] = {}
    for i, name, w, h, box, xo in image_placements(reader):
        items.setdefault(i, []).append(("絵文字" if is_emoji(xo) else "写真", None, box))
    for i, box in form_placements(reader):
        items.setdefault(i, []).append(("字", None, box))
    for i, word, box in text_words(path):
        items.setdefault(i, []).append(("文字", word, box))
    checked = {1: 0, 0: 0}
    folios = 0
    for i in range(first, last + 1):
        body = i - first + 1
        left = GUTTER if body % 2 == 1 else FORE
        right = TRIM_W - (FORE if body % 2 == 1 else GUTTER)
        cx0, cx1 = BLEED + left * MM, BLEED + right * MM
        top = PAGE_H - BLEED - TOP * MM
        bottom = BLEED + BOTTOM * MM
        page_items = items.get(i, [])
        if page_items:
            checked[body % 2] += 1
        for kind, word, (x0, y0, x1, y1) in page_items:
            label = f"「{word}」" if word else ""
            if x0 < cx0 - TOL or x1 > cx1 + TOL:
                side = "奇数" if body % 2 == 1 else "偶数"
                fail(f"p{i}（本文{body}・{side}）: {kind}{label} が左右の余白（ノド{GUTTER}・小口{FORE}mm）にかかる x={(x0 - BLEED) / MM:.1f}〜{(x1 - BLEED) / MM:.1f}mm")
            if word is not None and re.fullmatch(r"\d+", word) and y1 <= bottom + TOL:
                folios += 1
                if y0 < BLEED + SAFE - TOL:
                    fail(f"p{i}: ページ番号「{word}」が安全域の外")
                continue
            if y1 > top + TOL or y0 < bottom - TOL:
                fail(f"p{i}（本文{body}）: {kind}{label} が天{TOP}・地{BOTTOM}mm の余白にかかる y={(PAGE_H - BLEED - y1) / MM:.1f}〜{(PAGE_H - BLEED - y0) / MM:.1f}mm（上から）")
    notes.append(f"本文の余白: 奇数ページ{checked[1]}・偶数ページ{checked[0]}ページの写真と文字がすべて余白の内側（奇数はノド左18mm、偶数はノド右18mm、天12・地14mm）。ページ番号{folios}個は地の余白の中")


def check_no_transparency(reader: PdfReader) -> None:
    for i, page in enumerate(reader.pages, 1):
        gs = page.get("/Resources", {}).get("/ExtGState", {})
        for name, ref in (gs or {}).items():
            g = ref.get_object()
            for key in ("/CA", "/ca"):
                if key in g and float(g[key]) < 1:
                    fail(f"p{i}: 透明効果 {name} {key}={g[key]}")
            if g.get("/SMask", "/None") != "/None":
                fail(f"p{i}: ソフトマスク {name}")
        if "/Group" in page:
            fail(f"p{i}: 透明グループがある")
    if reader.is_encrypted:
        fail("暗号化されている")
    notes.append("透明効果: なし、暗号化: なし")


MAX_FILE_BYTES = 1024 ** 3  # 製本直送.com: PDF は1ファイル 1GB まで（docs/print-spec.md）


def check_file_size(path: str) -> None:
    size = os.path.getsize(path)
    if size > MAX_FILE_BYTES:
        fail(f"ファイルの大きさ {size / 1024 ** 2:.0f}MB が入稿の上限 1GB を超えている（期間を分けて、何冊かにする）")
    else:
        notes.append(f"ファイルの大きさ: {size / 1024 ** 2:.1f}MB（上限 1GB）")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("--binding", choices=["saddle", "perfect"], default="perfect")
    ap.add_argument("--covers", action="store_true")
    args = ap.parse_args()

    reader = PdfReader(args.pdf)
    info = run("pdfinfo", args.pdf)
    pages = int(re.search(r"Pages:\s+(\d+)", info).group(1))
    if pages != len(reader.pages):
        fail("pdfinfo と pypdf でページ数が違う")

    check_file_size(args.pdf)
    check_boxes(reader)
    check_page_count(pages, args.binding, args.covers)
    check_fonts(args.pdf, reader)
    check_images(reader, args.covers)
    check_pdfimages(args.pdf, pages, args.covers, emoji_object_ids(reader))
    check_text_safe_area(args.pdf, pages)
    check_outlined_glyphs(reader)
    check_margins(args.pdf, reader, args.covers)
    check_no_transparency(reader)

    print(f"== {args.pdf} ({args.binding}{', 表紙あり' if args.covers else ''})")
    for n in notes:
        print("  OK  " + n)
    for w in warnings:
        print("  警告 " + w)
    for e in errors:
        print("  NG  " + e)
    print("結果: " + ("合格" if not errors else f"{len(errors)}件の問題") + (f"（警告{len(warnings)}件）" if warnings else ""))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
