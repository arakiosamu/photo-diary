#!/usr/bin/env bash
# 見本PDFを作り、自動チェックし、各ページをPNGにする。
set -euo pipefail
cd "$(dirname "$0")/.."
PY=${PYTHON:-python3}
npx tsx scripts/make-sample-pdf.ts
status=0
for f in artifacts/sample-set*.pdf; do
  $PY scripts/check_pdf.py "$f" --binding perfect --covers || status=1
done
$PY scripts/check_pdf.py artifacts/sample-saddle.pdf --binding saddle || status=1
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
fi
exit $status
