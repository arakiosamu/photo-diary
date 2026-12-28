# 絵文字の絵（public/emoji/）

- 元: Noto Color Emoji — https://github.com/googlefonts/noto-emoji （commit 3f09871afd5de7289104b2feb6192f5c196af32a、2026-12-15）
- `public/emoji/<コードポイント>.png`（国旗以外）: `2D/png/128/emoji_u*.png` をそのまま写したもの（名前の `emoji_u` を外しただけ。絵は変えていない）。
  noto-emoji の README に「Tools and most image resources are under the Apache license, version 2.0」とあり、絵の元の SVG（`2D/svg/LICENSE`）も Apache License 2.0 です。
  下に `2D/svg/LICENSE` の文と、Apache License 2.0 の全文（`Apache-2.0.txt`）を置きます。
- 国旗（`1f1xx_1f1xx.png` とイングランド・スコットランド・ウェールズ）: `third_party/region-flags/waved-svg/` の SVG を、Chromium で 128×128 の PNG に描いたもの（`scripts/make-emoji-assets.ts`）。
  region-flags の旗はパブリックドメインか著作権の対象外です（`third_party/region-flags/LICENSE`。下に写します）。
- PDF には、透明の部分を白と重ねた画像として入れます（`src/emojiPdf.ts`）。絵そのものは変えません。
- Apple の絵文字は使っていません。

## 2D/svg/LICENSE

```
Copyright 2013 Google, Inc. All Rights Reserved.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## third_party/region-flags/LICENSE

```
== Copying ==

The flags in this package were downloaded from Wikipedia and checked to be in
Public Domain or otherwise exempt from Copyright.  In particular, the following
are not explicitly tagged as "public_domain" or were tagged according to some
national law which made them Public Domain in that nation (e.g. `{{PD-AM-exempt}}`)

	AM	https://commons.wikimedia.org/wiki/File:Flag_of_Armenia.svg
	AZ	https://commons.wikimedia.org/wiki/File:Flag_of_Azerbaijan.svg
	JE	https://commons.wikimedia.org/wiki/File:Flag_of_Jersey.svg
	KG	https://commons.wikimedia.org/wiki/File:Flag_of_Kyrgyzstan.svg
	KZ	https://commons.wikimedia.org/wiki/File:Flag_of_Kazakhstan.svg
	MD	https://commons.wikimedia.org/wiki/File:Flag_of_Moldova.svg
	MX	https://commons.wikimedia.org/wiki/File:Flag_of_Mexico.svg
	MY	https://commons.wikimedia.org/wiki/File:Flag_of_Malaysia.svg
	RS	https://commons.wikimedia.org/wiki/File:Flag_of_Serbia.svg
	YT	https://commons.wikimedia.org/wiki/File:Flag_of_Mayotte_(local).svg

	US-SD	https://commons.wikimedia.org/wiki/File:Flag_of_South_Dakota.svg
	US-UT	https://commons.wikimedia.org/wiki/File:Flag_of_Utah.svg

	MX-AGU	https://commons.wikimedia.org/wiki/File:Flag_of_Aguascalientes.svg
	MX-BCN	https://commons.wikimedia.org/wiki/File:Flag_of_Baja_California.svg
	MX-BCS	https://commons.wikimedia.org/wiki/File:Flag_of_Baja_California_Sur.svg
	MX-CAM	https://commons.wikimedia.org/wiki/File:Flag_of_Campeche.svg
	MX-CHH	https://commons.wikimedia.org/wiki/File:Flag_of_Chihuahua.svg
	MX-CHP	https://commons.wikimedia.org/wiki/File:Flag_of_Chiapas.svg
	MX-CMX	https://commons.wikimedia.org/wiki/File:Flag_of_Mexican_Federal_District.svg
	MX-COA	https://commons.wikimedia.org/wiki/File:Flag_of_Coahuila.svg
	MX-COL	https://commons.wikimedia.org/wiki/File:Flag_of_Colima.svg
	MX-DUR	https://commons.wikimedia.org/wiki/File:Flag_of_Durango.svg
	MX-GRO	https://commons.wikimedia.org/wiki/File:Flag_of_Guerrero.svg
	MX-GUA	https://commons.wikimedia.org/wiki/File:Flag_of_Guanajuato.svg
	MX-HID	https://commons.wikimedia.org/wiki/File:Flag_of_Hidalgo.svg
	MX-JAL	https://commons.wikimedia.org/wiki/File:Flag_of_Jalisco.svg
	MX-MEX	https://commons.wikimedia.org/wiki/File:Flag_of_México.svg
	MX-MIC	https://commons.wikimedia.org/wiki/File:Flag_of_Michoacan.svg
	MX-MOR	https://commons.wikimedia.org/wiki/File:Flag_of_Morelos.svg
	MX-NAY	https://commons.wikimedia.org/wiki/File:Flag_of_Nayarit.svg
	MX-NLE	https://commons.wikimedia.org/wiki/File:Flag_of_Nuevo_Leon.svg
	MX-OAX	https://commons.wikimedia.org/wiki/File:Flag_of_Oaxaca.svg
	MX-PUE	https://commons.wikimedia.org/wiki/File:Flag_of_Puebla.svg
	MX-QUE	https://commons.wikimedia.org/wiki/File:Flag_of_Queretaro.svg
	MX-ROO	https://commons.wikimedia.org/wiki/File:Flag_of_Quintana_Roo.svg
	MX-SIN	https://commons.wikimedia.org/wiki/File:Flag_of_Sinaloa.svg
	MX-SLP	https://commons.wikimedia.org/wiki/File:Flag_of_San_Luis_Potosi.svg
	MX-SON	https://commons.wikimedia.org/wiki/File:Flag_of_Sonora.svg
	MX-TAB	https://commons.wikimedia.org/wiki/File:Flag_of_Tabasco.svg
	MX-TAM	https://commons.wikimedia.org/wiki/File:Flag_of_Tamaulipas.svg
	MX-TLA	https://commons.wikimedia.org/wiki/File:Flag_of_Tlaxcala.svg
	MX-VER	https://commons.wikimedia.org/wiki/File:Flag_of_Veracruz.svg
	MX-YUC	https://commons.wikimedia.org/wiki/File:Flag_of_Yucatan.svg
	MX-ZAC	https://commons.wikimedia.org/wiki/File:Flag_of_Zacatecas.svg

For individual details, revision history, and information on contributors, see 
files in `html/`.
```
