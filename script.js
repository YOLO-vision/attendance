// ===== 出欠管理 =====
// オンラインの活動（Zoom）の出欠を、カレンダーで管理するアプリ
// データはネット上（Firebase）に置いて、グループのみんなで共有する。
// Firebase とのやりとりは cloud.js の係。このファイルは画面の係。
//   ・cloud.js がデータを受け取ると、data に入れて render() を呼ぶ
//   ・ボタンを押したら、cloud.〇〇() でデータを送る → 受け取り直して画面が変わる

// ===== 1. データ =====
// data = {
//   group:   { name: グループの名前, defaultZoom: いつものZoomのリンク },
//   members: [{ id, name }],                       メンバー
//   events:  [{ id, date: "2026-11-28", time: "21:00", title, zoom, memo,
//               rsvp: { メンバーのid: "yes" か "no" },   前もっての答え（予定）
//               attended: [メンバーのid, …] か null }]  実際に参加した人（まだつけていなければ null）
// }
const GROUP_KEY = "attendance-group";   // この機械が開いているグループの番号
const VIEW_KEY = "attendance-view";     // カレンダーかランキングか
const PERIOD_KEY = "attendance-period"; // ランキングの期間

let data = { group: { name: "", defaultZoom: "" }, members: [], events: [] };

// グループの番号：URL の「?g=番号」か、前に開いたもの
let groupId = new URLSearchParams(location.search).get("g") || localStorage.getItem(GROUP_KEY);
if (groupId) localStorage.setItem(GROUP_KEY, groupId);

// 今の状態："loading"（読みこみ中）・"ready"（使える）・"no-group"（URL がまだ）・"not-found"（見つからない）・"offline"
let appState = groupId ? "loading" : "no-group";
let isAdmin = false;  // このグループの管理者としてログインしているか（cloud.js が決める）
let cloud = null;     // Firebase とのやりとりの係（cloud.js が入れる）

// この機械の人はだれか（メンバーの id）。グループごとに覚えておく
function meKey() {
  return "attendance-me-" + groupId;
}
let meId = groupId ? localStorage.getItem(meKey()) : null;

// 開くグループを変える（管理者がグループを作ったとき・選んだとき）
function setGroup(id) {
  groupId = id;
  localStorage.setItem(GROUP_KEY, id);
  meId = localStorage.getItem(meKey());
  // アドレスの「?g=番号」も変えておく（そのまま共有やブックマークができるように）
  history.replaceState(null, "", location.pathname + "?g=" + id);
}

// 送るのに失敗したときのお知らせ
function showCloudError(error) {
  console.error(error); // くわしい原因は開発者ツールに出す
  if (error && error.code === "permission-denied") {
    showToast("保存できませんでした（この操作の権限がありません）");
  } else {
    showToast("保存できませんでした（" + ((error && (error.code || error.message)) || "") + "）");
  }
}

