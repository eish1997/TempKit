"""Exercise the isolated candidate's tag editor through Windows keyboard input."""
import json
import re
import os
import ctypes
import sys
import time
from pathlib import Path

import win32api
import win32con
import win32gui
import win32process
import win32service
from urllib.request import urlopen
from websockets.sync.client import connect

root, port, name, pid = sys.argv[1:]
assert re.fullmatch(r"QuickGenArke-[a-f0-9]{32}", name) or (name=="Default" and os.environ.get("TEMPKIT_TEST_SYSTEM_IME")=="interactive")
desk = win32service.OpenDesktop(name, 0, False, win32con.GENERIC_ALL)
original = win32service.OpenInputDesktop(0, False, win32con.DESKTOP_SWITCHDESKTOP)
previous = win32service.GetThreadDesktop(win32api.GetCurrentThreadId())
evidence = {"physicalKeyboard": False, "input": "Windows keybd_event"}
cursor = win32api.GetCursorPos()
try:
    desk.SetThreadDesktop()
    manager, = [h for h in desk.EnumDesktopWindows()
                if win32process.GetWindowThreadProcessId(h)[1] == int(pid)
                and win32gui.GetWindowText(h) == "TempKit · 能力管理"]
    with urlopen(f"http://127.0.0.1:{int(port)}/json/list") as response:
        target, = [t for t in json.load(response) if "/manager.html" in t["url"] and t["type"]=="page"]
    with connect(target["webSocketDebuggerUrl"]) as ws:
        def evaluate(expression):
            ws.send(json.dumps({"id":1,"method":"Runtime.evaluate","params":{"expression":expression,"returnByValue":True}}))
            while True:
                reply=json.loads(ws.recv(timeout=3))
                if reply.get("id")==1:
                    return reply["result"]["result"].get("value")

        evaluate("""(() => {
          window.imeEditor=document.activeElement;
          window.imeEvents=[];
          for(const type of ['compositionstart','compositionupdate','compositionend','keydown','input'])
            imeEditor.addEventListener(type,e=>imeEvents.push({type,key:e.key,data:e.data,trusted:e.isTrusted}));
        })()""")
        desk.SwitchDesktop()
        win32gui.SetForegroundWindow(manager)
        ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
        offset=evaluate("(()=>{const r=imeEditor.getBoundingClientRect();return [Math.round((r.left+r.width/2)*devicePixelRatio),Math.round((r.top+r.height/2)*devicePixelRatio)]})()")
        point=win32gui.ClientToScreen(manager,tuple(offset))
        assert win32gui.GetAncestor(win32gui.WindowFromPoint(point),2)==manager
        win32api.SetCursorPos(point)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN,0,0)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
        time.sleep(.4)

        def key(code):
            if win32gui.GetForegroundWindow() != manager:
                raise RuntimeError("Candidate lost foreground")
            scan=win32api.MapVirtualKey(code,0)
            win32api.keybd_event(code, scan, 0, 0)
            win32api.keybd_event(code, scan, win32con.KEYEVENTF_KEYUP, 0)
            time.sleep(.10)

        try:
            for attempt in range(2):
                for letter in "zhongwen":
                    key(ord(letter.upper()))
                evidence.setdefault("beforeSelection",[]).append(evaluate("({value:imeEditor.value,eventCount:imeEvents.length})"))
                evidence.setdefault("imeWindows",[]).append([win32gui.GetClassName(h) for h in desk.EnumDesktopWindows() if win32gui.IsWindowVisible(h) and re.search("ime|candidate|sogou|pinyin|inputsite",win32gui.GetClassName(h),re.I)])
                key(win32con.VK_SPACE)
                chosen=evaluate("imeEditor.value")
                if re.search(r"[\u3400-\u9fff]",chosen):
                    break
                for _ in range(len(chosen)):
                    key(win32con.VK_BACK)
                if attempt == 0:
                    key(win32con.VK_SHIFT)
            chosen = evaluate("imeEditor.value")
            assert re.search(r"[\u3400-\u9fff]", chosen) and evaluate("imeEditor===document.activeElement")
            key(win32con.VK_RETURN)
            time.sleep(.3)
            assert evaluate("[...document.querySelectorAll('#card-clay .asset-tags button')].some(b=>b.textContent==="+json.dumps(chosen)+")")
            evidence["saved"] = chosen
        finally:
            evidence["events"] = evaluate("imeEvents")
finally:
    original.SwitchDesktop()
    previous.SetThreadDesktop()
    win32api.SetCursorPos(cursor)
    (Path(root)/"system-ime.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding="utf-8")
