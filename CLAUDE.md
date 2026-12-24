# CLAUDE.md — rakutama-lp-Tokyo

楽珠そろばん教室（練馬区3校）のLP・フォームシステム。

---

## プロジェクト概要

- **サービス**: 楽珠そろばん教室（早宮・氷川台・中村）
- **ドメイン**: rakutama-tokyo.com
- **ホスティング**: GitHub Pages（main ブランチ自動公開）
- **リポジトリ**: https://github.com/amayira/rakutama-lp-Tokyo.git

---

## ディレクトリ構成

```
/
├── index.html              # メインLP
├── trial.html              # 体験申込（ルート）
├── trial-thanks.html       # 体験申込完了
├── access.html             # アクセス・教室情報
├── courses.html            # コース・料金一覧
├── features.html           # 特徴・メリット
├── faq.html                # よくある質問
├── 404.html                # 404ページ
│
├── LP/
│   ├── trial.html          # LP版 体験申込（広告流入用）
│   ├── trial-thanks.html   # LP版 申込完了
│   └── nakamura-workshop.html  # 終了済み体験会LP → trial.html へのリダイレクトスタブ（チラシQR流入の受け皿）
│
├── form/
│   ├── index.html          # フォーム選択メニュー
│   ├── taiken.html         # 体験授業申込
│   ├── taiken-nakamura.html # 終了済み体験会フォーム → trial.html へのリダイレクトスタブ
│   ├── nyukai.html         # 新規入会申込
│   ├── furikae.html        # 振替受講申込（在学生）
│   ├── kesseki.html        # 欠席報告（在学生）
│   ├── kentei.html         # 検定申込（在学生）
│   ├── class-change.html   # クラス変更申込（在学生）
│   ├── flash-anzan.html    # フラッシュ暗算商品申込（在学生）
│   ├── schedule.html       # 年間スケジュール
│   ├── worker.js           # Cloudflare Workers API Proxy
│   └── wrangler.jsonc      # Workers デプロイ設定
│
├── staff/                  # 講師ポータル（ログイン・名簿。noindex）
├── Pictures/               # 画像素材（教室写真・商品画像）
├── tailwind.config.js      # Tailwind CSS 設定
├── tailwind.css            # ビルド済みCSS（編集しない）
├── tailwind-input.css      # Tailwind ビルド入力ファイル
├── package.json            # npm run build:css で tailwind.css を再生成
└── CNAME                   # rakutama-tokyo.com
```

---

## 技術スタック

| 種別 | 技術 |
|------|------|
| CSS | Tailwind CSS v3.4.19（CLI ビルドの `/tailwind.css` を全ページ共有。CDN 版は使用禁止） |
| アイコン | Font Awesome 6.4.0（CDN） |
| フォント | Noto Sans JP / Zen Kaku Gothic New / Inter（Google Fonts） |
| JS | Vanilla JavaScript（フォーム処理・API通信）。共通ロジックは `/js/form-common.js`・`/js/trial-schedule.js` に集約 |
| API | Cloudflare Workers（form/worker.js） |
| DB | Kintone（cybozu.com） |
| トラッキング | Google Tag Manager（GTM-5K7GZCTN）、Microsoft Clarity |
| ホスティング | GitHub Pages |

### Tailwindカスタムカラー
- `primary`: `#2398B0`（青緑）
- `secondary`: `#F59E0B`（黄）
- `accent`: 淡青
- `base`: 淡灰

---

## CSS ビルド

全ページが CLIビルド済み `/tailwind.css` を参照する（2026-07-04 に CDN 版から一本化完了）。CDN 版（`cdn.tailwindcss.com`）やページ内インライン `tailwind.config` は使わないこと。色・フォントの定義は `tailwind.config.js` に一元管理。

どのページでもクラスを追加・変更したら必ずビルドすること：

```bash
npm run build:css
# = npx tailwindcss -c tailwind.config.js -i tailwind-input.css -o tailwind.css
```

`tailwind.css` は自動生成ファイルのため直接編集しない。

---

## API 構成（form/worker.js）

Cloudflare Workers が静的 GitHub Pages と Kintone の間の API Proxy として機能する。

- **エンドポイント**: `https://rakutama-kintone.k-ariyama.workers.dev`

