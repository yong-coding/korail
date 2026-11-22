import "./lib/core.js";
import "./lib/native.js";
const C = globalThis.KorailCore;
const N = globalThis.KorailNative;
const KEY = "run";
let queue = Promise.resolve();
let pendingClick = null;
const serial = fn => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };
const getRun = async () => (await chrome.storage.local.get(KEY)).run;
const isList = url => { try { const u = new URL(url); return u.origin === "https://www.korail.com" && /^\/ticket\/search\/list\/?$/.test(u.pathname); } catch { return false; } };
const append = (run, message) => ({ ...run, message, logs: [...(run.logs || []), { at: Date.now(), text: message }].slice(-100) });
async function save(run, message) {
  const next = message ? append(run, message) : run;
  await chrome.storage.local.set({ run: next });
  await chrome.action.setBadgeText({ text: next.active ? String(next.attempt) : next.phase === "success" ? "OK" : "" });
  await chrome.action.setBadgeBackgroundColor({ color: next.phase === "success" ? "#17835b" : "#245fd5" });
  return next;
}
const notifyLabels = { success: "예약 완료", review: "결과 확인 필요", blocked: "차단 · 중지", paused: "중지", error: "오류" };
function notifyTitle(run, phase) {
  const c = run.context || {};
  const route = c.from && c.to ? `${c.from}→${c.to}` : "";
  return `[코레일] ${notifyLabels[phase] || phase}${route || c.date ? ` · ${[c.date, route].filter(Boolean).join(" ")}` : ""}`;
}
function notifyBody(run, phase, message) {
  const c = run.context || {}, d = run.detail || {}, k = run.candidate || {};
  const lines = [`상태: ${notifyLabels[phase] || phase}`, message || ""];
  if (c.date) lines.push(`조회: ${c.date} · ${c.from || "?"} → ${c.to || "?"}${c.passengers ? ` · ${c.passengers}` : ""}`);
  if (k.number) lines.push(`열차: ${k.number} · ${k.departure || "-"} · ${k.seat === "special" ? "특실" : "일반실"}${k.state === "mixed" ? " (입석+좌석)" : ""}`);
  if (d.number) lines.push(`예약번호: ${d.number}`);
  if (d.deadline) {
    lines.push(`결제기한: ${d.deadline}`);
  } else if (phase === "success" || phase === "review") {
    const deadline = new Date((run.endedAt || Date.now()) + 10 * 60 * 1000);
    const formatted = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(deadline);
    const note = phase === "success"
      ? "예약 완료 10분 후 기준, 한국시간"
      : "예약된 경우의 참고 시각, 결과 감지 10분 후 · 실제 기한은 코레일에서 확인";
    lines.push(`결제기한: ${formatted} (${note})`);
  }
  if (d.amount) lines.push(`결제금액: ${d.amount}원`);
  if (Number.isFinite(run.attempt)) lines.push(`시도: ${run.attempt}회 / ${run.settings?.attempts === 0 ? "무제한" : `${run.settings?.attempts ?? "-"}회`}`);
  const stamp = new Date(run.endedAt || Date.now());
  const pad = value => String(value).padStart(2, "0");
  lines.push(`시각: ${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}:${pad(stamp.getMinutes())}`);
  lines.push("", "결제는 직접 진행하세요.");
  return lines.filter(line => line !== null && line !== undefined && line !== "").join("\n");
}
// ntfy needs no account: the topic name itself is the delivery address.
async function deliverNotify(notify, title, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    if (notify.channel === "telegram") {
      const response = await fetch(`https://api.telegram.org/bot${notify.token}/sendMessage`, {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: notify.chatId, text: `${title}\n\n${body}`, disable_web_page_preview: true }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.ok === false) {
        const reason = data?.description || `Telegram 응답 ${response.status}`;
        if (/can't send messages to the bot/i.test(reason)) throw Error("채팅 ID가 봇 자신의 ID입니다. '채팅 ID 자동 찾기'를 누르세요.");
        if (/chat not found/i.test(reason)) throw Error("채팅 ID를 찾지 못했습니다. 텔레그램에서 봇과의 대화를 열고 '시작'을 누른 뒤 '채팅 ID 자동 찾기'를 누르세요.");
        if (/bot was blocked by the user/i.test(reason)) throw Error("봇이 차단되어 있습니다. 텔레그램에서 봇 차단을 해제하세요.");
        throw Error(reason);
      }
      return "텔레그램";
    }
    const response = await fetch("https://ntfy.sh", {
      method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic: notify.topic, title, message: body, priority: 4, tags: ["ticket"] }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw Error(data?.error || `ntfy 응답 ${response.status}`);
    }
    return "ntfy";
  } catch (error) {
    if (error.name === "AbortError") throw Error("알림 서버 응답이 10초 안에 오지 않았습니다.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
async function notifyRemote(run, phase, message) {
  const notify = run?.settings?.notify;
  if (!notify?.enabled) return;
  if (!(notify.phases || []).includes(phase)) return;
  if (run.notifySentAt) return;
  let note;
  try {
    const via = await deliverNotify(notify, notifyTitle(run, phase), notifyBody(run, phase, message));
    note = `${via} 알림을 보냈습니다.`;
  } catch (error) {
    note = `알림 전송 실패: ${error.message}`;
  }
  const current = await getRun();
  if (current?.id === run.id) await save({ ...current, notifySentAt: Date.now(), notifyNote: note });
}
// A bot cannot start a chat, so the chat id only exists after the user has
// messaged the bot. Read it back from getUpdates instead of asking for it.
async function telegramChatId(token) {
  const value = String(token || "").trim();
  if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(value)) throw Error("봇 토큰을 먼저 입력하세요. @BotFather가 준 값을 그대로 붙여넣습니다.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let data;
  try {
    const response = await fetch(`https://api.telegram.org/bot${value}/getUpdates`, { signal: controller.signal });
    data = await response.json().catch(() => null);
    if (!response.ok || data?.ok === false) throw Error(data?.description || `Telegram 응답 ${response.status}`);
  } catch (error) {
    if (error.name === "AbortError") throw Error("텔레그램 응답이 10초 안에 오지 않았습니다.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const chats = (data?.result || []).map(update => update.message?.chat || update.channel_post?.chat).filter(Boolean);
  if (!chats.length) throw Error("봇에게 온 메시지가 없습니다. 텔레그램에서 봇과의 대화를 열고 '시작'을 누른 뒤 다시 시도하세요.");
  const chat = chats[chats.length - 1];
  if (String(chat.id) === value.split(":")[0]) throw Error("봇 자신의 ID가 아니라 사용자 채팅 ID가 필요합니다. 봇과의 대화에서 '시작'을 누르세요.");
  return { chatId: String(chat.id), name: [chat.first_name, chat.last_name].filter(Boolean).join(" ") || chat.title || chat.username || "" };
}
async function testNotify(raw) {
  const notify = { ...(raw?.notify || {}), enabled: true };
  let chatId = null;
  // Filling in the chat id by hand is the most common failure, so resolve the
  // real one whenever the field is empty or still holds the bot's own id.
  if (notify.channel === "telegram" && notify.token) {
    const botId = String(notify.token).split(":")[0];
    const typed = String(notify.chatId || "").trim();
    if (!typed || typed === botId) {
      const found = await telegramChatId(notify.token);
      notify.chatId = found.chatId;
      chatId = found.chatId;
    }
  }
  const settings = C.validate({ ...raw, notify });
  const sample = { context: { date: "12/30 (수)", from: "서울", to: "부산", passengers: "성인 1명" },
    detail: { number: "1234-5678", amount: "59,800" },
    candidate: { number: "123", departure: "15:00", seat: "general", state: "seat" },
    attempt: 3, settings, endedAt: Date.now() };
  const via = await deliverNotify(settings.notify, notifyTitle(sample, "success"),
    notifyBody(sample, "success", "테스트 알림입니다. 실제 예매는 진행되지 않았습니다."));
  const where = via === "텔레그램" ? "텔레그램으로" : "ntfy로";
  return { ok: true, chatId, message: `${where} 테스트 알림을 보냈습니다.${chatId ? ` 채팅 ID ${chatId}를 자동으로 채웠습니다.` : ""}` };
}
async function end(run, phase, message, detail) {
  if (!run) return;
  pendingClick = null;
  if (run.settings.clickMode === "hammerspoon") N.call({ command: "cancel" }).catch(() => {});
  await chrome.alarms.clear("korail-next");
  await chrome.alarms.clear("korail-watchdog");
  const final = await save({ ...run, active: false, phase, nextAt: null, endedAt: Date.now(),
    detail: detail && typeof detail === "object" ? detail : run.detail || null }, message);
  if (run.tabId) chrome.tabs.sendMessage(run.tabId, { type: "STOP_RUN", runId: run.id }).catch(() => {});
  if (["success", "review", "blocked", "paused", "error"].includes(phase)) {
    await chrome.notifications.create(`korail-${run.id}`, { type: "basic", iconUrl: "icons/icon128.png", title: phase === "success" ? "코레일 예약 결과 확인" : "코레일 예매 도우미 중지", message }).catch(() => {});
  }
  if (["success", "review", "blocked"].includes(phase)) await notifyRemote(final, phase, message).catch(() => {});
  return final;
}
async function requestReload(id) {
  return serial(async () => {
    const run = await getRun();
    if (!run?.active || run.id !== id || run.phase !== "waiting" || Date.now() < run.nextAt) return false;
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    if (!tab || !isList(tab.url)) { await end(run, "review", "리스트 화면을 벗어나 반복을 중지했습니다."); return false; }
    if (run.settings.clickMode === "hammerspoon") {
      try {
        const status = await N.call({command:"status"});
        if (status.disabled || !status.accessibility) {
          await end(run, "paused", status.disabled ? "Hammerspoon 긴급 중지로 반복 조회를 중지했습니다." : "Hammerspoon 손쉬운 사용 권한을 확인하세요.");
          return false;
        }
      } catch(error) { await end(run, "paused", error.message); return false; }
    }
    // The page must respond and confirm the original query before any reload.
    const view = await chrome.tabs.sendMessage(run.tabId, { type: "INSPECT" }).catch(() => null);
    if (!view || view.terminal || !C.sameContext(run.context, view.context) || view.dialogs.length) {
      await end(run, view?.terminal?.type || "paused", view?.terminal?.message || "조회 조건 변경 또는 안내창을 확인해 반복을 중지했습니다."); return false;
    }
    await chrome.alarms.clear("korail-next");
    await save({ ...run, phase: "loading", attempt: run.attempt + 1, documentId: null, nextAt: null, updatedAt: Date.now() }, "새로고침 후 대상 열차를 확인합니다.");
    try { await chrome.tabs.reload(run.tabId); } catch { await end(await getRun(), "error", "탭을 새로고침하지 못했습니다."); }
    return true;
  });
}
function wakeAt(run) {
  chrome.alarms.create("korail-next", { when: run.nextAt });
  // Short intervals use a timer; alarms recover if Chrome suspends this worker.
  setTimeout(() => requestReload(run.id).catch(() => {}), Math.max(0, run.nextAt - Date.now()));
}
async function handle(message, sender) {
  if (message.type === "BRIDGE_STATUS") return N.call({ command: "status" });
  if (message.type === "TEST_NOTIFY") return testNotify(message.settings);
  if (message.type === "TELEGRAM_CHAT_ID") {
    const found = await telegramChatId(message.token);
    return { ok: true, chatId: found.chatId, message: `채팅 ID ${found.chatId}${found.name ? ` (${found.name})` : ""}를 찾았습니다.` };
  }
  if (message.type === "SCAN") {
    const tab = await chrome.tabs.get(message.tabId);
    if (!isList(tab.url)) throw Error("코레일 승차권 예매 리스트 탭을 열어주세요.");
    return chrome.tabs.sendMessage(tab.id, { type: "INSPECT" });
  }
  if (message.type === "WAKE") {
    const run = await getRun();
    if (sender.tab?.id !== run?.tabId || message.runId !== run?.id) return { ok: false };
    return { ok: await requestReload(run.id) };
  }
  return serial(async () => {
    let run = await getRun();
    if (message.type === "START") {
      if (run?.active) throw Error("이미 실행 중입니다. 먼저 중지하세요.");
      const settings = C.validate(message.settings);
      const tab = await chrome.tabs.get(message.tabId);
      if (!isList(tab.url)) throw Error("코레일 승차권 예매 리스트에서 시작하세요.");
      const view = await chrome.tabs.sendMessage(tab.id, { type: "INSPECT" });
      if (view.terminal) throw Error(view.terminal.message);
      if (view.dialogs.length) throw Error("열려 있는 안내창을 처리한 후 시작하세요.");
      if (!view.context.date || !view.context.from || !view.context.to || !view.context.passengers) throw Error("현재 조회 조건을 읽을 수 없습니다.");
      if (view.context.options.includes("rtYn:true")) throw Error("첫 버전은 편도 조회를 지원합니다. 왕복 체크를 해제하세요.");
      if (!view.trains.length) throw Error("열차 목록이 로딩된 후 시작하세요.");
      const queryStart = C.minutes(view.context.queryTime);
      if (!Number.isFinite(queryStart)) throw Error("코레일의 조회 시작 시각을 읽을 수 없습니다.");
      if (queryStart > C.minutes(settings.start)) throw Error("조회 시작 시각이 감시 시작 시각보다 늦습니다. 조회 시작 시각을 앞당겨주세요.");
      if (settings.clickMode === "hammerspoon") {
        const status = await N.call({ command: "status" });
        if (!status.accessibility) throw Error("Hammerspoon 손쉬운 사용 권한을 허용하세요.");
        await N.call({ command: "enable" });
      }
      run = await save({ id: crypto.randomUUID(), active: true, phase: "inspecting", tabId: tab.id, documentId: view.documentId, settings, context: view.context, attempt: 1, nextAt: null, startedAt: Date.now(), updatedAt: Date.now(), logs: [] }, "1회차를 시작합니다.");
      await chrome.storage.local.set({ settings });
      await chrome.alarms.create("korail-watchdog", { periodInMinutes: 1 });
      chrome.tabs.sendMessage(tab.id, { type: "RUN", run }).then(response => {
        if (!response?.ok) throw Error("Runner unavailable");
      }).catch(() => serial(async () => { const current = await getRun(); if (current?.active && current.id === run.id) await end(current, "error", "탭의 실행 스크립트가 준비되지 않았습니다. 잠시 후 다시 시작하세요."); }));
      return { ok: true };
    }
    if (message.type === "STOP") { await end(run, "stopped", "사용자가 중지했습니다."); return { ok: true }; }
    if (!sender.tab || !run?.active || sender.tab.id !== run.tabId) return { ok: false };
    if (message.type === "HELLO") {
      if (message.terminal) { await end(run, message.terminal.type, message.terminal.message, message.terminal.detail); return { ok: false }; }
      if (!C.sameContext(run.context, message.context)) { await end(run, "paused", "새로고침 후 조회 조건이 바뀌어 중지했습니다."); return { ok: false }; }
      if (run.phase === "loading") {
        run = await save({ ...run, phase: "inspecting", documentId: message.documentId, updatedAt: Date.now() }, `${run.attempt}회차 대상 열차를 확인합니다.`);
        return { ok: true, run };
      }
      if (message.documentId !== run.documentId) { await end(run, "review", "예상하지 못한 페이지 로딩을 확인했습니다. 예약 여부를 확인하세요."); return { ok: false }; }
      return { ok: true, run: run.phase === "inspecting" ? run : null };
    }
    if (message.runId !== run.id || message.documentId !== run.documentId) return { ok: false };
    if (message.type === "FOCUS_TARGET") {
      if (run.settings.clickMode !== "hammerspoon" || !C.sameContext(run.context, message.context)) return {ok:false};
      const status = await N.call({command:"status"});
      if (status.disabled || !status.accessibility) throw Error("긴급 중지 상태 또는 Hammerspoon 권한을 확인하세요.");
      const tab = await chrome.tabs.get(run.tabId);
      if (!isList(tab.url)) throw Error("코레일 리스트를 벗어나 활성화를 취소했습니다.");
      const view = await chrome.tabs.sendMessage(tab.id, {type:"INSPECT"});
      if (view.documentId !== run.documentId || view.terminal || view.dialogs.length || !C.sameContext(run.context, view.context)) throw Error("조회 조건 또는 안내창이 변경되어 활성화를 취소했습니다.");
      if (message.purpose === "seat") {
        const c = run.candidate;
        if (run.phase !== "selecting" || !c || !C.candidates(view.trains, run.settings).some(x => x.train.number === c.number && x.train.departure === c.departure && x.seat === c.seat && x.state === c.state)) throw Error("예약 가능한 대상 좌석을 확인하지 못했습니다.");
      } else if (message.purpose === "more") {
        if (run.phase !== "inspecting" || !view.moreAvailable || C.candidates(view.trains, run.settings).length || view.trains.some(t => C.minutes(t.departure)>C.minutes(run.settings.end))) return {ok:false};
      } else return {ok:false};
      pendingClick = null;
      await chrome.tabs.update(tab.id, {active:true});
      let window = await chrome.windows.get(tab.windowId);
      await chrome.windows.update(tab.windowId, window.state === "minimized" ? {state:"normal",focused:true} : {focused:true});
      window = await chrome.windows.get(tab.windowId);
      await N.call({command:"activate",url:tab.url,window:{left:window.left,top:window.top,width:window.width,height:window.height}});
      // macOS activation can settle after activate()/focus() returns.
      for (let i=0;i<15;i++) {
        const ready = await N.call({command:"status"});
        if (ready.disabled || !ready.accessibility) throw Error("Chrome 활성화 중 긴급 중지 또는 권한 변경을 확인했습니다.");
        const target = await chrome.tabs.get(run.tabId);
        const focused = await chrome.windows.get(tab.windowId);
        if (target.url !== tab.url || !target.active) throw Error("활성화 중 대상 탭이 변경되었습니다.");
        if (ready.foreground && focused.focused) return {ok:true};
        await new Promise(resolve => setTimeout(resolve,100));
      }
      throw Error("Chrome 창 활성화를 확인하지 못했습니다. 해당 창을 같은 데스크탑에 열어 두세요.");
    }
    if (["NATIVE_PREPARE", "NATIVE_COMMIT"].includes(message.type)) {
      if (run.settings.clickMode !== "hammerspoon" || !["inspecting", "selecting", "submitting"].includes(run.phase)) return {ok:false};
      if (!C.sameContext(run.context, message.context)) throw Error("조회 조건이 변경되어 클릭을 취소했습니다.");
      const tab = await chrome.tabs.get(run.tabId);
      const window = await chrome.windows.get(tab.windowId);
      if (!tab.active || !window.focused || !isList(tab.url)) throw Error("대상 코레일 Chrome 탭이 활성 상태가 아닙니다.");
      if (message.type === "NATIVE_PREPARE") {
        const a = message.action;
        if (!a || typeof a.id !== "string" || a.id.length > 80 || !["seat", "book", "confirm", "more", "hide"].includes(a.purpose)) throw Error("잘못된 클릭 요청입니다.");
        if (a.url !== tab.url || !Number.isFinite(a.point?.x) || !Number.isFinite(a.point?.y)
          || !Number.isFinite(a.viewport?.width) || !Number.isFinite(a.viewport?.height)) throw Error("클릭 위치를 확인할 수 없습니다.");
        if (a.metrics && (!Number.isFinite(a.metrics.innerWidth) || !Number.isFinite(a.metrics.innerHeight)
          || !Number.isFinite(a.metrics.outerWidth) || !Number.isFinite(a.metrics.outerHeight))) throw Error("화면 크기 정보를 확인할 수 없습니다.");
        const result = await N.call({command:"prepare", id:a.id, url:tab.url, point:a.point, viewport:a.viewport, metrics:a.metrics,
          window:{left:window.left, top:window.top, width:window.width, height:window.height}});
        pendingClick = {id:a.id, runId:run.id, documentId:run.documentId, at:Date.now()};
        return result;
      }
      if (!pendingClick || pendingClick.id !== message.id || pendingClick.runId !== run.id
        || pendingClick.documentId !== run.documentId || Date.now()-pendingClick.at > 2500) throw Error("클릭 준비가 만료되었습니다.");
      pendingClick = null;
      return N.call({command:"commit", id:message.id});
    }
    if (message.type === "STEP") {
      if (!C.sameContext(run.context, message.context)) { await end(run, "paused", "조회 조건이 변경되어 중지했습니다."); return { ok: false }; }
      if (!["inspecting", "selecting", "submitting"].includes(message.phase)) return { ok: false };
      if (!["inspecting", "selecting", "submitting"].includes(run.phase)) return { ok: false };
      await save({ ...run, phase: message.phase, updatedAt: Date.now(), candidate: message.candidate || run.candidate }, message.message);
      return { ok: true };
    }
    if (message.type === "END") {
      if (!["success", "review", "paused", "blocked", "error"].includes(message.phase)) return { ok: false };
      await end(run, message.phase, message.message, message.detail); return { ok: true };
    }
    if (message.type === "CYCLE_DONE") {
      if (run.phase !== "inspecting") return { ok: false };
      if (run.settings.attempts > 0 && run.attempt >= run.settings.attempts) { await end(run, "exhausted", `${run.attempt}회 검사를 완료했습니다. 예약 가능한 좌석을 확보하지 못했습니다.`); return { ok: true }; }
      run = await save({ ...run, phase: "waiting", nextAt: Date.now() + run.settings.interval * 1000, updatedAt: Date.now() }, message.message || "대상 검사 완료. 다음 새로고침을 기다립니다.");
      wakeAt(run); return { ok: true, nextAt: run.nextAt };
    }
    return { ok: false };
  });
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // UI-only commands are not accepted from a web content script.
  if (["START", "STOP", "SCAN", "BRIDGE_STATUS", "TEST_NOTIFY", "TELEGRAM_CHAT_ID"].includes(message.type) && sender.tab) { reply({ ok: false }); return; }
  handle(message, sender).then(reply, error => reply({ ok: false, error: error.message }));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === "korail-next") getRun().then(run => { if (run) return requestReload(run.id); }).catch(() => {});
  if (alarm.name === "korail-watchdog") serial(async () => {
    const run = await getRun();
    if (run?.active && run.phase !== "waiting" && Date.now() - run.updatedAt > 90000) await end(run, "error", "화면 응답이 오래 없어 중지했습니다. 예약 여부와 탭을 확인하세요.");
  }).catch(() => {});
});
chrome.tabs.onRemoved.addListener(id => serial(async () => { const run = await getRun(); if (run?.active && run.tabId === id) await end(run, "stopped", "대상 탭이 닫혀 중지했습니다."); }));
chrome.tabs.onUpdated.addListener((id, change) => {
  if (!change.url) return;
  serial(async () => {
    const run = await getRun();
    if (!run?.active || run.tabId !== id || isList(change.url)) return;
    if (run.phase !== "submitting") await end(run, "review", "리스트 화면을 벗어나 중지했습니다.");
  }).catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }));
chrome.runtime.onStartup.addListener(() => serial(async () => { const run = await getRun(); if (run?.active) await end(run, "stopped", "브라우저가 다시 시작되어 실행을 중지했습니다."); }));
chrome.notifications.onClicked.addListener(async id => {
  if (!id.startsWith("korail-")) return;
  const run = await getRun();
  if (run?.tabId) { const tab = await chrome.tabs.update(run.tabId, { active: true }).catch(() => null); if (tab) await chrome.windows.update(tab.windowId, { focused: true }); }
});
