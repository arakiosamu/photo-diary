#!/usr/bin/env bash
# 見本PDFを作り、自動チェックし、各ページをPNGにする。
set -euo pipefail
cd "$(dirname "$0")/.."
PY=${PYTHON:-python3}
mkdir -p artifacts
npx tsx scripts/make-sample-pdf.ts | tee artifacts/.make-sample.log
# 1日に写真を1〜4枚並べた見本と、並べ方の候補の見本（artifacts/photo-layouts.svg）
npx tsx scripts/make-photos-sample.ts
status=0
for f in artifacts/sample-30days.pdf artifacts/sample-set*.pdf artifacts/cover-*.pdf artifacts/font-*.pdf; do
  $PY scripts/check_pdf.py "$f" --binding perfect --covers || status=1
done
$PY scripts/check_pdf.py artifacts/sample-saddle.pdf --binding saddle || status=1
$PY scripts/check_pdf.py artifacts/sample-overflow.pdf --binding saddle || status=1
$PY scripts/check_pdf.py artifacts/sample-dayfont.pdf --binding saddle || status=1
$PY scripts/check_pdf.py artifacts/sample-photos.pdf --binding saddle || status=1
# 文章の多い日の見本: 300字と上限の字数は字を小さくして入り、改行の多い日（12行）だけがあふれる
grep -q "sample-textfit-default.pdf.*あふれ: 2026-12-13（12/11行）" artifacts/.make-sample.log && echo "文章の多い日のあふれ: OK" || { echo "文章の多い日のあふれが想定と違う"; status=1; }
# 明朝体の見本（ヒラギノ明朝は、この Mac にある時だけ作る。artifacts/ はコミットしない）
for f in artifacts/sample-mincho-*.pdf; do
  $PY scripts/check_pdf.py "$f" --binding saddle --covers || status=1
done
for f in artifacts/body-*.pdf artifacts/sample-emoji-*.pdf artifacts/sample-textfit-*.pdf; do
  $PY scripts/check_pdf.py "$f" --binding saddle || status=1
done
# 表紙の解像度が足りない時に警告が出ることを確かめる（480px の画面用素材を表紙にした PDF）
if [ -f artifacts/sample-lowres.pdf ]; then
  out=$($PY scripts/check_pdf.py artifacts/sample-lowres.pdf --binding perfect --covers || true)
  echo "$out" | grep -q "警告 p1: 表紙の素材の実効解像度" && echo "低解像度の表紙の警告: OK" || { echo "低解像度の表紙の警告が出ない"; status=1; }
fi
if [ "${PNG:-1}" = "1" ] && command -v pdftoppm >/dev/null; then
  for f in artifacts/sample-*.pdf; do
    b=$(basename "$f" .pdf)
    mkdir -p "artifacts/pages/$b"
    pdftoppm -r 80 -png "$f" "artifacts/pages/$b/page"
  done
  # 本文のフォントごとの本文ページ（2〜8ページ目）
  for f in artifacts/body-*.pdf; do
    b=$(basename "$f" .pdf)
    mkdir -p "artifacts/pages/$b"
    pdftoppm -r 80 -png "$f" "artifacts/pages/$b/page"
  done
  # フォントごとの表紙
  mkdir -p artifacts/pages/fonts
  for f in artifacts/font-*.pdf; do
    [ -f "$f" ] || continue
    pdftoppm -r 80 -png -f 1 -l 1 -singlefile "$f" "artifacts/pages/fonts/$(basename "$f" .pdf)-front"
  done
  # 素材ごとの表紙と裏表紙
  mkdir -p artifacts/pages/covers
  for f in artifacts/cover-*.pdf; do
    k=$(basename "$f" .pdf | sed 's/cover-//')
    n=$(pdfinfo "$f" | awk '/^Pages:/{print $2}')
    pdftoppm -r 80 -png -f 1 -l 1 -singlefile "$f" "artifacts/pages/covers/${k}-front"
    pdftoppm -r 80 -png -f "$n" -l "$n" -singlefile "$f" "artifacts/pages/covers/${k}-back"
  done
fi
exit $status