### APIルート一覧

| メソッド | パス | 用途 | Kintone App |
|---------|------|------|------------|
| GET | `/api/jugyo` | 教室別クラス一覧 | App 6（授業マスタ） |
| GET | `/api/classrooms` | 組織別教室一覧＋開校日 | App 5（教室マスタ） |
| GET | `/api/gakuhi` | 組織別月謝コース一覧 | App 10（月謝マスタ） |
| GET | `/api/furikae-tickets` | 有効振替チケット一覧 | App 14 |
| POST | `/api/lookup` | 生徒番号で生徒情報検索 | App 19（生徒名簿） |
| POST | `/api/taiken` | 体験申込登録 | App 17（体験参加名簿） |
| POST | `/api/nyukai` | 新規入会申込登録 | App 19 |
| POST | `/api/furikae` | 振替受講登録 | App 14（振替管理） |
| POST | `/api/kesseki` | 欠席報告登録 | App 14 |
| POST | `/api/kentei` | 検定申込登録 | App 12（検定申込） |
| POST | `/api/class-change` | クラス変更申込登録 | App 18 |
| POST | `/api/flash-anzan` | フラッシュ暗算申込登録 | App 21 |
| GET | `/api/online-teachers` | オンライン講師の一覧（有効フラグ＝有効のみ・登録順）。マンツーマン申込の希望講師。講師の増減はApp22を直すだけ。要 `TOKEN_ONLINE_KOSHI` | App 22 |
| POST | `/api/mantoman` | マンツーマン申込（フォームは rakutama-form の mantoman.html）。単発系＝その他請求に3,300円（請求基準日はフラッシュと同じ締め）／変更・併用＝クラス変更申請。要 `TOKEN_SONOTA` | App 16 / 18 |

### 環境変数（Cloudflare Workers の Wrangler で管理）

```
TOKEN_SEITO_NEW
TOKEN_KYOSHITSU
TOKEN_TAIKEN
TOKEN_FURIKAE
TOKEN_KENTEI
TOKEN_CLASS_CHANGE
TOKEN_SONOTA
TOKEN_JUGYO
TOKEN_GAKUHI
```

### CORS 許可オリジン
- `rakutama-tokyo.com`
- `form.rakutama-tokyo.com`
- `form.rakutama-soroban.com`
- `amayira.github.io`

### 新規入会の生徒番号採番
入会申込時、生徒番号は `要修正&{5桁乱数}` で仮登録される。管理画面で手動修正が必要。

### 教室オーナーへの体験申込通知（2026-11-30導入）

- 教室マスタ(App5)の「**通知先メール**」欄（フィールドコードも `通知先メール`・文字列1行・複数はカンマ区切りで最大5件）に入力がある教室は、体験申込の内容をそのアドレスにも送る（返信先は申込者）。本部への控えは従来どおり
- 送れなかった時は控え宛先へ【要対応】メール。欄が無い・空欄なら何もしない
- 開講中クラスが無くても通知先メールがある教室は、本部体験フォーム（rakutama-form）に表示し、希望日時は自由記入。開校日の入力は必要・閉校は出さない。入会フォームには出さない。加盟店フォルダ別フォーム（`/api/classrooms`）の教室一覧は変更なし
- **入会申込も同じ欄に通知**（2026-12-03〜・組織は問わない）。オーナー宛の本文から仮の生徒番号と口座名義人は除く
- 本部の入会フォームは、本部の教室＋通知先メールがある教室（開講クラスがあるもの）を表示。`/api/all-classrooms` の `ownerNotify`（有無だけ）で判定。`kintone非利用FC` は生徒管理ページで登録するため入会フォームに出さない（2026-12-03決定・rakutama-form の nyukai.html `excludeOrg`）
- ⚠️ 通知先メールは公開APIの応答に含めない

### 加盟店の生徒管理（kintone非利用FC向け・2026-12-01実装）

