// Cloudflare Worker - API Proxy for Rakutama Soroban School Forms
// Bridges static GitHub Pages forms → kintone (cybozu.com)

const KINTONE_BASE = "https://o81m0gfyv532.cybozu.com";

const APP = {
  SEITO: 8,        // 生徒名簿（旧）
  SEIKYUU: 9,      // 請求先マスタ（旧）
  JUGYO: 6,        // 授業マスタ
  GAKUHI: 10,      // 月謝マスタ
  KENTEI: 12,      // 検定申込
  FURIKAE: 14,     // 振替管理
  TAIKEN: 17,      // 体験参加名簿
  CLASS_CHANGE: 18, // クラス変更
  SEITO_NEW: 19,   // 生徒名簿（新・統合）
  SONOTA: 16,      // その他請求
  FLASH: 21,       // フラッシュ暗算申込（専用アプリ）
  KYOSHITSU: 5,    // 教室マスタ
  FC_LEAD: 20,     // FC説明会リード（加盟店募集サイト）
  ONLINE_KOSHI: 22, // オンライン講師マスタ
};

const ALLOWED_ORIGINS = [
  "https://form.rakutama-tokyo.com",
  "https://rakutama-tokyo.com",
  "https://form.rakutama-soroban.com",
  "https://amayira.github.io",
  "https://fc.rakutama-soroban.com",        // FC加盟店募集サイト（サブドメイン候補1）
  "https://franchise.rakutama-soroban.com", // FC加盟店募集サイト（サブドメイン候補2）
  "http://localhost:8930",                  // FC募集サイト ローカル開発用
];

// ドメインごとの所属組織コード（kintoneシステム管理→組織のコード）
// 関西版を追加する際はここにドメインとコードを追記する
const DOMAIN_ORG_MAP = {
  "form.rakutama-tokyo.com":   "アルファーブレイン",
  "rakutama-tokyo.com":        "アルファーブレイン",
  "form.rakutama-soroban.com": "本部",
  "amayira.github.io":         "アルファーブレイン",  // 開発用
};

// ─── 配置先の切り分け（東京／本部）─────────────────────────────────────────
// 同じコードを2つのCloudflareアカウントに置く。変数 SITE で受け持ちを絞る。
//   未設定  … 全部受け付ける（移管前の今の本番）
//   "honbu" … 本部・FC加盟店（先方のWorker・wrangler.honbu.jsonc）
//   "tokyo" … 東京（移管の完了後に有山側へ設定する）
const SITES = {
  honbu: {
    origins: ["https://form.rakutama-soroban.com"],
    // 講師ポータル(東京)と、終了するFC募集サイトのリード受付は持たない
    blocked: (path) => path.startsWith("/api/staff/") || path === "/api/fc-lead",
    requireOrigin: true,
  },
  tokyo: {
    origins: ["https://rakutama-tokyo.com", "https://form.rakutama-tokyo.com", "https://amayira.github.io"],
    blocked: (path) => path.startsWith("/api/owner/") || path === "/api/fc-lead",
    requireOrigin: false, // 監視スクリプトは Origin なしでも呼ぶ
  },
};

/** 受け持ち外のリクエストなら、返すステータスを返す。受け付ける時は null */
function rejectBySite(env, origin, path) {
  if (!env.SITE) return null;
  const site = SITES[env.SITE];
  if (!site) return 503; // 設定の打ち間違いで全部受け付けないようにする
  if (origin ? !site.origins.includes(origin) : site.requireOrigin) return 403;
  return site.blocked(path) ? 404 : null;
}

/** Originヘッダーからホスト名を抽出して組織コードを返す */
function getOrgCode(origin) {
  try {
    const host = new URL(origin).host;
    return DOMAIN_ORG_MAP[host] ?? "アルファーブレイン";
  } catch {
    return "アルファーブレイン";
  }
}

// ─── kintone helpers ────────────────────────────────────────────────────────

/**
 * kintoneクエリの文字列リテラル用エスケープ。
 * ユーザー入力（生徒番号・教室名など）に " や \ が含まれても
 * クエリが壊れないように無害化する。
 */
function escapeQueryValue(val) {
  return String(val).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Convert a flat { key: value } object into kintone record format.
 * { key: { value: value } }
 */
function buildRecord(fields) {
  const record = {};
  for (const [key, value] of Object.entries(fields)) {
    record[key] = { value };
  }
  return record;
}

/** POST /k/v1/record.json — create one record, returns { id, revision } */
async function kintonePost(appId, record, token) {
  const res = await fetch(`${KINTONE_BASE}/k/v1/record.json`, {
    method: "POST",
    headers: {
      "X-Cybozu-API-Token": token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ app: appId, record }),
  });
  const data = await res.json();
  if (!res.ok) {
    const detail = data.errors
      ? " / " + Object.entries(data.errors).map(([k,v]) => `${k}: ${v.messages?.join(",")}`).join(" | ")
      : "";
    throw new Error(
      `kintone POST app=${appId} failed: ${data.message || res.status}${detail}`
    );
  }
  return data; // { id: "123", revision: "1" }
}

/** PUT /k/v1/record.json — update one record by numeric ID */
async function kintoneUpdate(appId, recordId, record, token) {
  const res = await fetch(`${KINTONE_BASE}/k/v1/record.json`, {
    method: "PUT",
    headers: {
      "X-Cybozu-API-Token": token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ app: appId, id: String(recordId), record }),
  });
  const data = await res.json();
  if (!res.ok) {
    const detail = data.errors
      ? " / " + Object.entries(data.errors).map(([k, v]) => `${k}: ${v.messages?.join(",")}`).join(" | ")
      : "";
    throw new Error(
      `kintone PUT app=${appId} id=${recordId} failed: ${data.message || res.status}${detail}`
    );
  }
  return data;
}

/** GET /k/v1/records.json — query multiple records */
async function kintoneGet(appId, query, token) {
  const params = new URLSearchParams({
    app: String(appId),
    query,
  });
  const res = await fetch(`${KINTONE_BASE}/k/v1/records.json?${params}`, {
    method: "GET",
    headers: { "X-Cybozu-API-Token": token },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      `kintone GET app=${appId} failed: ${data.message || res.status}`
    );
  }
  return data; // { records: [...], totalCount: null }
}

/** GET /k/v1/record.json — fetch one record by numeric ID */
async function kintoneGetById(appId, recordId, token) {
  const params = new URLSearchParams({
    app: String(appId),
    id: String(recordId),
  });
  const res = await fetch(`${KINTONE_BASE}/k/v1/record.json?${params}`, {
    method: "GET",
    headers: { "X-Cybozu-API-Token": token },
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      `kintone GET by id app=${appId} id=${recordId} failed: ${data.message || res.status}`
    );
  }
  return data; // { record: { ... } }
}

// ─── 時刻変換ヘルパー ────────────────────────────────────────────────────────
// "16時" / "16:00" / "16:00:00" → "16:00:00"（Kintone 時刻型フォーマット）
function toKintoneTime(val) {
  if (!val) return "";
  const mJp = String(val).match(/^(\d{1,2})時$/);
  if (mJp) return `${mJp[1].padStart(2, "0")}:00:00`;
  const mHM = String(val).match(/^(\d{1,2}):(\d{2})$/);
  if (mHM) return `${mHM[1].padStart(2, "0")}:${mHM[2]}:00`;
  return val; // すでに HH:MM:SS の場合はそのまま
}

// ─── 採番ヘルパー ─────────────────────────────────────────────────────────────

/**
 * kintoneアプリの指定フィールドから現在の最大連番を取得し、次のIDを返す
 * @param {number} appId - kintone App ID
 * @param {string} fieldCode - 採番対象フィールドコード（例: "請求先ID"）
 * @param {string} prefix - プレフィックス（例: "P"）
 * @param {string} separator - 接続語（例: "-"）
 * @param {number} digits - 桁数（例: 4）
 * @param {string} token - APIトークン
 */
async function generateNextId(appId, fieldCode, prefix, separator, digits, token) {
  const query = `order by ${fieldCode} desc limit 1`;
  const data = await kintoneGet(appId, query, token);
  let nextNum = 1;
  if (data.records && data.records.length > 0) {
    const lastId = data.records[0][fieldCode]?.value ?? "";
    // P-0001 → 1, S-00001 → 1
    const match = lastId.match(/(\d+)$/);
    if (match) {
      nextNum = parseInt(match[1], 10) + 1;
    }
  }
  // 生成したIDが既存レコードと重複していないか確認し、重複なら採番し直す
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = `${prefix}${separator}${String(nextNum).padStart(digits, "0")}`;
    const check = await kintoneGet(appId, `${fieldCode} = "${candidate}" limit 1`, token);
    if (!check.records || check.records.length === 0) {
      return candidate;
    }
    nextNum++;
  }
  throw new Error(`採番に失敗しました（${prefix}）`);
}

// ─── CORS helpers ────────────────────────────────────────────────────────────

function corsHeaders(origin) {
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin)
    ? origin
    : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function jsonResponse(body, status = 200, origin = "") {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json;charset=UTF-8",
      ...corsHeaders(origin),
    },
  });
}

function errorResponse(message, status = 500, origin = "") {
  return jsonResponse({ success: false, error: message }, status, origin);
}

// ─── Route handlers ──────────────────────────────────────────────────────────

/**
 * POST /api/lookup
 * { studentNumber: "A0001" }
 * Returns student basic info + active 授業IDs.
 * 週2コース（A0001 + A0001-2）は両レコードをまとめて返す。
 */
async function handleLookup(body, env) {
  const { studentNumber } = body;
  if (!studentNumber) {
    return { success: false, error: "studentNumber は必須です", status: 400 };
  }

  // 完全一致 + サブ番号（A0001-2 など）を前方一致で取得
  const sn = escapeQueryValue(studentNumber);
  const query = `生徒番号 = "${sn}" or 生徒番号 like "${sn}-%" order by 生徒番号 asc limit 10`;
  const data = await kintoneGet(APP.SEITO_NEW, query, env.TOKEN_SEITO_NEW);

  if (!data.records || data.records.length === 0) {
    return { success: false, error: "生徒番号が見つかりません", status: 404 };
  }

  // 生徒番号は連番で推測できるため、返すのは画面表示に使う教室・クラスだけにする。
  // 氏名・請求IDは返さない（登録時は worker が名簿から補完する＝fillStudentFromRoster）。
  const records = data.records.map(rec => {
    const jugyoIds = ["コマ1", "コマ2", "コマ3", "コマ4"]
      .map(f => rec[f]?.value)
      .filter(v => v && v.trim() !== "");
    return {
      studentNumber: rec["生徒番号"]?.value ?? "",
      classroom: rec["教室名"]?.value ?? "",
      jugyoIds,
    };
  });

  return {
    success: true,
    student: { records },
  };
}

/**
 * 在学生フォームの登録前に、生徒番号から名簿(App19)の氏名・請求IDを引いて body に上書きする。
 * 検索APIが氏名・請求IDを返さなくなったため、フォームからは送られてこない前提。
 * 週2のサブ番号（A0001-2）は請求IDがレコードごとに違うので、その番号のレコードを引く。
 */
async function fillStudentFromRoster(body, env) {
  const sn = String(body["生徒番号"] ?? "").trim();
  if (!sn) return false;
  const data = await kintoneGet(APP.SEITO_NEW, `生徒番号 = "${escapeQueryValue(sn)}" limit 1`, env.TOKEN_SEITO_NEW);
  const rec = data.records?.[0];
  if (!rec) return false;
  body["氏"] = rec["氏"]?.value ?? "";
  body["名"] = rec["名"]?.value ?? "";
  body["請求ID"] = rec["請求先ID"]?.value ?? rec["請求ID"]?.value ?? "";
  return true;
}

const STUDENT_NOT_FOUND = { success: false, error: "生徒番号が見つかりません。検索し直してください。", status: 404 };

// ─── Resend メール送信 ────────────────────────────────────────────────────────

/**
 * メールHTMLに差し込む値のエスケープ。フォーム入力をそのまま入れると
 * 楽珠名義のメールにリンクやタグを仕込まれる（フィッシングの踏み台）。
 */
function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 宛名に使う氏名の無害化。URLを除去し長さを切る
 * （テキストメールではURLが自動リンクになるため、宛名欄にリンクを仕込ませない）。
 */
function cleanNameForMail(val) {
  return String(val ?? "").replace(/https?:\/\/\S+|www\.\S+/gi, "").trim().slice(0, 30);
}

const EMAIL_PATTERN = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

async function sendConfirmationEmail(to, familyName, givenName, kyoshitsu, kiboDaiji, org, env) {
  const profile = getMailProfile(org);
  // mode:"none"（FC加盟店）は申込者へ自動返信しない。内容は本部への控えメールで届く。
  if (profile.mode !== "direct") return;
  const apiKey = env[profile.keyVar];
  if (!apiKey || !to || !EMAIL_PATTERN.test(String(to))) return;

  familyName = cleanNameForMail(familyName);
  givenName = cleanNameForMail(givenName);
  kyoshitsu = String(kyoshitsu ?? "").slice(0, 50);
  kiboDaiji = String(kiboDaiji ?? "").slice(0, 200);
  const namePart = familyName || givenName ? `${familyName} ${givenName}`.trim() + " さん" : "ご保護者様";
  const kyoshitsuLine = kyoshitsu ? `\n■ ご希望の教室：${kyoshitsu}` : "";
  const kiboLine = kiboDaiji ? `\n■ ご希望日時：${kiboDaiji}` : "";


  // 問い合わせ先は組織で異なる（公式LINEは東京直営のみ）
  const contactLead = profile.line
    ? "※ お急ぎの場合は、公式LINEまたはメールにてお問い合わせください。"
    : "※ お急ぎの場合は、メールにてお問い合わせください。";
  const contactTextLines = [
    profile.line ? `　公式LINE：${profile.line}` : "",
    `　メール：${profile.addr}`,
  ].filter(Boolean).join("\n");

  const textBody = `${namePart}

このたびは楽珠そろばん教室の体験授業にお申し込みいただき、ありがとうございます。

以下の内容でお申し込みを受け付けました。${kyoshitsuLine}${kiboLine}

担当者より **1営業日以内** に体験日時の確定メールをお送りします。
今しばらくお待ちください。

${contactLead}
${contactTextLines}

━━━━━━━━━━━━━━━━━━━━━━
${profile.footer}
━━━━━━━━━━━━━━━━━━━━━━`;

  const htmlBody = `<p>${escapeHtml(namePart)}</p>
<p>このたびは楽珠そろばん教室の体験授業にお申し込みいただき、ありがとうございます。</p>
<p>以下の内容でお申し込みを受け付けました。</p>
<table style="border-collapse:collapse;margin:16px 0;">
  ${kyoshitsu ? `<tr><td style="padding:4px 12px 4px 0;color:#555;white-space:nowrap;">ご希望の教室</td><td style="padding:4px 0;">${escapeHtml(kyoshitsu)}</td></tr>` : ""}
  ${kiboDaiji ? `<tr><td style="padding:4px 12px 4px 0;color:#555;white-space:nowrap;">ご希望日時</td><td style="padding:4px 0;">${escapeHtml(kiboDaiji)}</td></tr>` : ""}
</table>
<p>担当者より <strong>1営業日以内</strong> に体験日時の確定メールをお送りします。<br>今しばらくお待ちください。</p>
<hr style="border:none;border-top:1px solid #eee;margin:24px 0;">
<p style="font-size:13px;color:#555;">
  ${contactLead.replace(/^※ /, "")}<br>
  ${profile.line ? `公式LINE：<a href="${profile.line}">${profile.line}</a><br>` : ""}
  メール：<a href="mailto:${profile.addr}">${profile.addr}</a>
</p>
<p style="font-size:12px;color:#aaa;">${profile.footer}</p>`;

  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: profile.from,
      to: [to],
      subject: `【体験申込受付】${profile.subjectSuffix}`,
      text: textBody,
      html: htmlBody,
    }),
  });
}

// ─── フォーム受付完了メール（体験以外の全フォーム共通） ─────────────────────────
//
// 在学生・入会フォームは「フォーム入力完了メールが欲しい」という保護者要望を受けて
// 受付時に自動返信を送る（2026-07-06）。在学生フォームはメール欄を持たないため、
// worker 側で生徒番号 → 生徒名簿(App19) の保護者メールを引いて送信する。

// 組織ごとのメール方針（2026-08-07 有山さん指示）。
//   mode:"direct" … 申込者（保護者）本人へ受付メールを送る
//   mode:"none"   … 申込者へは送らない（加盟店は運営会社・問い合わせ窓口が各社で
//                   異なり、楽珠名義で自動返信すると実態と食い違うため）
// 申込控え（adminTo宛）は組織を問わず全フォーム・全送信で必ず送る。
// 差出人・宛先・使用キーはすべて組織で切り替える：
//   東京直営 … info@rakutama-tokyo.com  → info@rakutama-tokyo.com（Googleグループ・2026-12-14〜）
//   本部・加盟店 … info@rakutama-soroban.com → info@rakutama-soroban.com
// キーが未設定の組織には送信しない（別ドメイン名義の誤送信を防ぐ）。
const TOKYO_MAIL = {
  mode: "direct",
  keyVar: "RESEND_API_KEY",
  from: "楽珠そろばん教室 <info@rakutama-tokyo.com>",
  addr: "info@rakutama-tokyo.com",
  line: "https://lin.ee/oW7wspr",
  subjectSuffix: "楽珠そろばん教室 東京・練馬",
  footer: "楽珠そろばん教室（東京・練馬）｜運営：アルファーブレイン合同会社",
  adminTo: "info@rakutama-tokyo.com",
};

