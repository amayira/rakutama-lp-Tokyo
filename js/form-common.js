// ─────────────────────────────────────────────────────────────────────────────
// フォーム共通処理（全フォームで読み込む）
//   <script src="/js/form-common.js"></script> を各ページの実装スクリプトより前に置く。
//   ここの関数・変数はページ側スクリプトからグローバルとして参照される。
// ─────────────────────────────────────────────────────────────────────────────

const API_BASE = 'https://rakutama-kintone.k-ariyama.workers.dev';

// ── 組織判定：ドメイン → kintone の組織コード（教室マスタ・月謝マスタの絞込に使用）──
const DOMAIN_ORG_MAP = {
  'form.rakutama-tokyo.com':   'アルファーブレイン',
  'rakutama-tokyo.com':        'アルファーブレイン',
  'form.rakutama-soroban.com': '本部',
  'amayira.github.io':         'アルファーブレイン',
};
const ORG_CODE = DOMAIN_ORG_MAP[window.location.hostname] ?? 'アルファーブレイン';

// ── 教室一覧を教室マスタ（App 5）から動的取得 ──
// 成功時はHTML直書きの選択肢を置き換える。失敗時は直書きのままフォールバック。
// 開校日は classroomOpenDates（教室名 → YYYY-MM-DD）に保持し、日付クランプに使う。
let classroomOpenDates = {};

async function loadClassroomsInto(selectId) {
  try {
    const res = await fetch(`${API_BASE}/api/classrooms?orgCode=${encodeURIComponent(ORG_CODE)}`);
    const data = await res.json();
    if (!res.ok || !data.success || !Array.isArray(data.classrooms) || !data.classrooms.length) return;
    const sel = document.getElementById(selectId);
    const current = sel.value;
    sel.innerHTML = '<option value="">選択してください</option>';
    classroomOpenDates = {};
    // 表示順はサイト全体の基準順に揃える（API はレコード番号順で返すため）。基準外の教室は末尾に元の順で並ぶ
    const ORDER = ['早宮校', '氷川台校', '中村校', '平和台校', '富士見台校', '東武練馬校', '江古田校', '石神井公園校', 'ときわ台校'];
    const rank = name => { const i = ORDER.indexOf(name); return i === -1 ? ORDER.length : i; };
    const sorted = data.classrooms.map((c, i) => ({ c, i }))
      .sort((a, b) => rank(a.c.name) - rank(b.c.name) || a.i - b.i)
      .map(x => x.c);
    sorted.forEach(c => {
      const opt = document.createElement('option');
      opt.textContent = c.name;
      sel.appendChild(opt);
      if (c.openDate) classroomOpenDates[c.name] = c.openDate;
    });
    if (current && [...sel.options].some(o => o.value === current)) sel.value = current;
  } catch { /* フォールバック：HTML直書きの選択肢のまま */ }
}

// ── 休講日・臨時開講日（体験・欠席・振替フォーム共通。年度が変わったらここを更新）──
// 年間スケジュール（Pictures/2026schedule.pdf・2027schedule.pdf）で「休」「祝休」となっている全教室共通の休校日
// （教室ごとの開講曜日でない日は allowedDays 側で自然に除外される）
const BLOCKED_DATES = new Set([
  '2026-04-29', '2026-04-30', '2026-05-01', '2026-05-02', '2026-05-04', '2026-05-05', '2026-05-06',
  '2026-06-27', '2026-07-03', '2026-07-20',
  '2026-08-11', '2026-08-12', '2026-08-13', '2026-08-14', '2026-08-15',
  '2026-09-21', '2026-09-22', '2026-09-23',
  '2026-10-09', '2026-10-12', '2026-10-29',
  '2026-11-03', '2026-11-23',
  '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31',
  '2027-01-01', '2027-01-02', '2027-01-11',
  '2027-02-11', '2027-02-23',
  '2027-03-10', '2027-03-22',
  // 2027年度
  '2027-04-29', '2027-04-30',
  '2027-05-03', '2027-05-04', '2027-05-05',
  '2027-06-08', '2027-06-23',
  '2027-07-08', '2027-07-16', '2027-07-19',
  '2027-08-10', '2027-08-11', '2027-08-12', '2027-08-13', '2027-08-14', '2027-08-16',
  '2027-09-20', '2027-09-22', '2027-09-23',
  '2027-10-08', '2027-10-11',
  '2027-11-03', '2027-11-22', '2027-11-23',
  '2027-12-29', '2027-12-30', '2027-12-31',
  '2028-01-01', '2028-01-03', '2028-01-10',
  '2028-02-08', '2028-02-11', '2028-02-23',
  '2028-03-01', '2028-03-02', '2028-03-03', '2028-03-20'
]);