- 画面は rakutama-form の `owner/index.html`（`https://form.rakutama-soroban.com/owner/`・noindex・メニューからリンクしない）。API は `/api/owner/students`（GET）・`/api/owner/add`・`/api/owner/update`（POST）。認証は `Authorization: Bearer <登録コード>`
- 登録コード＝教室マスタ(App5)の「**登録コード**」欄（文字列1行・フィールドコードも同じ・半角英数字と`-_`の8〜64文字・推測されにくい値。2026-12-07に下限を12→8へ変更）。組織が `kintone非利用FC`・閉校でない・コードが1教室だけに一致、の時だけ通る
- 扱えるのは自教室の生徒の氏・名・フリガナ・入会日(`初回授業日`)・退会日。削除はしない。生徒番号は `FC00001` 形式の自動採番
- 要 `TOKEN_SEITO_NEW` の「レコード編集」権限（退会・修正で使う）。回数制限は `OWNER_LIMITER`（30回/分）
- ⚠️ 登録コードは公開APIの応答に含めない。`form_url` 欄は公開されるので流用しない
- ⚠️ App5に欄を足す時はフォームの末尾に置く（FCダッシュボードの数式が教室マスタの列位置を参照している）

### worker側の必須項目チェック＋控えメール体制（2026-07-11導入）

- **必須チェック**：`handleNyukai`＝氏・名・教室名・初回授業日（＋YYYY-MM-DD形式）／`handleTaiken`＝氏・名・メールアドレス・教室名・希望日時。未入力は400で登録拒否
  - ⚠️ 必須に追加してよいのは「東京直営＋FC加盟店の**全フォームが必ず送る項目**」のみ（workerは全組織共通のため）
- **控えメール**：体験・入会の登録成功時、東京直営分の申込内容を `info@rakutama-tokyo.com`（Googleグループ。せちさん・フレディーMuse Mailも受信。2026-12-14に有山個人宛から変更・`TOKYO_MAIL.adminTo`）へ自動送信。本部・FC加盟店分は `info@rakutama-soroban.com`
- **失敗時セーフティネット**：kintone登録失敗時は申込内容全文＋エラーを【要対応】メールで同宛先へ通知してからエラー返却（リード取りこぼし防止）。`sendAdminEmail` は throw しない設計で、メール障害が申込処理を巻き込まない

### トークン組み合わせルール

| ハンドラ | 使用トークン | 理由 |
|---------|------------|------|
| `handleKesseki` | `TOKEN_FURIKAE + TOKEN_SEITO_NEW + TOKEN_KYOSHITSU` | 振替教室名（ルックアップ型）の参照先アクセスに TOKEN_KYOSHITSU が必要 |
| `handleFurikae` | `TOKEN_FURIKAE + TOKEN_SEITO_NEW + TOKEN_KYOSHITSU` | 同上 |
| `handleTaiken` | `TOKEN_TAIKEN + TOKEN_KYOSHITSU` | 教室名（ルックアップ型）の参照先アクセス |
| `handleNyukai` | `TOKEN_SEITO_NEW + TOKEN_KYOSHITSU + TOKEN_GAKUHI` | ルックアップ型フィールド複数 |
| `handleOwnerAdd` / `handleOwnerUpdate` | `TOKEN_SEITO_NEW + TOKEN_KYOSHITSU + TOKEN_GAKUHI`（`ownerWriteToken`） | 教室名（→App5）とコース名（→App10）がルックアップ。2026-12-09に連結漏れで「〇〇の値が参照先にない」エラーが教室名→コース名の順に出て修正（読み取りは単独トークンでOK）。**フィールド定義でルックアップを確認してから書くこと** |

> **ルール**: ルックアップ型フィールドを含むレコードを POST/PUT する場合、そのルックアップ参照先アプリのトークンも連結して渡す必要がある。
> 参照先アプリが教室マスタ → `TOKEN_KYOSHITSU` を追加。

> **注意（2026-08-31・TOKEN_KENTEIで発生）**: kintone APIトークンは同じアプリでも「レコード閲覧」「レコード追加」「レコード編集」「レコード削除」を個別に権限設定できる。POST専用で使われてきたトークン（例: 登録専用の `TOKEN_KENTEI`）を使って新規に GET 一覧取得エンドポイントを追加すると、`このAPIトークンでは、指定したAPIを実行できません` エラーになることがある。**既存トークンを使ってGETハンドラを新規追加するときは、kintone側でそのトークンに「レコード閲覧」権限があるか事前に確認・依頼すること。**