const MAIL_PROFILES = {
  "アルファーブレイン": TOKYO_MAIL,
  "本部": {
    mode: "direct",
    keyVar: "RESEND_API_KEY_HONBU",
    from: "楽珠そろばん教室 <info@rakutama-soroban.com>",
    addr: "info@rakutama-soroban.com",
    // 公式LINEは東京直営専用のため本部には案内しない
    line: "",
    subjectSuffix: "楽珠そろばん教室",
    // 運営会社名は入れない
    footer: "楽珠そろばん教室",
    adminTo: "info@rakutama-soroban.com",
  },
};

// FC加盟店（上記以外の組織コード）用。申込者には自動返信せず、控えだけ本部へ送る。
const FC_NO_REPLY_PROFILE = {
  mode: "none",
  keyVar: "RESEND_API_KEY_HONBU",
  from: "楽珠そろばん教室 <info@rakutama-soroban.com>",
  adminTo: "info@rakutama-soroban.com",
};

/**
 * 所属組織コード → メールプロファイル。
 * 空欄は東京直営扱い（旧レコードで所属組織が未設定のものが自社のため）。
 * 未知の組織コード＝FC加盟店とみなし、申込者への自動返信を止める。
 */
function getMailProfile(org) {
  if (!org) return TOKYO_MAIL;
  return MAIL_PROFILES[org] ?? FC_NO_REPLY_PROFILE;
}

/**
 * 申込控え・障害通知メール（テキストのみ）。組織ごとに差出人と宛先を切り替える。
 * fields = { ラベル: 値, ... }（空値の行は省略）。
 * org 省略時は東京直営扱い＝有山さん宛（組織が特定できない障害通知はここに集約する）。
 * 申込処理を巻き込まないよう、この関数は絶対に throw しない。
 */
async function sendAdminEmail({ subject, intro, fields, org, env }) {
  try {
    const profile = getMailProfile(org);
    const apiKey = env[profile.keyVar];
    if (!apiKey) return;
    const now = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
    const rows = Object.entries(fields ?? {})
      .filter(([, v]) => v != null && String(v).trim() !== "")
      .map(([k, v]) => `■ ${k}：${v}`)
      .join("\n");
    const text = `${intro}\n\n受付日時：${now}\n\n${rows}\n`;
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from: profile.from, to: [profile.adminTo], subject, text }),
    });
  } catch (e) {
    console.error("管理者メール送信エラー:", e);
  }
}

// ─── 教室オーナーへの体験申込通知 ─────────────────────────────────────────────
//
// 教室マスタ(App5)の「通知先メール」に入力がある教室は、体験申込の内容をそのアドレスへ送る
// （kintoneを使わない加盟店にも申込が届くように・2026-11-30）。欄が無い・空欄の教室は何もしない。
// 宛先は必ずサーバー側で教室マスタから引く（フォームの送信値は使わない）。
// 通知先メールは公開APIの応答に含めないこと。
const OWNER_MAIL_FIELD = "通知先メール";
const OWNER_NOTICE = {
  taiken: { label: "体験授業", subjectLabel: "体験申込", lead: "お申し込みから1営業日以内に、体験日時の確定をご連絡ください。", app: "App17" },
  nyukai: { label: "ご入会", subjectLabel: "入会申込", lead: "内容をご確認のうえ、お申し込みされた方へご連絡ください。", app: "App19" },
};
// オーナー宛の本文に載せない項目（仮の生徒番号と口座情報）
const OWNER_MAIL_OMIT = new Set(["生徒番号", "口座名義人"]);

/** 通知先メール欄の値（カンマ・空白・改行区切り）を、有効なアドレスの配列にする（最大5件） */
function parseOwnerEmails(val) {
  const list = String(val ?? "")
    .split(/[\s,、，;；]+/)
    .filter((v) => EMAIL_PATTERN.test(v));
  return [...new Set(list)].slice(0, 5);
}

/**
 * 申込控えは orgCode の組織の控え宛先に届いているので、ここではオーナー宛だけを送る。
 * オーナーに届けられなかった時は控え宛先へ【要対応】を送る（メールが唯一の通知になる加盟店があるため）。
 * 申込処理を巻き込まないよう、この関数は throw しない。
 */
async function notifyClassroomOwner({ kind, fields, orgCode, env }) {
  const { label, subjectLabel, lead, app } = OWNER_NOTICE[kind];
  const classroom = fields["教室名"];
  try {
    const data = await kintoneGet(APP.KYOSHITSU, `教室名 = "${escapeQueryValue(classroom)}" limit 1`, env.TOKEN_KYOSHITSU);
    const raw = String(data.records?.[0]?.[OWNER_MAIL_FIELD]?.value ?? "").trim();
    if (!raw) return;

    const to = parseOwnerEmails(raw);
    if (!to.length) throw new Error(`教室マスタの「${OWNER_MAIL_FIELD}」に有効なアドレスがありません`);
    const apiKey = env[FC_NO_REPLY_PROFILE.keyVar];
    if (!apiKey) throw new Error("送信キーが未設定です");

    const now = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
    const rows = Object.entries(fields)
      .filter(([k, v]) => !OWNER_MAIL_OMIT.has(k) && v != null && String(v).trim() !== "")
      .map(([k, v]) => `■ ${k}：${v}`)
      .join("\n");
    const applicant = String(fields["メールアドレス"] ?? "").trim();
    const canReply = EMAIL_PATTERN.test(applicant);
    const text = `${classroom}に${label}のお申し込みがありました。
${lead}
${canReply ? "このメールに返信すると、お申し込みされた方に届きます。\n" : ""}
受付日時：${now}

${rows}

━━━━━━━━━━━━━━━━━━━━━━
楽珠そろばん教室 申込フォームからの自動通知です。
このメールには個人情報が含まれます。お取り扱いにご注意ください。
━━━━━━━━━━━━━━━━━━━━━━
`;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: FC_NO_REPLY_PROFILE.from,
        to,
        ...(canReply ? { reply_to: applicant } : {}),
        subject: `【${subjectLabel}】${fields["氏"]} ${fields["名"]}さん（${classroom}）`,
        text,
      }),
    });
    if (!res.ok) throw new Error(`メール送信に失敗しました（${res.status}）`);
  } catch (e) {
    console.error("教室オーナー通知エラー:", e);
    await sendAdminEmail({
      subject: `【要対応】教室への${subjectLabel}通知に失敗：${fields["氏"]} ${fields["名"]}（${classroom}）`,
      intro: `教室オーナーへの通知メールを送れませんでした。オーナーへ直接お知らせください。\nkintone（${app}）への登録は完了しています。\n\nエラー内容：${e.message}`,
      fields,
      org: orgCode,
      env,
    });
  }
}

/**
 * 受付完了メールの汎用送信関数。
 * rows = [[ラベル, 値], ...]（値が空・null の行は自動で省略）。
 * subject は「【欠席受付】」までを渡す。組織ごとの教室名は自動で後置される。
 * 組織のResendキー未設定 or 宛先無しなら何もしない。
 */
async function sendReceiptEmail({ to, name, subject, lead, rows, org, env }) {
  const profile = getMailProfile(org);
  // mode:"none"（FC加盟店）は申込者へ自動返信しない。内容は本部への控えメールで届く。
  if (profile.mode !== "direct") return;
  const apiKey = env[profile.keyVar];
  if (!apiKey || !to || !EMAIL_PATTERN.test(String(to))) return;

  const cleanName = cleanNameForMail(name);
  const namePart = cleanName ? `${cleanName} さん` : "ご保護者様";
  const filled = (rows || []).filter(([, v]) => v != null && String(v).trim() !== "");

  const fullSubject = `${subject}${profile.subjectSuffix}`;

  // 問い合わせ先は組織で異なる（公式LINEは東京直営のみ）
  const contactLead = profile.line
    ? "ご不明な点は、公式LINEまたはメールにてお問い合わせください。"
    : "ご不明な点は、メールにてお問い合わせください。";
  const contactTextLines = [
    profile.line ? `　公式LINE：${profile.line}` : "",
    `　メール：${profile.addr}`,
  ].filter(Boolean).join("\n");

  const textRows = filled.map(([k, v]) => `■ ${k}：${v}`).join("\n");
  const textBody = `${namePart}

${lead}

以下の内容で受け付けました。
${textRows}

内容を確認のうえ、必要に応じて担当者よりご連絡いたします。
※ このメールは送信専用の自動返信です。ご返信いただいてもお応えできません。

${contactLead}
${contactTextLines}

━━━━━━━━━━━━━━━━━━━━━━
${profile.footer}
━━━━━━━━━━━━━━━━━━━━━━`;

  const htmlRows = filled
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#555;white-space:nowrap;vertical-align:top;">${escapeHtml(k)}</td><td style="padding:4px 0;">${escapeHtml(v).replace(/\n/g, "<br>")}</td></tr>`)
    .join("");
  const htmlBody = `<p>${escapeHtml(namePart)}</p>
<p>${lead}</p>
<p>以下の内容で受け付けました。</p>
<table style="border-collapse:collapse;margin:16px 0;">
  ${htmlRows}
</table>
<p>内容を確認のうえ、必要に応じて担当者よりご連絡いたします。<br>
<span style="color:#888;font-size:13px;">※ このメールは送信専用の自動返信です。ご返信いただいてもお応えできません。</span></p>
<hr style="border:none;border-top:1px solid #eee;margin:24px 0;">
<p style="font-size:13px;color:#555;">
  ${contactLead}<br>
  ${profile.line ? `公式LINE：<a href="${profile.line}">${profile.line}</a><br>` : ""}
  メール：<a href="mailto:${profile.addr}">${profile.addr}</a>
</p>
<p style="font-size:12px;color:#aaa;">${profile.footer}</p>`;

  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: profile.from, to: [to], subject: fullSubject, text: textBody, html: htmlBody }),
  });
}

/**
 * 生徒番号から保護者の連絡先（メール・氏名）を生徒名簿(App19)から取得する。
 * 週2のサブ番号（A0001-2）でもメイン番号のレコードを引く。
 */
async function getStudentContact(studentNumber, env) {
  if (!studentNumber) return null;
  const main = String(studentNumber).split("-")[0];
  const query = `生徒番号 = "${escapeQueryValue(main)}" limit 1`;
  const data = await kintoneGet(APP.SEITO_NEW, query, env.TOKEN_SEITO_NEW);
  const rec = data.records?.[0];
  if (!rec) return null;
  return {
    email: rec["メールアドレス"]?.value ?? "",
    familyName: rec["氏"]?.value ?? "",
    givenName: rec["名"]?.value ?? "",
    org: rec["所属組織"]?.value?.[0]?.code ?? "",
  };
}

/**
 * 在学生フォーム（欠席・振替・振替キャンセル・検定・フラッシュ暗算・クラス変更）の
 * 受付完了メールと控えメールを送る。ここが在学生系フォームの唯一の出口。
 *
 * ① 控え：組織ごとの控え宛先へ必ず送る（申込者に送れたかに関係なく）
 * ② 受付完了：東京直営・本部のみ申込者本人へ。FC加盟店は送らない
 *
 * body に氏名が無い場合は生徒名簿から補完。メール送信の失敗は申込自体を止めない。
 */
async function sendStudentReceipt({ studentNumber, familyName, givenName, subject, lead, rows, env }) {
  let contact = null;
  try {
    contact = await getStudentContact(studentNumber, env);
  } catch (e) {
    console.error("生徒連絡先の取得エラー:", e);
  }

  const name = `${familyName || contact?.familyName || ""} ${givenName || contact?.givenName || ""}`.trim();
  const org = contact?.org ?? "";

  // ① 控え（sendAdminEmail は throw しない）
  await sendAdminEmail({
    subject: `【控え】${String(subject).replace(/[【】]/g, "")}：${name || studentNumber}`,
    intro: `${String(subject).replace(/[【】]/g, "")}を受け付けました。`,
    fields: {
      生徒番号: studentNumber,
      お名前: name,
      所属組織: org || "アルファーブレイン",
      申込者メール: contact?.email ?? "（生徒名簿にメール登録なし）",
      ...Object.fromEntries((rows || []).map(([k, v]) => [k, v])),
    },
    org,
    env,
  });

  // ② 申込者本人への受付完了メール
  try {
    if (!contact?.email) return;
    await sendReceiptEmail({ to: contact.email, name, subject, lead, rows, org, env });
  } catch (e) {
    console.error("受付メール送信エラー:", e);
  }
}

/**
 * POST /api/taiken
 * Creates a record in 体験参加名簿 (App 17).
 */
async function handleTaiken(body, env, origin) {
  // ── 必須項目チェック ─────────────────────────────────────────────────────
  // ここに追加する項目は「東京直営＋FC加盟店の全 taiken フォームが必ず送るもの」に限ること
  // （worker は全組織共通のため、一部フォームにしかない項目を必須にすると他組織の申込が全滅する）。
  const requiredTaiken = ["氏", "名", "メールアドレス", "教室名", "希望日時"];
  const missingTaiken = requiredTaiken.filter((f) => !String(body[f] ?? "").trim());
  if (missingTaiken.length > 0) {
    return {
      success: false,
      error: `必須項目が未入力です：${missingTaiken.join("・")}。お手数ですが入力のうえ再度送信してください。`,
      status: 400,
    };
  }

  // 教室名はルックアップ型のため、TOKEN_TAIKENとTOKEN_KYOSHITSUを両方渡して
  // 教室マスタへの閲覧権限を付与したマルチトークンで送信する
  const token = env.TOKEN_KYOSHITSU
    ? `${env.TOKEN_TAIKEN},${env.TOKEN_KYOSHITSU}`
    : env.TOKEN_TAIKEN;

  // 備考フィールドを組み立て（備考 → 紹介者）
  const referrer = body["紹介者"] ?? "";
  const bikoLines = [];
  if (body["備考"]) bikoLines.push(body["備考"]);
  if (referrer) bikoLines.push(`紹介者：${referrer}`);
  const biko = bikoLines.join("\n\n");

  const fields = {
    氏: body["氏"] ?? "",
    名: body["名"] ?? "",
    フリガナ: body["フリガナ"] ?? "",
    学年: body["学年"] ?? "",
    電話番号: body["電話番号"] ?? "",
    メールアドレス: body["メールアドレス"] ?? "",
    住所: body["住所"] ?? "",
    そろばん経験: body["そろばん経験"] ?? "",
    "級・段": body["級・段"] ?? "",
    教室名: body["教室名"] ?? "",
    希望日時: body["希望日時"] ?? "",
    備考: biko,
  };
  // 流入元（チラシQR・広告LPのUTMなど）。App17の「流入元」（1行テキスト）。送られてきた時だけ入れる
  const inflow = String(body["流入元"] ?? "").trim().slice(0, 200);
  if (inflow) fields["流入元"] = inflow;
  const record = buildRecord(fields);

  // 加盟店フォームは form.rakutama-soroban.com 配下のパス違いで Origin では区別できないため、
  // フォームが送ってくる body.所属組織 を優先する（入会フォームと同じ扱い）。
  const orgCode = body["所属組織"] || getOrgCode(origin);

  // kintone登録に失敗しても申込内容がメールに残るよう、失敗時は管理者へ全文通知してから
  // エラーを返す（リード取りこぼし防止のセーフティネット）
  try {
    await kintonePost(APP.TAIKEN, record, token);
  } catch (err) {
    await sendAdminEmail({
      subject: `【要対応】体験申込のkintone登録失敗：${fields["氏"]} ${fields["名"]}（${fields["教室名"]}）`,
      intro: `体験申込のkintone登録（App17）に失敗しました。レコードは作成されていません。\n以下の内容を元に手動で登録・連絡してください。\n\nエラー内容：${err.message}`,
      fields,
      org: orgCode,
      env,
    });
    throw err;
  }

  // 成功時の控えメール（失敗しても申込自体はエラーにしない）
  await sendAdminEmail({
    subject: `【控え】体験申込：${fields["氏"]} ${fields["名"]}（${fields["教室名"]}）`,
    intro: "体験申込を受け付け、kintone（App17）に登録しました。",
    fields: { 所属組織: orgCode, ...fields },
    org: orgCode,
    env,
  });

  // 教室マスタに通知先メールがある教室は、オーナーにも申込内容を送る
  await notifyClassroomOwner({ kind: "taiken", fields, orgCode, env });

  // kintone登録成功後に確認メール送信（失敗しても申込自体はエラーにしない）
  // 組織ごとに送り分ける（東京直営・本部＝申込者へ／FC加盟店＝本部へバックアップ）。
  // 加盟店フォームは form.rakutama-soroban.com 配下のパス違いで Origin では区別できないため、
  // フォームが送ってくる body.所属組織 を優先する（入会フォームと同じ扱い）。
  try {
    await sendConfirmationEmail(
      body["メールアドレス"],
      body["氏"] ?? "",
      body["名"] ?? "",
      body["教室名"] ?? "",
      body["希望日時"] ?? "",
      orgCode,
      env,
    );
  } catch (e) {
    console.error("確認メール送信エラー:", e);
  }

  return { success: true };
}