// かぶらない id を作る（今の時刻 ＋ ランダムな文字）
function newId(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// ===== 2. 日付の道具 =====
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

// 2けたにする（3 → "03"）
function pad(n) {
  return String(n).padStart(2, "0");
}

// 日付 → "2026-11-28"
function dateString(date) {
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

function todayString() {
  return dateString(new Date());
}

// "2026-11-28" → 日付
function parseDate(text) {
  return new Date(Number(text.slice(0, 4)), Number(text.slice(5, 7)) - 1, Number(text.slice(8, 10)));
}

// "2026-11-28" → "11月28日（土）"
function dateLabel(text) {
  const date = parseDate(text);
  return (date.getMonth() + 1) + "月" + date.getDate() + "日（" + WEEKDAYS[date.getDay()] + "）";
}

// ===== 3. 活動・メンバーの道具 =====
function findMember(id) {
  return data.members.find(function (m) { return m.id === id; }) || null;
}

function me() {
  return findMember(meId);
}

// 日にち・時間の早い順
function compareEvents(a, b) {
  return (a.date + (a.time || "")).localeCompare(b.date + (b.time || ""));
}

// その日の活動
function eventsOn(date) {
  return data.events.filter(function (e) { return e.date === date; }).sort(compareEvents);
}

function eventTitle(event) {
  return event.title || "活動";
}

// 実際の出欠をつけたか
function isConfirmed(event) {
  return Array.isArray(event.attended);
}

// 前もって答えられるか（実際の出欠をつける前で、今日か今日より後）
function canAnswer(event) {
  return !isConfirmed(event) && event.date >= todayString();
}

// メンバーの答え（"yes"・"no"・null）
function answerOf(event, memberId) {
  return (event.rsvp && event.rsvp[memberId]) || null;
}

// 実際に参加したか
function attendedBy(event, memberId) {
  return isConfirmed(event) && event.attended.includes(memberId);
}

// 答えごとに、メンバーを分ける（今いるメンバーだけ）
function splitAnswers(event) {
  const result = { yes: [], no: [], none: [] };
  for (const member of data.members) {
    const answer = answerOf(event, member.id);
    result[answer || "none"].push(member);
  }
  return result;
}

// 次の活動（今日か今日より後で、いちばん早いもの）
function nextEvent() {
  const today = todayString();
  const upcoming = data.events.filter(function (e) { return e.date >= today; }).sort(compareEvents);
  return upcoming[0] || null;
}

// ===== 4. 画面全体を描く =====
const setupCard = document.getElementById("setup-card");
const groupNameText = document.getElementById("group-name");
const meButton = document.getElementById("me-button");
const adminBadge = document.getElementById("admin-badge");
const addButton = document.getElementById("add-button");

const statusCard = document.getElementById("status-card");
const appBody = document.getElementById("app-body");
let askedMe = false; // 「あなたはだれですか？」を、もう自動で出したか
let registeringId = null; // 名前の登録を送っている途中の、自分の id（届くまでは一覧に無くても消さない）

function render() {
  const ready = appState === "ready";
  appBody.hidden = !ready;
  statusCard.hidden = ready;
  renderStatus();
  if (!ready) {
    addButton.hidden = true;
    groupNameText.hidden = true;
    return;
  }

  // メンバーが外されていたら、名前を選び直してもらう
  // （ただし、今まさに登録を送っているところなら、まだ一覧に無くても待つ）
  if (meId && !findMember(meId) && meId !== registeringId) {
    meId = null;
    localStorage.removeItem(meKey());
  }
  groupNameText.textContent = data.group.name;
  groupNameText.hidden = data.group.name === "";
  meButton.textContent = me() ? me().name + " さん" : "名前を登録";
  meButton.classList.toggle("empty", !me());
  adminBadge.hidden = !isAdmin;
  addButton.hidden = !isAdmin;
  renderSetup();
  renderNext();
  renderCalendar();
  renderRanking();
  if (dayDialog.open) renderDay();

  // はじめて開いた人には、最初に「名前を登録」を出す（管理者も、自分の名前を登録できる）
  if (!askedMe && !me() && !document.querySelector("dialog[open]")) {
    askedMe = true;
    openMe();
  }
}

// 読みこみ中・URL がまだ・見つからない、のときのカード
function renderStatus() {
  statusCard.textContent = "";
  if (appState === "ready") return;

  const title = document.createElement("h2");
  const text = document.createElement("p");
  text.className = "note";
  statusCard.append(title, text);

  if (appState === "loading") {
    title.textContent = "読みこみ中…";
    text.textContent = "少し待ってください";
    return;
  }
  if (appState === "offline") {
    title.textContent = "つながりません";
    text.textContent = "ネットにつながっているか確かめて、開き直してください";
    return;
  }
  if (appState === "not-found") {
    title.textContent = "グループが見つかりません";
    text.textContent = "URL が正しいか、管理者に確かめてください";
  } else {
    title.textContent = "ようこそ！";
    text.textContent = "管理者から送られてきた URL を開くと、出欠を答えられます";
  }

  // 管理者のところ：ログインしていなければログイン、していれば自分のグループと「新しく作る」
  const box = document.createElement("div");
  box.className = "status-admin";
  const head = document.createElement("p");
  head.className = "status-admin-head";
  box.appendChild(head);
  const user = cloud ? cloud.user() : null;
  if (!user) {
    head.textContent = "管理者の方";
    box.appendChild(makeSmallButton("管理者ログイン", openLogin, "primary"));
  } else {
    head.textContent = user.email + " でログイン中";
    for (const group of cloud.adminGroups()) {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "group-choice";
      open.textContent = "「" + (group.name || "名前なし") + "」を開く";
      open.addEventListener("click", function () { cloud.openGroup(group.id); });
      box.appendChild(open);
    }
    box.appendChild(makeSmallButton("＋ 新しいグループを作る", openCreate, "primary"));
  }
  statusCard.appendChild(box);
}

// 「はじめに」：管理者で、メンバーか活動がまだ無いときだけ出す
// （URL を送ったかはわからないので、自分以外のメンバーが登録したら「できた」にする）
function renderSetup() {
  const hasOthers = data.members.some(function (m) { return m.id !== meId; });
  const hasEvents = data.events.length > 0;
  setupCard.hidden = !isAdmin || (hasOthers && hasEvents);
  setStepDone("setup-event", hasEvents, "1");
  setStepDone("setup-members", hasOthers, "2");
}

function setStepDone(id, done, number) {
  const button = document.getElementById(id);
  button.classList.toggle("done", done);
  document.getElementById(id + "-check").textContent = done ? "✓" : number;
}

document.getElementById("setup-members").addEventListener("click", function () {
  openShare();
});
document.getElementById("setup-event").addEventListener("click", function () {
  openEventForm("add", null, todayString());
});

// ===== 5. 活動のカード（次の活動・その日の活動で使う） =====
// withDate = 日にちも書くか（次の活動のとき）
function makeEventCard(event, withDate) {
  const card = document.createElement("div");
  card.className = "event-card";

  // 見出し：「21:00 腹筋の日」
  const head = document.createElement("p");
  head.className = "event-head";
  if (withDate) {
    const date = document.createElement("span");
    date.className = "event-date";
    date.textContent = dateLabel(event.date);
    if (event.date === todayString()) {
      const badge = document.createElement("span");
      badge.className = "today-badge";
      badge.textContent = "今日";
      date.appendChild(badge);
    }
    head.appendChild(date);
  }
  const title = document.createElement("span");
  title.className = "event-title";
  title.textContent = (event.time ? event.time + "  " : "") + eventTitle(event);
  head.appendChild(title);
  card.appendChild(head);

  // Zoom に参加するボタン（リンクがあって、終わった日でないときだけ）
  if (event.zoom && event.date >= todayString()) {
    const zoom = document.createElement("a");
    zoom.className = "zoom-button";
    zoom.href = event.zoom;
    zoom.target = "_blank";          // 新しい画面で開く（Zoom のアプリが開く）
    zoom.rel = "noopener";
    zoom.textContent = "🎥 Zoom に参加";
    card.appendChild(zoom);
  }

  if (event.memo) {
    const memo = document.createElement("p");
    memo.className = "event-memo";
    memo.textContent = event.memo;
    card.appendChild(memo);
  }

  if (isConfirmed(event)) {
    card.appendChild(makeAttendedBox(event));
  } else {
    if (canAnswer(event)) {
      card.appendChild(makeAnswerBox(event));
    } else {
      const waiting = document.createElement("p");
      waiting.className = "waiting";
      waiting.textContent = "⏳ 実際の出欠の確認待ち";
      card.appendChild(waiting);
    }
    card.appendChild(makeAnswerSummary(event));
  }

  if (isAdmin) card.appendChild(makeAdminTools(event));
  return card;
}

// 「あなたは？［参加する］［不参加］」
function makeAnswerBox(event) {
  const box = document.createElement("div");
  box.className = "answer-box";
  if (!me()) {
    const choose = document.createElement("button");
    choose.type = "button";
    choose.className = "sub-button";
    choose.textContent = "名前を登録すると、出欠を答えられます";
    choose.addEventListener("click", openMe);
    box.appendChild(choose);
    return box;
  }
  const label = document.createElement("span");
  label.className = "answer-label";
  label.textContent = me().name + " さんは？";
  box.appendChild(label);
  const buttons = document.createElement("div");
  buttons.className = "answer-buttons";
  for (const [value, text] of [["yes", "参加する"], ["no", "不参加"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "answer-button " + value;
    if (answerOf(event, meId) === value) button.classList.add("selected");
    button.textContent = text;
    button.addEventListener("click", function () {
      answer(event, value);
    });
    buttons.appendChild(button);
  }
  box.appendChild(buttons);
  return box;
}

// 答える（同じボタンをもう一度押したら、答えを取り消す）
function answer(event, value) {
  if (answerOf(event, meId) === value) {
    cloud.setAnswer(event.id, meId, null).catch(showCloudError);
    showToast("答えを取り消しました");
  } else {
    cloud.setAnswer(event.id, meId, value).catch(showCloudError);
    showToast(value === "yes" ? "「参加する」で答えました" : "「不参加」で答えました");
  }
}

// 「参加 8・不参加 2・未回答 10」と、押すと名前が見える
function makeAnswerSummary(event) {
  const split = splitAnswers(event);
  const details = document.createElement("details");
  details.className = "answer-summary";
  const summary = document.createElement("summary");
  summary.innerHTML = "参加 <b>" + split.yes.length + "</b>・不参加 " + split.no.length + "・未回答 " + split.none.length;
  details.appendChild(summary);
  for (const [key, label] of [["yes", "参加する"], ["no", "不参加"], ["none", "未回答"]]) {
    if (split[key].length === 0) continue;
    details.appendChild(makeNameLine(label, split[key], key));
  }
  return details;
}

// 「参加する：たいせい・ゆい・…」
function makeNameLine(label, members, className) {
  const line = document.createElement("p");
  line.className = "name-line " + className;
  const head = document.createElement("span");
  head.className = "name-line-label";
  head.textContent = label + "（" + members.length + "）";
  line.appendChild(head);
  for (const member of members) {
    const name = document.createElement("span");
    name.className = "name-chip";
    if (member.id === meId) name.classList.add("me");
    name.textContent = member.name;
    line.appendChild(name);
  }
  return line;
}

// 実際の出欠をつけたあと：「✅ 参加した人 12人」
function makeAttendedBox(event) {
  const box = document.createElement("div");
  box.className = "attended-box";
  const members = data.members.filter(function (m) { return attendedBy(event, m.id); });
  const title = document.createElement("p");
  title.className = "attended-title";
  title.textContent = "✅ 参加した人 " + members.length + "人";
  if (me()) title.textContent += attendedBy(event, meId) ? "（あなたも参加！）" : "";
  box.appendChild(title);
  if (members.length > 0) box.appendChild(makeNameLine("参加", members, "yes"));
  return box;
}

// 管理者のボタン：実際の出欠・編集・コピー
function makeAdminTools(event) {
  const tools = document.createElement("div");
  tools.className = "admin-tools";
  if (event.date <= todayString()) {
    tools.appendChild(makeSmallButton(isConfirmed(event) ? "出欠を直す" : "✓ 実際の出欠をつける", function () {
      openAttend(event);
    }, "primary"));
  }
  tools.appendChild(makeSmallButton("編集", function () { openEventForm("edit", event); }));
  tools.appendChild(makeSmallButton("コピー", function () { openEventForm("copy", event); }));
  return tools;
}

function makeSmallButton(text, onClick, extraClass) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "small-button" + (extraClass ? " " + extraClass : "");
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

// ===== 6. 次の活動 =====
const nextCard = document.getElementById("next-card");
const nextBody = document.getElementById("next-body");

function renderNext() {
  const event = nextEvent();
  nextCard.hidden = event === null;
  nextBody.textContent = "";
  if (event) nextBody.appendChild(makeEventCard(event, true));
}

// ===== 7. カレンダー =====
const monthTitle = document.getElementById("month-title");
const calendarGrid = document.getElementById("calendar-grid");
const thisMonthButton = document.getElementById("this-month");
const now = new Date();
let viewYear = now.getFullYear();
let viewMonth = now.getMonth(); // 0 = 1月

function renderCalendar() {
  monthTitle.textContent = viewYear + "年" + (viewMonth + 1) + "月";
  thisMonthButton.hidden = viewYear === new Date().getFullYear() && viewMonth === new Date().getMonth();
  calendarGrid.textContent = "";

  // 1日が何曜日か。その分だけ、前に空のマスを置く
  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  for (let i = 0; i < firstDay; i++) {
    const blank = document.createElement("span");
    blank.className = "day blank";
    calendarGrid.appendChild(blank);
  }

  const today = todayString();
  const days = new Date(viewYear, viewMonth + 1, 0).getDate(); // その月が何日まであるか
  for (let d = 1; d <= days; d++) {
    const date = viewYear + "-" + pad(viewMonth + 1) + "-" + pad(d);
    const weekday = (firstDay + d - 1) % 7;
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "day";
    if (weekday === 0) cell.classList.add("sun");
    if (weekday === 6) cell.classList.add("sat");
    if (date === today) cell.classList.add("today");
    if (date < today) cell.classList.add("past");

    const number = document.createElement("span");
    number.className = "day-number";
    number.textContent = d;
    cell.appendChild(number);

    // 活動があれば、時間を書いた小さな札を付ける（色は自分の答え）
    const events = eventsOn(date);
    if (events.length > 0) cell.classList.add("has-event");
    for (const event of events) {
      const chip = document.createElement("span");
      chip.className = "event-chip " + chipClass(event);
      chip.textContent = event.time || eventTitle(event);
      cell.appendChild(chip);
    }
    cell.addEventListener("click", function () {
      openDay(date);
    });
    calendarGrid.appendChild(cell);
  }
}

// 札の色：実際の出欠をつけたら「参加した／しなかった」、その前は自分の答え
function chipClass(event) {
  if (isConfirmed(event)) return attendedBy(event, meId) ? "attended" : "missed";
  const answer = answerOf(event, meId);
  if (answer === "yes") return "going";
  if (answer === "no") return "not-going";
  return event.date < todayString() ? "missed" : "unanswered";
}

function moveMonth(diff) {
  const date = new Date(viewYear, viewMonth + diff, 1);
  viewYear = date.getFullYear();
  viewMonth = date.getMonth();
  renderCalendar();
}

document.getElementById("prev-month").addEventListener("click", function () { moveMonth(-1); });
document.getElementById("next-month").addEventListener("click", function () { moveMonth(1); });
thisMonthButton.addEventListener("click", function () {
  viewYear = new Date().getFullYear();
  viewMonth = new Date().getMonth();
  renderCalendar();
});

// 活動を足したり直したりしたら、その月を見せる
function showMonthOf(date) {
  viewYear = Number(date.slice(0, 4));
  viewMonth = Number(date.slice(5, 7)) - 1;
}

// ===== 8. その日の活動（日付を押したとき） =====
const dayDialog = document.getElementById("day-dialog");
const dayTitle = document.getElementById("day-title");
const dayEvents = document.getElementById("day-events");
const dayAddButton = document.getElementById("day-add");
let dayDate = null; // 開いている日

function openDay(date) {
  // 活動が無い日：管理者ならすぐ追加の画面、メンバーなら何もしない
  if (eventsOn(date).length === 0) {
    if (isAdmin) openEventForm("add", null, date);
    return;
  }
  dayDate = date;
  renderDay();
  dayDialog.showModal();
}

function renderDay() {
  dayTitle.textContent = dateLabel(dayDate);
  dayEvents.textContent = "";
  const events = eventsOn(dayDate);
  if (events.length === 0) {
    const empty = document.createElement("p");
    empty.className = "note";
    empty.textContent = "この日の活動はありません";
    dayEvents.appendChild(empty);
  }
  for (const event of events) dayEvents.appendChild(makeEventCard(event, false));
  dayAddButton.hidden = !isAdmin;
}

dayAddButton.addEventListener("click", function () {
  openEventForm("add", null, dayDate);
});
document.getElementById("close-day").addEventListener("click", function () {
  dayDialog.close();
});

// ===== 9. 活動の追加・編集・コピー（管理者） =====
const eventDialog = document.getElementById("event-dialog");
const eventForm = document.getElementById("event-form");
const eventFormTitle = document.getElementById("event-form-title");
const eventDate = document.getElementById("event-date");
const eventTime = document.getElementById("event-time");
const eventTitleInput = document.getElementById("event-title");
const eventZoom = document.getElementById("event-zoom");
const eventMemo = document.getElementById("event-memo");
const eventError = document.getElementById("event-error");
const deleteEventButton = document.getElementById("delete-event");
let editingEvent = null; // 編集している活動（追加・コピーなら null）

// mode = "add"（新しく）・"edit"（直す）・"copy"（同じ中身で別の日に）
function openEventForm(mode, source, date) {
  editingEvent = mode === "edit" ? source : null;
  eventFormTitle.textContent = mode === "edit" ? "活動を編集" : mode === "copy" ? "活動をコピーして追加" : "活動を追加";
  eventError.hidden = true;
  deleteEventButton.hidden = mode !== "edit";
  if (source) {
    eventDate.value = mode === "edit" ? source.date : "";
    eventTime.value = source.time || "";
    eventTitleInput.value = source.title || "";
    eventZoom.value = source.zoom || "";
    eventMemo.value = source.memo || "";
  } else {
    // 新しく追加：時間は前の活動と同じ、Zoom はいつものリンク
    const last = data.events.slice().sort(compareEvents).pop();
    eventDate.value = date || todayString();
    eventTime.value = last ? last.time : "";
    eventTitleInput.value = "";
    eventZoom.value = data.group.defaultZoom;
    eventMemo.value = "";
  }
  eventDialog.showModal();
}

// Zoom などのリンクとして正しいか（空ならOK）
function isValidLink(text) {
  return text === "" || /^https?:\/\/\S+$/.test(text);
}

eventForm.addEventListener("submit", function (e) {
  e.preventDefault();
  const zoom = eventZoom.value.trim();
  if (!eventDate.value) return showFormError(eventError, "日にちを選んでください");
  if (!isValidLink(zoom)) return showFormError(eventError, "リンクは https:// から始まる形で入れてください");

  const fields = {
    date: eventDate.value,
    time: eventTime.value,
    title: eventTitleInput.value.trim(),
    zoom: zoom,
    memo: eventMemo.value.trim(),
  };
  if (editingEvent) {
    cloud.updateEvent(editingEvent.id, fields).catch(showCloudError); // 中身だけ直す（答えや出欠はそのまま）
    showToast("活動を直しました");
  } else {
    cloud.addEvent(newId("e"), Object.assign({ rsvp: {}, attended: null }, fields)).catch(showCloudError);
    showToast(dateLabel(fields.date) + " に活動を追加しました");
  }
  eventDialog.close();
  showMonthOf(fields.date);
  if (dayDialog.open) dayDate = fields.date; // 日にちを変えたら、その日を見せる
  render();
});

document.getElementById("cancel-event").addEventListener("click", function () {
  eventDialog.close();
});

deleteEventButton.addEventListener("click", function () {
  const target = editingEvent;
  askConfirm("活動を削除", dateLabel(target.date) + "「" + eventTitle(target) + "」を削除します。答えや出欠も消えます。", "削除する", function () {
    cloud.deleteEvent(target.id).catch(showCloudError);
    eventDialog.close();
    if (dayDialog.open && eventsOn(dayDate).filter(function (e) { return e.id !== target.id; }).length === 0) dayDialog.close();
    showToast("活動を削除しました");
  });
});

function showFormError(element, message) {
  element.textContent = message;
  element.hidden = false;
}

// ===== 10. 実際の出欠をつける（管理者） =====
const attendDialog = document.getElementById("attend-dialog");
const attendForm = document.getElementById("attend-form");
const attendEventText = document.getElementById("attend-event");
const attendList = document.getElementById("attend-list");
const attendCount = document.getElementById("attend-count");
let attendingEvent = null;
let draftAttended = []; // チェックしている人（保存するまでは、ここだけ）

function openAttend(event) {
  attendingEvent = event;
  // まだつけていなければ、「参加する」と答えた人を最初からチェックしておく
  draftAttended = isConfirmed(event)
    ? event.attended.slice()
    : data.members.filter(function (m) { return answerOf(event, m.id) === "yes"; }).map(function (m) { return m.id; });
  attendEventText.textContent = dateLabel(event.date) + (event.time ? " " + event.time : "") + "「" + eventTitle(event) + "」" +
    (isConfirmed(event) ? "" : "。「参加する」と答えた人に✓が入っています。来なかった人・来た人だけ直してください");
  renderAttend();
  attendDialog.showModal();
}

function renderAttend() {
  attendList.textContent = "";
  for (const member of data.members) {
    const li = document.createElement("li");
    const label = document.createElement("label");
    label.className = "attend-row";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.checked = draftAttended.includes(member.id);
    check.addEventListener("change", function () {
      if (check.checked) draftAttended.push(member.id);
      else draftAttended = draftAttended.filter(function (id) { return id !== member.id; });
      updateAttendCount();
    });
    const name = document.createElement("span");
    name.className = "attend-name";
    name.textContent = member.name;
    // 前もっての答えも小さく出す
    const answer = answerOf(attendingEvent, member.id);
    const tag = document.createElement("span");
    tag.className = "answer-tag " + (answer || "none");
    tag.textContent = answer === "yes" ? "参加予定" : answer === "no" ? "不参加予定" : "未回答";
    label.append(check, name, tag);
    li.appendChild(label);
    attendList.appendChild(li);
  }
  updateAttendCount();
}

function updateAttendCount() {
  attendCount.textContent = draftAttended.length + " / " + data.members.length + "人";
}

document.getElementById("attend-all").addEventListener("click", function () {
  draftAttended = data.members.map(function (m) { return m.id; });
  renderAttend();
});
document.getElementById("attend-none").addEventListener("click", function () {
  draftAttended = [];
  renderAttend();
});
document.getElementById("cancel-attend").addEventListener("click", function () {
  attendDialog.close();
});

attendForm.addEventListener("submit", function (e) {
  e.preventDefault();
  cloud.setAttended(attendingEvent.id, draftAttended.slice()).catch(showCloudError);
  attendDialog.close();
  showToast("実際の出欠を保存しました（" + draftAttended.length + "人）");
});

// ===== 11. ランキング =====
const periodBar = document.getElementById("period-bar");
const rankingNote = document.getElementById("ranking-note");
const rankingList = document.getElementById("ranking-list");
const PERIODS = [
  { key: "month", label: "今月" },
  { key: "year", label: "今年" },
  { key: "all", label: "全部" },
];
let period = localStorage.getItem(PERIOD_KEY) || "month";

// 期間に入る、実際の出欠をつけた活動
function rankingEvents() {
  const today = todayString();
  return data.events.filter(function (e) {
    if (!isConfirmed(e)) return false;
    if (period === "month") return e.date.slice(0, 7) === today.slice(0, 7);
    if (period === "year") return e.date.slice(0, 4) === today.slice(0, 4);
    return true;
  });
}

function renderRanking() {
  // 期間のボタン
  periodBar.textContent = "";
  for (const p of PERIODS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "period-button";
    if (p.key === period) button.classList.add("selected");
    button.textContent = p.label;
    button.addEventListener("click", function () {
      period = p.key;
      localStorage.setItem(PERIOD_KEY, period);
      renderRanking();
    });
    periodBar.appendChild(button);
  }

  const events = rankingEvents();
  const today = new Date();
  const periodText = period === "month" ? (today.getMonth() + 1) + "月" : period === "year" ? today.getFullYear() + "年" : "これまで";
  rankingNote.textContent = periodText + "の活動 " + events.length + "回分（実際の出欠をつけた活動だけ数えます）";
  rankingList.textContent = "";

  if (events.length === 0 || data.members.length === 0) {
    const empty = document.createElement("li");
    empty.className = "ranking-empty";
    empty.textContent = "まだありません。活動が終わったら、管理者が「実際の出欠をつける」と、ここに順位が出ます";
    rankingList.appendChild(empty);
    return;
  }

  // 参加回数を数えて、多い順（同じなら名前順）
  const rows = data.members.map(function (member) {
    const count = events.filter(function (e) { return e.attended.includes(member.id); }).length;
    return { member: member, count: count };
  });
  rows.sort(function (a, b) { return b.count - a.count || a.member.name.localeCompare(b.member.name, "ja"); });
  const max = rows[0].count || 1;

  let rank = 0;
  rows.forEach(function (row, index) {
    // 同じ回数なら同じ順位（1位・1位・3位…）
    if (index === 0 || row.count !== rows[index - 1].count) rank = index + 1;
    rankingList.appendChild(makeRankingRow(row, rank, max, events.length));
  });
}

function makeRankingRow(row, rank, max, total) {
  const li = document.createElement("li");
  li.className = "ranking-row";
  if (row.member.id === meId) li.classList.add("me");

  const badge = document.createElement("span");
  badge.className = "rank";
  const medals = { 1: "🥇", 2: "🥈", 3: "🥉" };
  if (row.count > 0 && medals[rank]) {
    badge.classList.add("medal");
    badge.textContent = medals[rank];
  } else {
    badge.textContent = rank;
  }

  const body = document.createElement("div");
  body.className = "ranking-body";
  const top = document.createElement("div");
  top.className = "ranking-top";
  const name = document.createElement("span");
  name.className = "ranking-name";
  name.textContent = row.member.name + (row.member.id === meId ? "（あなた）" : "");
  const count = document.createElement("span");
  count.className = "ranking-count";
  count.innerHTML = "<b>" + row.count + "</b>回";
  top.append(name, count);

  const bar = document.createElement("div");
  bar.className = "ranking-bar";
  const fill = document.createElement("div");
  fill.className = "ranking-fill";
  fill.style.width = (row.count / max * 100) + "%";
  bar.appendChild(fill);

  const rate = document.createElement("span");
  rate.className = "ranking-rate";
  rate.textContent = "参加率 " + Math.round(row.count / total * 100) + "%";

  body.append(top, bar, rate);
  li.append(badge, body);
  return li;
}

// ===== 12. カレンダーとランキングの切り替え =====
const calendarCard = document.getElementById("calendar-card");
const rankingCard = document.getElementById("ranking-card");
const showCalendarButton = document.getElementById("show-calendar");
const showRankingButton = document.getElementById("show-ranking");

function setView(view) {
  calendarCard.hidden = view !== "calendar";
  rankingCard.hidden = view !== "ranking";
  showCalendarButton.classList.toggle("active", view === "calendar");
  showRankingButton.classList.toggle("active", view === "ranking");
  localStorage.setItem(VIEW_KEY, view);
}

showCalendarButton.addEventListener("click", function () { setView("calendar"); });
showRankingButton.addEventListener("click", function () { setView("ranking"); });

// ===== 13. あなたはだれか（名前を登録する・選ぶ） =====
// （ほかの人の名前は、一覧では見せない。もう登録されている名前を入れたら「あなたですか？」と聞く）
const meDialog = document.getElementById("me-dialog");
const registerName = document.getElementById("register-name");
const registerError = document.getElementById("register-error");
const meSame = document.getElementById("me-same");
let sameMember = null; // 入れた名前と同じ名前の、登録ずみのメンバー

function openMe() {
  document.getElementById("me-title").textContent = me() ? "ほかの名前で使う" : "はじめまして！";
  registerName.value = "";
  registerError.hidden = true;
  meSame.hidden = true;
  sameMember = null;
  meDialog.showModal();
}

// 名前を書きかえたら、「あなたですか？」は消す
registerName.addEventListener("input", function () {
  meSame.hidden = true;
  registerError.hidden = true;
});

// 「はい、私です」：その名前の人として使う
document.getElementById("me-same-yes").addEventListener("click", function () {
  if (!sameMember) return;
  meId = sameMember.id;
  localStorage.setItem(meKey(), meId);
  meDialog.close();
  render();
  showToast(sameMember.name + " さんとして使います");
});

// 名前を登録する（メンバーの一覧の最後に、自分を1人足す）
document.getElementById("register-form").addEventListener("submit", function (e) {
  e.preventDefault();
  const name = registerName.value.trim();
  if (name === "") return showFormError(registerError, "名前を入れてください");
  sameMember = data.members.find(function (m) { return m.name === name; }) || null;
  if (sameMember) {
    registerError.hidden = true;
    document.getElementById("me-same-text").textContent = "「" + name + "」はもう登録されています。あなたですか？";
    meSame.hidden = false;
    return;
  }
  if (data.members.length >= MAX_MEMBERS) return showFormError(registerError, "メンバーは " + MAX_MEMBERS + "人 までです。管理者に相談してください");
  const member = { id: newId("m"), name: name };
  // 先に「自分」を覚えておく（データが届いて描き直したときに、自分として出るように）
  meId = member.id;
  registeringId = member.id;
  localStorage.setItem(meKey(), meId);
  cloud.registerMember(member).then(function () {
    registeringId = null; // 届いた
  }).catch(function (error) {
    // 登録できなかったら、名前が無い状態にもどす
    registeringId = null;
    if (meId === member.id) {
      meId = null;
      localStorage.removeItem(meKey());
    }
    render();
    showCloudError(error);
  });
  meDialog.close();
  showToast(name + " さんとして登録しました");
});

meButton.addEventListener("click", openMe);
document.getElementById("close-me").addEventListener("click", function () {
  meDialog.close();
});

// ===== 14. メンバーの編集（管理者） =====
const memberDialog = document.getElementById("member-dialog");
const memberForm = document.getElementById("member-form");
const memberRows = document.getElementById("member-rows");
const memberError = document.getElementById("member-error");
const MAX_MEMBERS = 50;
let draftMembers = []; // 書きかけのメンバー（保存するまでは、ここだけ）

let openedMemberIds = []; // 編集を開いたときにいた人（開いているあいだに自分で登録した人を、消さないため）

function openMembers() {
  draftMembers = data.members.map(function (m) { return { id: m.id, name: m.name }; });
  openedMemberIds = data.members.map(function (m) { return m.id; });
  if (draftMembers.length === 0) draftMembers.push({ id: newId("m"), name: "" });
  memberError.hidden = true;
  renderMemberRows();
  memberDialog.showModal();
}

function renderMemberRows() {
  memberRows.textContent = "";
  draftMembers.forEach(function (member, index) {
    const li = document.createElement("li");
    li.className = "member-row";
    const number = document.createElement("span");
    number.className = "member-number";
    number.textContent = index + 1;
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 20;
    input.placeholder = "名前";
    input.value = member.name;
    input.addEventListener("input", function () {
      member.name = input.value;
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-button";
    remove.setAttribute("aria-label", "この人を外す");
    remove.textContent = "×";
    remove.addEventListener("click", function () {
      draftMembers.splice(index, 1);
      renderMemberRows();
    });
    li.append(number, input, remove);
    memberRows.appendChild(li);
  });
  document.getElementById("add-member").disabled = draftMembers.length >= MAX_MEMBERS;
}

document.getElementById("add-member").addEventListener("click", function () {
  draftMembers.push({ id: newId("m"), name: "" });
  renderMemberRows();
  const inputs = memberRows.querySelectorAll("input");
  inputs[inputs.length - 1].focus(); // 足した行にすぐ書けるように
});

memberForm.addEventListener("submit", function (e) {
  e.preventDefault();
  const members = draftMembers
    .map(function (m) { return { id: m.id, name: m.name.trim() }; })
    .filter(function (m) { return m.name !== ""; }); // 空の行は外す
  // 編集しているあいだに、メンバーが自分で登録していたら、その人も残す
  for (const m of data.members) {
    if (!openedMemberIds.includes(m.id) && !members.some(function (x) { return x.id === m.id; })) members.push(m);
  }
  const names = members.map(function (m) { return m.name; });
  const duplicate = names.find(function (name, i) { return names.indexOf(name) !== i; });
  if (duplicate) return showFormError(memberError, "「" + duplicate + "」が2人います。名前を変えてください");

  cloud.saveGroupFields({ members: members }).catch(showCloudError);
  memberDialog.close();
  showToast("メンバーを保存しました（" + members.length + "人）");
});

document.getElementById("cancel-member").addEventListener("click", function () {
  memberDialog.close();
});

// ===== 15. グループの設定（管理者） =====
const settingsDialog = document.getElementById("settings-dialog");
const settingsName = document.getElementById("settings-name");
const settingsZoom = document.getElementById("settings-zoom");
const settingsError = document.getElementById("settings-error");

function openSettings() {
  settingsName.value = data.group.name;
  settingsZoom.value = data.group.defaultZoom;
  settingsError.hidden = true;
  settingsDialog.showModal();
}

document.getElementById("settings-form").addEventListener("submit", function (e) {
  e.preventDefault();
  const zoom = settingsZoom.value.trim();
  if (!isValidLink(zoom)) return showFormError(settingsError, "リンクは https:// から始まる形で入れてください");
  cloud.saveGroupFields({ name: settingsName.value.trim(), defaultZoom: zoom }).catch(showCloudError);
  settingsDialog.close();
  showToast("設定を保存しました");
});

document.getElementById("cancel-settings").addEventListener("click", function () {
  settingsDialog.close();
});

// ===== 16. メニュー =====
const menuDialog = document.getElementById("menu-dialog");
const adminMenu = document.getElementById("admin-menu");

document.getElementById("menu-button").addEventListener("click", function () {
  const user = cloud ? cloud.user() : null;
  // コードを入れたけれど管理者になれなかった機械（名前の無いログイン）は、ログインしていない扱いにする
  const loggedIn = Boolean(user) && (!user.isAnonymous || isAdmin);
  document.getElementById("menu-me").hidden = appState !== "ready";
  document.getElementById("menu-redeem").hidden = appState !== "ready" || isAdmin;
  document.getElementById("admin-logged-out").hidden = loggedIn;
  document.getElementById("admin-logged-in").hidden = !loggedIn;
  adminMenu.hidden = !isAdmin;
  if (loggedIn) {
    document.getElementById("login-status").textContent = user.isAnonymous
      ? "コードで管理者になった機械です"
      : user.email + " でログイン中" + (appState === "ready" && !isAdmin ? "（このグループの管理者ではありません）" : "");
  }
  menuDialog.showModal();
});
document.getElementById("close-menu").addEventListener("click", function () {
  menuDialog.close();
});
// メニューの外（暗いところ）を押したら閉じる
menuDialog.addEventListener("click", function (e) {
  if (e.target === menuDialog) menuDialog.close();
});

// メニューの項目：メニューを閉じてから、それぞれの画面を開く
function fromMenu(action) {
  return function () {
    menuDialog.close();
    action();
  };
}
document.getElementById("menu-me").addEventListener("click", fromMenu(openMe));
document.getElementById("menu-members").addEventListener("click", fromMenu(openMembers));
document.getElementById("menu-settings").addEventListener("click", fromMenu(openSettings));
document.getElementById("menu-share").addEventListener("click", fromMenu(openShare));
document.getElementById("menu-admins").addEventListener("click", fromMenu(openAdmins));
document.getElementById("open-login").addEventListener("click", fromMenu(openLogin));
document.getElementById("menu-redeem").addEventListener("click", fromMenu(openRedeem));
document.getElementById("logout").addEventListener("click", fromMenu(function () {
  const user = cloud.user();
  // コードで管理者になった機械は、ログアウトすると元に戻れないので、確かめる
  if (user && user.isAnonymous) {
    askConfirm("ログアウト", "コードで管理者になった機械です。ログアウトすると、この機械は管理者ではなくなり、もう一度管理者になるには新しいコードが必要です。", "ログアウトする", function () {
      cloud.logout();
      showToast("ログアウトしました");
    });
    return;
  }
  cloud.logout();
  showToast("ログアウトしました");
}));

// ===== 管理者のログイン =====
const loginDialog = document.getElementById("login-dialog");
const loginForm = document.getElementById("login-form");
const loginEmail = document.getElementById("login-email");
const loginPassword = document.getElementById("login-password");
const loginError = document.getElementById("login-error");

function openLogin() {
  if (!cloud) return showToast("ネットにつながっていないようです");
  loginError.hidden = true;
  loginPassword.value = "";
  loginDialog.showModal();
}

// ログイン中は、ボタンを押せないようにする（2回押し防止）
function setLoginBusy(busy) {
  for (const button of loginForm.querySelectorAll("button")) button.disabled = busy;
}

// ログイン（login）か新しく登録（signup）
async function submitLogin(kind) {
  if (!loginForm.reportValidity()) return; // メールアドレスやパスワードが空・短いとき
  setLoginBusy(true);
  loginError.hidden = true;
  try {
    await cloud.login(kind, loginEmail.value.trim(), loginPassword.value);
    loginDialog.close();
    showToast(kind === "signup" ? "登録して、ログインしました" : "ログインしました");
  } catch (error) {
    showFormError(loginError, authErrorMessage(error));
  }
  setLoginBusy(false);
}

loginForm.addEventListener("submit", function (e) {
  e.preventDefault();
  submitLogin("login");
});
document.getElementById("signup-submit").addEventListener("click", function () {
  submitLogin("signup");
});
document.getElementById("reset-password").addEventListener("click", async function () {
  const email = loginEmail.value.trim();
  if (email === "") return showFormError(loginError, "上にメールアドレスを入れてから押してください");
  try {
    await cloud.resetPassword(email);
    showFormError(loginError, "パスワードを決め直すメールを送りました。メールを見てください");
  } catch (error) {
    showFormError(loginError, authErrorMessage(error));
  }
});
document.getElementById("cancel-login").addEventListener("click", function () {
  loginDialog.close();
});

// Firebase のエラーの記号を、わかりやすい日本語にする
function authErrorMessage(error) {
  const messages = {
    "auth/invalid-credential": "メールアドレスかパスワードがちがいます",
    "auth/wrong-password": "メールアドレスかパスワードがちがいます",
    "auth/user-not-found": "メールアドレスかパスワードがちがいます",
    "auth/invalid-email": "メールアドレスの形がちがいます",
    "auth/email-already-in-use": "このメールアドレスはもう登録されています。「ログイン」を押してください",
    "auth/weak-password": "パスワードは6文字以上にしてください",
    "auth/too-many-requests": "何度も失敗したので、しばらく待ってから試してください",
    "auth/network-request-failed": "ネットにつながっていないようです",
  };
  return messages[error.code] || "うまくいきませんでした（" + (error.code || error.message) + "）";
}

// ===== 新しいグループを作る =====
const createDialog = document.getElementById("create-dialog");
const createForm = document.getElementById("create-form");
const createName = document.getElementById("create-name");
const createError = document.getElementById("create-error");

function openCreate() {
  createName.value = "";
  createError.hidden = true;
  createDialog.showModal();
}

createForm.addEventListener("submit", async function (e) {
  e.preventDefault();
  const name = createName.value.trim();
  if (name === "") return;
  const submit = document.getElementById("create-submit");
  submit.disabled = true;
  try {
    await cloud.createGroup(name);
    createDialog.close();
    showToast("「" + name + "」を作りました");
  } catch (error) {
    console.error(error);
    showFormError(createError, "作れませんでした（" + (error.code || error.message) + "）");
  }
  submit.disabled = false;
});
document.getElementById("cancel-create").addEventListener("click", function () {
  createDialog.close();
});

// ===== メンバーに送る URL =====
const shareDialog = document.getElementById("share-dialog");
const shareUrl = document.getElementById("share-url");

function groupUrl() {
  return location.origin + location.pathname + "?g=" + groupId;
}

function openShare() {
  shareUrl.value = groupUrl();
  // 「LINE などで送る」は、送る仕組みがある機械（iPhone など）だけ
  document.getElementById("send-url").hidden = !navigator.share;
  shareDialog.showModal();
}

document.getElementById("copy-url").addEventListener("click", async function () {
  try {
    await navigator.clipboard.writeText(shareUrl.value);
    showToast("URL をコピーしました");
  } catch (error) {
    shareUrl.select(); // コピーできないときは、選んだ状態にして自分でコピーしてもらう
    showToast("URL を長押ししてコピーしてください");
  }
});
document.getElementById("send-url").addEventListener("click", function () {
  navigator.share({
    title: data.group.name || "出欠管理",
    text: "「" + (data.group.name || "出欠管理") + "」の出欠はここから答えてください",
    url: shareUrl.value,
  }).catch(function () {}); // 送るのをやめたときは何もしない
});
document.getElementById("close-share").addEventListener("click", function () {
  shareDialog.close();
});

// ===== 管理者を追加（8けたのコード） =====
const adminsDialog = document.getElementById("admins-dialog");
const adminList = document.getElementById("admin-list");
const codeBox = document.getElementById("code-box");
const codeError = document.getElementById("code-error");
let currentCode = null; // 今使えるコード { code, expiresAt }

async function openAdmins() {
  codeError.hidden = true;
  currentCode = null;
  renderAdmins();
  adminsDialog.showModal();
  try {
    const codes = await cloud.listCodes(); // まだ使える（期限が切れていない）コード
    currentCode = codes[0] || null;
  } catch (error) {
    console.error(error);
  }
  renderAdmins();
}

// "2026-11-28T21:05" → "11月28日 21:05"
function dateTimeLabel(date) {
  return (date.getMonth() + 1) + "月" + date.getDate() + "日 " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

function renderAdmins() {
  // 管理者の一覧（名前で出す。メールアドレスは出さない）
  adminList.textContent = "";
  cloud.adminInfo().admins.forEach(function (admin, index) {
    const li = document.createElement("li");
    li.className = "admin-row";
    const name = document.createElement("span");
    name.className = "admin-email";
    name.textContent = "👑 " + (admin.name || "管理者" + (index + 1) + "（名前の登録まだ）");
    li.appendChild(name);
    if (admin.uid === cloud.user().uid) {
      const you = document.createElement("span");
      you.className = "admin-you";
      you.textContent = "あなた";
      li.appendChild(you);
    } else {
      li.appendChild(makeSmallButton("外す", function () {
        askConfirm("管理者から外す", (admin.name || "この人") + " を管理者から外します。", "外す", function () {
          cloud.removeAdmin(admin.uid).then(renderAdmins).catch(showCloudError);
        });
      }));
    }
    adminList.appendChild(li);
  });

  // 今使えるコード
  codeBox.hidden = !currentCode;
  if (currentCode) {
    // 4けたずつ、すき間をあけて読みやすく（1234 5678）
    document.getElementById("code-value").textContent = currentCode.code.slice(0, 4) + " " + currentCode.code.slice(4);
    document.getElementById("code-expire").textContent = dateTimeLabel(currentCode.expiresAt) + " まで・1回だけ使えます";
  }
  document.getElementById("make-code").textContent = currentCode ? "新しいコードを作る（今のコードは使えなくなります）" : "コードを作る";
}

document.getElementById("make-code").addEventListener("click", async function () {
  const button = this;
  button.disabled = true;
  codeError.hidden = true;
  try {
    currentCode = await cloud.makeCode();
    renderAdmins();
    showToast("コードを作りました。管理者にしたい人だけに伝えてください");
  } catch (error) {
    console.error(error);
    showFormError(codeError, "作れませんでした（" + (error.code || error.message) + "）");
  }
  button.disabled = false;
});

document.getElementById("copy-code").addEventListener("click", async function () {
  try {
    await navigator.clipboard.writeText(currentCode.code);
    showToast("コードをコピーしました");
  } catch (error) {
    showToast("コードを見ながら伝えてください");
  }
});

document.getElementById("cancel-code").addEventListener("click", function () {
  const code = currentCode.code;
  cloud.cancelCode(code).then(function () {
    currentCode = null;
    renderAdmins();
    showToast("コードを取り消しました");
  }).catch(showCloudError);
});

document.getElementById("close-admins").addEventListener("click", function () {
  adminsDialog.close();
});

// ===== 管理者になる（コードを入れる） =====
const redeemDialog = document.getElementById("redeem-dialog");
const redeemCode = document.getElementById("redeem-code");
const redeemError = document.getElementById("redeem-error");

function openRedeem() {
  if (!cloud) return showToast("ネットにつながっていないようです");
  redeemCode.value = "";
  redeemError.hidden = true;
  redeemDialog.showModal();
}

document.getElementById("redeem-form").addEventListener("submit", async function (e) {
  e.preventDefault();
  // 全角の数字やすき間が入っていても、半角の数字だけにする
  const code = redeemCode.value.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/\D/g, "");
  if (code.length !== 8) return showFormError(redeemError, "8けたの数字を入れてください");
  const submit = document.getElementById("redeem-submit");
  submit.disabled = true;
  redeemError.hidden = true;
  try {
    await cloud.redeemCode(code, me() ? me().name : "");
    redeemDialog.close();
    showToast("管理者になりました！");
  } catch (error) {
    console.error(error);
    if (error.code === "permission-denied" || error.code === "not-found") {
      showFormError(redeemError, "コードがちがうか、もう使われたか、期限が切れています。管理者に新しいコードをもらってください");
    } else if (error.code === "auth/operation-not-allowed" || error.code === "auth/admin-restricted-operation") {
      showFormError(redeemError, "Firebase で「匿名」のログインがオンになっていないようです（管理者に伝えてください）");
    } else {
      showFormError(redeemError, "うまくいきませんでした（" + (error.code || error.message) + "）");
    }
  }
  submit.disabled = false;
});

document.getElementById("cancel-redeem").addEventListener("click", function () {
  redeemDialog.close();
});

addButton.addEventListener("click", function () {
  openEventForm("add", null, todayString());
});

// ===== 17. 確認のダイアログ =====
const confirmDialog = document.getElementById("confirm-dialog");
let confirmAction = null;

function askConfirm(title, message, okText, action) {
  document.getElementById("confirm-title").textContent = title;
  document.getElementById("confirm-message").textContent = message;
  document.getElementById("confirm-ok").textContent = okText;
  confirmAction = action;
  confirmDialog.showModal();
}

document.getElementById("confirm-ok").addEventListener("click", function () {
  confirmDialog.close();
  if (confirmAction) confirmAction();
});
document.getElementById("confirm-cancel").addEventListener("click", function () {
  confirmDialog.close();
});

// ===== 18. お知らせ（下に少し出て、消える） =====
const toast = document.getElementById("toast");
let toastTimer = null;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    toast.classList.remove("show");
  }, 2200);
}

// ===== 19. はじめに描く =====
setView(localStorage.getItem(VIEW_KEY) === "ranking" ? "ranking" : "calendar");
render();

// ===== 20. サービスワーカー（ホーム画面のアプリとして、ネットが弱くても開けるように） =====
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("sw.js");
}
