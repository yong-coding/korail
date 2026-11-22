#!/usr/bin/python3
"""Native Messaging dispatcher for Hammerspoon mouse requests.

Every request is answered with one JSON object. Notification delivery does not
use this host; the extension calls the ntfy/Telegram HTTP API directly.
"""
import base64
import json
import struct
import subprocess
import sys
from pathlib import Path

HOST = "com.korail.helper.hammerspoon"
EXTENSION_ID = "ihcdipjijoajjgiihmfgpolkgngndmih"
CLI = "/Applications/Hammerspoon.app/Contents/Frameworks/hs/hs"
LIMIT = 65536
COMMANDS = ("status", "enable", "activate", "prepare", "commit", "cancel")


def exact_read(stream, size):
    result = b""
    while len(result) < size:
        data = stream.read(size - len(result))
        if not data:
            raise ValueError("Incomplete native message")
        result += data
    return result


def dispatch(message):
    if not isinstance(message, dict) or message.get("command") not in COMMANDS:
        raise ValueError("지원하지 않는 요청")
    if not Path(CLI).is_file():
        raise ValueError("Hammerspoon을 설치하세요.")
    payload = base64.b64encode(json.dumps(message, ensure_ascii=False).encode()).decode("ascii")
    # Payload is base64; no user text is interpolated as executable Lua or shell code.
    lua = 'if not korailBridge then return hs.json.encode({ok=false,error="Hammerspoon 콘솔에서 hs.reload()를 실행하세요."}) end; return hs.json.encode(korailBridge.dispatch(hs.json.decode(hs.base64.decode("' + payload + '"))))'
    # Chrome leaves the native host's stdin open for additional framed messages.
    # The hs CLI reads a piped stdin as Lua input even with -c, so it must not
    # inherit Chrome's stream or wait for EOF after evaluating the command.
    try:
        result = subprocess.run([CLI, "-q", "-t", "4", "-c", lua], stdin=subprocess.DEVNULL,
                                capture_output=True, text=True, timeout=6)
    except subprocess.TimeoutExpired:
        timeout_text = "Hammerspoon 응답 시간이 초과되었습니다. 앱 상태를 확인하고 연결 확인을 다시 누르세요."
        if message["command"] == "commit":
            timeout_text = "Hammerspoon 클릭 응답 시간이 초과되었습니다. 실행을 중지했습니다. 클릭 여부와 예약내역을 확인하세요."
        raise ValueError(timeout_text) from None
    if result.returncode:
        raise ValueError("Hammerspoon 연결 실패. 앱을 실행하고 콘솔에서 hs.reload()를 실행하세요.")
    for line in reversed(result.stdout.splitlines()):
        try:
            value = json.loads(line)
            if isinstance(value, dict) and "ok" in value:
                return value
        except json.JSONDecodeError:
            pass
    raise ValueError("Hammerspoon 응답을 읽지 못했습니다.")


def main():
    try:
        if len(sys.argv) < 2 or sys.argv[1].rstrip("/") != "chrome-extension://" + EXTENSION_ID:
            raise ValueError("허용되지 않은 확장프로그램")
        header = exact_read(sys.stdin.buffer, 4)
        length = struct.unpack("<I", header)[0]
        if not 0 < length <= LIMIT:
            raise ValueError("Native message too large")
        message = json.loads(exact_read(sys.stdin.buffer, length))
        response = dispatch(message)
    except Exception as error:
        response = {"ok": False, "error": str(error)}
    data = json.dumps(response, ensure_ascii=False).encode()
    sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