/**
 * POST /api/kesseki
 * Creates a record in 振替管理 (App 14).
 */
async function handleKesseki(body, env) {
  const absenceDate = body["欠席日"] ?? "";
  const furikaeDate = body["振替受講日"] ?? "";

  if (isTodayPastCutoff(absenceDate)) {
    return { success: false, error: "本日分の欠席連絡は14:30までとなります。やむを得ない事情の場合は公式LINEにてご連絡ください。", status: 400 };
  }
  if (isTodayPastCutoff(furikaeDate)) {
    return { success: false, error: "本日分の振替予約は14:30までとなります。やむを得ない事情の場合は公式LINEにてご連絡ください。", status: 400 };
  }

  if (!(await fillStudentFromRoster(body, env))) return STUDENT_NOT_FOUND;

  // 振替も同時に予約する場合は定員チェック（自社直営の教室は1コマ12名まで）
  if (furikaeDate) {
    const capacityError = await checkFurikaeCapacity({
      classroom: body["振替教室名"] ?? "",
      date: furikaeDate,
      time: body["時刻"] ?? "",
    }, env);
    if (capacityError) return capacityError;
  }

  const deadline = computeSubstituteDeadline(absenceDate);

  const record = buildRecord({
    生徒番号: body["生徒番号"] ?? "",
    請求ID: body["請求ID"] ?? "",
    教室名: body["教室名"] ?? "",
    氏: body["氏"] ?? "",
    名: body["名"] ?? "",
    欠席日: absenceDate,
    欠席時刻: toKintoneTime(body["欠席時刻"]),
    振替期日_始_: deadline.start,
    振替期日_終_: deadline.end,
    振替受講日: body["振替受講日"] ?? "",
    振替教室名: body["振替教室名"] ?? "",
    時刻: toKintoneTime(body["時刻"]),
    備考: body["備考"] ?? "",
  });

  const furikaeToken = [env.TOKEN_FURIKAE, env.TOKEN_SEITO_NEW, env.TOKEN_KYOSHITSU].filter(Boolean).join(",");
  await kintonePost(APP.FURIKAE, record, furikaeToken);

  await sendStudentReceipt({
    studentNumber: body["生徒番号"],
    familyName: body["氏"],
    givenName: body["名"],
    subject: "【欠席受付】",
    lead: "欠席のご連絡を受け付けました。",
    rows: [
      ["欠席日", body["欠席日"]],
      ["振替受講日", body["振替受講日"]],
      ["振替受講教室", body["振替教室名"]],
      ["時刻", body["時刻"]],
      ["備考", body["備考"]],
    ],
    env,
  });

  return { success: true };
}

/**
 * フラッシュ暗算の請求基準日（日本時間）
 * 10日まで → 送信日 / 11日以降 → 翌月1日
 */
function flashBillingBaseDate(now = new Date()) {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now).split("-").map(Number);
  const pad = (n) => String(n).padStart(2, "0");
  if (d <= 10) return `${y}-${pad(m)}-${pad(d)}`;
  return m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`;
}

/**
 * POST /api/flash-anzan
 * Creates a record in フラッシュ暗算申込 (App 21).
 */
async function handleFlashAnzan(body, env) {
  const ariNashi = (v) => (v === "あり" ? "あり" : "なし");
  const record = buildRecord({
    生徒番号: body["生徒番号"] ?? "",
    請求基準日: flashBillingBaseDate(),
    検定受験: ariNashi(body["検定受験"]),
    練習ソフト購入_365日: ariNashi(body["練習ソフト購入_365日"]),
    練習ソフト購入_30日: ariNashi(body["練習ソフト購入_30日"]),
  });

  // 生徒番号はルックアップ型のため TOKEN_SEITO_NEW も併せて渡す
  const flashToken = [env.TOKEN_FLASH, env.TOKEN_SEITO_NEW].filter(Boolean).join(",");
  await kintonePost(APP.FLASH, record, flashToken);

  await sendStudentReceipt({
    studentNumber: body["生徒番号"],
    subject: "【フラッシュ暗算申込受付】",
    lead: "フラッシュ暗算のお申し込みを受け付けました。",
    rows: [
      ["項目", body["項目名"]],
      ["金額", body["金額"] ? `${String(body["金額"]).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}円` : ""],
    ],
    env,
  });

  return { success: true };
}

/**
 * 日本時間（Asia/Tokyo）での「今日」を YYYY-MM-DD で返す
 */
function tokyoToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** 指定年月（y, m: mは1-indexed）の末日を返す */
function lastDayOfMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 日本時間（Asia/Tokyo）での「現在時刻」を0時からの分数で返す */
function tokyoNowMinutes() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tokyo",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === "hour").value);
  const m = Number(parts.find((p) => p.type === "minute").value);
  return h * 60 + m;
}

/**
 * 欠席連絡・振替予約の当日締切チェック。
 * ⚠️ ユーザー向け表示・エラー文言は「14:30まで」だが、実際の受付猶予は14:45まで（2026-08-19、有山さん指示）。
 * 表示文言を直すときは実際の締切（cutoffMinute）まで一緒に動かさないよう注意。
 * dateValue が「今日（日本時間）」で、かつ現在時刻が締切を過ぎていれば true。
 * 過去日・未来日はチェック対象外（当日分のみ締切がある）。
 */
function isTodayPastCutoff(dateValue, cutoffHour = 14, cutoffMinute = 45) {
  if (!dateValue) return false;
  if (dateValue !== tokyoToday()) return false;
  return tokyoNowMinutes() > cutoffHour * 60 + cutoffMinute;
}

/** YYYY-MM-DD に月数（負数可）を加算する。月末日は繰り上げず当月末にクランプする */
function addMonthsToYMD(ymd, delta) {
  const [y, m, d] = ymd.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const nd = Math.min(d, lastDayOfMonth(ny, nm));
  const pad = (n) => String(n).padStart(2, "0");
  return `${ny}-${pad(nm)}-${pad(nd)}`;
}

/**
 * 欠席日から振替取得期限（前後1ヶ月）をサーバー側で計算する。
 * kesseki.html はクライアントJSでも同じ計算をして送ってくるが、change イベント未発火など
 * クライアント側の実行漏れがあると振替期日が空文字のまま送信されてしまうため、
 * サーバー側で必ず再計算して上書きする（クライアントの値は信用しない）。
 */
function computeSubstituteDeadline(absenceDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(absenceDate ?? "")) {
    return { start: "", end: "" };
  }
  return {
    start: addMonthsToYMD(absenceDate, -1),
    end: addMonthsToYMD(absenceDate, 1),
  };
}

/**
 * GET /api/absence-count?studentNumber=A0000
 * 今月・来月の欠席報告件数を 振替管理(App 14) から集計して返す。
 * 種別＝「自己都合」のレコードのみカウントする（体調不良・その他は対象外）。
 */
async function handleAbsenceCount(params, env) {
  const studentNumber = params.get("studentNumber");
  if (!studentNumber) {
    return { success: false, error: "studentNumber は必須です", status: 400 };
  }

  const today = tokyoToday();
  const [y, m] = today.split("-").map(Number);
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  const pad = (n) => String(n).padStart(2, "0");

  const thisMonthStart = `${y}-${pad(m)}-01`;
  const thisMonthEnd = `${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}`;
  const nextMonthStart = `${nextY}-${pad(nextM)}-01`;
  const nextMonthEnd = `${nextY}-${pad(nextM)}-${pad(lastDayOfMonth(nextY, nextM))}`;

  const sn = escapeQueryValue(studentNumber);
  const query = [
    `(生徒番号 = "${sn}" or 生徒番号 like "${sn}-%")`,
    `種別 in ("自己都合")`,
    `欠席日 >= "${thisMonthStart}"`,
    `欠席日 <= "${nextMonthEnd}"`,
  ].join(" and ") + " order by 欠席日 asc limit 100";

  const data = await kintoneGet(APP.FURIKAE, query, env.TOKEN_FURIKAE);
  const dates = (data.records ?? []).map((rec) => rec["欠席日"]?.value ?? "").filter(Boolean);

  const thisMonth = dates.filter((d) => d >= thisMonthStart && d <= thisMonthEnd).length;
  const nextMonth = dates.filter((d) => d >= nextMonthStart && d <= nextMonthEnd).length;

  return { success: true, thisMonth, nextMonth };
}

// ─── 振替の定員（1コマ12名）──────────────────────────────────────────────────
// 1コマ＝教室×日付×時間帯。人数＝通常在籍(生徒名簿のコマ)＋振替予約(App14)＋体験(App17)。
// 欠席連絡済みの生徒は空きとして数える（その日だけ通常在籍から外す）。自社直営の教室だけが対象。
const FURIKAE_SLOT_CAPACITY = 12;
const FURIKAE_CAPACITY_ORG = "アルファーブレイン";
const FURIKAE_SLOT_MAX_MONTHS = 2;
const SLOT_DOW_CHARS = ["日", "月", "火", "水", "木", "金", "土"];

function slotDowOf(ymd) {
  return SLOT_DOW_CHARS[new Date(`${ymd}T00:00:00Z`).getUTCDay()];
}
function slotAddDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** "17:00" / "17:00:00" / "17" → "17"（時間帯キー）。取れなければ "" */
function slotHourOf(time) {
  const m = String(time ?? "").match(/^(\d{1,2})/);
  return m ? m[1].padStart(2, "0") : "";
}

/** 授業マスタの1レコード → { dow, hour, minute }。曜日・時刻が読めなければ null */
function parseJugyoSlot(rec) {
  const id = String(rec["授業ID"]?.value ?? "");
  const name = String(rec["授業名"]?.value ?? "");
  const dow = (name.match(/[(（]([月火水木金土日])[)）]/) || id.match(/-([月火水木金土日])\d/) || [])[1];
  if (!dow) return null;
  let hour = "", minute = "00";
  const mName = name.match(/(\d{1,2})時(?:(\d{1,2})分)?/);
  const mId = id.match(/(\d{2})(\d{2})$/);
  if (mName) { hour = mName[1].padStart(2, "0"); minute = String(mName[2] ?? "0").padStart(2, "0"); }
  else if (mId) { hour = mId[1]; minute = mId[2]; }
  if (!hour) return null;
  return { dow, hour, minute };
}

/** この教室は自社直営（定員チェックの対象）か。教室マスタの組織選択で判定 */
async function isCapacityClassroom(classroom, env) {
  if (!classroom) return false;
  const data = await kintoneGet(APP.KYOSHITSU, `教室名 = "${escapeQueryValue(classroom)}" limit 1`, env.TOKEN_KYOSHITSU);
  const rec = data.records?.[0];
  if (!rec) return false;
  return (rec["組織選択"]?.value ?? []).some((o) => o.code === FURIKAE_CAPACITY_ORG);
}

/**
 * 教室の from〜to（YYYY-MM-DD）の各日×時間帯の人数を数える。
 * 返り値: Map("YYYY-MM-DD|HH" → 人数)
 * excludeTicketId: この振替チケット自身は数えない（予約し直しの二重計上防止）
 */
async function countSlotOccupancy(classroom, from, to, env, excludeTicketId = "") {
  const cq = escapeQueryValue(classroom);
  const [rosterData, absData, furiData, taikenData] = await Promise.all([
    kintoneGet(APP.SEITO_NEW,
      `所属組織 in ("${FURIKAE_CAPACITY_ORG}") and 教室名 = "${cq}" and (退会日 = "" or 退会日 >= "${from}") limit 500`,
      env.TOKEN_SEITO_NEW),
    kintoneGet(APP.FURIKAE,
      `教室名 = "${cq}" and 欠席日 >= "${from}" and 欠席日 <= "${to}" limit 500`,
      env.TOKEN_FURIKAE),
    kintoneGet(APP.FURIKAE,
      `振替教室名 = "${cq}" and 振替受講日 >= "${from}" and 振替受講日 <= "${to}" limit 500`,
      env.TOKEN_FURIKAE),
    kintoneGet(APP.TAIKEN,
      `教室名 = "${cq}" and 体験参加日 >= "${from}" and 体験参加日 <= "${to}" limit 500`,
      env.TOKEN_TAIKEN),
  ]);

  const counts = new Map();
  const add = (date, hour) => {
    if (!hour) return;
    const k = `${date}|${hour}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  };
  const mainNo = (sn) => String(sn ?? "").trim().toUpperCase().split("-")[0];

  // 欠席連絡済み（生徒番号のメイン番号＋欠席日）。種別は問わない
  const absent = new Set();
  for (const rec of absData.records ?? []) {
    const k = `${mainNo(rec["生徒番号"]?.value)}|${rec["欠席日"]?.value ?? ""}`;
    const h = slotHourOf(rec["欠席時刻"]?.value);
    absent.add(h ? `${k}|${h}` : k); // 欠席時刻があれば、そのコマだけ空き扱い（無ければ従来どおり日付単位）
  }

  // 通常在籍：生徒番号に "-" を含むサブ番号とテスト生徒A0000は数えない（実績集計と同じ基準）
  const students = (rosterData.records ?? []).filter((r) => {
    const no = String(r["生徒番号"]?.value ?? "");
    return !no.includes("-") && no !== "A0000";
  });
  const days = [];
  for (let d = from; d <= to; d = slotAddDays(d, 1)) days.push(d);
  for (const rec of students) {
    const no = mainNo(rec["生徒番号"]?.value);
    const slots = ["コマ1", "コマ2", "コマ3", "コマ4", "コマ5"]
      .map((f) => String(rec[f]?.value ?? "").trim())
      .filter(Boolean)
      .map((s) => s.match(/([月火水木金土日])(\d{2})/))
      .filter(Boolean)
      .map((m) => ({ dow: m[1], hour: m[2] }));
    if (!slots.length) continue;
    for (const day of days) {
      if (!isActiveAt(rec, day)) continue;
      if (isOnLeaveAt(rec, day, true)) continue;
      const todays = slots.filter((s) => s.dow === slotDowOf(day));
      if (!todays.length) continue;
      // 欠席連絡済みなら空き扱い。同じ曜日に2コマある生徒は、どちらの枠か特定できないので数えたまま（安全側）
      const legacyAbsent = absent.has(`${no}|${day}`) && todays.length === 1;
      for (const s of new Set(todays.map((t) => t.hour))) {
        if (legacyAbsent || absent.has(`${no}|${day}|${s}`)) continue;
        add(day, s);
      }
    }
  }

  // 振替予約済み
  for (const rec of furiData.records ?? []) {
    if (excludeTicketId && String(rec["$id"]?.value) === String(excludeTicketId)) continue;
    add(rec["振替受講日"]?.value ?? "", slotHourOf(rec["時刻"]?.value));
  }
  // 体験（欠席は除く）
  for (const rec of taikenData.records ?? []) {
    if ((rec["出欠"]?.value ?? []).includes("欠席")) continue;
    add(rec["体験参加日"]?.value ?? "", slotHourOf(rec["時刻"]?.value));
  }
  return counts;
}

/**
 * GET /api/furikae-slots?classroom=教室名&from=YYYY-MM-DD&to=YYYY-MM-DD
 * 開講コマ（日付×時間帯）の一覧と、人数・満席フラグを返す。
 * 範囲は「今日（14:45を過ぎたら明日）〜今日から2ヶ月先」に丸める。
 * 休講日の除外はフォーム側（BLOCKED_DATES）。自社直営でない教室は limited:false（人数は返さない）。
 */
async function handleFurikaeSlots(params, env) {
  const classroom = params.get("classroom");
  if (!classroom) return { success: false, error: "classroom は必須です", status: 400 };
  const re = /^\d{4}-\d{2}-\d{2}$/;
  const today = tokyoToday();
  const minFrom = isTodayPastCutoff(today) ? slotAddDays(today, 1) : today;
  const maxTo = addMonthsToYMD(today, FURIKAE_SLOT_MAX_MONTHS);
  const reqFrom = re.test(params.get("from") ?? "") ? params.get("from") : minFrom;
  const reqTo = re.test(params.get("to") ?? "") ? params.get("to") : maxTo;
  const from = reqFrom > minFrom ? reqFrom : minFrom;
  const to = reqTo < maxTo ? reqTo : maxTo;

  const jugyo = await kintoneGet(
    APP.JUGYO,
    `教室名 = "${escapeQueryValue(classroom)}" and 開講状況 in ("開講中") limit 100`,
    env.TOKEN_JUGYO
  );
  const classes = new Map(); // "曜日|HH:MM" → { dow, hour, minute }
  for (const rec of jugyo.records ?? []) {
    const s = parseJugyoSlot(rec);
    if (s) classes.set(`${s.dow}|${s.hour}:${s.minute}`, s);
  }

  const limited = await isCapacityClassroom(classroom, env);
  const counts = limited && from <= to && classes.size
    ? await countSlotOccupancy(classroom, from, to, env)
    : new Map();

  const slots = [];
  for (let d = from; d <= to; d = slotAddDays(d, 1)) {
    const dow = slotDowOf(d);
    for (const s of classes.values()) {
      if (s.dow !== dow) continue;
      const slot = { date: d, dow, time: `${s.hour}:${s.minute}` };
      if (limited) {
        const n = counts.get(`${d}|${s.hour}`) ?? 0;
        slot.full = n >= FURIKAE_SLOT_CAPACITY;
      }
      slots.push(slot);
    }
  }
  slots.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  return { success: true, limited, capacity: FURIKAE_SLOT_CAPACITY, from, to, slots };
}