---
- 2026-12-03追加：生年月日（必須）・コース（月謝マスタの `kintone非利用FC` 分から選択・サーバーでも照合）。所属教室は登録コードで決まり表示のみ。`月謝のみ` は書かないので月謝は0円。FCダッシュボードのARPU（FC・合計）は非利用FCの生徒を分子・分母から除外

## Kintone フィールド仕様

### App 14（振替管理）フィールド一覧

| フィールドコード | 型 | 説明 |
|---------------|------|------|
| `生徒番号` | 文字列 | 生徒番号（例: A0001） |
| `教室名` | ルックアップ | 生徒のホーム教室 |
| `欠席日` | 日付 | 欠席した日（YYYY-MM-DD） |
| `振替期日_始_` | 日付 | 振替取得期限・開始（欠席日の1ヶ月前） |
| `振替期日_終_` | 日付 | 振替取得期限・終了（欠席日の1ヶ月後） |
| `振替受講日` | 日付 | 振替で受講する日（YYYY-MM-DD） |
| `振替教室名` | ルックアップ | 振替受講する教室（別教室可） |
| `時刻` | **時刻型** | `HH:MM:SS` 形式必須（例: `16:00:00`） |
| `備考` | 文字列（複数行） | 自由記入 |

> **注意**: `時刻` は Kintone の時刻型フィールドのため、フォームから「16時」で受け取っても worker.js 内の `toKintoneTime()` で `HH:MM:SS` に変換して送信する。

### `toKintoneTime()` 変換ルール（worker.js）

```
"16時"     → "16:00:00"
"17時"     → "17:00:00"
"16:00"    → "16:00:00"
"16:00:00" → "16:00:00"（そのまま）
""         → ""（空はそのまま）
```

---

### GET /api/classrooms の仕様

- クエリ: `orgCode`（必須。フォーム側が `DOMAIN_ORG_MAP[hostname]` で決定）
- 返却: `{ success, classrooms: [{ name, openDate }] }`
- 抽出条件: `組織選択 in (orgCode)` **かつ 開校日が入力済み** かつ 開校状況に「閉」を含まない
  - → **教室マスタに開校日を入れた教室だけがフォームに出る**（開校日未定の準備中校は出ない）
- フォーム側の使い方: 教室セレクタを動的生成＋開校日より前の日付を選択不可にクランプ
  - trial.html / LP/trial.html / form/taiken.html：日付プルダウンの開始日 = max(最短予約日, 開校日)
  - form/nyukai.html：希望入会日 input の `min` に開校日を設定
  - API失敗時はHTML直書きの教室選択肢にフォールバック（各HTMLに直書きも残してある）
- **新教室の追加手順**: kintone教室マスタに登録（組織選択・開校日必須）→ 授業マスタにクラス登録 → フォームは自動反映（HTML修正不要）

### 加盟店（FC）サブフォルダ対応（別リポジトリ rakutama-form）

`form.rakutama-soroban.com`（リポジトリ: amayira/rakutama-form）配下に加盟店ごとのフォルダ（例: `/koyomi`）を置き、FC全体に展開している。worker.js はこのリポジトリと共通で、**本リポジトリ（rakutama-lp-Tokyo）の form/worker.js が正**。

- **組織判定**: 加盟店フォームは同一ホストで配信されるため Origin では組織を判別できない。rakutama-form 側は `js/franchise.js` の `PATH_ORG_MAP`（フォルダ名→組織コード）で `ORG_CODE` を決め、`/api/classrooms?orgCode=` `/api/gakuhi?orgCode=` に渡す。
- **登録系の組織スタンプ**: `handleNyukai` は `body["所属組織"] || getOrgCode(origin)` の順で組織を決める。加盟店フォームは POST に `所属組織: ORG_CODE` を必ず入れる。`handleTaiken` は組織を打たず、教室名ルックアップ経由でkintone側が所属組織を補完する（体験は worker 変更不要）。
- **新加盟店の追加**: rakutama-form 側でフォルダを複製＋`PATH_ORG_MAP` に1行追加＋kintone教室マスタに「組織選択=その組織・開校日」の教室を登録するだけ。
- ⚠️ worker.js を変更したら `wrangler deploy` が必要（git push では反映されない）。

## フォーム仕様（form/）

### 共通JSモジュール（`/js/`）

