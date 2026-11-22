(function (root) {
  "use strict";
  const C = root.KorailCore;
  const visible = e => !!e && !e.hidden && getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden" && !!e.getClientRects().length;
  const text = e => C.normalize(e?.innerText || e?.textContent);
  function trains(doc = document) {
    return Array.from(doc.querySelectorAll("li.tckList")).map(row => {
      const info = C.trainInfo(text(row.querySelector(".data_box h3")), text(row.querySelector(".num")), text(row.querySelector(".flag_wrap .blind")));
      if (!info) return null;
      const cells = Array.from(row.querySelectorAll(".tck_inner > .price_box"));
      if (cells.length !== 2) return null;
      return { ...info, general: { text: text(cells[0]), state: C.seatState(text(cells[0])) }, special: { text: text(cells[1]), state: C.seatState(text(cells[1])) } };
    }).filter(Boolean);
  }
  function rowFor(key) {
    return Array.from(document.querySelectorAll("li.tckList")).find(row => C.trainInfo(text(row.querySelector(".data_box h3")), text(row.querySelector(".num")))?.key === key);
  }
  function context() {
    const queryDate = C.normalize(document.querySelector("#startDate")?.value);
    const date = queryDate.match(/\d{4}-\d{2}-\d{2}/)?.[0] || "";
    const first = trains()[0];
    const from = C.normalize(document.querySelector("#labelstart")?.value || document.querySelector('input[name="txtGoStart"]')?.value || first?.from);
    const to = C.normalize(document.querySelector("#labelend")?.value || document.querySelector('input[name="txtGoEnd"]')?.value || first?.to);
    const passengers = C.normalize(document.querySelector("#labelple")?.value || "");
    const checks = ["rtYn", "adjStnScdlOfrFlg", "adjStnScdlOfrFlg2"].map(id => `${id}:${!!document.getElementById(id)?.checked}`);
    const options = checks.concat(`queryDate:${queryDate}`).concat(Array.from(document.querySelectorAll('select, input[type="radio"]:checked')).map(e => `${e.name || e.id}:${e.value}`)).concat(Array.from(document.querySelectorAll('.tab_button button[aria-pressed="true"], .train_list button.on, .train_list button.active, .train_type .on, .train_type .active')).map(text)).concat(Array.from(document.querySelectorAll('a[title="좌석속성"], a[title="여정경로"]')).map(text)).join("|");
    const queryTime = queryDate.match(/\b(\d{2}:\d{2})\b/)?.[1] || "";
    return { date, from, to, passengers, options, queryTime };
  }
  function dialogs() {
    return Array.from(document.querySelectorAll('[role="dialog"], .ReactModal__Content, .layerWrap')).filter(visible).filter((e, i, all) => !all.some(other => other !== e && other.contains(e))).map(el => ({ el, text: text(el), kind: C.dialogKind(text(el)) }));
  }
  function confirmButton(dialog) {
    return Array.from(dialog.querySelectorAll("button, a")).find(e => visible(e) && !e.disabled && /^(확인|동의|예)$/.test(text(e)));
  }
  function more() {
    return Array.from(document.querySelectorAll("a.page_group, button.page_group, a, button")).find(e => visible(e) && text(e) === "더보기" && !e.disabled);
  }
  function dock() { return Array.from(document.querySelectorAll(".ticket_reserv")).find(visible); }
  function bookButton(panel, mixed) {
    if (!panel) return null;
    return Array.from(panel.querySelectorAll(".reservbtnWrap button")).find(e => visible(e) && !e.disabled && e.getAttribute("aria-disabled") !== "true" && (mixed ? /^입석\s*\+\s*좌석\s*예매$/.test(text(e)) : /^(예매|예매하기|승차권 예매)$/.test(text(e))));
  }
  function seatMatches(panel, seat) {
    const label = text(panel?.querySelector(".reserv_first"));
    return seat === "general" ? /일반실|일반석/.test(label) : /특실|특석|우등실/.test(label);
  }
  function reservation() {
    const body = text(document.body);
    const number = /예약\s*번호[^\d]{0,24}([0-9][0-9-]{5,})/.exec(body)?.[1] || "";
    const deadline = /결제\s*(?:기한|마감|기일)[^\d]{0,20}((?:[0-9]{4}[-./])?[0-9]{1,2}[-./][0-9]{1,2}(?:\s*\([^)]{1,8}\))?(?:\s*[0-9]{1,2}:[0-9]{2})?|(?:[0-9]{4}년\s*)?[0-9]{1,2}월\s*[0-9]{1,2}일(?:\s*[0-9]{1,2}시(?:\s*[0-9]{1,2}분)?)?)/.exec(body)?.[1] || "";
    const amount = /결제\s*금액[^\d]{0,24}([0-9,]{3,})\s*원/.exec(body)?.[1] || "";
    return { number, deadline, amount };
  }
  function terminal() {
    const body = document.body?.innerText || "";
    if (/자동화된 요청|CODE\s*:\s*-8002|비정상적인 접근|보안문자|캡차/.test(body)) return { type: "blocked", message: "코레일 차단 또는 보안 확인이 표시되어 중지했습니다." };
    if (/\/login(?:\/|$)/i.test(location.pathname)) return { type: "paused", message: "로그인이 필요합니다. 로그인 후 리스트에서 다시 시작하세요." };
    // Positive reservation proof is required; a URL change alone is not success.
    if (/\/ticket\/reservation\/detail(?:\/|$)/.test(location.pathname) && /예약번호|예약 번호/.test(body) && /결제기한|결제 기한|결제하기|결제대기|결제 대기/.test(body)) return { type: "success", message: "예약 결과와 결제 대기 화면을 확인했습니다. 결제를 진행하세요.", detail: reservation() };
    if (!/^\/ticket\/search\/list\/?$/.test(location.pathname)) return { type: "review", message: "다음 화면으로 이동했습니다. 예약 결과를 확인하세요." };
    return null;
  }
  root.KorailDOM = { visible, text, trains, rowFor, context, dialogs, confirmButton, more, dock, bookButton, seatMatches, reservation, terminal };
})(globalThis);