/**
 * 振替予約の送信時チェック（画面を通さない・同時送信の抜け対策）。
 * 自社直営の教室だけ対象。時刻が無いとコマを特定できないので必須。
 * 問題なければ null、あればエラーレスポンスを返す。
 */
async function checkFurikaeCapacity({ classroom, date, time, ticketId }, env) {
  if (!classroom || !date) return null;
  if (!(await isCapacityClassroom(classroom, env))) return null;
  const hour = slotHourOf(time);
  if (!hour) {
    return { success: false, error: "振替受講日の時刻（コマ）を選択してください。", status: 400 };
  }
  const counts = await countSlotOccupancy(classroom, date, date, env, ticketId);
  if ((counts.get(`${date}|${hour}`) ?? 0) >= FURIKAE_SLOT_CAPACITY) {
    return {
      success: false,
      error: "選択した日時は満席になりました。お手数ですが、別の日時を選び直してください。",
      status: 409,
    };
  }
  return null;
}

/**
 * GET /api/furikae-tickets?studentNumber=A0000
 * Returns unused, not-yet-expired 振替tickets from App 14 for the student
 * (振替受講日が未確定かつ振替期日_終_が本日以降のもの)。
 * 振替受講日を選ぶ前にチケットを選択できるよう、特定日付での絞り込みは行わない。
 */
async function handleFurikaeTickets(params, env) {
  const studentNumber = params.get("studentNumber");
  if (!studentNumber) {
    return { success: false, error: "studentNumber は必須です", status: 400 };
  }

  // メイン番号（A0001）＋サブ番号（A0001-2 など）の両チケットを取得
  const sn = escapeQueryValue(studentNumber);
  const conditions = [
    `(生徒番号 = "${sn}" or 生徒番号 like "${sn}-%")`,
    `振替受講日 = ""`,
    `振替期日_終_ >= TODAY()`,
  ].join(" and ");
  const query = `${conditions} order by 欠席日 asc limit 50`;

  const data = await kintoneGet(APP.FURIKAE, query, env.TOKEN_FURIKAE);

  const tickets = (data.records ?? []).map(rec => ({
    id: rec["$id"]?.value ?? "",
    欠席日: rec["欠席日"]?.value ?? "",
    振替期日_始_: rec["振替期日_始_"]?.value ?? "",
    振替期日_終_: rec["振替期日_終_"]?.value ?? "",
  }));

  return { success: true, tickets };
}

/**
 * GET /api/furikae-status?studentNumber=A0000
 * Returns not-yet-consumed 振替 records for the student:
 *   - 振替受講日が未確定（=""）かつ振替期日_終_が本日以降のもの、または
 *   - 振替受講日が確定していて、その受講日がまだ本日以降のもの（受講済みは除外）
 * 保護者向け「振替取得状況」照会用。
 */
async function handleFurikaeStatus(params, env) {
  const studentNumber = params.get("studentNumber");
  if (!studentNumber) {
    return { success: false, error: "studentNumber は必須です", status: 400 };
  }

  const sn = escapeQueryValue(studentNumber);
  const conditions = [
    `(生徒番号 = "${sn}" or 生徒番号 like "${sn}-%")`,
    `((振替受講日 = "" and 振替期日_終_ >= TODAY()) or 振替受講日 >= TODAY())`,
  ].join(" and ");
  const query = `${conditions} order by 欠席日 asc limit 50`;

  const data = await kintoneGet(APP.FURIKAE, query, env.TOKEN_FURIKAE);

  const records = (data.records ?? []).map(rec => ({
    ticketId: rec["$id"]?.value ?? "",
    欠席日: rec["欠席日"]?.value ?? "",
    振替期日_始_: rec["振替期日_始_"]?.value ?? "",
    振替期日_終_: rec["振替期日_終_"]?.value ?? "",
    振替受講日: rec["振替受講日"]?.value ?? "",
    振替教室名: rec["振替教室名"]?.value ?? "",
    時刻: rec["時刻"]?.value ?? "",
    種別: rec["種別"]?.value ?? "",
  }));

  return { success: true, records };
}

/**
 * 振替チケット（App14のレコード）が送信された生徒番号のものか確認する。
 * ticketId は kintone の連番レコードIDで推測できるため、照合しないと
 * 他の生徒の振替を書き換え・取消できてしまう。
 * 週2コース（A0001-2）は "-" より前のメイン番号同士で比較する。
 */
async function verifyTicketOwner(ticketId, studentNumber, env) {
  if (!/^\d+$/.test(String(ticketId)) || !studentNumber) return false;
  const main = (sn) => String(sn).trim().toUpperCase().split("-")[0];
  try {
    const data = await kintoneGetById(APP.FURIKAE, ticketId, env.TOKEN_FURIKAE);
    const owner = data.record?.["生徒番号"]?.value ?? "";
    return Boolean(owner) && main(owner) === main(studentNumber);
  } catch {
    return false;
  }
}

/**
 * POST /api/furikae
 * Updates an existing App 14 record (ticket) with the substitute lesson date/time.
 */
async function handleFurikae(body, env) {
  const { ticketId } = body;
  if (!ticketId) {
    return { success: false, error: "ticketId は必須です", status: 400 };
  }
  if (!(await verifyTicketOwner(ticketId, body["生徒番号"], env))) {
    return { success: false, error: "振替チケットが見つかりません。生徒番号を検索し直してください。", status: 404 };
  }

  if (isTodayPastCutoff(body["振替受講日"] ?? "")) {
    return { success: false, error: "本日分の振替予約は14:30までとなります。やむを得ない事情の場合は公式LINEにてご連絡ください。", status: 400 };
  }

  // 定員チェック（自社直営の教室は1コマ12名まで）
  const capacityError = await checkFurikaeCapacity({
    classroom: body["振替受講教室"] ?? "",
    date: body["振替受講日"] ?? "",
    time: body["時刻"] ?? "",
    ticketId,
  }, env);
  if (capacityError) return capacityError;

  const record = buildRecord({
    振替受講日: body["振替受講日"] ?? "",
    振替教室名: body["振替受講教室"] ?? "",
    時刻: toKintoneTime(body["時刻"]),
    備考: body["備考"] ?? "",
  });

  const furikaeToken = [env.TOKEN_FURIKAE, env.TOKEN_SEITO_NEW, env.TOKEN_KYOSHITSU].filter(Boolean).join(",");
  await kintoneUpdate(APP.FURIKAE, ticketId, record, furikaeToken);

  await sendStudentReceipt({
    studentNumber: body["生徒番号"],
    subject: "【振替受付】",
    lead: "振替受講のお申し込みを受け付けました。",
    rows: [
      ["振替受講日", body["振替受講日"]],
      ["振替受講教室", body["振替受講教室"]],
      ["時刻", body["時刻"]],
      ["備考", body["備考"]],
    ],
    env,
  });

  return { success: true };
}

/**
 * POST /api/furikae-cancel
 * Clears the substitute lesson date/classroom/time on an existing App 14 record,
 * reverting it back to an unused ticket. 振替期日_始_/振替期日_終_（取得期日）はフィールドに
 * 含めないため更新されない＝取得期日は維持したまま再予約可能な状態に戻る。
 */
async function handleFurikaeCancel(body, env) {
  const { ticketId } = body;
  if (!ticketId) {
    return { success: false, error: "ticketId は必須です", status: 400 };
  }
  if (!(await verifyTicketOwner(ticketId, body["生徒番号"], env))) {
    return { success: false, error: "振替チケットが見つかりません。生徒番号を検索し直してください。", status: 404 };
  }

  const record = buildRecord({
    振替受講日: "",
    振替教室名: "",
    時刻: "",
  });

  const furikaeToken = [env.TOKEN_FURIKAE, env.TOKEN_SEITO_NEW, env.TOKEN_KYOSHITSU].filter(Boolean).join(",");
  await kintoneUpdate(APP.FURIKAE, ticketId, record, furikaeToken);

  await sendStudentReceipt({
    studentNumber: body["生徒番号"],
    subject: "【振替キャンセル】",
    lead: "振替受講のご予約をキャンセルしました。振替の取得期限内であれば、改めて別の日程でご予約いただけます。",
    rows: [
      ["キャンセルした振替受講日", body["振替受講日"]],
      ["振替取得期限", `${body["振替期日_始_"] ?? ""}〜${body["振替期日_終_"] ?? ""}`],
    ],
    env,
  });

  return { success: true };
}

/**
 * 受験日から請求日（受験日と同月27日固定）をサーバー側で計算する。
 */
function computeKenteiBillingDate(examDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate ?? "")) {
    return "";
  }
  const [y, m] = examDate.split("-");
  return `${y}-${m}-27`;
}

/**
 * POST /api/kentei
 * Creates a record in 検定申込 (App 12).
 * 暗算受験級 and 珠算受験級 are only set when non-empty.
 */
async function handleKentei(body, env) {
  if (!(await fillStudentFromRoster(body, env))) return STUDENT_NOT_FOUND;

  const fields = {
    生徒番号: body["生徒番号"] ?? "",
    請求ID: body["請求ID"] ?? "",
    教室名: body["教室名"] ?? "",
    氏: body["氏"] ?? "",
    名: body["名"] ?? "",
    受験日: body["受験日"] ?? "",
    請求日: computeKenteiBillingDate(body["受験日"]),
    受験会場: body["受験会場"] ?? "",
  };

  if (body["暗算受験級"]) fields["暗算受験級"] = body["暗算受験級"];
  if (body["珠算受験時刻"]) fields["珠算受験時刻"] = body["珠算受験時刻"];
  if (body["暗算受験時刻"]) fields["暗算受験時刻"] = body["暗算受験時刻"];
  if (body["珠算受験級"]) fields["珠算受験級"] = body["珠算受験級"];
  if (body["備考"]) fields["備考"] = body["備考"];

  const record = buildRecord(fields);
  const kenteiToken = [env.TOKEN_KENTEI, env.TOKEN_SEITO_NEW].filter(Boolean).join(",");
  await kintonePost(APP.KENTEI, record, kenteiToken);

  await sendStudentReceipt({
    studentNumber: body["生徒番号"],
    familyName: body["氏"],
    givenName: body["名"],
    subject: "【検定申込受付】",
    lead: "検定のお申し込みを受け付けました。",
    rows: [
      ["受験日", body["受験日"]],
      ["受験会場", body["受験会場"]],
      ["珠算 受験級", body["珠算受験級"]],
      ["暗算 受験級", body["暗算受験級"]],
    ],
    env,
  });

  return { success: true };
}

/**
 * POST /api/nyukai
 * Enrollment flow (app 19 のみ):
 *   1. If isSibling=true → look up existing 請求ID from sibling record (app 8 旧データ参照).
 *   2. Create one record in 生徒名簿新 (App 19) with all student + guardian fields.
 *   生徒番号 は「要修正&{5桁乱数}」で仮登録し、後で手動修正。
 */
async function handleNyukai(body, env, origin) {
  const { guardian, student } = body;
  // 加盟店サブフォルダ（form.rakutama-soroban.com/<店>/）は同一ホストで配信されるため
  // Origin ヘッダーだけでは組織を判別できない。フォームが body.所属組織 を送ってきたら優先する。
  const orgCode = body["所属組織"] || getOrgCode(origin);

  if (!student) {
    return { success: false, error: "生徒情報が不足しています", status: 400 };
  }

  // ── 必須項目チェック ─────────────────────────────────────────────────────
  // フォーム側のバリデーション漏れ・改変リクエストで空のまま登録される事故を防ぐ。
  // ここに追加する項目は「東京直営＋FC加盟店の全 nyukai フォームが必ず送るもの」に限ること
  // （worker は全組織共通のため、一部フォームにしかない項目を必須にすると他組織の申込が全滅する）。
  const requiredStudent = ["氏", "名", "教室名", "初回授業日"];
  const missing = requiredStudent.filter((f) => !String(student[f] ?? "").trim());
  if (missing.length > 0) {
    return {
      success: false,
      error: `必須項目が未入力です：${missing.join("・")}。お手数ですが入力のうえ再度送信してください。`,
      status: 400,
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(student["初回授業日"]).trim())) {
    return { success: false, error: "希望入会日の形式が不正です", status: 400 };
  }

  // ── 生徒番号: 「要修正&{5桁乱数}」で仮登録 ─────────────────────────────────
  const rand5 = String(Math.floor(Math.random() * 100000)).padStart(5, "0");
  const tempStudentId = `要修正&${rand5}`;

  // ── jugyoIds → コマ1〜コマ4 にマッピング ───────────────────────────────────
  // 授業ID例: "早宮校-火1700" → "火17" ([曜日][hh]形式)
  const jugyoIds = Array.isArray(student["jugyoIds"]) ? student["jugyoIds"]
    : student["jugyoId"] ? [student["jugyoId"]] : [];
  const toKoma = (id) => {
    // "中村校-月1600" → "月16"、"早宮校-火1700" → "火17"
    const m = String(id).match(/([月火水木金土日])(\d{2})/);
    return m ? `${m[1]}${m[2]}` : String(id);
  };

  // ── app 19 にレコード登録 ──────────────────────────────────────────────────
  const g = guardian ?? {};
  const referrer = g["紹介者"] ?? "";
  const sorobanOrders = Array.isArray(body["sorobanOrders"]) ? body["sorobanOrders"] : [];
  const userNotes = body["notes"] ?? "";

  // 備考フィールドを組み立て（そろばん購入希望 → 備考 → 紹介者）
  const bikoLines = [];
  if (student["そろばん経験"] === "あり") {
    const levelPart = student["級・段"] ? `（${student["級・段"]}）` : "";
    bikoLines.push(`そろばん経験：あり${levelPart}`);
  }
  if (sorobanOrders.length > 0) {
    bikoLines.push(`【そろばん購入希望】\n${sorobanOrders.join("\n")}`);
  }
  if (userNotes) bikoLines.push(userNotes);
  if (referrer) bikoLines.push(`紹介者：${referrer}`);
  const biko = bikoLines.join("\n\n");

  const fields = {
    生徒番号: tempStudentId,
    氏: student["氏"] ?? "",
    名: student["名"] ?? "",
    フリガナ: student["フリガナ"] ?? "",
    生年月日: student["生年月日"] ?? "",
    学校名: student["学校名"] ?? "",
    学年: student["学年"] ?? "",
    教室名: student["教室名"] ?? "",
    希望入会日: student["初回授業日"] ?? "",
    コマ1: jugyoIds[0] ? toKoma(jugyoIds[0]) : "",
    コマ2: jugyoIds[1] ? toKoma(jugyoIds[1]) : "",
    コマ3: jugyoIds[2] ? toKoma(jugyoIds[2]) : "",
    コマ4: jugyoIds[3] ? toKoma(jugyoIds[3]) : "",
    コース名: student["gakuhiName"] ?? "",
    保護者名: g["保護者名"] ?? "",
    電話番号1: g["電話番号1"] ?? "",
    電話番号2: g["電話番号2"] ?? "",
    メールアドレス: g["メールアドレス"] ?? "",
    郵便番号: g["郵便番号"] ?? "",
    住所: g["住所"] ?? "",
    口座名義人: g["口座名義人"] ?? "",
    備考: biko,
  };
  const record = buildRecord(fields);

  // 所属組織フィールド（組織選択型）
  record["所属組織"] = { value: [{ code: orgCode }] };

  // 控え・障害通知メール用（fields には kintone用の組織フィールドが無いので別途足す）
  const mailFields = { 所属組織: orgCode, ...fields };
  // 入会規約への同意（版の日付）。送ってくるのは東京の入会フォームだけ
  const termsVersion = /^\d{4}-\d{2}-\d{2}$/.test(String(body["termsVersion"] ?? "")) ? body["termsVersion"] : "";
  const termsNote = termsVersion ? `同意済み（${termsVersion}版） https://rakutama-tokyo.com/terms.html` : "";
  if (termsNote) mailFields["入会規約"] = termsNote;

  const token = [env.TOKEN_SEITO_NEW, env.TOKEN_KYOSHITSU, env.TOKEN_GAKUHI]
    .filter(Boolean).join(",");

  // kintone登録に失敗しても申込内容がメールに残るよう、失敗時は管理者へ全文通知してから
  // エラーを返す（リード取りこぼし防止のセーフティネット）
  try {
    await kintonePost(APP.SEITO_NEW, record, token);
  } catch (err) {
    await sendAdminEmail({
      subject: `【要対応】入会申込のkintone登録失敗：${fields["氏"]} ${fields["名"]}（${fields["教室名"]}）`,
      intro: `入会申込のkintone登録（App19）に失敗しました。レコードは作成されていません。\n以下の内容を元に手動で登録・連絡してください。\n\nエラー内容：${err.message}`,
      fields: mailFields,
      org: orgCode,
      env,
    });
    throw err;
  }

  // 成功時の控えメール（失敗しても申込自体はエラーにしない）
  await sendAdminEmail({
    subject: `【控え】入会申込：${fields["氏"]} ${fields["名"]}（${fields["教室名"]}）`,
    intro: "入会申込を受け付け、kintone（App19）に登録しました。",
    fields: mailFields,
    org: orgCode,
    env,
  });

  // 教室マスタに「通知先メール」がある教室は、組織に関係なくオーナーにも知らせる
  await notifyClassroomOwner({ kind: "nyukai", fields, orgCode, env });

  // 入会受付メール（組織ごとの差出人・問い合わせ先で送る）
  try {
    if (g["メールアドレス"]) {
      await sendReceiptEmail({
        to: g["メールアドレス"],
        name: `${student["氏"] ?? ""} ${student["名"] ?? ""}`.trim(),
        subject: "【入会申込受付】",
        lead: "ご入会のお申し込みを受け付けました。担当者が内容を確認し、追ってご連絡いたします。",
        rows: [
          ["教室", student["教室名"]],
          ["初回授業日", student["初回授業日"]],
          ["コース", student["gakuhiName"]],
          ["入会規約", termsNote],
        ],
        org: orgCode,
        env,
      });
    }
  } catch (e) {
    console.error("入会受付メール送信エラー:", e);
  }

  return { success: true };
}