// BLOCKED_DATES に休講日を登録済みの最終日。振替のコマ一覧はこの日までしか出さない
// （これより先は祝日・休講日が未登録で、休みの日をコマとして出してしまうため）。BLOCKED_DATES を足したら一緒に更新する
const SCHEDULE_KNOWN_UNTIL = '2028-03-31';

// 通常開講曜日以外の臨時開講日（教室別）
const EXTRA_DATES_BY_CLASSROOM = {
  '早宮校': [
    { date: new Date(2026, 5, 4),  label: '2026年6月4日(木)',  display: '6月4日（木）【臨時】',  times: ['16:00', '17:00'] },
    { date: new Date(2026, 5, 11), label: '2026年6月11日(木)', display: '6月11日（木）【臨時】', times: ['16:00', '17:00'] },
  ]
};

function ymdOf(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function isExtraOpenDate(classroom, ymd) {
  return (EXTRA_DATES_BY_CLASSROOM[classroom] || []).some(x => ymdOf(x.date) === ymd);
}

// ── 校舎の運営曜日：授業マスタ（App6・開講中のクラス）から自動で求める ──
// 例：「富士見台校(火)16時クラス」「富士見台校(木)17時クラス」→ ['火','木']。新規開校時にコード側の追記は不要。
const WEEKDAY_ORDER = '月火水木金土日';
const DOW_CHARS = ['日', '月', '火', '水', '木', '金', '土'];
const classroomDaysCache = {};
function fetchClassroomDayChars(classroom) {
  if (!classroom) return Promise.resolve([]);
  if (!classroomDaysCache[classroom]) {
    classroomDaysCache[classroom] = (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/jugyo?classroom=${encodeURIComponent(classroom)}`);
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error();
        const days = new Set();
        data.classes.forEach(cls => {
          const m = String(cls.name).match(/[(（]([月火水木金土日])[)）]/) || String(cls.id).match(/-([月火水木金土日])\d/);
          if (m) days.add(m[1]);
        });
        return [...days].sort((a, b) => WEEKDAY_ORDER.indexOf(a) - WEEKDAY_ORDER.indexOf(b));
      } catch {
        delete classroomDaysCache[classroom]; // 失敗はキャッシュしない
        return [];
      }
    })();
  }
  return classroomDaysCache[classroom];
}
async function fetchClassroomDays(classroom) {
  return (await fetchClassroomDayChars(classroom)).join('・');
}

// ── 授業のない日のチェック（欠席・振替フォーム）──
// ymd: 'YYYY-MM-DD'。dayChars: 授業のある曜日（['火','木']）。空なら曜日チェックはしない（取得失敗時に申込を止めないため）。
// 問題なければ null、あればエラー文言を返す。
function lessonDateError(ymd, { classroom = '', dayChars = [], label = '', daysLabel = '' } = {}) {
  if (!ymd) return null;
  const d = new Date(ymd + 'T00:00:00');
  const md = `${d.getMonth() + 1}月${d.getDate()}日（${DOW_CHARS[d.getDay()]}）`;
  const prefix = label ? `${label}：` : '';
  if (BLOCKED_DATES.has(ymd)) return `${prefix}${md}は休講日です。別の日を選んでください`;
  if (classroom && isExtraOpenDate(classroom, ymd)) return null;
  if (dayChars.length && !dayChars.includes(DOW_CHARS[d.getDay()])) {
    const what = daysLabel || (classroom ? `${classroom}の授業日` : '授業日');
    return `${prefix}${md}は${what}（${dayChars.join('・')}）ではありません`;
  }
  return null;
}

// 日付inputの直下にエラー表示用の<p>を用意して、文言を出し入れする
function showDateFieldError(inputId, message) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const id = `${inputId}-closed-error`;
  let p = document.getElementById(id);
  if (!p) {
    p = document.createElement('p');
    p.id = id;
    p.className = 'mt-1 text-xs text-red-500 hidden';
    input.insertAdjacentElement('afterend', p);
  }
  p.textContent = message || '';
  p.classList.toggle('hidden', !message);
}

// ── 閉校予定の教室と最終授業月の末日（体験・入会フォームには影響しない）──
const CLOSING_CLASSROOM_LAST_DATE = {
  '東武練馬校': '2027-02-28',
};

// ── 教室マスタから動的取得し「教室名（曜日）」でselectへ描画する（欠席・振替フォームの教室セレクタ用）──
// プレースホルダー（1件目のoption）はHTML側の表記をそのまま残し、以降のoptionだけ置き換える。
// disabled状態や選択値のプリセットは呼び出し側のロジックに任せる。
async function loadClassroomOptionsWithDays(selectId) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const placeholder = sel.options[0];
  try {
    const res = await fetch(`${API_BASE}/api/classrooms?orgCode=${encodeURIComponent(ORG_CODE)}`);
    const data = await res.json();
    if (!res.ok || !data.success || !Array.isArray(data.classrooms) || !data.classrooms.length) return;
    // 表示順はサイト全体の基準順に揃える（API はレコード番号順で返すため）。基準外の教室は末尾に元の順で並ぶ
    const ORDER = ['早宮校', '氷川台校', '中村校', '平和台校', '富士見台校', '東武練馬校', '江古田校', '石神井公園校', 'ときわ台校'];
    const rank = name => { const i = ORDER.indexOf(name); return i === -1 ? ORDER.length : i; };
    // 開校日前の教室は振替先に出さない（開校日当日から自動で表示される）
    const today = new Date();
    const opened = data.classrooms.filter(c => !c.openDate || new Date(`${c.openDate}T00:00:00+09:00`) <= today);
    const names = opened.map((c, i) => ({ name: c.name, i }))
      .sort((a, b) => rank(a.name) - rank(b.name) || a.i - b.i)
      .map(x => x.name);
    // 閉校予定で教室マスタは「閉校」でも、在籍者の最終授業日までは振替先に残す（期限を過ぎたら自動で消える）
    Object.entries(CLOSING_CLASSROOM_LAST_DATE).forEach(([name, last]) => {
      if (new Date() <= new Date(`${last}T23:59:59+09:00`) && !names.includes(name)) {
        names.push(name);
        names.sort((a, b) => rank(a) - rank(b));
      }
    });
    const days = await Promise.all(names.map(fetchClassroomDays));
    const current = sel.value; // 曜日取得の間に生徒検索でプリセットされた値も拾う
    sel.innerHTML = '';
    if (placeholder) sel.appendChild(placeholder);
    names.forEach((name, i) => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = days[i] ? `${name}（${days[i]}）` : name;
      sel.appendChild(opt);
    });
    if (current && [...sel.options].some(o => o.value === current)) sel.value = current;
  } catch { /* フォールバック：HTML直書きの選択肢のまま */ }
}

// ── 校舎ごとの振替受付開始日（開校直後など準備期間で個別制限が必要な場合のみ追加）──
// ここにない校舎は制限なし。運用が落ち着いたらエントリを削除してよい。
const CLASSROOM_FURIKAE_START_DATE = {
  '平和台校': '2026-09-14',
};

// ── 振替受講日inputに校舎ごとの受付開始日を反映する（欠席・振替フォーム共通）──
// baseMin（チケットの振替期日など、呼び出し側が別途持つ下限）とのうち遅い方を採用する。
// 既に選択済みの日付が新しいminを下回っていればクリアする。
function applyFurikaeMinDate(dateInputId, classroom, baseMin = '') {
  const dateInput = document.getElementById(dateInputId);
  if (!dateInput) return;
  const restrictStart = CLASSROOM_FURIKAE_START_DATE[classroom] || '';
  const min = restrictStart > baseMin ? restrictStart : baseMin;
  dateInput.min = min;
  if (min && dateInput.value && dateInput.value < min) dateInput.value = '';
}

// ── 送信直前バリデーション用：校舎の受付開始日を下回っていればエラー文言を返す（問題なければnull）──
// input側のmin属性を直接書き換えて回避された場合の保険。
function furikaeMinDateError(classroom, dateValue) {
  const restrictStart = CLASSROOM_FURIKAE_START_DATE[classroom];
  if (!restrictStart || !dateValue || dateValue >= restrictStart) return null;
  const [y, m, d] = restrictStart.split('-');
  return `${classroom}の振替受講は${parseInt(m)}月${parseInt(d)}日以降でお願いします`;
}

// ── 教室 → 時刻プルダウン連動（欠席・振替フォーム）──
// 授業マスタのクラス名から「16時」「16時15分」等を抽出して selectId に描画する。
async function loadTimeSlotsInto(selectId, classroom) {
  const timeSelect = document.getElementById(selectId);
  timeSelect.innerHTML = '<option value="">選択してください</option>';
  if (!classroom) return;
  try {
    const jRes = await fetch(`${API_BASE}/api/jugyo?classroom=${encodeURIComponent(classroom)}`);
    const jData = await jRes.json();
    if (jRes.ok && jData.success) {
      const seen = new Set();
      jData.classes.forEach(cls => {
        const m = String(cls.name).match(/(\d+)時(?:(\d+)分)?/);
        if (!m) return;
        const min = Number(m[2] || 0);
        const value = `${m[1].padStart(2, '0')}:${String(min).padStart(2, '0')}`;
        if (seen.has(value)) return;
        seen.add(value);
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = min ? `${Number(m[1])}時${min}分` : `${Number(m[1])}時`;
        timeSelect.appendChild(opt);
      });
    }
  } catch { /* 取得失敗は無視 */ }
}

// ── 生徒番号検索（在学生向けフォーム共通）──
// 共通のDOM ID規約: student-number / lookup-btn / lookup-text / lookup-spinner /
//                   lookup-error / student-info / info-classroom / info-jugyo /
//                   submit-btn / submit-hint
// 検索結果は studentData（グローバル）に入る。週2コースは student.records に複数レコード。
let studentData = null;

function setupStudentLookup({ onReset, onSuccess, enableSubmitOnSuccess = true } = {}) {
  document.getElementById('lookup-btn').addEventListener('click', async () => {
    // kintone側は生徒番号を大文字で管理しているため、検索時点で正規化しておく
    // （小文字のまま検索は通っても、登録時にkintoneとの照合でエラーになるため）
    const studentNumberInput = document.getElementById('student-number');
    const studentNumber = studentNumberInput.value.trim().toUpperCase();
    studentNumberInput.value = studentNumber;
    const lookupError = document.getElementById('lookup-error');
    const studentInfo = document.getElementById('student-info');
    const lookupBtn = document.getElementById('lookup-btn');
    const lookupText = document.getElementById('lookup-text');
    const lookupSpinner = document.getElementById('lookup-spinner');

    lookupError.classList.add('hidden');
    studentInfo.classList.add('hidden');
    studentData = null;
    document.getElementById('submit-btn').disabled = true;
    document.getElementById('submit-hint').classList.remove('hidden');
    if (onReset) onReset();

    if (!studentNumber) {
      lookupError.textContent = '生徒番号を入力してください';
      lookupError.classList.remove('hidden');
      return;
    }

    lookupBtn.disabled = true;
    lookupText.textContent = '検索中...';
    lookupSpinner.classList.remove('hidden');

    try {
      const response = await fetch(`${API_BASE}/api/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentNumber }),
      });

      if (!response.ok) {
        if (response.status === 404) throw new Error('生徒番号が見つかりませんでした。番号をご確認ください。');
        throw new Error(`エラーが発生しました（${response.status}）`);
      }

      const data = await response.json();
      studentData = data;
      const s = data.student;

      // 全レコードの教室名・コマをまとめて表示（週2コースは複数レコードを持つ）
      const allClassrooms = [...new Set(s.records.map(r => r.classroom).filter(Boolean))];
      const allJugyo = s.records.flatMap(r => r.jugyoIds);
      document.getElementById('info-classroom').textContent = allClassrooms.join('・') || '―';
      document.getElementById('info-jugyo').textContent = allJugyo.length > 0 ? allJugyo.join('、') : '―';
      studentInfo.classList.remove('hidden');
      if (enableSubmitOnSuccess) {
        document.getElementById('submit-btn').disabled = false;
        document.getElementById('submit-hint').classList.add('hidden');
      }
      if (onSuccess) await onSuccess(s);

    } catch (err) {
      lookupError.textContent = err.message || '検索中にエラーが発生しました。';
      lookupError.classList.remove('hidden');
    } finally {
      lookupBtn.disabled = false;
      lookupText.textContent = '検索';
      lookupSpinner.classList.add('hidden');
    }
  });

  document.getElementById('student-number').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('lookup-btn').click(); }
  });
}