フォームのコピペJSは2ファイルに共通化済み（2026-07-04・REFACTORING_PLAN.md フェーズ4）。ページ側は固有の送信ペイロード・バリデーション・計測だけを持つ。

| ファイル | 提供するもの | 利用ページ |
|---------|------------|-----------|
| `js/form-common.js` | `API_BASE` / `DOMAIN_ORG_MAP`・`ORG_CODE` / `loadClassroomsInto(selectId)`（教室マスタ動的取得＋開校日保持）/ `loadTimeSlotsInto(selectId, classroom)`（教室→時刻連動）/ `setupStudentLookup({onReset,onSuccess,enableSubmitOnSuccess})`（生徒番号検索）/ `BLOCKED_DATES`（休講日）・`EXTRA_DATES_BY_CLASSROOM`（臨時開講）/ `fetchClassroomDayChars(classroom)`（授業マスタから授業曜日）/ `lessonDateError()`・`showDateFieldError()`（休講日・授業のない曜日のチェック）/ グローバル `studentData`・`classroomOpenDates` | 在学生フォーム＋nyukai・taiken・trial・LP |
| `js/trial-schedule.js` | `FALLBACK_JUGYO_BY_CLASSROOM` / `initTrialSchedule({classroomSelectId, minDateMode})`（希望日時プルダウン一式） | trial.html / LP/trial.html / form/taiken.html |

- **依存順**: 各ページで `form-common.js` → `trial-schedule.js` → ページ固有スクリプトの順に読み込む。
- **休講日を直すとき**は `js/form-common.js` の `BLOCKED_DATES` だけ直せば、体験（希望日プルダウンから除外）・欠席・振替（選ぶと赤字で止める）の全フォームに反映される。正本は年間スケジュールPDF。**今のリストは2028-03-31まで（2026-12-24に2027年度分を追加）＝2028年度の年間スケジュールが出たら追加し、SCHEDULE_KNOWN_UNTILも更新する**（2026-12-10 trial-schedule.jsから移動）
- 欠席日は生徒の受講曜日（lookupのjugyoIds先頭1文字）、振替受講日は振替教室の授業曜日（授業マスタ）でもチェックする。授業曜日が取れない時は曜日チェックを飛ばす（申込を止めないため）
- **共通JSを変えたら、読み込みタグの `?v=` を全ページで上げる**（古いJSのキャッシュと新しいHTMLが混ざると関数未定義で送信が壊れる）
- `minDateMode`: `'nextDay18'`（trial.html＝翌日から・18時以降は翌々日）/ `'today'`（LP/trial・taiken＝当日から）。
- LP/trial.html の教室セレクタIDだけ `classroom-select`（他は `classroom`）。

### 共通：生徒番号検索（Lookup）

全在学生向けフォームで共通の動作（実装は `setupStudentLookup()` in `js/form-common.js`）：
1. 生徒番号を入力して「検索」→ `/api/lookup` (POST) を呼ぶ
2. 返却値: `{ success, student: { familyName, givenName, records: [{ studentNumber, classroom, billingId, jugyoIds[] }] } }`
   ※ 週2コース（A0001 + A0001-2）は `records` に複数レコードが入る
3. 検索成功後にフォームフィールドが有効化される（それまで submit 不可）

### 共通：教室選択 → 時刻プルダウン連動

振替・欠席フォームともに教室セレクタを持つ：
- 生徒番号検索後にホーム教室をプリセット（`s.records[0].classroom`）、`disabled` 解除
- 別教室に変更すると `/api/jugyo?classroom=<name>` を再取得し時刻を再描画
- 時刻の表示形式: `「16時」「17時」`（cls.name から `/(\d+)時/` で抽出・重複除去）
- 送信値: `「16時」` のまま送信 → worker.js の `toKintoneTime()` で変換

### furikae.html（振替受講申込）

| 項目 | 必須 | 説明 |
|------|------|------|
| 振替受講教室 | ○ | 教室セレクタ（教室マスタApp＋授業マスタApp6から動的取得＝教室名と曜日。HTML直書きの<option>はAPI失敗時のフォールバックのみ） |
| 振替受講日 | ○ | date input |
| 使用するチケット | ○ | `/api/furikae-tickets` から取得（生徒番号＋日付で絞込） |
| 時刻 | 任意 | 教室連動プルダウン |
| 備考 | 任意 | 自由記入 |