/**
 * GET /api/jugyo?classroom=教室名
 * Returns list of active classes for the given classroom from 授業マスタ (App 6).
 */
async function handleJugyo(params, env) {
  const classroom = params.get("classroom");
  if (!classroom) {
    return { success: false, error: "classroom は必須です", status: 400 };
  }

  const query = `教室名 = "${escapeQueryValue(classroom)}" and 開講状況 in ("開講中") order by 曜日 asc, 開始時刻 asc limit 100`;
  const data = await kintoneGet(APP.JUGYO, query, env.TOKEN_JUGYO);

  const classes = (data.records ?? []).map((rec) => ({
    id: rec["授業ID"]?.value ?? "",
    name: rec["授業名"]?.value ?? "",
  }));

  return { success: true, classes };
}

/**
 * 授業マスタ(App6)に「開講中」クラスが1件以上ある教室名の Set を返す。
 * 教室マスタに登録済みでも授業が全て休講なら、この Set に含まれない
 * ＝フォームの教室選択から除外できる。
 */
async function fetchActiveClassroomNames(env) {
  const query = `開講状況 in ("開講中") order by 教室名 asc limit 500`;
  const data = await kintoneGet(APP.JUGYO, query, env.TOKEN_JUGYO);

  return new Set(
    (data.records ?? [])
      .map((rec) => rec["教室名"]?.value ?? "")
      .filter(Boolean)
  );
}

/**
 * GET /api/active-classrooms
 * 授業マスタ(App6)に「開講中」クラスが1件以上ある教室名の一覧を返す。
 * 本部フォームのハードコード教室リストから、閉校（＝開講中クラスなし）を隠す用。
 */
async function handleActiveClassrooms(env) {
  const classrooms = [...await fetchActiveClassroomNames(env)];
  return { success: true, classrooms };
}

/**
 * GET /api/all-classrooms
 * 教室マスタ(App5)の全組織・非閉校の教室を、所属組織コード付きで返す。
 * 本部フォームで本部＋全FC加盟店の教室を組織ごとにまとめて表示する用。
 * 入会はこの org を所属組織として登録し、体験は教室名ルックアップで自動転記される。
 * 開講中クラスが無くても「通知先メール」がある教室は freeSchedule: true で返す
 * （体験フォームは希望日時を自由記入にする。入会フォームは activeOnly で除外する）。
 */
async function handleAllClassrooms(env) {
  const query = `開校日 != "" order by レコード番号 asc limit 500`;
  const [data, activeNames] = await Promise.all([
    kintoneGet(APP.KYOSHITSU, query, env.TOKEN_KYOSHITSU),
    fetchActiveClassroomNames(env),
  ]);

  const classrooms = (data.records ?? [])
    .filter((rec) => !String(rec["開校状況"]?.value ?? "").includes("閉"))
    // 授業マスタに開講中クラスが無い教室（全休講の準備中校など）は出さない。
    // ただし通知先メールがある教室は、申込を受け取る人がいるので出す
    .filter((rec) => activeNames.has(rec["教室名"]?.value ?? "")
      || parseOwnerEmails(rec[OWNER_MAIL_FIELD]?.value).length > 0)
    .map((rec) => ({
      name: rec["教室名"]?.value ?? "",
      org: rec["組織選択"]?.value?.[0]?.code ?? "",
      orgName: rec["組織選択"]?.value?.[0]?.name ?? "",
      pref: rec["都道府県"]?.value ?? "",
      openDate: rec["開校日"]?.value ?? "",
      freeSchedule: !activeNames.has(rec["教室名"]?.value ?? ""),
      // 通知先の有無だけを返す（アドレスは返さない）。本部の入会フォームの表示判定に使う
      ownerNotify: parseOwnerEmails(rec[OWNER_MAIL_FIELD]?.value).length > 0,
    }))
    .filter((c) => c.name);

  return { success: true, classrooms };
}

/**
 * GET /api/franchises
 * FC加盟店サイト（rakutama-form）の 404.html 動的ルーティング用。
 * 教室マスタ（App5）の「form_url」フィールド（URLスラッグ、例: "newshop"）に
 * 値が入っているレコードから { slug, orgCode, displayName } の一覧を返す。
 * displayName は組織選択フィールドの組織名をそのまま使う（運営会社名＝所属組織）。
 * 新加盟店を追加するときは、その組織の最初の1教室にだけ form_url を入力すればよい
 * （同一組織の2教室目以降は空欄でOK。先頭一致を代表として使う）。
 */
async function handleFranchises(env) {
  const query = `form_url != "" order by レコード番号 asc limit 200`;
  const data = await kintoneGet(APP.KYOSHITSU, query, env.TOKEN_KYOSHITSU);

  const seen = new Set();
  const franchises = [];
  (data.records ?? []).forEach((rec) => {
    const slug = rec["form_url"]?.value ?? "";
    const orgCode = rec["組織選択"]?.value?.[0]?.code ?? "";
    const displayName = rec["組織選択"]?.value?.[0]?.name ?? orgCode;
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    franchises.push({ slug, orgCode, displayName });
  });

  return { success: true, franchises };
}

/**
 * GET /api/classrooms?orgCode=所属組織コード
 * Returns classrooms for the given org from 教室マスタ (App 7).
 * openDate（開校日）より前の日付はフォーム側で選択不可になる。
 */
async function handleClassrooms(params, env) {
  const orgCode = params.get("orgCode");
  if (!orgCode) {
    return { success: false, error: "orgCode は必須です", status: 400 };
  }

  // 教室マスタは全組織共通（関西等も含む）のため組織選択で絞る。
  // 開校日が未入力の教室（開校日未定の準備中など）はフォームに出さない。
  const query = `組織選択 in ("${escapeQueryValue(orgCode)}") and 開校日 != "" order by レコード番号 asc limit 100`;
  const [data, activeNames] = await Promise.all([
    kintoneGet(APP.KYOSHITSU, query, env.TOKEN_KYOSHITSU),
    fetchActiveClassroomNames(env),
  ]);

  const classrooms = (data.records ?? [])
    .filter((rec) => !String(rec["開校状況"]?.value ?? "").includes("閉"))
    // 授業マスタに開講中クラスが無い教室（全休講の準備中校など）は出さない
    .filter((rec) => activeNames.has(rec["教室名"]?.value ?? ""))
    .map((rec) => ({
      name: rec["教室名"]?.value ?? "",
      openDate: rec["開校日"]?.value ?? "",
      pref: rec["都道府県"]?.value ?? "",
      address: rec["所在地"]?.value ?? "",
    }))
    .filter((c) => c.name);

  return { success: true, classrooms };
}

/**
 * GET /api/gakuhi?orgCode=所属組織コード
 * Returns list of fee courses for the given org from 月謝マスタ (App 10).
 */
async function handleGakuhi(params, env) {
  const orgCode = params.get("orgCode");
  if (!orgCode) {
    return { success: false, error: "orgCode は必須です", status: 400 };
  }

  const query = `所属組織 in ("${escapeQueryValue(orgCode)}") order by コース名 asc limit 100`;
  const data = await kintoneGet(APP.GAKUHI, query, env.TOKEN_GAKUHI);

  const fees = (data.records ?? []).map((rec) => ({
    id: rec["月謝ID"]?.value ?? "",
    name: rec["コース名"]?.value ?? "",
  }));

  return { success: true, fees };
}

/** JST基準の「翌週月曜日」（今日が月曜でも+7日）を YYYY-MM-DD で返す。フォーム側 nextMondayDate() と同じ規則。 */
function nextMondayJST() {
  const jst = new Date(Date.now() + 9 * 60 * 60 * 1000); // UTC getter で JST の暦日を読む
  const day = jst.getUTCDay(); // 0=Sun … 6=Sat
  const add = (8 - day) % 7 || 7;
  jst.setUTCDate(jst.getUTCDate() + add);
  return jst.toISOString().slice(0, 10);
}

/**
 * GET /api/online-teachers
 * オンライン講師マスタ(App22)の「有効」な講師名を登録順で返す（マンツーマン申込の希望講師）。
 * 講師の増減は App22 を直すだけでフォームに反映される。
 */
async function handleOnlineTeachers(env) {
  const query = '有効フラグ in ("有効") order by $id asc limit 500';
  const data = await kintoneGet(APP.ONLINE_KOSHI, query, env.TOKEN_ONLINE_KOSHI);
  const names = (data.records ?? []).map((r) => (r["講師名"]?.value ?? "").trim()).filter(Boolean);
  return { success: true, teachers: [...new Set(names)] };
}

/**
 * POST /api/mantoman
 * マンツーマン（個別指導）コース申し込み。受講の方法で登録先を分ける（2026-11-27 有山さん指示）。
 *   単発・単発がよければ定期希望 … その他請求(App16)に3,300円を登録
 *   グループ授業からの変更・併用 … クラス・コース変更申請(App18)に登録
 * その他請求は申込内容の全項目を「備考」に入れる（項目名は請求の見出し用に短くする）。
 */
const MANTOMAN_SINGLE_FEE = 3300;
const MANTOMAN_SINGLE_METHODS = ["単発", "単発がよければ定期希望"];
const MANTOMAN_CHANGE_METHODS = ["グループ授業からの変更を希望", "グループ授業との併用を希望"];

async function handleMantoman(body, env) {
  const method = String(body["受講の方法"] ?? "");
  const isSingle = MANTOMAN_SINGLE_METHODS.includes(method);
  if (!isSingle && !MANTOMAN_CHANGE_METHODS.includes(method)) {
    return { success: false, error: "受講の方法を選択してください。", status: 400 };
  }
  const startDate = String(body["開始希望日"] ?? "");
  const missing = ["現在のテキスト", "希望日時", "希望内容"].filter((k) => !String(body[k] ?? "").trim());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) missing.push("開始希望日");
  if (missing.length) {
    return { success: false, error: `未入力の項目があります：${missing.join("、")}`, status: 400 };
  }
  if (!(await fillStudentFromRoster(body, env))) return STUDENT_NOT_FOUND;

  const rows = [
    ["受講の方法", method],
    ["現在のテキスト", body["現在のテキスト"]],
    ["希望日時", body["希望日時"]],
    ["開始希望日", startDate],
    ["希望講師", body["希望講師"] || "指定なし"],
    ["希望内容", body["希望内容"]],
  ];

  let appId, token, record;
  if (isSingle) {
    const [, m, d] = startDate.split("-").map(Number);
    const teiki = method === "単発がよければ定期希望" ? "・定期希望あり" : "";
    appId = APP.SONOTA;
    // 生徒番号はルックアップ型のため TOKEN_SEITO_NEW も併せて渡す
    token = [env.TOKEN_SONOTA, env.TOKEN_SEITO_NEW].filter(Boolean).join(",");
    record = buildRecord({
      生徒番号: body["生徒番号"],
      請求基準日: flashBillingBaseDate(),
      項目名: `マンツーマン単発（開始希望日${m}/${d}${teiki}）`,
      金額: MANTOMAN_SINGLE_FEE,
      備考: [["所属教室", body["教室名"] ?? ""], ...rows].map(([k, v]) => `${k}：${v}`).join("\n"),
    });
  } else {
    appId = APP.CLASS_CHANGE;
    token = [env.TOKEN_CLASS_CHANGE, env.TOKEN_SEITO_NEW].filter(Boolean).join(",");
    record = buildRecord({
      生徒番号: body["生徒番号"],
      教室名: body["教室名"] ?? "",
      氏: body["氏"],
      名: body["名"],
      変更希望内容: [
        `【マンツーマン】${method}`,
        `現在のテキスト：${body["現在のテキスト"]}`,
        `希望日時：${body["希望日時"]}`,
        `希望講師：${body["希望講師"] || "指定なし"}`,
        `希望内容：${body["希望内容"]}`,
      ].join("\n"),
      希望変更時期: startDate,
    });
  }

  try {
    await kintonePost(appId, record, token);
  } catch (err) {
    await sendAdminEmail({
      subject: `【要対応】マンツーマン申込のkintone登録失敗：${body["氏"]} ${body["名"]}`,
      intro: `マンツーマン申込のkintone登録（App${appId}）に失敗しました。レコードは作成されていません。\n以下の内容を元に手動で登録・対応してください。\n\nエラー内容：${err.message}`,
      fields: { 生徒番号: body["生徒番号"], 教室名: body["教室名"], ...Object.fromEntries(rows) },
      env,
    });
    throw err;
  }

  await sendStudentReceipt({
    studentNumber: body["生徒番号"],
    familyName: body["氏"],
    givenName: body["名"],
    subject: "【マンツーマンコース申込受付】",
    lead: "マンツーマン（個別指導）コースのお申し込みを受け付けました。講師の空き状況を確認の上、担当者よりご連絡いたします。",
    rows,
    env,
  });

  return { success: true };
}

/**
 * POST /api/class-change
 * Creates a record in the class-change kintone app.
 * Gracefully no-ops if CLASS_CHANGE_APP_ID is not configured.
 */
async function handleClassChange(body, env) {
  if (!(await fillStudentFromRoster(body, env))) return STUDENT_NOT_FOUND;

  // クラス変更は翌週月曜以降のみ受付（フォーム側の検証をすり抜けた分をサーバーでも弾く）。
  // 希望変更時期が YYYY-MM-DD 形式の時だけ判定（旧キャッシュ版の自由記述は従来通り通す）。
  if (body["変更種別"] === "クラス変更") {
    const timing = String(body["希望変更時期"] ?? body["希望時期"] ?? "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(timing)) {
      const minYMD = nextMondayJST();
      if (timing < minYMD) {
        return {
          success: false,
          error: `クラス変更は翌週月曜日（${minYMD.replace(/-/g, "/")}）以降の日付を選択してください。`,
          status: 400,
        };
      }
    }
  }

  const token =[env.TOKEN_CLASS_CHANGE, env.TOKEN_SEITO_NEW].filter(Boolean).join(",");

  const record = buildRecord({
    生徒番号: body["生徒番号"] ?? "",
    請求ID: body["請求ID"] ?? "",
    教室名: body["教室名"] ?? "",
    氏: body["氏"] ?? "",
    名: body["名"] ?? "",
    現在の授業ID: body["現在の授業ID"] ?? "",
    変更希望内容: body["変更希望内容"] ?? "",
    // kintone App18 のフィールドコードは「希望変更時期」。旧フォーム（キャッシュ済みHTML）が
    // 送ってくる「希望時期」もフォールバックで拾う。
    希望変更時期: body["希望変更時期"] ?? body["希望時期"] ?? "",
    備考: body["備考"] ?? "",
  });

  // 申込内容の原文を管理者側に必ず残す（体験・入会と同じセーフティネット）。
  // kintone側のフィールド不足でデータが落ちても、メールから復元できるようにする。
  const mailFields = {
    生徒番号: body["生徒番号"] ?? "",
    教室名: body["教室名"] ?? "",
    氏名: `${body["氏"] ?? ""} ${body["名"] ?? ""}`.trim(),
    変更種別: body["変更種別"] ?? "",
    変更希望内容: body["変更希望内容"] ?? "",
    希望変更時期: body["希望変更時期"] ?? body["希望時期"] ?? "",
    備考: body["備考"] ?? "",
  };

  try {
    await kintonePost(APP.CLASS_CHANGE, record, token);
  } catch (err) {
    await sendAdminEmail({
      subject: `【要対応】クラス・コース変更申請のkintone登録失敗：${mailFields["氏名"]}（${mailFields["教室名"]}）`,
      intro: `クラス・コース変更申請のkintone登録（App18）に失敗しました。レコードは作成されていません。\n以下の内容を元に手動で登録・対応してください。\n\nエラー内容：${err.message}`,
      fields: mailFields,
      // この時点では所属組織が分からない（生徒名簿の引き当て前）ため、
      // 障害通知は org 省略＝有山さん宛に寄せる
      env,
    });
    throw err;
  }

  // 成功時の控えメールは sendStudentReceipt が全フォーム共通で送るのでここでは送らない
  await sendStudentReceipt({
    studentNumber: body["生徒番号"],
    familyName: body["氏"],
    givenName: body["名"],
    subject: "【クラス変更申込受付】",
    lead: "クラス変更のお申し込みを受け付けました。",
    rows: [
      ["変更種別", body["変更種別"]],
      ["変更希望内容", body["変更希望内容"]],
      ["希望変更時期", body["希望変更時期"] ?? body["希望時期"]],
      ["備考", body["備考"]],
    ],
    env,
  });

  return { success: true };
}

