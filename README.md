# photo-diary

製本できる写真日記（Android Chrome / Google Drive / A5 PDF）

毎日、写真1枚と200字までの文章を記録して Google ドライブに保存します。期間を選んで、[製本直送.com](https://www.seichoku.com/) に入稿できる A5 の PDF を書き出せます。サーバーはなく、GitHub Pages で公開する静的なアプリです。

## できること

- **記録**: カメラかギャラリーから写真を1枚選び、200字までの文章を書きます。文字数は見た目の1文字（書記素）で数え、残りの字数を表示します。写真はブラウザの中で向き（EXIF）を直し、長辺2400pxに縮小してから保存します（PDF の写真枠で500dpi以上）。
- **保存先**: Google ドライブのマイドライブに「写真日記」フォルダを作り、1日ごとに `YYYY-MM-DD.jpg`（写真）と `YYYY-MM-DD.json`（日付・文章・メタデータ）を置きます。同じ日を開き直すと編集でき、同じファイルを上書きします。権限は `drive.file` だけで、このアプリが作ったファイルにしか触れません。
- **一覧**: 月ごとのカレンダーと、その月の記録のリストを表示します。
- **PDF 書き出し**: 期間、製本のしかた（無線綴じ／中綴じ）、表紙と裏表紙の素材（12枚から選べます）を選んで、A5・1日1ページの PDF を作ります。日本語フォント（Noto Sans JP）を埋め込みます。PDF はブラウザの中で作ります（pdf-lib と HarfBuzz）。
- **ホーム画面に追加**（PWA）に対応しています。

入稿仕様は [docs/print-spec.md](docs/print-spec.md) にまとめています。

## Google Cloud Console の設定（OAuth クライアント ID の作り方）

クライアント ID は秘密の情報ではありません。ただし、コードには書かず、設定で渡します。

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作ります（既存のものでも構いません）。
2. 「API とサービス」→「ライブラリ」で **Google Drive API** を有効にします。
3. 「API とサービス」→「OAuth 同意画面」（Google Auth Platform の「ブランディング」）を設定します。
   - ユーザーの種類は「外部」にします。
   - アプリ名（例: 写真日記）とサポートメールを入れます。
   - 「データアクセス」でスコープ `https://www.googleapis.com/auth/drive.file` を追加します。
   - 公開ステータスが「テスト」の間は、「対象」でテストユーザーに自分の Google アカウントを追加します。テストのままだと、ログインが7日ごとに切れることがあります。`drive.file` は機密性の低いスコープなので、「本番環境」に公開しても審査はいりません。
4. 「認証情報」→「認証情報を作成」→「OAuth クライアント ID」を選びます。
   - アプリケーションの種類は「**ウェブ アプリケーション**」にします。
   - 「**承認済みの JavaScript 生成元**」に、公開する URL のオリジンを入れます。
     - GitHub Pages: `https://<ユーザー名>.github.io`（例: `https://arakiosamu.github.io`）。パス（`/photo-diary/`）は入れません。
     - 手元で試す時: `http://localhost:5173` と `http://localhost:4173`
   - 「承認済みのリダイレクト URI」は空のままで構いません（トークンクライアントはポップアップを使います）。
5. 作成すると表示される「クライアント ID」（`xxxx.apps.googleusercontent.com`）を控えます。

### クライアント ID の渡し方

どちらか一方で設定します。

- **GitHub Pages（GitHub Actions でビルドする場合）**: リポジトリの Settings → Secrets and variables → Actions → **Variables** に `GOOGLE_CLIENT_ID` を作り、クライアント ID を入れます。ビルドの時に `VITE_GOOGLE_CLIENT_ID` として埋め込まれます。
- **手元**: `.env.local` に `VITE_GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com` と書きます。または `public/config.json` に `{"googleClientId": "xxxx.apps.googleusercontent.com"}` と書きます。config.json はビルドし直さずに差し替えられ、環境変数より優先されます。どちらのファイルも git には入りません。

## GitHub Pages で公開する

1. リポジトリの Settings → Pages → Build and deployment の Source を「**GitHub Actions**」にします。
2. 上の `GOOGLE_CLIENT_ID` 変数を作ります。
3. `main` に push すると `.github/workflows/deploy.yml` がビルドして公開します。URL は `https://<ユーザー名>.github.io/photo-diary/` です。
4. Android の Chrome で開き、メニューの「ホーム画面に追加」でアプリのように使えます。

## 開発

```sh
npm install
npm run dev          # http://localhost:5173
npm test             # ユニットテスト（Drive は偽物で確かめる）
npm run build
npx playwright install chromium
npm run e2e          # ブラウザのテスト（偽の Google ログインと Drive）。画面写真は artifacts/screenshots/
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
- 写真の実効解像度（350dpi 以上）。表紙・裏表紙の素材は、足りなければ警告を出します
- 文字と写真が安全域（裁断線の内側3mm）の中にあること
- 透明効果や暗号化がないこと

### 表紙・裏表紙の素材

- `assets/sozai_A.jpg`〜`sozai_L.jpg`: 元の素材（2123×2977px前後、塗り足し込み A5 で約350dpi）
- `public/covers/`: 画素数はそのままで再圧縮したもの。PDF にはこちらを使います。素材を差し替えたら `npm run covers` で作り直します。
- `assets/web/*_480.jpg`: 画面のサムネイルとプレビュー用の小さい版
- 文字を置く枠（位置・縦書きか横書きか・文字色）は `src/coverDesign.ts` の `COVER_ARTS` で決めています。既定の組み合わせは `COVER_SET`（今は案1: 表紙E・裏表紙D）です。画面で選んだ組み合わせは端末（localStorage）に覚えます。

## フォント

- `public/fonts/NotoSansJP-Regular.ttf` は Noto Sans JP（SIL Open Font License 1.1、`public/fonts/OFL.txt`）です。PDF には使った文字だけのサブセットを埋め込みます。
- 書き出し画面で、表紙のタイトルと期間のフォント（OSのフォント／あさご本丸ゴシック／クッキーあんどクリーム／こはくとう）と、本文と日付のフォント（デフォルト／フロップデザインフォント／Aiko／クッキーあんどクリーム B／AMAYADORI／CinemaTime／SAKURA）を別々に選べます。ファイルは `public/fonts/extra/` にあり、選んだものだけを読み込みます。選択は端末に覚えます。
- 「OSのフォント」と「デフォルト」は、PDF では Noto Sans JP を使います（ブラウザからは OS のフォントファイルを読めないため）。
- 選んだフォントにない字（漢字・数字・句読点など）は、1文字ずつ Noto Sans JP で補います。補う字は、選んだフォントのかなの字面に合わせて大きさと高さを調整し、太いフォント（OS/2 の太さが 400 より大きい）では細い縁取りで太らせます。
- 選んだフォントの字は、PDF ではアウトライン（図形）にして描きます。これらは CFF の OpenType で、pdf-lib では種類の食い違いなく埋め込めないためです（製本直送.com も、埋め込めないフォントはアウトライン化するよう案内しています）。同じ字は1回だけ図形にして使い回します。輪郭は HarfBuzz（harfbuzzjs）で取り出します。
- フォントの置き場所を変える時は、config.json に `fontBaseUrl`（例: `"./fonts/extra/"`）か、`titleFonts`（`{"asago": "https://…/asago.otf"}` のようにフォントの ID ごとの URL）を書きます。見つからない時は画面でファイルを選ぶと、Google ドライブの「写真日記」フォルダに保存して、次からそこから読みます。
- フロップデザインフォントWEB.otf は、漢字6720字と「。、」「」」に字の番号はありますが輪郭が空です。そのため、これらは Noto Sans JP で補っています。

### 古い Mac のかなフォント（AMAYADORI・CinemaTime・SAKURA）

- これらは1バイトのフォントで、ひらがなが英数字の文字コードの位置に入っています（JIS かなキーボードの配列。「a」の位置に「ち」、「3」の位置に「あ」など）。フォントファイルは変えずに、アプリの対応表（`src/legacyKana.ts`）で「かな → そのフォントの文字コード」に置き換えて描きます。
- 対応表の図: [AMAYADORI](docs/legacy-fonts/amayadori.png)・[CinemaTime](docs/legacy-fonts/cinetime.png)・[SAKURA](docs/legacy-fonts/sakura.png)（`npx tsx scripts/legacy-font-chart.ts` で作り直せます）。
- 清音・濁音・半濁音・小さいかな（ゎ を除く）・ー・、。はどのフォントにもあります。カタカナ・漢字・表にない字は Noto Sans JP で補います。AMAYADORI と CinemaTime の英数字の位置はかななので、英数字も Noto Sans JP で描きます。
- SAKURA は2つのファイルを1つの候補にしています。ひらがなは SAKURAh.TTF（SAKURAひらがな）、英数字と記号は SAKURA.TTF（全角の英数字も同じ字形）です。
- AMAYADORI は AMAYA48.TTF を使います。AMAYA72.TTF は同じデザインで、字幅が約3%狭く、黒い部分が約5%少なく、細い線の端の小さな跳ね（48 にある）がないだけです（どちらも太さ 400）。本文の大きさ（7〜10pt）では違いは 0.1〜0.2mm で見分けがつかないので、候補は1つにし、少し黒くて小さい字で読みやすい 48 を選びました（比べた図: [docs/legacy-fonts/amayadori-48-72.png](docs/legacy-fonts/amayadori-48-72.png)）。
- 使用許諾が fsType 1（埋め込み禁止）なので、PDF にはフォントとして埋め込まず、アウトラインで描きます。
- 使わない字形: 飾り（SAKURAh の桜など）、重複した字形、SAKURAh の 0x7B・0x7D（⌞ ⌝ の形で「」に見えないため）。
