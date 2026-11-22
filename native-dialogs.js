// Runs in the page's MAIN world; only known seat notices/failures are accepted
// during an explicitly armed selection. Unknown dialogs keep normal behavior.
(() => {
  "use strict";
  let armed = null;
  const originals = { alert: window.alert.bind(window), confirm: window.confirm.bind(window) };
  const kind = raw => {
    const t = String(raw);
    if (/자동화|비정상.*요청|차단|접속.*제한|-8002|captcha|캡차|보안문자|접속.*대기|대기열/i.test(t)) return "block";
    if (/로그인|인증.*필요|세션.*만료/.test(t)) return "login";
    if (/매진|잔여.*없|잔여.*부족|예약.*불가|예매.*불가|좌석.*없|좌석.*부족|이미.*판매|이미.*예약/.test(t)) return "retry";
    if (/KTX-산천/.test(t) && /2개 편성/.test(t) && /열차번호와 해당호차/.test(t)) return "notice";
    if (/(입석|병합|구간.*좌석|좌석.*구간)/.test(t) && /(안내|동의|확인|이용|구간|예약|예매)/.test(t)) return "notice";
    return "unknown";
  };
  window.addEventListener("korail-macro-arm", event => {
    try { const d = JSON.parse(event.detail); armed = d.enabled ? { id: d.id, until: Date.now() + 30000 } : null; } catch { /* Ignore unrelated events. */ }
  });
  for (const type of ["alert", "confirm"]) {
    window[type] = function (message) {
      if (!armed || Date.now() > armed.until) return originals[type](message);
      const category = kind(message), id = armed.id;
      window.dispatchEvent(new CustomEvent("korail-macro-native", { detail: JSON.stringify({ id, kind: category, text: String(message), type }) }));
      if (category === "notice" || category === "retry") return type === "confirm" ? true : undefined;
      armed = null;
      return originals[type](message);
    };
  }
})();