// ─── Staff portal handlers ───────────────────────────────────────────────────

/**
 * STAFF_PASSWORD は講師ごとの個別パスワードのJSONマップ（例: {"太田":"xxxx","中村":"yyyy"}）。
 * 講師が辞める時はその1エントリだけ削除すればよく、全員のパスワードを変える必要がない。
 * JSON.parseに失敗した場合は旧・全員共通パスワード文字列として扱う（後方互換）。
 */
function getStaffPasswords(env) {
  const raw = env.STAFF_PASSWORD ?? "";
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // JSONでなければ旧形式（単一の共有パスワード文字列）とみなす
  }
  return raw ? { _legacy: raw } : {};
}

function isStaffPasswordValid(key, env) {
  return Boolean(key) && Object.values(getStaffPasswords(env)).includes(key);
}

/** Validate staff password from Authorization: Bearer <password> header */
function isValidStaffAuth(request, env) {
  return isStaffPasswordValid(getBearerKey(request), env);
}

function getBearerKey(request) {
  const auth = request.headers.get("Authorization") ?? "";
  return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}

/**
 * 実績タブ（/api/staff/stats）を見られる講師。STAFF_PASSWORD の講師名キーで判定する。
 * 2026-11-20 有山さん指示で有山さん限定に変更（講師には経営数値を見せない）。
 */
const STAFF_ADMIN_NAMES = ["有山"];

function isStaffAdminKey(key, env) {
  if (!key) return false;
  const pw = getStaffPasswords(env);
  return STAFF_ADMIN_NAMES.some((name) => pw[name] && pw[name] === key);
}

/**
 * POST /api/staff/auth
 * { password } → { success: true, isAdmin } or 401（isAdmin＝実績タブ閲覧可）
 */
async function handleStaffAuth(body, env) {
  if (body.password && isStaffPasswordValid(body.password, env)) {
    return { success: true, isAdmin: isStaffAdminKey(body.password, env) };
  }
  return { success: false, error: "パスワードが違います", status: 401 };
}

/**
 * GET /api/staff/taiken?school=all|早宮校|氷川台校|中村校
 * Returns 体験参加名簿 (App 17) records.
 * Fields: 体験参加日, 時刻, 氏, 名, フリガナ, 学年, そろばん経験, 教室名, 備考
 */
async function handleStaffTaiken(params, env) {
  const school = params.get("school") ?? "all";
  const conditions = [`所属組織 in ("アルファーブレイン")`, `(体験参加日 >= TODAY() or 体験参加日 = "")`];
  if (school !== "all") conditions.unshift(`教室名 = "${escapeQueryValue(school)}"`);
  const query = `${conditions.join(" and ")} order by 体験参加日 asc, 教室名 asc, 時刻 asc limit 500`;

  const data = await kintoneGet(APP.TAIKEN, query, env.TOKEN_TAIKEN);
  const records = (data.records ?? [])
    .filter(rec => !(rec["出欠"]?.value ?? []).includes("欠席"))
    .map(rec => ({
    体験参加日: rec["体験参加日"]?.value ?? "",
    時刻: rec["時刻"]?.value ?? "",
    氏: rec["氏"]?.value ?? "",
    名: rec["名"]?.value ?? "",
    フリガナ: rec["フリガナ"]?.value ?? "",
    学年: rec["学年"]?.value ?? "",
    そろばん経験: rec["そろばん経験"]?.value ?? "",
    級・段: rec["級・段"]?.value ?? "",
    教室名: rec["教室名"]?.value ?? "",
    備考: rec["備考"]?.value ?? "",
  }));

  return { success: true, records };
}

/**
 * GET /api/staff/seito?school=all|早宮校|氷川台校|中村校
 * Returns active 生徒名簿 (App 19) records.
 * Excludes records where 退会日 is set and in the past.
 * Fields: 生徒番号, コース名, 氏, 名, フリガナ, 学年, クラス, 初回授業日, 退会日, 教室名, コマ1〜5, 変更予定日, 変更内容, 休会開始日, 復帰日, 休会中
 * 休会中＝今日時点で休会しているか（isOnLeaveAt。休会開始日が未入力でも在籍ステータスが「休会」なら true）
 */
async function handleStaffSeito(params, env) {
  const school = params.get("school") ?? "all";
  const conditions = [
    `所属組織 in ("アルファーブレイン")`,
    `(退会日 = "" or 退会日 >= TODAY())`,
  ];
  if (school !== "all") conditions.unshift(`教室名 = "${escapeQueryValue(school)}"`);
  const query = `${conditions.join(" and ")} order by 生徒番号 asc limit 500`;

  const data = await kintoneGet(APP.SEITO_NEW, query, env.TOKEN_SEITO_NEW);
  const today = tokyoToday();
  const records = (data.records ?? []).map(rec => ({
    生徒番号: rec["生徒番号"]?.value ?? "",
    コース名: rec["コース名"]?.value ?? "",
    氏: rec["氏"]?.value ?? "",
    名: rec["名"]?.value ?? "",
    フリガナ: rec["フリガナ"]?.value ?? "",
    学年: rec["学年"]?.value ?? "",
    クラス: rec["クラス"]?.value ?? "",
    初回授業日: rec["初回授業日"]?.value ?? "",
    退会日: rec["退会日"]?.value ?? "",
    教室名: rec["教室名"]?.value ?? "",
    コマ1: rec["コマ1"]?.value ?? "",
    コマ2: rec["コマ2"]?.value ?? "",
    コマ3: rec["コマ3"]?.value ?? "",
    コマ4: rec["コマ4"]?.value ?? "",
    コマ5: rec["コマ5"]?.value ?? "",
    変更予定日: rec["変更予定日"]?.value ?? "",
    変更内容: rec["変更内容"]?.value ?? "",
    休会開始日: rec["休会開始日"]?.value ?? "",
    復帰日: rec["復帰日"]?.value ?? "",
    休会中: isOnLeaveAt(rec, today, true),
  }));

  return { success: true, records };
}

/**
 * 生徒番号を持つkintoneレコードのうち、生徒名簿(App19)の所属組織が直営（アルファーブレイン）の生徒のものだけ返す。
 * 検定申込・振替管理は所属組織を持たないため、FC加盟店等の他組織の生徒が講師ポータルに混ざるのを防ぐ。
 */
async function filterDirectStudentRecords(records, env) {
  const numbers = [...new Set(records.map(rec => rec["生徒番号"]?.value).filter(Boolean))];
  if (numbers.length === 0) return [];
  const rosterQuery = `所属組織 in ("アルファーブレイン") and 生徒番号 in (${numbers.map(n => `"${escapeQueryValue(n)}"`).join(",")}) limit 500`;
  const roster = await kintoneGet(APP.SEITO_NEW, rosterQuery, env.TOKEN_SEITO_NEW);
  const direct = new Set((roster.records ?? []).map(r => r["生徒番号"]?.value));
  return records.filter(rec => direct.has(rec["生徒番号"]?.value));
}

/**
 * GET /api/staff/kesseki?school=all|早宮校|氷川台校|中村校&tab=kesseki|furikae
 * Returns 振替管理 (App 14) records where 欠席日 >= TODAY() or 振替受講日 >= TODAY().
 * 欠席タブ(tab=kesseki)は教室名（ホーム教室）で絞り込み、
 * 振替タブ(tab=furikae)は振替教室名（振替先教室）で絞り込む
 * （出席する側の先生が知りたいのは振替先教室のため）。
 * 欠席タブは種別＝「カレンダー都合」（休校日等）を除外する（振替タブは除外しない）。
 * Fields: 生徒番号, 氏, 名, 教室名, 欠席日, 振替受講日, 振替教室名, 振替期日_終_, 時刻
 */
async function handleStaffKesseki(params, env) {
  const school = params.get("school") ?? "all";
  const tab = params.get("tab") ?? "kesseki";
  const schoolField = tab === "furikae" ? "振替教室名" : "教室名";
  const conditions = [`(欠席日 >= TODAY() or 振替受講日 >= TODAY())`];
  if (school !== "all") conditions.unshift(`${schoolField} = "${escapeQueryValue(school)}"`);
  if (tab === "kesseki") conditions.push(`種別 not in ("カレンダー都合")`);
  const query = `${conditions.join(" and ")} order by 欠席日 asc limit 500`;

  const data = await kintoneGet(APP.FURIKAE, query, env.TOKEN_FURIKAE);
  const records = (await filterDirectStudentRecords(data.records ?? [], env)).map(rec => ({
    生徒番号: rec["生徒番号"]?.value ?? "",
    氏: rec["氏"]?.value ?? "",
    名: rec["名"]?.value ?? "",
    教室名: rec["教室名"]?.value ?? "",
    欠席日: rec["欠席日"]?.value ?? "",
    振替受講日: rec["振替受講日"]?.value ?? "",
    振替教室名: rec["振替教室名"]?.value ?? "",
    振替期日_終_: rec["振替期日_終_"]?.value ?? "",
    時刻: rec["時刻"]?.value ?? "",
  }));

  return { success: true, records };
}

/**
 * GET /api/staff/kentei?school=all|早宮校|氷川台校|中村校
 * Returns upcoming 検定申込 (App 12) records where 受験日 >= TODAY().
 * Fields: 生徒番号, 氏, 名, 教室名, 受験日, 受験会場, 珠算受験級, 暗算受験級, 珠算受験時刻, 暗算受験時刻
 */
async function handleStaffKentei(params, env) {
  const school = params.get("school") ?? "all";
  const conditions = [`受験日 >= TODAY()`];
  if (school !== "all") conditions.unshift(`教室名 = "${escapeQueryValue(school)}"`);
  const query = `${conditions.join(" and ")} order by 受験日 asc, 教室名 asc limit 500`;

  const data = await kintoneGet(APP.KENTEI, query, env.TOKEN_KENTEI);

  // 検定申込(App12)は所属組織を持たないため、生徒名簿の所属組織で直営の生徒だけに絞る
  const records = (await filterDirectStudentRecords(data.records ?? [], env)).map(rec => ({
    生徒番号: rec["生徒番号"]?.value ?? "",
    氏: rec["氏"]?.value ?? "",
    名: rec["名"]?.value ?? "",
    教室名: rec["教室名"]?.value ?? "",
    受験日: rec["受験日"]?.value ?? "",
    受験会場: rec["受験会場"]?.value ?? "",
    珠算受験級: rec["珠算受験級"]?.value ?? "",
    暗算受験級: rec["暗算受験級"]?.value ?? "",
    珠算受験時刻: rec["珠算受験時刻"]?.value ?? "",
    暗算受験時刻: rec["暗算受験時刻"]?.value ?? "",
  }));

  return { success: true, records };
}

/**
 * 生徒の入会日（初回授業日。未入力の旧レコードは作成日時で代用）
 */
function enrolledDate(rec) {
  return rec["初回授業日"]?.value || (rec["作成日時"]?.value ?? "").slice(0, 10);
}

/**
 * 月謝（円）。退会時に「月謝」が0円に書き換わるため、基本の月謝である「月謝のみ」を優先する。
 * 過去月の平均も現在の月謝で計算する（コース変更の履歴は持っていない）。
 */
function monthlyFee(rec) {
  return Number(rec["月謝のみ"]?.value) || Number(rec["月謝"]?.value) || 0;
}

/**
 * 指定日時点で在籍中とみなせるか（入会日が対象日以前 かつ 退会日が空または対象日以降）
 * enrolledUntil を渡すと、入会日の上限だけ対象日と別の日にできる
 * （入会予定＝初回授業日が未来の生徒を含めたい時に、対象日より先の日付を指定する）。
 */
function isActiveAt(rec, dateStr, enrolledUntil = dateStr) {
  const enrolled = enrolledDate(rec);
  if (enrolled && enrolled > enrolledUntil) return false;
  const withdrawn = rec["退会日"]?.value ?? "";
  if (withdrawn && withdrawn < dateStr) return false;
  return true;
}

/**
 * 指定日時点で休会中か（休会開始日が対象日以前 かつ 復帰日が空または対象日より後）。
 * 復帰日＝授業に戻る初日。休会開始日〜復帰日の前日までが休会（月謝なし）。
 * useStatus=true の時だけ、休会開始日が未入力でも在籍ステータスが「休会」なら休会中とみなす
 * （日付欄ができる前に休会にした生徒の救済。開始時期がわからないので「今」と「翌月の見立て」にだけ使い、過去の月には当てない）。
 */
function isOnLeaveAt(rec, dateStr, useStatus = false) {
  const start = rec["休会開始日"]?.value ?? "";
  const back = rec["復帰日"]?.value ?? "";
  if (start) return start <= dateStr && (!back || back > dateStr);
  if (!useStatus) return false;
  const status = rec["在籍ステータス"]?.value ?? "";
  return String(status).includes("休会") && (!back || back > dateStr);
}

/** 校別の人数（全体＋各校） */
function countBySchool(recs, schools) {
  const out = { 全体: recs.length };
  for (const school of schools) out[school] = recs.filter(r => r["教室名"]?.value === school).length;
  return out;
}

/**
 * ある月の在籍者から、校別の人数と月謝合計（0円・未入力は平均から除く）を作る。
 * onLeave（休会中）の生徒は月謝が発生しないので、人数・月謝とも除き、休会人数として別に返す。
 */
function summarizeMonth(month, all, schools, onLeave = () => false) {
  const active = all.filter(r => !onLeave(r));
  const seito = { month, ...countBySchool(active, schools) };
  const kyukai = { month, ...countBySchool(all.filter(onLeave), schools) };
  const fee = { month };
  for (const label of ["全体", ...schools]) {
    const group = label === "全体" ? active : active.filter(r => r["教室名"]?.value === label);
    const fees = group.map(monthlyFee).filter(v => v > 0);
    fee[label] = { sum: fees.reduce((a, b) => a + b, 0), n: fees.length };
  }
  return { seito, fee, kyukai };
}

/**
 * 月別の粗利。売上＝月末在籍数 × 平均月謝、経費＝講師人件費（1校あたり定額）＋会場費＋ロイヤリティ（1校あたり定額）。
 * 金額の設定は公開リポジトリに置けないので secret の PL_CONFIG（JSON）から読む:
 *   { "labor": 1校の月額人件費, "royalty": 1校の月額ロイヤリティ, "schools": { "◯◯校": { "rent": 月額会場費, "from": "YYYY-MM"（開校月） } } }
 * 未設定・壊れている場合は null（実績タブの他の表示は止めない）。
 * 開校前の校は null。全体は開校済み校の合計。会場費・人件費・ロイヤリティ・月謝は現在の額を過去月にも当てる。
 * forecast は翌月の見立て（今わかっている入会予定・退会予定を反映した翌月末の在籍）。
 */
function buildPl(configJson, schools, feeTrend, seitoTrend, next) {
  let config;
  try {
    config = JSON.parse(configJson);
  } catch {
    return null;
  }
  if (!config?.schools || !(config.labor >= 0) || !(config.royalty >= 0)) return null;
  const missing = schools.filter(s => !config.schools[s]);

  const buildRow = (t, fee) => {
    const row = { month: t.month };
    const total = { students: 0, sales: 0, labor: 0, rent: 0, royalty: 0, schools: 0 };
    for (const school of schools) {
      const c = config.schools[school];
      if (!c || t.month < c.from) { row[school] = null; continue; }
      const students = t[school] ?? 0;
      // 平均単価は月謝0円・未入力を除いて出す。校内に1人もいなければ全校平均で代用
      const base = fee[school]?.n ? fee[school] : fee["全体"];
      const unit = base?.n ? base.sum / base.n : 0;
      const sales = Math.round(students * unit);
      row[school] = { students, unit: Math.round(unit), sales, labor: config.labor, rent: c.rent, royalty: config.royalty };
      total.students += students;
      total.sales += sales;
      total.labor += config.labor;
      total.rent += c.rent;
      total.royalty += config.royalty;
      total.schools++;
    }
    total.unit = total.students ? Math.round(total.sales / total.students) : 0;
    row["全体"] = total;
    return row;
  };
  const months = seitoTrend.map((t, i) => buildRow(t, feeTrend[i]));
  const forecast = next ? buildRow(next.seito, next.fee) : null;
  return { months, forecast, missing };
}