// ── 振替のコマ選択（振替フォーム・欠席フォーム共通）──
// 開講コマ（日付×時刻）の一覧から選ばせる。自社直営の教室は1コマ12名が上限で、満席のコマは選べない。
// サーバー（/api/furikae-slots）が人数を数える。休講日の除外はここ（BLOCKED_DATES）で行う。
// 使い方: loadFurikaeSlotPicker({ containerId, classroom, from, to, onChange }) / getFurikaeSlotSelection(containerId)
const furikaeSlotState = {};   // containerId → { reqId, selected: {date,time}|null }
const LINE_URL = 'https://lin.ee/sFR6X8y';

function slotTimeLabel(time) {
  const [h, m] = String(time).split(':').map(Number);
  return m ? `${h}時${m}分` : `${h}時`;
}
function slotDateLabel(ymd) {
  const d = new Date(ymd + 'T00:00:00');
  return `${d.getMonth() + 1}月${d.getDate()}日（${DOW_CHARS[d.getDay()]}）`;
}
function getFurikaeSlotSelection(containerId) {
  return furikaeSlotState[containerId]?.selected ?? null;
}
function setFurikaeSlotMessage(containerId, html) {
  const box = document.getElementById(containerId);
  if (box) box.innerHTML = `<p style="font-size:12px;color:#6b7280;line-height:1.6;margin:0;">${html}</p>`;
}
// 選択を外して案内文を出す（教室・チケットが未選択の時など）
function resetFurikaeSlotPicker(containerId, message) {
  const st = furikaeSlotState[containerId] ??= { reqId: 0, selected: null };
  st.reqId++;
  st.selected = null;
  setFurikaeSlotMessage(containerId, message || '');
}