送信先: `POST /api/furikae` → App 14 の既存レコード（チケット）を **UPDATE**

### kesseki.html（欠席連絡）

| 項目 | 必須 | 説明 |
|------|------|------|
| 欠席日 | ○ | date input / 振替期日を自動計算（前後1ヶ月） |
| 振替受講教室 | △ | 教室セレクタ（教室マスタApp＋授業マスタApp6から動的取得＝教室名と曜日。HTML直書きの<option>はAPI失敗時のフォールバックのみ）。「未定」チェックで非表示。未定でない場合は必須（2026-08-28〜） |
| 振替受講日 | △ | 「未定」チェックで非表示。未定でない場合は必須（2026-08-28〜） |
| 時刻 | 任意 | 教室連動プルダウン |
| 備考 | 任意 | 自由記入 |

送信先: `POST /api/kesseki` → App 14 に新規レコードを **POST**

---

## Kintone アプリ一覧

| App ID | 用途 |
|--------|------|
| 5 | 教室マスタ（全組織共通45教室。組織選択・開校日・開校状況） |
| 6 | 授業マスタ（授業ID・曜日・開始時刻） |
| 10 | 月謝マスタ（コース名・料金・組織別） |
| 12 | 検定申込 |
| 14 | 振替管理 |
| 16 | その他請求（フラッシュ暗算等） |
| 17 | 体験参加名簿 |
| 18 | クラス変更申込 |
| 19 | 生徒名簿（統合版・現行） |
| 22 | 11-オンライン講師（講師名・有効フラグ） |

---

## トラッキング

- **GTM Container ID**: `GTM-5K7GZCTN`（全ページに実装済み）
- **GA4 カスタムイベント**:
  - `click_map`: Googleマップリンククリック（`school` パラメータで教室判別）
- **Microsoft Clarity**: セッション録画・ユーザー行動分析

GTMスニペットは `<head>` 内（同期）と `<body>` 直後（`<noscript>` iframe）の両方に配置すること。

### CV（コンバージョン）計測

- **CVページ**: `trial-thanks.html`（ルート直下）のページビューをCV地点として計測
- フォーム送信完了後は必ずこのページにリダイレクトすること
  - `trial.html`（体験申込）→ `trial-thanks.html`
  - `LP/trial.html`（LP版体験申込）→ `LP/trial-thanks.html`（LP版サンクス）※LP版はLP内で完結

### 広告ランディングページ

| 媒体 | ランディングページ |
|------|------------------|
| Google 広告 | `https://rakutama-tokyo.com/`（トップページ） |
| Meta 広告（Facebook/Instagram） | 2026-11 新2校テスト：`/LP/fujimidai.html`・`/LP/tobunerima.html`（教室固定・フォーム埋め込み・Meta Pixel PageView設置。Leadはtrial-thanksで発火。kintone体験名簿の備考に「【流入】Meta広告LP（校名）／utm_content」を自動記入）。旧 `/LP/trial.html` は trial.html へのリダイレクト |

---

## デプロイフロー

1. HTML/CSS/JS を編集
2. Tailwind を使った場合は CSS をビルド
3. `git push origin main` → GitHub Pages に自動反映

Cloudflare Workers（form/worker.js）の変更は別途 `wrangler deploy` が必要。

---

## 新教室追加時のチェックリスト（総合・2026-09-24拡充）

kintone教室マスタへの登録だけでは**フォーム側は自動反映されるが、静的LP側・HPリポジトリ外のシステムは自動反映されない**。新教室（例: 平和台校）を追加する際は、以下**4系統すべて**を確認する。2026-07-30に平和台校追加時、①のフッターリンクとJSON-LDが漏れていた実績あり。2026-09-24には②のGASリマインドメールが丸ごと漏れていて、体験者への案内メールが2週間以上「アクセスは別途ご案内します」になっていた実績あり（①③はその時点で正しく更新済みだった＝リポジトリを跨ぐ項目が一番漏れやすい）。

### ① HP静的ページ（このリポジトリ）