/**
 * GET /api/staff/stats
 * Returns KPI stats:
 *   - seito_count: { total, 早宮校, 氷川台校, 中村校, 平和台校 }
 *   - seito_pending: { total, 早宮校, ... } seito_count のうち入会予定（初回授業日が未来）の人数
 *   - seito_kyukai: { total, 早宮校, ... } 今日時点で休会中の人数（seito_count・売上・内訳グラフには含めない）
 *   - kyukai_trend: [ { month, 全体: N, 早宮校: N, ... } ] 各月末時点の休会人数（seito_trend と同じ月の並び）
 *   - prev_month_total: 前月末時点の在籍数（入会日＝初回授業日・退会日から都度算出。スナップショット不要）
 *   - monthly: [ { month: "2026-06", 全体: {taiken, nyukai}, 早宮校: {...}, ... } ]
 *   - schools: 集計対象の校名配列（フロントはこれを元にカード・表・絞り込みを描画する）
 *   - seito_trend: [ { month: "2026-06", 全体: N, 早宮校: N, ... } ] 各月末時点（当月は今日時点）の在籍数
 *   - grade_dist: { 全体: { "小1": N, ... }, 早宮校: {...} } 現在在籍の学年別人数
 *   - media: { 全体: [ { media, taiken, nyukai } ], 早宮校: [...] } 反響媒体別の体験数・入会確定数
 *   - course_dist: { 全体: { "週1回コース": N, ... }, 早宮校: {...} } 現在在籍のコース別人数
 *   - slot_dist: { 全体: { "月17": N, ... }, 早宮校: {...} } 現在在籍の曜日・コマ別の延べ人数（週2回の生徒は2枠に数える）
 *   - fee_trend: [ { month, 全体: { sum, n }, 早宮校: {...} } ] 各月末在籍者の月謝合計・人数（平均＝sum/n）
 *   - movement: [ { month, 全体: { nyukai, taikai, kyukai, fukki }, 早宮校: {...} } ] 入会（初回授業日の月）・退会（退会日の月）・休会（休会開始日の月）・復帰（復帰日の月）の人数
 *   - taiken_apply: { dates: ["2026-04-15", ...], 全体: [N, ...], 早宮校: [N, ...] } 申込日（作成日時のJST日付）ごとの体験申込数。最初の申込日〜今日まで毎日
 */
async function handleStaffStats(env) {
  const SCHOOLS = ["早宮校", "氷川台校", "中村校", "平和台校", "富士見台校", "東武練馬校", "江古田校", "石神井公園校", "ときわ台校"];

  // 体験参加名簿（過去・当日のみ）。欠席除外はJS側で処理
  const taikenQuery = `所属組織 in ("アルファーブレイン") and 体験参加日 <= TODAY() order by 体験参加日 asc limit 500`;
  const taikenData = await kintoneGet(APP.TAIKEN, taikenQuery, env.TOKEN_TAIKEN);
  const taikenRecs = (taikenData.records ?? []).filter(r => !(r["出欠"]?.value ?? []).includes("欠席"));

  // 前月末の日付（YYYY-MM-DD）
  const todayStr = tokyoToday();
  const [ty, tm] = todayStr.split("-").map(Number);
  const prevMonthYear = tm === 1 ? ty - 1 : ty;
  const prevMonth = tm === 1 ? 12 : tm - 1;
  const prevMonthEndStr = `${prevMonthYear}-${String(prevMonth).padStart(2, "0")}-${String(lastDayOfMonth(prevMonthYear, prevMonth)).padStart(2, "0")}`;

  // 生徒名簿（退会者を含む全件）。現在・前月末・各月末の在籍判定（在籍推移グラフ）に使う
  const seitoQuery = `所属組織 in ("アルファーブレイン") order by 生徒番号 asc limit 500`;
  const seitoData = await kintoneGet(APP.SEITO_NEW, seitoQuery, env.TOKEN_SEITO_NEW);
  const seitoRecs = seitoData.records ?? [];

  // ── 生徒数集計（生徒番号に"-"を含むサブ番号レコードと、フォーム動作確認用のテスト生徒A0000は除外）──
  const countableRecs = seitoRecs.filter(r => {
    const no = String(r["生徒番号"]?.value ?? "");
    return !no.includes("-") && no !== "A0000";
  });
  // 現在の在籍＝入会予定（初回授業日が未来）も含める。内訳は seito_pending で返す。
  // 休会中の生徒は在籍数・内訳（学年・コース・コマ）から外し、人数だけ seito_kyukai で返す
  const enrolledNow = countableRecs.filter(r => isActiveAt(r, todayStr, "9999-12-31"));
  const kyukaiNow = enrolledNow.filter(r => isOnLeaveAt(r, todayStr, true));
  const activeNow = enrolledNow.filter(r => !isOnLeaveAt(r, todayStr, true));
  const pendingNow = activeNow.filter(r => enrolledDate(r) > todayStr);
  const seitoCount = { total: activeNow.length };
  const seitoPending = { total: pendingNow.length };
  const seitoKyukai = { total: kyukaiNow.length };
  for (const school of SCHOOLS) {
    seitoCount[school] = activeNow.filter(r => r["教室名"]?.value === school).length;
    seitoPending[school] = pendingNow.filter(r => r["教室名"]?.value === school).length;
    seitoKyukai[school] = kyukaiNow.filter(r => r["教室名"]?.value === school).length;
  }
  // 前月末も休会中を除く（ステータスだけの休会は開始時期が不明なので前月末には当てない）
  const prevMonthTotal = countableRecs.filter(r => isActiveAt(r, prevMonthEndStr) && !isOnLeaveAt(r, prevMonthEndStr)).length;

  // ── 月別集計 ────────────────────────────────────────────────────
  // 体験: 2回目を除く（反響媒体に「2回目」を含まない）
  const monthSet = new Set();

  // { "2026-06_早宮校": { taiken: N, nyukai: N } }
  const byMonthSchool = {};

  for (const rec of taikenRecs) {
    const date = rec["体験参加日"]?.value ?? "";
    const media = rec["反響媒体"]?.value ?? "";
    if (!date || media.includes("2回目")) continue;
    const month = date.slice(0, 7); // "YYYY-MM"
    const school = rec["教室名"]?.value ?? "";
    monthSet.add(month);
    const keys = [`${month}_全体`, `${month}_${school}`];
    for (const k of keys) {
      if (!byMonthSchool[k]) byMonthSchool[k] = { taiken: 0, nyukai: 0 };
      byMonthSchool[k].taiken++;
    }
  }

  // サブ番号（"-"含む）を除外して入会数を集計（入会率の分子なので申込＝作成日時の月で数える。在籍推移とは基準が違う）
  for (const rec of countableRecs) {
    const date = rec["作成日時"]?.value ?? "";
    if (!date) continue;
    const month = date.slice(0, 7); // "2026-06T..." → "2026-06"
    const school = rec["教室名"]?.value ?? "";
    monthSet.add(month);
    const keys = [`${month}_全体`, `${month}_${school}`];
    for (const k of keys) {
      if (!byMonthSchool[k]) byMonthSchool[k] = { taiken: 0, nyukai: 0 };
      byMonthSchool[k].nyukai++;
    }
  }

  const months = [...monthSet].sort();
  const monthly = months.map(month => {
    const row = { month };
    for (const label of ["全体", ...SCHOOLS]) {
      const d = byMonthSchool[`${month}_${label}`] ?? { taiken: 0, nyukai: 0 };
      row[label] = d;
    }
    return row;
  });

  // ── 在籍生徒数の推移（各月末時点。当月は今日時点）────────────────────
  const seitoTrend = [];
  const feeTrend = [];
  const kyukaiTrend = [];
  const enrollMonths = countableRecs
    .map(r => enrolledDate(r).slice(0, 7))
    .filter(Boolean)
    .sort();
  if (enrollMonths.length > 0) {
    let [y, m] = enrollMonths[0].split("-").map(Number);
    while (y < ty || (y === ty && m <= tm)) {
      const monthStr = `${y}-${String(m).padStart(2, "0")}`;
      const monthEnd = `${monthStr}-${String(lastDayOfMonth(y, m)).padStart(2, "0")}`;
      // 当月は、退会は今日時点で判定し、入会は月末までの予定（月内の未来の初回授業日）を含める。翌月以降の入会は含めない
      const isCurrent = y === ty && m === tm;
      const asOf = isCurrent ? todayStr : monthEnd;
      const active = countableRecs.filter(r => isActiveAt(r, asOf, monthEnd));
      // 休会は月末時点で判定（月末に休会中＝その月は月謝なし）。当月だけはステータスのみの休会も含める
      const summary = summarizeMonth(monthStr, active, SCHOOLS, r => isOnLeaveAt(r, monthEnd, isCurrent));
      seitoTrend.push(summary.seito);
      feeTrend.push(summary.fee);
      kyukaiTrend.push(summary.kyukai);
      m++;
      if (m > 12) { m = 1; y++; }
    }
  }

  // ── 翌月の見立て（粗利用）。翌月末までに始まる入会予定を含み、翌月末より前の退会予定は除く。翌月末に休会中の生徒も除く ──
  const ny = tm === 12 ? ty + 1 : ty;
  const nm = tm === 12 ? 1 : tm + 1;
  const nextMonthStr = `${ny}-${String(nm).padStart(2, "0")}`;
  const nextEnd = `${nextMonthStr}-${String(lastDayOfMonth(ny, nm)).padStart(2, "0")}`;
  const nextSummary = summarizeMonth(nextMonthStr, countableRecs.filter(r => isActiveAt(r, nextEnd)), SCHOOLS, r => isOnLeaveAt(r, nextEnd, true));

  // ── 入会・退会・休会・復帰の月別人数（入会＝初回授業日の月、退会＝退会日の月、休会＝休会開始日の月、復帰＝復帰日の月。
  //    未来日の退会・休会・復帰の予定は数えない）────
  const movement = seitoTrend.map(t => {
    const row = { month: t.month };
    for (const label of ["全体", ...SCHOOLS]) row[label] = { nyukai: 0, taikai: 0, kyukai: 0, fukki: 0 };
    return row;
  });
  const movementByMonth = Object.fromEntries(movement.map(r => [r.month, r]));
  for (const rec of countableRecs) {
    const school = rec["教室名"]?.value ?? "";
    const enrolledMonth = enrolledDate(rec).slice(0, 7);
    const wd = rec["退会日"]?.value ?? "";
    const events = [[enrolledMonth, "nyukai"]];
    if (wd && wd <= todayStr) events.push([wd.slice(0, 7), "taikai"]);
    const ks = rec["休会開始日"]?.value ?? "";
    const fk = rec["復帰日"]?.value ?? "";
    if (ks && ks <= todayStr) events.push([ks.slice(0, 7), "kyukai"]);
    if (ks && fk && fk <= todayStr) events.push([fk.slice(0, 7), "fukki"]);
    for (const [month, kind] of events) {
      const row = movementByMonth[month];
      if (!row) continue;
      row["全体"][kind]++;
      if (row[school]) row[school][kind]++;
    }
  }

  // ── コース別の在籍人数（現在在籍のみ）────────────────────────────────
  const courseDist = { 全体: {} };
  for (const school of SCHOOLS) courseDist[school] = {};
  for (const rec of activeNow) {
    const course = rec["コース名"]?.value || "不明";
    const school = rec["教室名"]?.value ?? "";
    for (const key of ["全体", school]) {
      if (!courseDist[key]) continue;
      courseDist[key][course] = (courseDist[key][course] ?? 0) + 1;
    }
  }

  // ── 曜日・コマ別の在籍人数（現在在籍のみ。コマ1〜5の値は「月17」＝月曜17時の枠）────
  // 週2回の生徒は2つの枠に1人ずつ数える（延べ人数）。
  const slotDist = { 全体: {} };
  for (const school of SCHOOLS) slotDist[school] = {};
  for (const rec of activeNow) {
    const school = rec["教室名"]?.value ?? "";
    const slots = new Set(["コマ1", "コマ2", "コマ3", "コマ4", "コマ5"].map(f => rec[f]?.value).filter(Boolean));
    for (const slot of slots) {
      for (const key of ["全体", school]) {
        if (!slotDist[key]) continue;
        slotDist[key][slot] = (slotDist[key][slot] ?? 0) + 1;
      }
    }
  }

  // ── 学年別の在籍人数（現在在籍のみ）────────────────────────────────
  const gradeDist = { 全体: {} };
  for (const school of SCHOOLS) gradeDist[school] = {};
  for (const rec of activeNow) {
    const grade = rec["学年"]?.value || "その他";
    const school = rec["教室名"]?.value ?? "";
    for (const key of ["全体", school]) {
      if (!gradeDist[key]) continue;
      gradeDist[key][grade] = (gradeDist[key][grade] ?? 0) + 1;
    }
  }

  // ── 反響媒体別の体験数・入会確定数 ───────────────────────────────────
  // 生徒名簿には反響媒体がないため、体験名簿の体験ステータス「入会確定」で入会を数える。
  // 体験結果が未確定の「【0】体験参加前」は母数から外す（2回目・欠席の除外は月別集計と同じ）。
  const mediaAgg = { 全体: {} };
  for (const school of SCHOOLS) mediaAgg[school] = {};
  for (const rec of taikenRecs) {
    const date = rec["体験参加日"]?.value ?? "";
    const mediaRaw = rec["反響媒体"]?.value ?? "";
    const status = rec["体験ステータス"]?.value ?? "";
    if (!date || mediaRaw.includes("2回目") || status.startsWith("【0】")) continue;
    const media = mediaRaw || "不明";
    const school = rec["教室名"]?.value ?? "";
    for (const key of ["全体", school]) {
      if (!mediaAgg[key]) continue;
      const agg = mediaAgg[key][media] ?? (mediaAgg[key][media] = { media, taiken: 0, nyukai: 0 });
      agg.taiken++;
      if (status.includes("入会確定")) agg.nyukai++;
    }
  }
  const media = {};
  for (const [key, byMedia] of Object.entries(mediaAgg)) {
    media[key] = Object.values(byMedia).sort((a, b) => b.taiken - a.taiken || b.nyukai - a.nyukai);
  }

  // ── 体験申込数の日次推移（申込日ベース）───────────────────────────────
  // 申込日＝体験名簿レコードの作成日時（UTC保存なのでJSTに直して日付化）。
  // 体験参加日ベースの月別集計と違い、欠席・参加日が未来のものも「申込」として数える。2回目は除く。
  // 移動平均はフロント側で計算する（短期・長期の窓幅を画面側で決められるように日次の生数だけ返す）。
  const applyAll = await kintoneGet(
    APP.TAIKEN,
    `所属組織 in ("アルファーブレイン") order by 作成日時 asc limit 500`,
    env.TOKEN_TAIKEN
  );
  const applyDates = {}; // { "2026-11-08": { 全体: N, 早宮校: N, ... } }
  for (const rec of applyAll.records ?? []) {
    const created = rec["作成日時"]?.value ?? "";
    if ((rec["反響媒体"]?.value ?? "").includes("2回目") || !created) continue;
    const day = new Date(Date.parse(created) + 9 * 3600 * 1000).toISOString().slice(0, 10);
    const school = rec["教室名"]?.value ?? "";
    const row = applyDates[day] ?? (applyDates[day] = {});
    for (const key of ["全体", school]) row[key] = (row[key] ?? 0) + 1;
  }
  const taikenApply = { dates: [] };
  for (const label of ["全体", ...SCHOOLS]) taikenApply[label] = [];
  const firstDay = Object.keys(applyDates).sort()[0];
  if (firstDay) {
    const end = Date.parse(todayStr + "T00:00:00Z");
    for (let t = Date.parse(firstDay + "T00:00:00Z"); t <= end; t += 86400000) {
      const day = new Date(t).toISOString().slice(0, 10);
      taikenApply.dates.push(day);
      for (const label of ["全体", ...SCHOOLS]) taikenApply[label].push(applyDates[day]?.[label] ?? 0);
    }
  }

  return {
    success: true,
    schools: SCHOOLS,
    pl: buildPl(env.PL_CONFIG, SCHOOLS, feeTrend, seitoTrend, nextSummary),
    seito_count: seitoCount,
    seito_pending: seitoPending,
    seito_kyukai: seitoKyukai,
    kyukai_trend: kyukaiTrend,
    prev_month_total: prevMonthTotal,
    monthly,
    seito_trend: seitoTrend,
    grade_dist: gradeDist,
    media,
    taiken_apply: taikenApply,
    course_dist: courseDist,
    slot_dist: slotDist,
    fee_trend: feeTrend,
    movement,
  };
}

// ─── FC加盟店募集サイト: 説明会リード登録（App 20） ──────────────────────────
// fc.rakutama-soroban.com のフォームから送信されるリードを App20 に追加する。
// フィールドコードはフォームの name 属性と1:1（rakutama-fc-site/README.md 参照）。

async function handleFcLead(body, env) {
  for (const f of ["name", "email", "tel"]) {
    if (!body[f] || !String(body[f]).trim()) {
      return { success: false, error: `必須項目が未入力です（${f}）`, status: 400 };
    }
  }

  const FIELD_CODES = [
    "persona", "name", "email", "tel", "status", "experience",
    "area", "referrer", "面談希望日時", "message", "page",
    "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term",
  ];
  const fields = {};
  for (const code of FIELD_CODES) {
    const v = body[code];
    if (v != null && String(v).trim() !== "") {
      fields[code] = String(v).slice(0, 2000);
    }
  }

  const result = await kintonePost(APP.FC_LEAD, buildRecord(fields), env.TOKEN_FC_LEAD);
  return { success: true, id: result.id };
}

// ─── 加盟店の生徒管理（kintone非利用FC向け） ─────────────────────────────────
// 教室マスタ(App5)の「登録コード」で教室を特定し、その教室の生徒(App19)だけを扱う。
// 組織・教室名はサーバー側で決め、リクエストの値は使わない。削除はしない。
// ⚠️ 登録コードは公開APIの応答に含めない。

