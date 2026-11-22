#!/usr/bin/python3
"""Register user-local Chrome native host; preserves other Hammerspoon config."""
import argparse
import json
import re
import shutil
from datetime import datetime
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--extension-id", default="odilaplkedgmfchpdckadaljngkneomm")
args = parser.parse_args()
if not re.fullmatch("[a-p]{32}", args.extension_id):
    parser.error("Chrome 확장프로그램 ID는 a~p 32자리입니다.")
root = Path(__file__).resolve().parent.parent
host = root / "native/host.py"
config_dir = Path.home() / ".hammerspoon"
config_dir.mkdir(exist_ok=True)
target = config_dir / "korail-bridge.lua"
if target.exists():
    shutil.copy2(target, target.with_name(target.name + "." + datetime.now().strftime("%Y%m%d-%H%M%S") + ".bak"))
shutil.copy2(root / "native/bridge.lua", target)
config = config_dir / "init.lua"
text = config.read_text() if config.exists() else ""
marker = "-- BEGIN KORAIL NATIVE BRIDGE"
snippet = '''-- BEGIN KORAIL NATIVE BRIDGE
require("hs.ipc")
korailBridge = dofile(hs.configdir .. "/korail-bridge.lua")
-- END KORAIL NATIVE BRIDGE
'''
if marker not in text:
    if config.exists():
        shutil.copy2(config, config.with_name("init.lua." + datetime.now().strftime("%Y%m%d-%H%M%S") + ".bak"))
    config.write_text(text.rstrip() + "\n\n" + snippet)
# Existing manual cancel key also stops prepared native clicks.
text = config.read_text()
needle = '    report("클릭 취소")'
if 'korailBridge.emergencyStop()' not in text and needle in text:
    config.write_text(text.replace(needle, '    if korailBridge then korailBridge.emergencyStop() end\n' + needle, 1))
host.chmod(0o755)
host_text = host.read_text()
host.write_text(re.sub(r'^EXTENSION_ID = "[a-p]{32}"', 'EXTENSION_ID = "' + args.extension_id + '"', host_text, flags=re.M))
manifest_dir = Path.home() / "Library/Application Support/Google/Chrome/NativeMessagingHosts"
manifest_dir.mkdir(parents=True, exist_ok=True)
manifest = {"name": "com.korail.helper.hammerspoon", "description": "Korail helper Hammerspoon mouse bridge", "path": str(host), "type": "stdio", "allowed_origins": ["chrome-extension://" + args.extension_id + "/"]}
(manifest_dir / (manifest["name"] + ".json")).write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
print("Native Messaging 등록 완료: " + args.extension_id)
print("Hammerspoon 콘솔에서 hs.reload()를 실행한 후 Chrome 확장프로그램과 코레일 탭을 새로고침하세요.")