1. **access.html**
   - 新セクション追加。**背景色は前後のセクションと交互になるよう`bg-base`の有無を必ず確認**（白→水色→白→水色…の交互パターン。抜けると縞模様が崩れる）
   - ページ上部のタブ（アンカーリンク一覧）に追加
   - **各教室セクション末尾に「◯◯校の体験に申込む」CTAボタン（`/trial.html?school=◯◯校`、他校と同じ`btn-shine`アンバー形式）を必ず入れる**（2026-10-09：富士見台・東武練馬で抜けていたと指摘。trial.htmlのselectの`<option>`教室名と完全一致させる）
   - 住所に`〒`郵便番号を必ず入れる（他校に合わせる）
   - **JSON-LD構造化データ（`<script type="application/ld+json">`の配列）に`EducationalOrganization`エントリを追加**（抜けても表示上は気づかないがSEOに影響）
   - フッターの「教室一覧」`<ul>`に追加
2. **index.html**
   - 講師紹介セクションは人数を書かず（「講師たち」）、末尾の`access#teacher`リンクで全員紹介に誘導する構成。講師を増やしてもindex側のカードは4枚のままでOK（access.htmlの`#teacher`セクションにだけ追加）
   - 教室紹介グリッド（`classroom-card`）に追加
   - フッターの「教室一覧」`<ul>`に追加
   - お知らせ欄・アナウンス文言
3. **courses.html / faq.html / features.html / trial.html**
   - フッターの「教室一覧」`<ul>`に追加（5ページとも同じ`<ul>`を持つので全部見る）
4. **各ページのtitle・meta description**の教室数表記（「◯教室」）を更新
5. **form/kesseki.html・form/furikae.html の振替教室**：教室名は教室マスタ、曜日は授業マスタ（App6・開講中クラス名の「(火)」等）から自動表示されるのでコード修正は不要。授業マスタに開講中クラスを登録すれば曜日も出る。HTML直書きの`<option>`はAPI失敗時のフォールバックなので、余裕があれば追加しておく（2026-12-10：曜日がコード直書きで富士見台・東武練馬の曜日だけ出ていなかった→授業マスタからの自動取得に変更）
6. **開校済みに切り替わったら**：「9月◯日開校予定」バッジや「準備中」表記、「3校がオープン」的な文言を実態に合わせて更新

→ 追加後は `grep -rn "教室一覧" -A 5 *.html` と `grep -n "EducationalOrganization" access.html` で漏れがないか機械的に確認する。

### ② Google Drive側のGAS「楽珠_リマインドメール」（このリポジトリの外）

- ファイル：`01_そろばん教室事業/06_WEB・システム/kintone_reminder_mail.gs`（Google Drive）。本番GASプロジェクト名も同じ「楽珠_リマインドメール」
- `sendTomorrowExperienceReminders` と `sendOneWeekExperienceReminders` **両方の関数**にある`MAP_LINKS`定数に、新教室名→GoogleマップURL（access.htmlの新セクションに貼ったものと同じURL）を追加
- ⚠️ **ローカルのGoogle Driveファイルを直しただけでは本番に反映されない**。`gws script projects updateContent`（scriptId: `1MYzJ5wbcEytniP5l2zR7UteAMXdg1ao1KXNzNJyf8XoNYTNl-YLEBlDX`）で本番プロジェクトまで反映すること。worker.jsの`wrangler deploy`と同じ構造の罠
- 反映後は `gws script projects getContent` で新教室のURLが本番コード内に実際に入っているか確認する
- ついでに `01_そろばん教室事業/06_WEB・システム/システム運用メモ.md` の「教室別マップURL」一覧にも追記（ドキュメントの整合性用、実行には影響しないが放置すると次回また見落とす）

### ③ 講師ポータル（このリポジトリのstaff/・form/worker.js）