const OWNER_CODE_FIELD = "登録コード";
const OWNER_ORG = "kintone非利用FC";
const OWNER_CODE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
// 加盟店が登録する生徒番号は FC00001 形式（本部・直営の番号と重ならない専用の頭文字）
const OWNER_STUDENT_PREFIX = "FC";
const OWNER_AUTH_ERROR = { success: false, error: "登録コードが正しくありません", status: 401 };

/** 登録コードから教室を1件に特定する。該当なし・重複・対象外の組織・閉校は null */
async function authenticateOwner(code, env) {
  if (!OWNER_CODE_PATTERN.test(code)) return null;
  const data = await kintoneGet(APP.KYOSHITSU, `${OWNER_CODE_FIELD} = "${escapeQueryValue(code)}" limit 2`, env.TOKEN_KYOSHITSU);
  if (data.records?.length !== 1) return null;
  const rec = data.records[0];
  if (rec[OWNER_CODE_FIELD]?.value !== code) return null;
  if (!(rec["組織選択"]?.value ?? []).some((o) => o.code === OWNER_ORG)) return null;
  if (String(rec["開校状況"]?.value ?? "").includes("閉")) return null;
  const classroom = rec["教室名"]?.value ?? "";
  return classroom ? { classroom } : null;
}

function ownerScope(classroom) {
  return `所属組織 in ("${OWNER_ORG}") and 教室名 = "${escapeQueryValue(classroom)}"`;
}

function toOwnerStudent(rec) {
  return {
    studentNumber: rec["生徒番号"]?.value ?? "",
    familyName: rec["氏"]?.value ?? "",
    givenName: rec["名"]?.value ?? "",
    kana: rec["フリガナ"]?.value ?? "",
    birthDate: rec["生年月日"]?.value ?? "",
    course: rec["コース名"]?.value ?? "",
    joinDate: rec["初回授業日"]?.value ?? "",
    leaveDate: rec["退会日"]?.value ?? "",
  };
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** 入力値を整えて検査する。戻り値は { error } または { values } */
function parseOwnerStudentInput(body) {
  const text = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  const values = {
    氏: text(body.familyName),
    名: text(body.givenName),
    フリガナ: text(body.kana),
    生年月日: text(body.birthDate),
    コース名: text(body.course),
    初回授業日: text(body.joinDate),
    退会日: text(body.leaveDate),
  };
  if (!values["氏"] || !values["名"]) return { error: "氏と名を入力してください" };
  for (const key of ["氏", "名", "フリガナ"]) {
    if (values[key].length > 40) return { error: `${key}が長すぎます` };
    // 名簿はスプレッドシートにも転記されるため、数式として解釈される先頭文字は受け付けない
    if (/^[=+\-@＝＋＠]/.test(values[key])) return { error: `${key}の先頭に記号は使えません` };
  }
  if (!isValidDate(values["生年月日"])) return { error: "生年月日を入力してください" };
  const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (values["生年月日"] < "1900-01-01" || values["生年月日"] > today) return { error: "生年月日を確認してください" };
  if (!isValidDate(values["初回授業日"])) return { error: "入会日を入力してください" };
  if (values["退会日"]) {
    if (!isValidDate(values["退会日"])) return { error: "退会日の形式が不正です" };
    if (values["退会日"] < values["初回授業日"]) return { error: "退会日は入会日以降にしてください" };
  }
  return { values };
}

/** 加盟店が選べるコース名（月謝マスタの kintone非利用FC 分） */
async function fetchOwnerCourses(env) {
  const data = await kintoneGet(APP.GAKUHI, `所属組織 in ("${OWNER_ORG}") order by コース名 asc limit 100`, env.TOKEN_GAKUHI);
  return (data.records ?? []).map((rec) => rec["コース名"]?.value ?? "").filter(Boolean);
}

/** コースはマスタにある名前だけを受け付ける。登録済みの値はそのまま残せる */
async function checkOwnerCourse(course, current, env) {
  if (course && course === current) return null;
  const courses = await fetchOwnerCourses(env);
  if (!course) return courses.length ? "コースを選択してください" : null;
  return courses.includes(course) ? null : "コースを選び直してください";
}

async function handleOwnerStudents(classroom, env) {
  const students = [];
  for (let offset = 0; offset <= 10000; offset += 500) {
    const data = await kintoneGet(APP.SEITO_NEW, `${ownerScope(classroom)} order by 生徒番号 asc limit 500 offset ${offset}`, env.TOKEN_SEITO_NEW);
    const records = data.records ?? [];
    students.push(...records.map(toOwnerStudent));
    if (records.length < 500) break;
  }
  return { success: true, classroom, courses: await fetchOwnerCourses(env), students };
}

/** 次の生徒番号。番号は登録順に増え、レコードは削除しないので新しい順の500件で最大値が分かる */
async function nextOwnerStudentNumber(env) {
  const data = await kintoneGet(APP.SEITO_NEW, `所属組織 in ("${OWNER_ORG}") order by $id desc limit 500`, env.TOKEN_SEITO_NEW);
  const pattern = new RegExp(`^${OWNER_STUDENT_PREFIX}(\\d{5})$`);
  const max = (data.records ?? []).reduce((m, rec) => {
    const hit = String(rec["生徒番号"]?.value ?? "").match(pattern);
    return hit ? Math.max(m, Number(hit[1])) : m;
  }, 0);
  return max + 1;
}

/** 書き込み用トークン。教室名（→教室マスタ）とコース名（→月謝マスタ）はルックアップなので、参照先のトークンも連結する（入会フォームと同じ） */
function ownerWriteToken(env) {
  return [env.TOKEN_SEITO_NEW, env.TOKEN_KYOSHITSU, env.TOKEN_GAKUHI].filter(Boolean).join(",");
}

async function handleOwnerAdd(classroom, body, env) {
  const { values, error } = parseOwnerStudentInput({ ...body, leaveDate: "" });
  if (error) return { success: false, error, status: 400 };
  const courseError = await checkOwnerCourse(values["コース名"], "", env);
  if (courseError) return { success: false, error: courseError, status: 400 };

  if (body.allowSameName !== true) {
    const same = await kintoneGet(APP.SEITO_NEW, `${ownerScope(classroom)} and 氏 = "${escapeQueryValue(values["氏"])}" and 名 = "${escapeQueryValue(values["名"])}" and 退会日 = "" limit 1`, env.TOKEN_SEITO_NEW);
    if (same.records?.length) return { success: true, duplicate: true };
  }

  let number = await nextOwnerStudentNumber(env);
  for (let attempt = 0; attempt < 5; attempt++, number++) {
    const studentNumber = `${OWNER_STUDENT_PREFIX}${String(number).padStart(5, "0")}`;
    const used = await kintoneGet(APP.SEITO_NEW, `生徒番号 = "${studentNumber}" limit 1`, env.TOKEN_SEITO_NEW);
    if (used.records?.length) continue;
    const record = buildRecord({
      生徒番号: studentNumber,
      教室名: classroom,
      氏: values["氏"],
      名: values["名"],
      フリガナ: values["フリガナ"],
      生年月日: values["生年月日"],
      コース名: values["コース名"],
      初回授業日: values["初回授業日"],
    });
    record["所属組織"] = { value: [{ code: OWNER_ORG }] };
    try {
      await kintonePost(APP.SEITO_NEW, record, ownerWriteToken(env));
    } catch (err) {
      // 同時登録で番号が先に使われた場合（生徒番号は重複禁止）は次の番号で再試行する
      const taken = await kintoneGet(APP.SEITO_NEW, `生徒番号 = "${studentNumber}" limit 1`, env.TOKEN_SEITO_NEW);
      if (taken.records?.length) continue;
      throw err;
    }
    return { success: true, studentNumber };
  }
  throw new Error("生徒番号の採番に失敗しました");
}

async function handleOwnerUpdate(classroom, body, env) {
  const studentNumber = String(body.studentNumber ?? "").trim();
  const { values, error } = parseOwnerStudentInput(body);
  if (error) return { success: false, error, status: 400 };

  // 自分の教室の生徒かをサーバー側で確かめてから、そのレコードIDだけを更新する
  const data = await kintoneGet(APP.SEITO_NEW, `${ownerScope(classroom)} and 生徒番号 = "${escapeQueryValue(studentNumber)}" limit 1`, env.TOKEN_SEITO_NEW);
  const rec = data.records?.[0];
  if (!studentNumber || !rec) return { success: false, error: "生徒が見つかりません", status: 404 };
  const courseError = await checkOwnerCourse(values["コース名"], rec["コース名"]?.value ?? "", env);
  if (courseError) return { success: false, error: courseError, status: 400 };

  await kintoneUpdate(APP.SEITO_NEW, rec["$id"].value, buildRecord(values), ownerWriteToken(env));
  return { success: true, studentNumber };
}

/** /api/owner/* の入口。kintoneのエラー内容は外部に返さない */
async function handleOwnerRequest(request, path, env, origin) {
  try {
    const owner = await authenticateOwner(getBearerKey(request), env);
    let result;
    if (!owner) {
      result = OWNER_AUTH_ERROR;
    } else if (request.method === "GET" && path === "/api/owner/students") {
      result = await handleOwnerStudents(owner.classroom, env);
    } else if (request.method === "POST" && (path === "/api/owner/add" || path === "/api/owner/update")) {
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") return errorResponse("リクエストのJSONが不正です", 400, origin);
      result = path === "/api/owner/add"
        ? await handleOwnerAdd(owner.classroom, body, env)
        : await handleOwnerUpdate(owner.classroom, body, env);
    } else {
      return errorResponse("Not Found", 404, origin);
    }
    if (result.success === false) return errorResponse(result.error, result.status ?? 400, origin);
    return jsonResponse(result, 200, origin);
  } catch (err) {
    console.error("加盟店生徒管理エラー:", err);
    return errorResponse("処理に失敗しました。時間をおいて再度お試しください。", 500, origin);
  }
}

// ─── Rate limiting ───────────────────────────────────────────────────────────
// Cloudflare の Rate Limiting バインディング（wrangler.jsonc の ratelimits）で IP ごとに回数を絞る。
//   STAFF_AUTH_LIMITER … 講師ログイン（パスワード総当たり対策）
//   STAFF_API_LIMITER  … 講師ポータルの閲覧API（Bearer での総当たり対策。通常利用は数回/分）
//   FORM_LIMITER       … 保護者向けの登録・照会API（大量送信・メール踏み台対策）
// バインディング未設定（ローカル等）の場合は制限しない。

// 生徒番号で個人の情報を返す GET（マスタ系の GET はページ表示のたびに呼ばれるので対象外）
const FORM_LOOKUP_PATHS = ["/api/furikae-tickets", "/api/furikae-status", "/api/absence-count"];

async function isRateLimited(limiter, request, scope) {
  if (!limiter) return false;
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  try {
    const { success } = await limiter.limit({ key: `${scope}:${ip}` });
    return !success;
  } catch (e) {
    console.error("rate limit error:", e);
    return false;
  }
}

function tooManyRequests(origin) {
  return jsonResponse(
    { success: false, error: "短時間に送信が集中しています。1分ほど待ってから再度お試しください。" },
    429,
    origin
  );
}

// ─── Main fetch handler ──────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") ?? "";
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method !== "OPTIONS") {
      const rejected = rejectBySite(env, origin, path);
      if (rejected) return errorResponse("このリクエストは受け付けていません", rejected, origin);

      if (path === "/api/staff/auth") {
        if (await isRateLimited(env.STAFF_AUTH_LIMITER, request, "staff-auth")) return tooManyRequests(origin);
      } else if (path.startsWith("/api/owner/")) {
        if (await isRateLimited(env.OWNER_LIMITER, request, "owner")) return tooManyRequests(origin);
      } else if (path.startsWith("/api/staff/")) {
        if (await isRateLimited(env.STAFF_API_LIMITER, request, "staff-api")) return tooManyRequests(origin);
      } else if (request.method === "POST" || FORM_LOOKUP_PATHS.includes(path)) {
        if (await isRateLimited(env.FORM_LIMITER, request, "form")) return tooManyRequests(origin);
      }
    }

    // ── Preflight ────────────────────────────────────────────────────────────
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(origin),
      });
    }

    if (path.startsWith("/api/owner/")) {
      return handleOwnerRequest(request, path, env, origin);
    }

    // ── GET routes (query-param based) ──────────────────────────────────────
    if (request.method === "GET") {
      const params = url.searchParams;
      let result;
      try {
        if (path === "/api/jugyo") {
          result = await handleJugyo(params, env);
        } else if (path === "/api/online-teachers") {
          result = await handleOnlineTeachers(env);
        } else if (path === "/api/active-classrooms") {
          result = await handleActiveClassrooms(env);
        } else if (path === "/api/all-classrooms") {
          result = await handleAllClassrooms(env);
        } else if (path === "/api/franchises") {
          result = await handleFranchises(env);
        } else if (path === "/api/classrooms") {
          result = await handleClassrooms(params, env);
        } else if (path === "/api/gakuhi") {
          result = await handleGakuhi(params, env);
        } else if (path === "/api/furikae-tickets") {
          result = await handleFurikaeTickets(params, env);
        } else if (path === "/api/furikae-slots") {
          result = await handleFurikaeSlots(params, env);
        } else if (path === "/api/furikae-status") {
          result = await handleFurikaeStatus(params, env);
        } else if (path === "/api/absence-count") {
          result = await handleAbsenceCount(params, env);
        } else if (path === "/api/staff/taiken") {
          if (!isValidStaffAuth(request, env)) {
            return jsonResponse({ success: false, error: "認証が必要です" }, 401, origin);
          }
          result = await handleStaffTaiken(params, env);
        } else if (path === "/api/staff/seito") {
          if (!isValidStaffAuth(request, env)) {
            return jsonResponse({ success: false, error: "認証が必要です" }, 401, origin);
          }
          result = await handleStaffSeito(params, env);
        } else if (path === "/api/staff/kesseki") {
          if (!isValidStaffAuth(request, env)) {
            return jsonResponse({ success: false, error: "認証が必要です" }, 401, origin);
          }
          result = await handleStaffKesseki(params, env);
        } else if (path === "/api/staff/kentei") {
          if (!isValidStaffAuth(request, env)) {
            return jsonResponse({ success: false, error: "認証が必要です" }, 401, origin);
          }
          result = await handleStaffKentei(params, env);
        } else if (path === "/api/staff/manual") {
          // 講師マニュアルPDF（KV）。公開サイトには置かず、講師パスワードで認証した時だけ返す
          if (!isValidStaffAuth(request, env)) {
            return jsonResponse({ success: false, error: "認証が必要です" }, 401, origin);
          }
          const pdf = await env.STAFF_FILES?.get("manual.pdf", "stream");
          if (!pdf) return errorResponse("マニュアルが見つかりません", 404, origin);
          return new Response(pdf, {
            headers: {
              "Content-Type": "application/pdf",
              "Cache-Control": "private, no-store",
              ...corsHeaders(origin),
            },
          });
        } else if (path === "/api/staff/stats") {
          if (!isValidStaffAuth(request, env)) {
            return jsonResponse({ success: false, error: "認証が必要です" }, 401, origin);
          }
          if (!isStaffAdminKey(getBearerKey(request), env)) {
            return jsonResponse({ success: false, error: "閲覧権限がありません" }, 403, origin);
          }
          result = await handleStaffStats(env);
        } else {
          return errorResponse("Not Found", 404, origin);
        }
      } catch (err) {
        console.error("Worker error:", err);
        return errorResponse(err.message || "サーバーエラーが発生しました", 500, origin);
      }
      if (result.success === false) {
        return jsonResponse({ success: false, error: result.error }, result.status ?? 400, origin);
      }
      return jsonResponse(result, 200, origin);
    }

    // ── Only POST for remaining API routes ───────────────────────────────────
    if (request.method !== "POST") {
      return errorResponse("Method Not Allowed", 405, origin);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return errorResponse("リクエストのJSONが不正です", 400, origin);
    }

    try {
      let result;

      switch (path) {
        case "/api/lookup":
          result = await handleLookup(body, env);
          break;
        case "/api/taiken":
          result = await handleTaiken(body, env, origin);
          break;
        case "/api/kesseki":
          result = await handleKesseki(body, env);
          break;
        case "/api/kentei":
          result = await handleKentei(body, env);
          break;
        case "/api/nyukai":
          result = await handleNyukai(body, env, origin);
          break;
        case "/api/class-change":
          result = await handleClassChange(body, env);
          break;
        case "/api/furikae":
          result = await handleFurikae(body, env);
          break;
        case "/api/furikae-cancel":
          result = await handleFurikaeCancel(body, env);
          break;
        case "/api/mantoman":
          result = await handleMantoman(body, env);
          break;
        case "/api/flash-anzan":
          result = await handleFlashAnzan(body, env);
          break;
        case "/api/staff/auth":
          result = await handleStaffAuth(body, env);
          break;
        case "/api/fc-lead":
          result = await handleFcLead(body, env);
          break;
        default:
          return errorResponse("Not Found", 404, origin);
      }

      // Handlers can return { success: false, error, status } for user errors.
      if (result.success === false) {
        const status = result.status ?? 400;
        return jsonResponse(
          { success: false, error: result.error },
          status,
          origin
        );
      }

      return jsonResponse(result, 200, origin);
    } catch (err) {
      console.error("Worker error:", err);
      return errorResponse(
        err.message || "サーバーエラーが発生しました",
        500,
        origin
      );
    }
  },
};