// 受け付ける範囲の下限・上限（チケット期限・校舎ごとの受付開始日・休講日登録済みの最終日で丸める）。サーバーも今日〜2ヶ月先に丸める
function furikaeSlotRange(classroom, ticketStart = '', ticketEnd = '') {
  const start = [ticketStart, CLASSROOM_FURIKAE_START_DATE[classroom] || ''].filter(Boolean).sort().pop() || '';
  const end = [ticketEnd || '9999-12-31', SCHEDULE_KNOWN_UNTIL].sort()[0];
  return { from: start, to: end };
}

async function loadFurikaeSlotPicker({ containerId, classroom, from = '', to = '', ticketEnd = '', onChange }) {
  const st = furikaeSlotState[containerId] ??= { reqId: 0, selected: null };
  const myId = ++st.reqId;
  st.selected = null;
  if (onChange) onChange(null);
  const box = document.getElementById(containerId);
  if (!box) return;
  if (!classroom) { setFurikaeSlotMessage(containerId, '教室を選択してください'); return; }
  setFurikaeSlotMessage(containerId, '<i class="fa-solid fa-spinner fa-spin"></i> 空き状況を確認しています…');

  let data;
  try {
    const qs = new URLSearchParams({ classroom });
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const res = await fetch(`${API_BASE}/api/furikae-slots?${qs}`);
    data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || '');
  } catch {
    if (myId !== st.reqId) return;
    setFurikaeSlotMessage(containerId, '日程の取得に失敗しました。時間をおいて、もう一度教室を選び直してください。');
    return;
  }
  if (myId !== st.reqId) return; // 古いリクエストは破棄

  const slots = (data.slots || []).filter(s => !BLOCKED_DATES.has(s.date) && s.date <= SCHEDULE_KNOWN_UNTIL);
  if (!slots.length) {
    setFurikaeSlotMessage(containerId, `選択できる日程がありません。<a href="${LINE_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration:underline;">公式LINE</a>にてご連絡ください。`);
    return;
  }
  const allFull = data.limited && slots.every(s => s.full);

  box.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.style.cssText = 'max-height:320px;overflow-y:auto;border:1px solid #d1d5db;border-radius:8px;padding:8px 12px;background:#fff;';
  const chips = [];
  const dates = [...new Set(slots.map(s => s.date))];
  dates.forEach(date => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0;border-bottom:1px solid #f3f4f6;';
    const label = document.createElement('span');
    label.textContent = slotDateLabel(date);
    label.style.cssText = 'font-size:13px;font-weight:700;color:#374151;min-width:96px;';
    row.appendChild(label);
    slots.filter(s => s.date === date).forEach(s => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.date = s.date;
      btn.dataset.time = s.time;
      const full = !!s.full;
      btn.textContent = full ? `${slotTimeLabel(s.time)}（満席）` : slotTimeLabel(s.time);
      btn.disabled = full;
      const base = 'font-size:13px;padding:5px 14px;border-radius:9999px;border:1px solid;';
      btn.style.cssText = full
        ? base + 'background:#f3f4f6;color:#9ca3af;border-color:#e5e7eb;cursor:not-allowed;'
        : base + 'background:#fff;color:#374151;border-color:#9ca3af;cursor:pointer;';
      if (!full) {
        btn.addEventListener('click', () => {
          chips.forEach(c => { if (!c.disabled) c.style.cssText = base + 'background:#fff;color:#374151;border-color:#9ca3af;cursor:pointer;'; });
          btn.style.cssText = base + 'background:#2398B0;color:#fff;border-color:#2398B0;cursor:pointer;font-weight:700;';
          st.selected = { date: s.date, time: s.time };
          if (onChange) onChange(st.selected);
        });
      }
      chips.push(btn);
      row.appendChild(btn);
    });
    wrap.appendChild(row);
  });
  box.appendChild(wrap);

  const notes = [];
  if (allFull) notes.push(`この教室の期間内のコマはすべて満席です。<a href="${LINE_URL}" target="_blank" rel="noopener noreferrer" style="text-decoration:underline;">公式LINE</a>にてご連絡ください。`);
  if (ticketEnd && data.to && ticketEnd > data.to) notes.push(`※${slotDateLabel(data.to)}までの日程を表示しています。それより先は、日が進むと順次表示されます。`);
  if (notes.length) {
    const p = document.createElement('p');
    p.style.cssText = 'font-size:12px;color:#6b7280;line-height:1.6;margin:6px 0 0;';
    p.innerHTML = notes.join('<br>');
    box.appendChild(p);
  }
}

