(function(root) {
  "use strict";
  const HOST = "com.korail.helper.hammerspoon";
  async function call(payload) {
    const response = await chrome.runtime.sendNativeMessage(HOST, payload);
    if (!response?.ok) throw Error(`마우스 연결: ${response?.error || "Hammerspoon 응답을 확인하지 못했습니다."}`);
    return response;
  }
  root.KorailNative = { call, HOST };
})(globalThis);
