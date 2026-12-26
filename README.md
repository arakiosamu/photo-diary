# photo-diary

製本できる写真日記（Android Chrome / Google Drive / A5 PDF）

毎日、写真1枚と200字までの文章を記録して Google ドライブに保存します。期間を選んで、[製本直送.com](https://www.seichoku.com/) に入稿できる A5 の PDF を書き出せます。サーバーはなく、GitHub Pages で公開する静的なアプリです。

## できること

- **記録**: アプリを開くと今日の記録の画面です。カメラかギャラリーから写真を1枚選び、200字までの文章を書きます。文字数は見た目の1文字（書記素）で数え、残りの字数を表示します。写真はブラウザの中で向き（EXIF）を直し、長辺2400pxの JPEG に縮小してから保存します（PDF の写真枠 118×118mm で500dpi以上）。canvas で描き直すので、位置情報・撮影日・機種などの EXIF は保存する写真に残りません。
  - 写真の撮影日（EXIF）が開いている日と違う時は、「撮影日の記録にする」を出します（押すと、写真と書きかけの文章を持ってその日に移ります）。
  - 保存の時に知らせること: 絵文字など印刷できない字（PDF では「〓」になるか省かれます）、PDF で8行に入らない文章（文字は小さくしません）、すでに記録のある日の上書き。どれも確認してから保存します。
  - 保存に失敗した時は入力をそのまま残し、文章は端末にも残します（次に開いた時に戻します）。「保存済み」は保存できた時だけ出します。
- **保存先**: Google ドライブのマイドライブに「写真日記」フォルダを作り、1日ごとに `YYYY-MM-DD.jpg`（写真）と `YYYY-MM-DD.json`（日付・文章・メタデータ）を置きます。同じ日を開き直すと編集でき、JSON は同じファイルを上書きします（写真を差し替えた時は、古い写真をゴミ箱に移します）。ドライブへは、自分でデプロイする Google Apps Script のウェブアプリ（`gas/Code.gs`、以下「中継」）を通して保存します。Google ログインの画面や OAuth クライアント ID はいりません。
- **一覧**: 月ごとのカレンダー（写真のある日は写真の小さな画像）と、その月の記録のリストを表示します。日付を押すと、その日の記録を書き直したり削除したりできます。カレンダーの画像は、中継が version 3 の時に出ます（保存の時に小さな画像も一緒に置き、それより前の記録はドライブのサムネイルを使います）。
- **PDF 書き出し**: 期間、タイトル、製本のしかた（無線綴じ／中綴じ）、表紙と裏表紙の素材（12枚から選べます）を選んで、A5・1日1ページの PDF を作ります。記録のない日はとばし、本文のページ数は条件に合うよう白紙でそろえます。日本語フォント（Noto Sans JP）を埋め込みます。PDF はブラウザの中で作ります（pdf-lib と HarfBuzz）。
  - **書き出し前のチェック**: 300dpi に届かない写真、8行に入らない文章、印刷できない字、印刷面積率の見積もり（全ページ平均で50%未満か）を一覧にします。気になる点がある時は「このまま作る」を押すと作ります。
  - **本文ページのプレビュー**: 見開きで、余白・写真・日付・文章・ページ番号の位置を見られます（文章の折り返しと字形は PDF と同じ）。
  - **分冊の提案**: 本文の上限（無線綴じ500ページ、中綴じ48ページ）を超える期間では、なるべく月の境で何冊に分けるかを示し、押すとその冊の期間になります。
  - **月ごとの書き出し**: 1か月ずつ PDF を作り、あとで1つの PDF にまとめられます（表紙は最初の月、白紙と裏表紙は最後の月に入り、ページ番号はつながります）。
- **バックアップ**: ドライブにある全部の記録の文章と写真を1つの ZIP に書き出し、その ZIP からドライブに戻せます（すでにある日は、とばすか上書きするかを選べます）。ZIP の中身は日ごとの JSON と JPEG です。
- **ホーム画面に追加**（PWA）に対応しています。

入稿仕様は [docs/print-spec.md](docs/print-spec.md) にまとめています。

## 中継（Google Apps Script）のデプロイ

ページはドライブに直接は触れず、`gas/Code.gs` を Apps Script のウェブアプリとしてデプロイしたもの（中継）に、合言葉を付けて頼みます。中継は自分の Google アカウントの権限で動き、マイドライブの「写真日記」フォルダだけを読み書きします。

1. [Apps Script](https://script.google.com/) で「新しいプロジェクト」を作ります（名前の例: 写真日記の中継）。
2. 最初からある `コード.gs` の中身を消して、このリポジトリの `gas/Code.gs` の中身を貼り付けます。
3. 2行目の `const TOKEN = 'ここに合言葉';` を、自分で決めた長い合言葉に変えて保存します。合言葉はリポジトリに入れないでください（`gas/Code.gs` は伏せた版のまま）。
4. 右上の「デプロイ」→「新しいデプロイ」→ 種類の歯車で「**ウェブアプリ**」を選び、次のようにします。
   - **次のユーザーとして実行: 自分**
   - **アクセスできるユーザー: 全員**（ページから届くようにするため。合言葉が合わない頼みは中継が断ります）
5. 「デプロイ」を押すと、ドライブへのアクセスの許可を求められます。自分のアカウントを選んで許可します。「このアプリは Google で確認されていません」と出たら、「詳細」→「（プロジェクト名）に移動」で進みます（自分で作ったスクリプトなので問題ありません）。
6. 表示される「ウェブアプリ」の URL（`https://script.google.com/macros/s/…/exec`）を控えます。
7. 公開したページを開くと、最初に設定の画面が出ます。「中継の URL」と「合言葉」を入れて「確かめて保存」を押します。URL と合言葉はその端末（ブラウザの localStorage）にだけ保存されます。あとから右上の「設定」で変えられます。

**中継のコードを変えた時**（このリポジトリの `gas/Code.gs` が新しくなった時など）は、Apps Script に貼り直して保存し、「デプロイ」→「**デプロイを管理**」→ 鉛筆のボタン → バージョンを「**新バージョン**」にして「デプロイ」します。こうすると URL は変わりません（「新しいデプロイ」を作ると URL が変わります）。ページは中継の版（version）を確かめ、古ければ画面でデプロイし直すよう知らせます。今の版は version 4 です（version 3 でカレンダーの写真と一覧のその日のフォント、version 4 で一覧の文章を100字まで）。古い版のままでも使えますが、version 2 ではカレンダーの写真と一覧のフォントは出ません。version 3 までは、一覧の文章を100字まで出すために、40字で切れている日を1日ずつ写真ごと読みます（version 4 なら文章だけを1回で読みます）。

中継とのやりとり: デプロイの URL に POST し、`Content-Type` は `text/plain;charset=utf-8`（CORS のプリフライトを避けるため）、本文は JSON の `{token, action, ...}` です。action は `ping`・`list`・`get`・`save`・`delete`・`thumbs`（version 3 から）・`texts`（version 4 から）で、返事は `{ok, error?, ...}` です（詳しくは `gas/Code.gs` と `src/relay.ts`）。

## GitHub Pages で公開する

1. リポジトリの Settings → Pages → Build and deployment の Source を「**GitHub Actions**」にします。
2. `main` に push すると `.github/workflows/deploy.yml` がビルドして公開します。URL は `https://<ユーザー名>.github.io/photo-diary/` です。中継の URL と合言葉はビルドに入りません。
3. Android の Chrome で開き、メニューの「ホーム画面に追加」でアプリのように使えます。

以前の版で使っていたリポジトリ変数 `GOOGLE_CLIENT_ID` と、config.json の `googleClientId` は使わなくなりました。消して構いません。

## 開発

```sh
npm install
npm run dev          # http://localhost:5173
npm test             # ユニットテスト（中継は gas/Code.gs を偽の DriveApp の上で動かして確かめる）
npm run build
npx playwright install chromium
npm run e2e          # ブラウザのテスト（中継は同じく偽物）。画面写真は artifacts/screenshots/
```

### 見本 PDF と入稿仕様のチェック

poppler-utils（`pdfinfo`、`pdffonts`、`pdfimages`、`pdftotext`）と pypdf（`pip install -r requirements-dev.txt`）が必要です。

```sh
npm run verify-samples   # artifacts/ に見本 PDF を作り、自動チェックし、各ページを PNG にする
python3 scripts/check_pdf.py some.pdf --binding perfect --covers
```

チェックする項目:

- ページサイズ（塗り足し込み 154×216mm）と TrimBox・BleedBox
- ページ数の条件（中綴じ: 4〜48ページで4の倍数、無線綴じ: 本文20〜500ページで2の倍数）
- フォントがすべて埋め込まれていること
- 写真の実効解像度（300dpi 以上）。表紙・裏表紙の素材は、足りなければ警告を出します
- 文字と写真が安全域（裁断線の内側3mm）の中にあること
- 本文ページの写真と文字が余白（ノド18・小口12・天12・地14mm）の内側にあること。奇数ページはノドが左、偶数ページはノドが右。ページ番号は地の余白の中
- 透明効果や暗号化がないこと

### 表紙・裏表紙の素材

- `assets/sozai_A.jpg`〜`sozai_L.jpg`: 元の素材（2123×2977px前後、塗り足し込み A5 で約350dpi）
- `public/covers/`: 画素数はそのままで再圧縮したもの。PDF にはこちらを使います。素材を差し替えたら `npm run covers` で作り直します。
- `assets/web/*_480.jpg`: 画面のサムネイルとプレビュー用の小さい版
- 文字を置く枠（位置・縦書きか横書きか・文字色）は `src/coverDesign.ts` の `COVER_ARTS` で決めています。既定の組み合わせは `COVER_SET`（今は案1: 表紙E・裏表紙D）です。画面で選んだ組み合わせは端末（localStorage）に覚えます。

## フォント

- `public/fonts/NotoSansJP-Regular.ttf` は Noto Sans JP（SIL Open Font License 1.1、`public/fonts/OFL.txt`）です。PDF には使った文字だけのサブセットを埋め込みます。
- 書き出し画面で、表紙のタイトルと期間のフォント（OSのフォント／あさご本丸ゴシック／クッキーあんどクリーム／こはくとう）と、本文と日付のフォント（デフォルト／フロップデザインフォント／Aiko／クッキーあんどクリーム B／AMAYADORI／CinemaTime／SAKURA）を別々に選べます。どちらにも、丸ゴシックと手書き風（Zen丸ゴシック／はちまるポップ／油性マジック）と、明朝体（しっぽり明朝／BIZ UDP明朝／かもめ明朝／ヒラギノ明朝）があります。ファイルは `public/fonts/extra/` にあり、選んだものだけを読み込みます。選択は端末に覚えます。
- 記録の画面で、その日の文章のフォントを選べます（上の本文フォントから。選ばない日は、書き出し画面の本文フォント）。選んだフォントは、その日の JSON の `font` に入れてドライブに保存します（中継のコードは変えていません。前の版の記録は `font` がなく、本文フォントで描きます）。
  - 入力欄は Noto Sans JP のままです。選んだフォントでの見え方は、入力欄の下のプレビューに出します。一覧の文章の先頭と、書き出し画面の見本も同じ描き方です。
  - 画面での描き方は PDF と同じです。対応表（古い Mac のかなフォント）を通した字形の輪郭を SVG で描き、ない字は Noto Sans JP の輪郭で補います。折り返しも PDF と同じです（`src/svgText.ts`）。Noto Sans JP（約5.7MB）は、最初に描く時に1回だけ読みます。
  - 一覧は、中継（version 3）の一覧が返すその日のフォントで描きます。中継が古い版（version 2）の時は、一覧にフォントが入らないので、「開いたことのある日」と「この端末で保存した日」のフォントで描きます（端末に覚えます）。
- フォントは、ボタンを押すと下から出る一覧で選びます（`src/fontPicker.ts`）。各行は、フォントの名前（そのフォントの字で）と、特徴の1文（薄い灰色）です。名前の字は、フォントのファイルを読まずに済むよう、前もって輪郭にしてあります（`npm run font-labels` で `src/fontLabels.ts` を作ります。フォントを足した時は作り直します）。ヒラギノ明朝の名前だけは CSS の文字です。
- 「OSのフォント」と「デフォルト」は、PDF では Noto Sans JP を使います（ブラウザからは OS のフォントファイルを読めないため）。
- 選んだフォントにない字（漢字・数字・句読点など）は、1文字ずつ、見た目の近い漢字入りのフォントで補います（下の表。`fallbackId`）。そこにもない字と、補い先を決めていないフォントは Noto Sans JP で補います。補う字は、選んだフォントのかなの字面に合わせて大きさと高さを調整します。Noto Sans JP で補う時は、太いフォント（OS/2 の太さが 400 より大きい）なら細い縁取りで太らせます。

  | フォント | 補い先 | 選んだわけ |
  |---|---|---|
  | フロップデザインフォント | Zen丸ゴシック | 線の端が丸く、太さも近い |
  | Aiko | はちまるポップ | 細い手書きの線どうし |
  | クッキーあんどクリーム B・クッキーあんどクリーム | もちポップ（一覧には出さない） | 太くころんとした字どうし |
  | AMAYADORI | Zen丸ゴシック | 丸みがあり、太さが近い |
  | CinemaTime | Klee One（一覧には出さない） | 細い線の、すっきりした手書き |
  | SAKURA | もちポップ | 太く丸いポップな字どうし |
  | こはくとう | 油性マジック | 太く、手で書いた強弱がある |
  | かもめ明朝 | しっぽり明朝 | 明朝の中にゴシックが混ざらないように |

  候補（Zen丸ゴシックの Regular・Medium・Bold、はちまるポップ、油性マジック、もちポップ、Klee One の Regular・SemiBold、小杉丸ゴシック、M PLUS Rounded 1c）を、それぞれのフォントのかなと並べて描いて選びました。各フォントの見本は `npx tsx scripts/font-sheet.ts` で `artifacts/font-sheet.png` に作れます。
- 明朝体（しっぽり明朝・BIZ UDP明朝・かもめ明朝）と、Zen丸ゴシック・はちまるポップ・油性マジック・もちポップ・Klee One は TrueType で、使用許諾が埋め込みを許すので、PDF には使った字だけのサブセットをフォントとして埋め込みます（`src/textface.ts` の `embeddedMixedFace`）。同じファイルを本文と表紙の両方に使う時は、1つの埋め込みを分け合います。
- 上のフォント以外の字は、PDF ではアウトライン（図形）にして描きます。これらは CFF の OpenType で、pdf-lib では種類の食い違いなく埋め込めないためです（製本直送.com も、埋め込めないフォントはアウトライン化するよう案内しています）。同じ字は1回だけ図形にして使い回します。輪郭は HarfBuzz（harfbuzzjs）で取り出します。
- フォントの置き場所を変える時は、config.json に `fontBaseUrl`（例: `"./fonts/extra/"`）か、`titleFonts`（`{"asago": "https://…/asago.otf"}` のようにフォントの ID ごとの URL）を書きます。
- フロップデザインフォントWEB.otf は、漢字6720字と「。、」「」」に字の番号はありますが輪郭が空です。そのため、これらは Zen丸ゴシックで補っています。

### 丸ゴシックと手書き風

- Zen丸ゴシック（`ZenMaruGothic-Medium.ttf`。Regular より紙に印刷した時に読みやすい Medium）、はちまるポップ（`HachiMaruPop-Regular.ttf`）、油性マジック（`YuseiMagic-Regular.ttf`）、もちポップ（`MochiyPopOne-Regular.ttf`）、Klee One（`KleeOne-Regular.ttf`）は、どれも SIL Open Font License 1.1 です（google/fonts から。`public/fonts/extra/OFL-*.txt`）。もちポップと Klee One は、ほかのフォントの漢字を補うためだけに使い、一覧には出しません。

### 明朝体

- しっぽり明朝（`ShipporiMincho-Regular.ttf`、`public/fonts/extra/OFL-ShipporiMincho.txt`）と BIZ UDP明朝（`BIZUDPMincho-Regular.ttf`、`public/fonts/extra/OFL-BIZUDPMincho.txt`）は SIL Open Font License 1.1 です（google/fonts の ofl/shipporimincho・ofl/bizudpmincho から）。どちらも漢字を含みます。
- かもめ明朝フリー版（`KamomeMincho-Free.ttf`）は、かな・記号・全角英字の367字（漢字4字）だけです。ない字（漢字・数字・半角英字など）は、Noto Sans JP ではなく、しっぽり明朝で補います（画面も PDF も。しっぽり明朝にもない字は Noto Sans JP）。かもめ明朝を選ぶと、しっぽり明朝も読みます。
- ヒラギノ明朝は OS のフォントです。**フォントのファイルはリポジトリに入れず、ビルドにも含めません。**
  - 画面は CSS の `font-family: "Hiragino Mincho ProN"` で描きます（iPad・Mac）。入っていない端末では、しっぽり明朝で見せます。
  - PDF は、Mac の Chrome で Local Font Access API（`window.queryLocalFonts`）から HiraMinProN-W3 を読み、使った字だけを埋め込みます（CFF のまま。CIDFontType0・FontFile3/OpenType。fsType 8 で埋め込みは許されています）。ファイルが TTC の時は、その書体だけを取り出します（`src/fontFile.ts`）。
  - 権限を断った時・API がないブラウザ（iPad の Safari など）では、書き出す前に「ヒラギノ明朝はMacのChromeでだけ書き出せます。しっぽり明朝で代わりに書き出しますか？」とたずねます。黙って差し替えません。
  - `npm run sample-pdf` は、この Mac に `/System/Library/Fonts/ヒラギノ明朝 ProN.ttc` がある時だけヒラギノ明朝の見本を作ります（artifacts/ はコミットしません）。

### 古い Mac のかなフォント（AMAYADORI・CinemaTime・SAKURA）

- これらは1バイトのフォントで、ひらがなが英数字の文字コードの位置に入っています（JIS かなキーボードの配列。「a」の位置に「ち」、「3」の位置に「あ」など）。フォントファイルは変えずに、アプリの対応表（`src/legacyKana.ts`）で「かな → そのフォントの文字コード」に置き換えて描きます。
- 対応表の図: [AMAYADORI](docs/legacy-fonts/amayadori.png)・[CinemaTime](docs/legacy-fonts/cinetime.png)・[SAKURA](docs/legacy-fonts/sakura.png)（`npx tsx scripts/legacy-font-chart.ts` で作り直せます）。
- 清音・濁音・半濁音・小さいかな（ゎ を除く）・ー・、。はどのフォントにもあります。カタカナ・漢字・表にない字は Noto Sans JP で補います。AMAYADORI と CinemaTime の英数字の位置はかななので、英数字も Noto Sans JP で描きます。
- SAKURA は2つのファイルを1つの候補にしています。ひらがなは SAKURAh.TTF（SAKURAひらがな）、英数字と記号は SAKURA.TTF（全角の英数字も同じ字形）です。
- AMAYADORI は AMAYA48.TTF を使います。AMAYA72.TTF は同じデザインで、字幅が約3%狭く、黒い部分が約5%少なく、細い線の端の小さな跳ね（48 にある）がないだけです（どちらも太さ 400）。本文の大きさ（7〜10pt）では違いは 0.1〜0.2mm で見分けがつかないので、候補は1つにし、少し黒くて小さい字で読みやすい 48 を選びました（比べた図: [docs/legacy-fonts/amayadori-48-72.png](docs/legacy-fonts/amayadori-48-72.png)）。
- 使用許諾が fsType 1（埋め込み禁止）なので、PDF にはフォントとして埋め込まず、アウトラインで描きます。
- 使わない字形: 飾り（SAKURAh の桜など）、重複した字形、SAKURAh の 0x7B・0x7D（⌞ ⌝ の形で「」に見えないため）。