// ── 当日締切チェック（欠席連絡・振替予約共通）──
// ⚠️ ユーザー向け表示・エラー文言は「14:30まで」だが、実際の受付猶予は14:45まで（2026-08-19、有山さん指示）。
// dateValue が「今日」で、かつ現在時刻が締切を過ぎていれば true。過去日・未来日は対象外。
function isTodayPastCutoff(dateValue, cutoffHour = 14, cutoffMinute = 45) {
  if (!dateValue) return false;
  const now = new Date();
  const todayYMD = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (dateValue !== todayYMD) return false;
  const cutoff = new Date(now);
  cutoff.setHours(cutoffHour, cutoffMinute, 0, 0);
  return now > cutoff;
}

// ── 入力途中の離脱ガード（未送信の入力がある状態でページ遷移しようとしたら確認）──
// 1つでもフォームに入力があると、リロード・タブを閉じる・別ページへの遷移時に
// ブラウザ標準の確認ダイアログ（「このサイトを離れますか？」）を出す。
// ※ダイアログの文言はブラウザ仕様で固定のため変更不可。
// フォーム送信時（サンクスページへのリダイレクト・完了画面表示）はガードを解除する。
// デフォルトでは無効。有効にするページは form-common.js を読み込む前に
// <script>window.ENABLE_UNLOAD_GUARD = true;</script> を置くこと（体験申込フォームのみ使用）。
(function setupUnloadGuard() {
  if (!window.ENABLE_UNLOAD_GUARD) return;
  let allowUnload = false;

  // 何か1つでも初期状態から変更された入力があるか
  function isDirty() {
    const fields = document.querySelectorAll('input, select, textarea');
    for (const el of fields) {
      if (el.disabled || el.readOnly) continue;
      const type = (el.type || '').toLowerCase();
      if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset') continue;

      if (type === 'checkbox' || type === 'radio') {
        if (el.checked !== el.defaultChecked) return true;
      } else if (el.tagName === 'SELECT') {
        // プレースホルダ（value=""）以外が選ばれていれば入力あり
        if (el.value !== '') return true;
      } else {
        if (el.value !== el.defaultValue && el.value.trim() !== '') return true;
      }
    }
    return false;
  }

  window.addEventListener('beforeunload', (e) => {
    if (allowUnload) return;
    if (!isDirty()) return;
    e.preventDefault();
    e.returnValue = ''; // Chrome等で確認ダイアログを出すために必要
  });

  // フォーム送信が始まったらガード解除（正規のリダイレクト・完了画面を妨げない）
  document.addEventListener('submit', () => { allowUnload = true; }, true);
})();
