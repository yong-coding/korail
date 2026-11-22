"use strict";
const C = KorailCore, $ = id => document.getElementById(id);
let view = null, run = null, selected = new Set(), targetTab = null;
const phases = { inspecting: "검사 중", selecting: "좌석 선택", submitting: "예매 처리", loading: "새로고침", waiting: "다음 조회 대기", success: "예약 결과 확인", review: "결과 확인 필요", paused: "확인 필요", blocked: "차단 · 중지", error: "오류 · 중지", exhausted: "횟수 완료", stopped: "중지" };
function error(message = "") { $("error").hidden = !message; $("error").textContent = message; }
async function request(message) {
  try {
    const result = await chrome.runtime.sendMessage(message);
    if (result?.error) throw Error(result.error);
    return result;
  } catch(e) {
    if (/Receiving end does not exist|Could not establish connection|Extension context invalidated/.test(e.message)) throw Error("확장프로그램 연결이 끊겼습니다. 확장프로그램과 코레일 탭을 새로고침한 뒤 사이드 패널을 다시 여세요.");
    throw e;
  }
}
function settings() { return C.validate({ attempts: $("attempts").value, interval: $("interval").value, start: $("start").value, end: $("end").value, seat: $("seat").value, priority: $("priority").value, mixed: $("mixed").checked, trainKeys: [...selected], clickMode:$("clickMode").value,
  notify:{ enabled:$("notifyEnabled").checked, channel:$("notifyChannel").value, topic:$("ntfyTopic").value, token:$("tgToken").value, chatId:$("tgChat").value,
    phases: run?.settings?.notify?.phases || C.defaults.notify.phases } }); }
function notifyFields() {
  const telegram = $("notifyChannel").value === "telegram";
  $("ntfy-fields").hidden = telegram;
  $("telegram-fields").hidden = !telegram;
}
function loadSettings(s) {
  for (const key of ["attempts", "interval", "start", "end", "seat", "priority", "clickMode"]) $(key).value = s[key] ?? C.defaults[key];
  $("mixed").checked = s.mixed;
  const n = s.notify || C.defaults.notify;
  $("notifyEnabled").checked = !!n.enabled;
  $("notifyChannel").value = n.channel || "ntfy";
  $("ntfyTopic").value = n.topic || "";
  $("tgToken").value = n.token || "";
  $("tgChat").value = n.chatId || "";
  notifyFields();
  selected = new Set(s.trainKeys || []);
}
function trip(c) { return c?.date ? `${c.from} → ${c.to}\n${c.date} · ${c.passengers}` : "조회 조건을 읽을 수 없습니다."; }
const hourTrack = $("hour-track");
let hourBounds = null, hours = null, hourTrip = null, hourDrag = null;
let viewRequest = 0, snapshot = "";

