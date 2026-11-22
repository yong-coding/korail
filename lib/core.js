(function (root) {
  "use strict";
  const normalize = value => String(value ?? "").replace(/\s+/g, " ").trim();
  const minutes = value => {
    const match = /^(\d{2}):(\d{2})$/.exec(value || "");
    if (!match || +match[1] > 23 || +match[2] > 59) return NaN;
    return +match[1] * 60 + +match[2];
  };
  const defaults = { attempts: 100, interval: 5, start: "15:00", end: "15:59", seat: "both", priority: "general", mixed: true, trainKeys: [], clickMode: "hammerspoon",
    notify: { enabled: false, channel: "ntfy", topic: "", token: "", chatId: "", phases: ["success", "review", "blocked"] } };
  const notifyPhases = ["success", "review", "blocked", "paused", "error"];
  const TOPIC = /^[A-Za-z0-9_-]{6,64}$/;
  const BOT_TOKEN = /^\d{6,}:[A-Za-z0-9_-]{20,}$/;
  const CHAT_ID = /^(?:-?\d{3,}|@[A-Za-z0-9_]{4,})$/;
  function randomTopic() {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return "korail-" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  }
  function validate(raw = {}) {
    const s = { ...defaults, ...raw };
    s.attempts = s.attempts == null || String(s.attempts).trim() === "" ? NaN : Number(s.attempts); s.interval = Number(s.interval);
    if (!Number.isInteger(s.attempts) || s.attempts < 0 || s.attempts > 10000) throw Error("실행 횟수는 0(무제한) 또는 1~10,000회 정수로 입력하세요.");
    if (!Number.isFinite(s.interval) || s.interval < 1 || s.interval > 3600) throw Error("실행 텀은 1~3,600초로 입력하세요.");
    if (!Number.isFinite(minutes(s.start)) || !Number.isFinite(minutes(s.end)) || minutes(s.start) > minutes(s.end)) throw Error("같은 날의 출발 시간대를 올바르게 입력하세요.");
    if (!["both", "general", "special"].includes(s.seat) || !["general", "special"].includes(s.priority)) throw Error("좌석 종류를 확인하세요.");
    if (!["dom", "hammerspoon"].includes(s.clickMode)) throw Error("클릭 방식을 확인하세요.");
    s.mixed = s.mixed === true;
    if (!Array.isArray(s.trainKeys) || s.trainKeys.some(k => typeof k !== "string")) throw Error("대상 열차를 확인하세요.");
    s.notify = { ...defaults.notify, ...(raw.notify && typeof raw.notify === "object" ? raw.notify : {}) };
    s.notify.enabled = s.notify.enabled === true;
    s.notify.channel = ["ntfy", "telegram"].includes(s.notify.channel) ? s.notify.channel : "ntfy";
    s.notify.topic = String(s.notify.topic || "").trim();
    s.notify.token = String(s.notify.token || "").trim();
    s.notify.chatId = String(s.notify.chatId || "").trim();
    s.notify.phases = (Array.isArray(s.notify.phases) ? s.notify.phases : defaults.notify.phases).filter(p => notifyPhases.includes(p));
    if (!s.notify.phases.length) s.notify.phases = defaults.notify.phases;
    if (s.notify.enabled) {
      if (s.notify.channel === "telegram") {
        if (!BOT_TOKEN.test(s.notify.token)) throw Error("텔레그램 봇 토큰을 확인하세요. @BotFather가 준 값을 그대로 붙여넣습니다.");
        if (!CHAT_ID.test(s.notify.chatId)) throw Error("텔레그램 채팅 ID를 확인하세요. 숫자 또는 @채널명입니다.");
      } else if (!TOPIC.test(s.notify.topic)) {
        throw Error("알림 주제는 영문·숫자·-·_ 6~64자입니다. '새로 만들기'를 눌러 자동 생성할 수 있습니다.");
      }
    }
    delete s.mail;
    return s;
  }
  function seatState(text) {
    const t = normalize(text).replace(/\s/g, "");
    if (/매진(?!임박)|운행없음/.test(t)) return "sold";
    if (/입석\+좌석/.test(t)) return "mixed";
    if (/예약대기/.test(t)) return "wait";
    if (/일반실|특실|특석|우등실/.test(t) && /[\d,]+원/.test(t)) return "seat";
    // A class alone never makes an empty or stale cell bookable.
    return "unknown";
  }
  function trainInfo(text, number, type = "") {
    const t = normalize(text);
    const m = /([^→]+)\s*→\s*([^()]+)\((\d{2}:\d{2})\s*~\s*(\d{2}:\d{2})\)/.exec(t);
    if (!m || !/^\d+$/.test(normalize(number))) return null;
    const info = { number: normalize(number), type: normalize(type), from: normalize(m[1]), to: normalize(m[2]), departure: m[3], arrival: m[4] };
    info.key = `${info.number}|${info.departure}|${info.from}|${info.to}`;
    return info;
  }
  function inRange(train, settings) {
    const n = minutes(train.departure);
    return n >= minutes(settings.start) && n <= minutes(settings.end) && (!settings.trainKeys.length || settings.trainKeys.includes(train.key));
  }
  function candidates(trains, settings) {
    const order = settings.seat === "both" ? [settings.priority, settings.priority === "general" ? "special" : "general"] : [settings.seat];
    return trains.filter(t => inRange(t, settings)).sort((a, b) => minutes(a.departure) - minutes(b.departure)).flatMap(train => order.filter(seat => train[seat]?.state === "seat" || (settings.mixed && train[seat]?.state === "mixed")).map(seat => ({ train, seat, state: train[seat].state })));
  }
  function dialogKind(text) {
    const t = normalize(text);
    if (/자동화|비정상.*요청|차단|접속.*제한|-8002|captcha|캡차|보안문자|접속.*대기|대기열/i.test(t)) return "block";
    if (/로그인|인증.*필요|세션.*만료/.test(t)) return "login";
    if (/매진|잔여.*없|잔여.*부족|예약.*불가|예매.*불가|좌석.*없|좌석.*부족|이미.*판매|이미.*예약/.test(t)) return "retry";
    if (/KTX-산천/.test(t) && /2개 편성/.test(t) && /열차번호와 해당호차/.test(t)) return "notice";
    if (/(입석|병합|구간.*좌석|좌석.*구간)/.test(t) && /(안내|동의|확인|이용|구간|예약|예매)/.test(t)) return "notice";
    return "unknown";
  }
  function sameContext(a, b) {
    return ["date", "from", "to", "passengers", "options"].every(k => !!a?.[k] && a[k] === b?.[k]);
  }
  root.KorailCore = { normalize, minutes, defaults, validate, randomTopic, seatState, trainInfo, inRange, candidates, dialogKind, sameContext };
})(globalThis);
