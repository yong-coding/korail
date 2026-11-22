(() => {
  "use strict";
  if (globalThis.__korailMacroLoaded) return;
  globalThis.__korailMacroLoaded = true;
  const C = KorailCore, D = KorailDOM, documentId = crypto.randomUUID();
  let current = null, busy = false, stopped = false, nativeEvent = null, wakeTimer = null, currentPhase = "inspecting";
  let expectedMouse = null;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  function waitForPageUpdate(timeout) {
    return new Promise(resolve => {
      const observer = new MutationObserver(finish);
      const timer = setTimeout(finish, timeout);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
      function finish() {
        observer.disconnect();
        clearTimeout(timer);
        resolve();
      }
    });
  }
  function nextPaint() {
    return new Promise(resolve => {
      const frame = requestAnimationFrame(finish);
      const timer = setTimeout(finish, 100);
      function finish() {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        resolve();
      }
    });
  }
  const send = message => chrome.runtime.sendMessage({ ...message, documentId, runId: current?.id });
  function arm(enabled) { window.dispatchEvent(new CustomEvent("korail-macro-arm", { detail: JSON.stringify({ enabled, id: current?.id }) })); }
  // A manual selection during automation invalidates the dock's identity.
  // Script-generated clicks are untrusted and do not trigger this guard.
  document.addEventListener("click", event => {
    if (!event.isTrusted || !current || stopped) return;
    if (expectedMouse && expectedMouse.element.contains(event.target) && Date.now() < expectedMouse.until) {
      expectedMouse.clicked = true;
      return;
    }
    if (!event.target.closest?.('li.tckList, .ticket_reserv, .reserv_wrapbtn, #dateinput__box, .selectAreaWrap, .tab_button, a[title="좌석속성"], a[title="여정경로"]')) return;
    stopped = true; clearTimeout(wakeTimer); arm(false);
    send({ type: "END", phase: "paused", message: "사용자가 조회 조건 또는 좌석 영역을 조작하여 자동 실행을 중지했습니다." }).catch(() => {});
  }, true);
  window.addEventListener("korail-macro-native", e => {
    try { const d = JSON.parse(e.detail); if (busy && d.id === current?.id) nativeEvent = d; } catch { /* Not our event. */ }
  });
  const inspect = () => ({ documentId, context: D.context(), trains: D.trains(), moreAvailable:!!D.more(), terminal: D.terminal(), dialogs: D.dialogs().map(d => ({ text: d.text, kind: d.kind })) });
  async function check() {
    if (stopped || !current) throw Error("STOPPED");
    const terminal = D.terminal();
    if (terminal) throw Object.assign(Error(terminal.message), { phase: terminal.type });
    if (!C.sameContext(current.context, D.context())) throw Object.assign(Error("조회 조건이 변경되어 중지했습니다."), { phase: "paused" });
  }
  async function step(phase, message, candidate) {
    await check();
    const response = await send({ type: "STEP", phase, message, candidate, context: D.context() });
    if (!response?.ok) throw Error("STOPPED");
    currentPhase = phase;
    await check();
  }
  async function click(element, purpose) {
    await check();
    if (current.settings.clickMode !== "hammerspoon") { element.click(); return; }
    if (purpose === "more") await focusTarget("more");
    if (!element?.isConnected || !D.visible(element) || element.disabled) throw Error("클릭 대상이 사라졌습니다.");
    element.scrollIntoView({block:"center", behavior:"instant"});
    await nextPaint();
    await check();
    // Start is clicked in the side panel, which can hold focus. The background
    // and native helper verify the active tab/window before the OS click.
    if (document.visibilityState !== "visible") throw Object.assign(Error("코레일 Chrome 탭이 활성 상태가 아닙니다."), {phase:"paused"});
    const pointFor = () => {
      if (element.disabled || element.getAttribute("aria-disabled") === "true") throw Error("클릭 대상이 비활성화되었습니다.");
      const rect = element.getBoundingClientRect();
      if (!element.isConnected || rect.width < 1 || rect.height < 1) throw Error("버튼 위치를 읽지 못했습니다.");
      const x = Math.min(rect.right, window.innerWidth)-Math.max(rect.left, 0);
      const y = Math.min(rect.bottom, window.innerHeight)-Math.max(rect.top, 0);
      if (x < 1 || y < 1) throw Error("클릭 대상이 화면 밖에 있습니다.");
      const p = {x:Math.max(rect.left,0)+x/2, y:Math.max(rect.top,0)+y/2};
      const hit = document.elementFromPoint(p.x, p.y);
      if (!hit || !element.contains(hit)) throw Error("다른 요소가 클릭 대상을 가리고 있습니다.");
      return p;
    };
    let point = pointFor();
    const label = D.text(element);
    const settleBy = Date.now() + 500;
    while (true) {
      await nextPaint();
      await check();
      const fresh = pointFor();
      if (Math.abs(point.x - fresh.x) <= 1 && Math.abs(point.y - fresh.y) <= 1 && D.text(element) === label) {
        point = fresh;
        break;
      }
      if (Date.now() >= settleBy) throw Error("클릭 대상의 위치가 안정되지 않았습니다.");
      point = fresh;
    }
    const id = crypto.randomUUID();
    // The native helper maps CSS pixels to screen points with these numbers, so
    // they must be read at the same moment as the viewport size.
    const action = {id, purpose, point, url:location.href,
      viewport:{width:window.innerWidth,height:window.innerHeight},
      metrics:{innerWidth:window.innerWidth,innerHeight:window.innerHeight,
        outerWidth:window.outerWidth,outerHeight:window.outerHeight,
        screenX:window.screenX,screenY:window.screenY,dpr:window.devicePixelRatio}};
    const prepared = await send({type:"NATIVE_PREPARE", action, context:D.context()});
    if (!prepared?.ok) throw Object.assign(Error(prepared?.error || "Hammerspoon 클릭 준비 실패"), {phase:"paused"});
    await check();
    const fresh = pointFor();
    if (Math.abs(point.x-fresh.x)>1 || Math.abs(point.y-fresh.y)>1 || D.text(element)!==label
      || window.innerWidth!==action.viewport.width || window.innerHeight!==action.viewport.height) throw Error("클릭 준비 중 버튼 위치가 변경되었습니다.");
    expectedMouse = {element, until:Date.now()+6500, clicked:false};
    try {
      const result = await send({type:"NATIVE_COMMIT", id, context:D.context()});
      if (!result?.ok) throw Object.assign(Error(result?.error || "Hammerspoon 클릭 실패"), {phase:"paused"});
      // The helper sends mouse down/up synchronously; wait briefly for the DOM event.
      for (let i=0;i<10 && !expectedMouse.clicked && !stopped;i++) await pause(50);
      if (stopped) throw Error("STOPPED");
      if (!expectedMouse.clicked && element.isConnected && /^\/ticket\/search\/list\/?$/.test(location.pathname)) throw Object.assign(Error("마우스 입력의 대상 클릭을 확인하지 못했습니다. 화면을 확인하세요." + (result?.under?.role ? ` (클릭 지점: ${result.under.role})` : "")), {phase:"review"});
    } finally { expectedMouse = null; }
  }
  async function focusTarget(purpose) {
    await check();
    if (current.settings.clickMode !== "hammerspoon") return;
    const result = await send({type:"FOCUS_TARGET",purpose,context:D.context()});
    if (!result?.ok) throw Object.assign(Error(result?.error || "코레일 창 활성화를 취소했습니다."),{phase:"paused"});
    await waitUntil(() => document.visibilityState === "visible", 4000);
    await check();
  }
  async function waitUntil(predicate, timeout = 12000) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (stopped) throw Error("STOPPED");
      await check();
      const result = predicate();
      if (result) return result;
      await waitForPageUpdate(150);
    }
    throw Error("화면 응답을 기다리다 시간이 초과되었습니다.");
  }
  async function handleDialogs() {
    if (nativeEvent) {
      const event = nativeEvent; nativeEvent = null;
      if (["block", "login", "unknown"].includes(event.kind)) throw Object.assign(Error(`안내창을 확인하세요: ${event.text}`), { phase: event.kind === "block" ? "blocked" : "paused" });
      if (event.kind === "retry") return "retry";
    }
    for (const dialog of D.dialogs()) {
      if (!["notice", "retry"].includes(dialog.kind)) throw Object.assign(Error(`안내창을 확인하세요: ${dialog.text.slice(0,400)}`), { phase: dialog.kind === "block" ? "blocked" : "paused" });
      const button = D.confirmButton(dialog.el);
      if (!button) throw Object.assign(Error("안내창의 확인 버튼을 찾지 못했습니다."), { phase: "paused" });
      await step(currentPhase, `안내 확인: ${dialog.text.slice(0,160)}`);
      await click(button, "confirm");
      await waitUntil(() => !dialog.el.isConnected || !D.visible(dialog.el));
      if (dialog.kind === "retry") return "retry";
    }
    return "ok";
  }
  async function expand() {
    let count = 0;
    while (count++ < 60) {
      await check();
      if (D.dialogs().length) throw Object.assign(Error(`조회 안내창: ${D.dialogs()[0].text.slice(0,400)}`), { phase: D.dialogs()[0].kind === "block" ? "blocked" : "paused" });
      const trains = D.trains();
      // Book an available loaded candidate before additional mouse-based queries.
      if (current.settings.clickMode === "hammerspoon" && C.candidates(trains,current.settings).length) return;
      // Fetch beyond the end time so equal-time trains on the next batch are included.
      if (trains.some(t => C.minutes(t.departure) > C.minutes(current.settings.end))) return;
      const button = D.more();
      if (!button) return;
      const before = trains.length;
      await step("inspecting", "더보기로 대상 시간대의 열차를 불러옵니다.");
      await click(button, "more");
      const until = Date.now() + 12000;
      let increased = false;
      while (Date.now() < until) {
        await check();
        if (D.dialogs().length) throw Object.assign(Error(`조회 안내창: ${D.dialogs()[0].text.slice(0,400)}`), { phase: D.dialogs()[0].kind === "block" ? "blocked" : "paused" });
        if (D.trains().length > before) { increased = true; break; }
        if (!D.more()) return;
        if (/더 이상.*열차|조회.*완료/.test(document.body.innerText)) return;
        await pause(200);
      }
      if (!increased) throw Object.assign(Error("더보기 결과를 확인할 수 없습니다. 목록을 확인하세요."), { phase: "paused" });
    }
    throw Error("대상 시간대까지 열차를 불러오지 못했습니다.");
  }
  async function select(candidate) {
    const { train, seat, state } = candidate;
    const descriptor = { number: train.number, departure: train.departure, seat, state };
    await step("selecting", `${train.number} · ${train.departure} · ${seat === "general" ? "일반실" : "특실"} ${state === "mixed" ? "입석+좌석" : "좌석"} 선택`, descriptor);
    await focusTarget("seat");
    // Close the previous dock first; its reappearance then proves a fresh selection.
    if (D.dock()) {
      const hide = Array.from(document.querySelectorAll("button.reserv_btn")).find(D.visible);
      if (!hide) throw Object.assign(Error("이전 예매 영역을 닫지 못했습니다."), { phase: "paused" });
      await click(hide, "hide");
      await waitUntil(() => !D.dock(), 4000);
    }
    const row = D.rowFor(train.key);
    const cell = row?.querySelectorAll(".tck_inner > .price_box")[seat === "general" ? 0 : 1];
    if (!cell || C.seatState(D.text(cell)) !== state) return "retry";
    const anchor = cell.querySelector("a");
    if (!anchor) throw Error("좌석 선택 버튼을 찾지 못했습니다.");
    row.scrollIntoView({ block: "center", behavior: "instant" });
    nativeEvent = null; arm(true);
    await check();
    await click(anchor, "seat");
    let panel;
    const until = Date.now() + 12000;
    while (Date.now() < until) {
      await check();
      if (await handleDialogs() === "retry") { arm(false); return "retry"; }
      panel = D.dock();
      if (panel && D.seatMatches(panel, seat) && D.bookButton(panel, state === "mixed")) break;
      panel = null;
      await waitForPageUpdate(150);
    }
    if (!panel) throw Object.assign(Error("선택한 좌석의 하단 예매 버튼을 확인하지 못했습니다."), { phase: "paused" });
    await step("submitting", `${train.number} · ${train.departure} 하단 ${state === "mixed" ? "입석+좌석 예매" : "예매"} 클릭`, descriptor);
    if (await handleDialogs() === "retry") return "retry";
    const freshPanel = D.dock();
    const button = D.seatMatches(freshPanel, seat) && D.bookButton(freshPanel, state === "mixed");
    if (!button) throw Object.assign(Error("예매 버튼이 변경되었습니다. 화면을 확인하세요."), { phase: "paused" });
    // Commit to one submission. Reloading is locked in the background until proven failure.
    arm(true);
    await click(button, "book");
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline) {
      if (stopped) throw Error("STOPPED");
      const terminal = D.terminal();
      if (terminal) { await send({ type: "END", phase: terminal.type, message: terminal.message, detail: terminal.detail }); return "ended"; }
      if (await handleDialogs() === "retry") { arm(false); return "retry"; }
      await waitForPageUpdate(200);
    }
    throw Object.assign(Error("예매 요청의 결과가 확인되지 않았습니다. 중복 예매를 막기 위해 중지합니다. 예약내역을 확인하세요."), { phase: "review" });
  }
  async function run(data) {
    if (busy || !data?.active) return;
    current = data; busy = true; stopped = false;
    try {
      await check();
      await waitUntil(() => D.trains().length || D.dialogs().length, 20000);
      await expand();
      await step("inspecting", "대상 열차의 좌석 상태를 검사합니다.");
      const trains = D.trains();
      const targets = trains.filter(t => C.inRange(t, current.settings));
      const choices = C.candidates(trains, current.settings);
      for (const candidate of choices) {
        if (await select(candidate) === "ended") return;
        arm(false);
        await step("inspecting", `${candidate.train.number} 좌석을 확보하지 못해 다음 후보를 확인합니다.`);
      }
      await step("inspecting", targets.length ? `${targets.length}편 검사 완료. 예약 가능한 좌석이 없습니다.` : "설정에 해당하는 열차가 없습니다.");
      const response = await send({ type: "CYCLE_DONE", message: `${targets.length}편 검사 완료. 다음 조회를 기다립니다.` });
      if (response?.nextAt) wakeTimer = setTimeout(() => send({ type: "WAKE" }).catch(() => {}), Math.max(0, response.nextAt - Date.now()));
    } catch (error) {
      if (error.message !== "STOPPED" && !stopped) await send({ type: "END", phase: error.phase || "error", message: error.message }).catch(() => {});
    } finally { busy = false; arm(false); }
  }
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.type === "INSPECT") { reply(inspect()); return; }
    if (message.type === "STOP_RUN" && message.runId === current?.id) { stopped = true; clearTimeout(wakeTimer); arm(false); reply({ ok: true }); return; }
    if (message.type === "RUN") { if (busy) { reply({ ok: false }); return; } run(message.run); reply({ ok: true }); }
  });
  async function hello() {
    // Hydration may initially leave read-only query inputs empty after reload.
    for (let i = 0; i < 80; i++) {
      const c = D.context();
      if (D.terminal() || (c.date && c.from && c.to && c.passengers)) break;
      await pause(150);
    }
    const response = await chrome.runtime.sendMessage({ type: "HELLO", documentId, context: D.context(), terminal: D.terminal() }).catch(() => null);
    if (response?.run) run(response.run);
  }
  hello();
})();