- `form/worker.js` の `SCHOOLS` 配列（実績タブAPI）に追加。※これは`wrangler deploy`が必要（①②と違ってHPリポジトリのpushでは反映される他ページと違い、worker.js全般と同じ扱い）
- `staff/roster.html`：タブボタン（`data-school`属性・`onclick="switchSchool(...)"`）、スケジュール配列、カラー設定（`bg-*`/`text-*`）に追加
- **実績タブの粗利**：secret `PL_CONFIG` に新教室の会場費（`rent`）と開校月（`from`）を追加する。元データは `~/.claude/secrets/pl_config.json`（金額は公開リポジトリに書かない）。編集後 `cd form && npx wrangler secret put PL_CONFIG < ~/.claude/secrets/pl_config.json`。会場費・時給・ロイヤリティ（`royalty`）が変わった時も同じ手順
- `staff/jisseki.html`：`KNOWN_SCHOOL_COLORS`とフォールバック用`schools`配列に追加
- **校カラーの決め方（新教室追加のたびに必ず実施）**：既存校と色相が被らない色を1色選び、roster.htmlの`SCHOOL_COLORS`（Tailwindの`bg-◯-100`/`text-◯-700`〜800）とjisseki.htmlの`KNOWN_SCHOOL_COLORS`（同系色の600番台のHEX）に**同じ色相**で入れる。使用済み: 早宮=blue / 氷川台=teal / 中村=purple / 平和台=amber / 富士見台=pink / 東武練馬=lime / 江古田=emerald / 石神井公園=fuchsia / ときわ台=indigo（次の候補: cyan・orange・rose系は既存と近いので避け、slate・emerald・fuchsia等から選ぶ）。「green」は振替済みバッジ、「red」はエラー表示で使用中のため避ける
- ⚠️ **色クラスを追加したら必ず `npm run build:css` で `tailwind.css` を再ビルドして一緒にcommit/pushする**。やらないと、JSで動的に出すクラス（`bg-pink-100`等）がCSSに入らず、名簿の校バッジが無色（黒文字）になる。2026-11-09に富士見台・東武練馬で発生した実績あり（コード上は色指定済みだったのにCSS未ビルドで無色だった）

### ④ kintone側（前提。ここが起点）

- 教室マスタ（App5）に組織選択・開校日を登録（これをやらないと①②③のAPIも教室を認識しない）
- 授業マスタ（App6）にクラス登録

### ⑤ リスティング広告（Google Ads管理画面。このリポジトリの外）

- キャンペーン「【2026開校】練馬区_そろばん教室」に新教室の広告グループを追加
- キーワード生成の詳細パターン（地名×小学校名×カテゴリ語7種×両語順の総当たり・コピペ入稿手順）は`マーケティング知見.md`の「新教室開校時のリスティング広告キーワード設計」に記録済み。新教室追加のたびにここを見て作る（毎回ゼロから考え直さない）
- 実績はKPIシート（`1_FurjlMW5Nd_0ljzf5xYi7prQA1PlXekcSdE0H_qksc`）の「Google広告」タブ（キーワード単位）・「Google広告_日次サマリー」タブ（キャンペーン単位）で確認できる
- 2026-10-06：東武練馬校・富士見台校追加時にこの手順が漏れかけた実績あり（有山さんから「リスティング広告も忘れずに」と指摘）。今後は①〜④と同じタイミングで確認する

→ 新教室を追加する依頼が来たら、①〜⑤を1回のセッションで**上から順に全部**確認する。「HPだけ直して」と言われた場合でも、②③⑤が古い・未着手のままだと実害（誤案内メール・講師ポータルの数値欠落・新教室への集客機会損失）が出るので、そのつど状態を一言確認を挟む。

---

## 注意事項

- `tailwind.css` はビルド成果物。直接編集しない。
- `worker.js` のデプロイは GitHub Push では反映されない（Cloudflare Workers 側の作業が必要）。
- 新規ページを追加する場合は `tailwind.config.js` の `content` に追加が必要な場合がある。
- 全ページに GTM スニペットを必ず入れること。
- `form/` 配下のページは在学生向けのため、LP とはデザイン・トーンが異なる。
- **リポジトリは `~/dev/`（ローカル）に置く**。OneDrive・Google Drive等のクラウド同期フォルダに置くと `.git/objects` がdataless化して `git push` が固まる（2026-07-03にOneDriveで発生済み）。バックアップはGitHubへのpushで行う。

---

## LP ページタイトルルール

`LP/` 配下のページタイトルは必ず `【】`（隅付き括弧）で始めること。

- 例: `【無料体験申込】楽珠そろばん教室 東京・練馬（早宮・氷川台・中村）`
- 例: `【申込完了】楽珠そろばん教室 東京・練馬`
- 通常ページ（ルート配下）との区別のためのルール。