const hourTime = (hour, minute = "00") => `${String(hour).padStart(2, "0")}:${minute}`;
function clamp(value, low, high) { return Math.min(high, Math.max(low, value)); }
function renderHours() {
  const ready = !!hourBounds;
  $("hour-scroll").hidden = !ready;
  $("all-hours").disabled = !ready || !!run?.active;
  if (!ready) {
    $("hour-summary").textContent = "열차 목록을 불러오면 시간대가 표시됩니다.";
    return;
  }
  const [first, last] = hourBounds, [start, end] = hours;
  const position = hour => `${100 * (hour - first) / (last - first)}%`;
  if (!run?.active) {
    $("start").value = hourTime(start);
    $("end").value = hourTime(end - 1, "59");
  }
  $("hour-summary").textContent = `${hourTime(start)} ~ ${hourTime(end)}`;
  $("hour-fill").style.left = position(start);
  $("hour-fill").style.right = `${100 * (last - end) / (last - first)}%`;
  for (const [id, value, min, max] of [["hour-start", start, first, end - 1], ["hour-end", end, start + 1, last]]) {
    const handle = $(id);
    handle.style.left = position(value);
    handle.setAttribute("aria-valuemin", min);
    handle.setAttribute("aria-valuemax", max);
    handle.setAttribute("aria-valuenow", value);
    handle.setAttribute("aria-valuetext", `${value}시`);
  }
}
function updateHours() {
  const departures = (view?.trains || []).map(t => C.minutes(t.departure)).filter(m => Number.isFinite(m) && m >= 0 && m < 1440);
  const oldBounds = hourBounds;
  hourBounds = departures.length ? [Math.floor(Math.min(...departures) / 60), Math.floor(Math.max(...departures) / 60) + 1] : null;
  const context = view?.context;
  const key = context && JSON.stringify([targetTab, context.date, context.from, context.to]);
  if (hourBounds) {
    const [first, last] = hourBounds;
    if (run?.active) {
      hours = [Math.floor(C.minutes(run.settings.start) / 60), Math.floor(C.minutes(run.settings.end) / 60) + 1];
      hourBounds = [Math.min(first, hours[0]), Math.max(last, hours[1])];
    } else if (!hours || key !== hourTrip) {
      if (hourTrip && key !== hourTrip) selected.clear();
      hours = hourBounds.slice();
    } else {
      const start = clamp(hours[0], first, last - 1);
      hours = [start, clamp(hours[1], start + 1, last)];
    }
    hourTrip = key;
  }
  if (hourBounds && String(oldBounds) !== String(hourBounds)) {
    const [first, last] = hourBounds;
    hourTrack.style.minWidth = `${(last - first) * 36}px`;
    const ticks = $("hour-ticks");
    ticks.replaceChildren();
    for (let hour = first; hour <= last; hour++) {
      const tick = document.createElement("span");
      tick.style.left = `${100 * (hour - first) / (last - first)}%`;
      tick.textContent = `${hour}시`;
      ticks.append(tick);
    }
  }
  renderHours();
}
function chooseHours(next) {
  if (next[0] === hours[0] && next[1] === hours[1]) return;
  hours = next;
  renderHours();
  renderTrains();
}
function saveHours() {
  const start = hours[0] * 60, end = hours[1] * 60;
  for (const train of view.trains) {
    const minute = C.minutes(train.departure);
    if (minute < start || minute >= end) selected.delete(train.key);
  }
  renderTrains();
  persist();
}
function pointerHour(event) {
  const bounds = hourTrack.getBoundingClientRect();
  const [first, last] = hourBounds;
  return first + clamp((event.clientX - bounds.left) / bounds.width, 0, 1) * (last - first);
}
function dragHours(event) {
  if (!hourDrag || event.pointerId !== hourDrag.id || run?.active || !hourBounds) return;
  const [first, last] = hourBounds, value = pointerHour(event);
  const { mode, anchor, original } = hourDrag;
  if (mode === "hour-start") chooseHours([clamp(Math.round(value), first, original[1] - 1), original[1]]);
  else if (mode === "hour-end") chooseHours([original[0], clamp(Math.round(value), original[0] + 1, last)]);
  else {
    const edge = Math.round(value);
    const cell = clamp(Math.floor(value), first, last - 1);
    chooseHours(edge === anchor ? [cell, cell + 1] : [Math.min(anchor, edge), Math.max(anchor, edge)]);
  }
}
hourTrack.addEventListener("pointerdown", event => {
  if (!hourBounds || run?.active || hourDrag || event.button !== 0) return;
  const mode = event.target.closest(".hour-handle")?.id;
  hourDrag = { id: event.pointerId, mode, original: hours.slice(), anchor: Math.round(pointerHour(event)) };
  hourTrack.setPointerCapture(event.pointerId);
  if (!mode) dragHours(event);
});
hourTrack.addEventListener("pointermove", dragHours);
hourTrack.addEventListener("pointerup", event => {
  if (hourDrag?.id !== event.pointerId) return;
  dragHours(event);
  hourDrag = null;
  if (hourBounds) saveHours();
});
hourTrack.addEventListener("lostpointercapture", () => {
  if (!hourDrag) return;
  hourDrag = null;
  if (hourBounds) saveHours();
});
for (const id of ["hour-start", "hour-end"]) $(id).addEventListener("keydown", event => {
  const offsets = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -24, End: 24 };
  if (!Object.hasOwn(offsets, event.key) || !hourBounds || run?.active) return;
  event.preventDefault();
  const [first, last] = hourBounds, [start, end] = hours, offset = offsets[event.key];
  chooseHours(id === "hour-start" ? [clamp(start + offset, first, end - 1), end] : [start, clamp(end + offset, start + 1, last)]);
  saveHours();
});
$("all-hours").addEventListener("click", () => { chooseHours(hourBounds.slice()); saveHours(); });
function renderTrains() {
  const container = $("trains"); container.replaceChildren();
  const s = { start: $("start").value, end: $("end").value, trainKeys: [] };
  const trains = (view?.trains || []).filter(t => C.inRange(t, s));
  if (!trains.length) { container.textContent = "현재 불러온 목록에 해당 시간대의 열차가 없습니다."; }
  for (const train of trains) {
    const label = document.createElement("label"); label.className = "train";
    const input = document.createElement("input"); input.type = "checkbox"; input.checked = selected.has(train.key); input.disabled = !!run?.active;
    input.addEventListener("change", () => { input.checked ? selected.add(train.key) : selected.delete(train.key); persist(); });
    const detail = document.createElement("div"), title = document.createElement("strong"), small = document.createElement("small"), time = document.createElement("span");
    title.textContent = `${train.type} ${train.number}`;
    small.textContent = `일반: ${train.general.text} / 특실: ${train.special.text}`;
    time.className = "train-time"; time.textContent = train.departure;
    detail.append(title, small); label.append(input, detail, time); container.append(label);
  }
  $("coverage").textContent = `${selected.size ? `${selected.size}편 선택. ` : ""}실행 시 더보기를 자동으로 눌러 대상 시간대까지 검사합니다.`;
}
function render() {
  const active = !!run?.active;
  $("fields").disabled = active; $("start-run").disabled = active || !targetTab || !hourBounds; $("stop").disabled = !active; $("tab").disabled = active;
  $("phase").textContent = phases[run?.phase] || "대기"; $("phase").dataset.phase = run?.phase || "idle";
  const total = run?.settings.attempts ?? Number($("attempts").value || C.defaults.attempts);
  $("progress").replaceChildren(document.createTextNode(`${run?.attempt || 0} `));
  const small = document.createElement("small"); small.textContent = total === 0 ? "/ 무제한" : `/ ${total}회`; $("progress").append(small);
  $("bar").hidden = total === 0;
  $("bar").max = total || 1; $("bar").value = run?.attempt || 0;
  $("message").textContent = run?.message || "설정을 확인한 후 시작하세요.";
  $("running-context").hidden = !run?.context; $("running-context").textContent = run?.context ? `실행 조건: ${trip(run.context).replace("\n", " · ")}` : "";
  if (run?.notifyNote) $("notify-note").textContent = run.notifyNote;
  const logs = $("logs"); logs.replaceChildren();
  if (!run?.logs?.length) { const li = document.createElement("li"); li.className = "empty"; li.textContent = "아직 실행 기록이 없습니다."; logs.append(li); }
  for (const log of [...(run?.logs || [])].reverse()) { const li = document.createElement("li"), time = document.createElement("time"), text = document.createElement("span"); time.textContent = new Date(log.at).toLocaleTimeString("ko-KR", { hour12: false }); text.textContent = log.text; li.append(time, text); logs.append(li); }
  countdown(); renderHours(); renderTrains();
}
function countdown() { $("countdown").textContent = run?.active && run.phase === "waiting" ? `${Math.max(0, Math.ceil((run.nextAt - Date.now()) / 1000))}초 후 새로고침` : ""; }
async function tabs() {
  const found = (await chrome.tabs.query({ url: "https://www.korail.com/*" })).filter(t => /^https:\/\/www\.korail\.com\/ticket\/search\/list(?:[/?#]|$)/.test(t.url || ""));
  const select = $("tab"), old = targetTab; select.replaceChildren();
  for (const tab of found) { const o = document.createElement("option"); o.value = tab.id; o.textContent = `${tab.title || "코레일 리스트"} · 탭 ${tab.id}`; select.append(o); }
  targetTab = found.some(t => t.id === run?.tabId) && run?.active ? run.tabId : found.some(t => t.id === old) ? old : (found.find(t => t.active) || found[0])?.id || null;
  if (!found.length) { const o = document.createElement("option"); o.value = ""; o.textContent = "코레일 리스트 탭이 없습니다"; select.append(o); }
  select.value = targetTab || ""; render();
}
async function scan() {
  error(); await tabs();
  if (!targetTab) { ++viewRequest; view = null; snapshot = ""; $("context").textContent = "코레일 승차권 예매 리스트를 열어주세요."; updateHours(); render(); return; }
  await readView(true);
}
async function readView(explicit = false) {
  const tabId = targetTab, requestId = ++viewRequest;
  try {
    const next = await request({ type: "SCAN", tabId });
    if (requestId !== viewRequest || tabId !== targetTab || (!explicit && hourDrag)) return;
    if (!next?.context) throw Error("탭을 읽지 못했습니다. 확장프로그램 설치 후 코레일 탭을 새로고침하세요.");
    const signature = JSON.stringify(next);
    if (!explicit && signature === snapshot) return;
    view = next;
    snapshot = signature;
    $("context").textContent = trip(view.context);
    if (view.terminal && explicit) error(view.terminal.message);
    updateHours();
    render();
  } catch (e) {
    if (explicit && requestId === viewRequest && tabId === targetTab) {
      view = null;
      snapshot = "";
      updateHours();
      render();
      error(e.message);
    }
  }
}
async function persist() { try { await chrome.storage.local.set({ settings: settings() }); } catch { /* Partially entered settings are not saved. */ } }
const guideDialogs = [
  ["help-open", "help-close", "help-dialog", "help-frame"],
  ["notify-open", "notify-close", "notify-dialog", "notify-frame"],
].map(([openId, closeId, dialogId, frameId]) => {
  const dialog = $(dialogId), frame = $(frameId), opener = $(openId);
  opener.addEventListener("click", () => {
    if (dialog.open) return;
    if (!frame.hasAttribute("src")) frame.src = frame.dataset.src;
    dialog.showModal();
  });
  $(closeId).addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", e => {
    if (e.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) dialog.close();
  });
  dialog.addEventListener("close", () => opener.focus());
  return { dialog, frame };
});
// Escape from either guide's iframe is forwarded by the local guide script.
window.addEventListener("message", e => {
  if (e.data?.type !== "KORAIL_HELP_CLOSE") return;
  for (const { dialog, frame } of guideDialogs) {
    if (dialog.open && e.source === frame.contentWindow) dialog.close();
  }
});
$("scan").addEventListener("click", scan);
$("bridge-status").addEventListener("click", async () => {
  $("bridge-message").textContent = "연결 확인 중…";
  try {
    const result = await request({type:"BRIDGE_STATUS"});
    $("bridge-message").textContent = result?.ok ? `연결됨 · 권한 ${result.accessibility ? "허용" : "필요"}${result.disabled ? " · 긴급 중지 상태" : ""} · ${result.message || ""}` : "연결 상태를 읽지 못했습니다.";
  } catch(e) { $("bridge-message").textContent = e.message; }
});
$("tab").addEventListener("change", () => { targetTab = Number($("tab").value); selected.clear(); view = null; updateHours(); render(); scan(); });
$("all-trains").addEventListener("click", () => { selected.clear(); renderTrains(); persist(); });
$("settings").addEventListener("change", e => {
  if (e.target.id === "notifyChannel") notifyFields();
  if (e.target.id === "notifyEnabled" && e.target.checked && $("notifyChannel").value === "ntfy" && !$("ntfyTopic").value.trim()) $("ntfyTopic").value = C.randomTopic();
  persist();
});
$("ntfy-new").addEventListener("click", () => {
  $("ntfyTopic").value = C.randomTopic();
  $("notify-note").textContent = `새 주제를 만들었습니다. ntfy 앱에서 "${$("ntfyTopic").value}"를 구독하세요.`;
  persist();
});
$("tg-find").addEventListener("click", async () => {
  const note = $("notify-note");
  note.textContent = "텔레그램에서 채팅 ID를 찾는 중…";
  try {
    const result = await request({ type: "TELEGRAM_CHAT_ID", token: $("tgToken").value });
    if (!result?.chatId) throw Error("채팅 ID를 읽지 못했습니다.");
    $("tgChat").value = result.chatId;
    note.textContent = result.message;
    persist();
  } catch (e) { note.textContent = `채팅 ID 찾기 실패: ${e.message}`; }
});
$("notify-test").addEventListener("click", async () => {
  const note = $("notify-note");
  note.textContent = "테스트 알림을 보내는 중…";
  try {
    const result = await request({ type: "TEST_NOTIFY", settings: settings() });
    if (result?.chatId) { $("tgChat").value = result.chatId; persist(); }
    note.textContent = result?.message || "테스트 알림을 보냈습니다.";
  } catch (e) { note.textContent = `테스트 실패: ${e.message}`; }
});
$("settings").addEventListener("submit", async e => { e.preventDefault(); if (!hourBounds || hourDrag) return; error(); try { await request({ type: "START", tabId: targetTab, settings: settings() }); } catch (e) { error(e.message); } });
$("stop").addEventListener("click", async () => { try { await request({ type: "STOP" }); } catch (e) { error(e.message); } });
$("clear-log").addEventListener("click", async () => { if (run?.active) return error("실행을 중지한 후 로그를 지울 수 있습니다."); if (run) await chrome.storage.local.set({ run: { ...run, logs: [] } }); });
chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes.run) { run = changes.run.newValue; render(); } });
chrome.tabs.onUpdated.addListener((id, change) => { if (change.status === "complete" && (!targetTab || id === targetTab)) scan(); });
chrome.tabs.onRemoved.addListener(id => { if (id === targetTab) scan(); });
setInterval(countdown, 500);
let refreshing = false;
setInterval(async () => {
  if (!targetTab || document.hidden || run?.active || hourDrag || refreshing) return;
  refreshing = true;
  try { await readView(); }
  finally { refreshing = false; }
}, 1200);
(async () => { const stored = await chrome.storage.local.get(["settings", "run"]); run = stored.run; loadSettings(run?.active ? run.settings : { ...C.defaults, ...stored.settings }); await scan(); render(); })().catch(e => error(e.message));
