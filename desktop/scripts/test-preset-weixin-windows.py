"""Drag a verified isolated fixture into a visually identified Weixin self-chat.
Requires a previously verified crop of the chat title; never presses Send.
"""
import ctypes
import hashlib
import json
import os
import runpy
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

import win32api
import win32con
import win32gui
import win32process
import win32ui
from PIL import Image, ImageChops
import urllib.request
from websockets.sync.client import connect

support = runpy.run_path(str(Path(__file__).with_name('test-preset-external-windows.py')))
wait, endpoint, page_ready = (support[key] for key in ('wait','endpoint','page_ready'))
base = support['BASE']
wx = int(sys.argv[1])
exe = Path(sys.argv[2]).resolve(strict=True)
sha = sys.argv[3]
fixture = Path(sys.argv[4]).resolve(strict=True)
title = Image.open(sys.argv[5]).convert('RGB')
assert sha == hashlib.sha256(exe.read_bytes()).hexdigest().upper()
assert (fixture/'quickgen-isolated-v1').read_text() == 'QuickGen isolated test data v1'
assert win32gui.GetWindowText(wx) == '微信'
ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))

def capture():
    l,t,r,b = win32gui.GetWindowRect(wx)
    dc = win32gui.GetWindowDC(wx)
    source = win32ui.CreateDCFromHandle(dc)
    mem = source.CreateCompatibleDC()
    bm = win32ui.CreateBitmap()
    bm.CreateCompatibleBitmap(source,r-l,b-t)
    mem.SelectObject(bm)
    try:
        assert ctypes.windll.user32.PrintWindow(wx,mem.GetSafeHdc(),2)
        return Image.frombytes('RGB',(r-l,b-t),bm.GetBitmapBits(True),'raw','BGRX')
    finally:
        mem.DeleteDC()
        source.DeleteDC()
        win32gui.ReleaseDC(wx,dc)
        win32gui.DeleteObject(bm.GetHandle())

def check_title(dragging=False):
    im = capture()
    actual=im.crop((310,32,590,80))
    expected=[title]
    if dragging and len(sys.argv)>6:
        expected.append(Image.open(sys.argv[6]).convert('RGB'))
    if all(ImageChops.difference(sample,actual).getbbox() for sample in expected):
        raise RuntimeError('Self-chat title changed')
    return im

def root_at(p):
    h = win32gui.WindowFromPoint(p)
    return win32gui.GetAncestor(h,win32con.GA_ROOT) if h else 0

out = base/'evidence'/'preset-flow'/('weixin-'+uuid.uuid4().hex)
out.mkdir()
print(out,flush=True)
data = out/'candidate'
data.mkdir()
for name in ('quickgen-isolated-v1','config.json','covers','resource-store'):
    source = fixture/name
    if source.is_dir(): shutil.copytree(source,data/name)
    else: shutil.copy2(source,data/name)
draft_box = (317,778,825,853)
if win32gui.IsIconic(wx):
    win32gui.ShowWindow(wx,win32con.SW_RESTORE)
    time.sleep(.4)
if len(sys.argv)>8 and ImageChops.difference(title,capture().crop((310,32,590,80))).getbbox():
    import cv2
    import numpy as np
    strip=capture().crop((115,80,225,865))
    label=Image.open(sys.argv[8]).convert('RGB')
    score=cv2.matchTemplate(np.asarray(strip),np.asarray(label),cv2.TM_CCOEFF_NORMED)
    _,quality,_,pos=cv2.minMaxLoc(score)
    assert quality>.97, 'File Transfer Assistant row not identified'
    left,top,_,_=win32gui.GetWindowRect(wx)
    pt=left+115+pos[0]+25,top+80+pos[1]+7
    was_top=bool(win32gui.GetWindowLong(wx,win32con.GWL_EXSTYLE)&win32con.WS_EX_TOPMOST)
    win32gui.SetWindowPos(wx,win32con.HWND_TOPMOST,0,0,0,0,win32con.SWP_NOMOVE|win32con.SWP_NOSIZE)
    try:
        assert root_at(pt)==wx
        win32api.SetCursorPos(pt)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN,0,0)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
        time.sleep(.4)
    finally:
        if not was_top: win32gui.SetWindowPos(wx,win32con.HWND_NOTOPMOST,0,0,0,0,win32con.SWP_NOMOVE|win32con.SWP_NOSIZE|win32con.SWP_NOACTIVATE)
before = check_title().crop(draft_box)
before.save(out/'draft-before.png')
# Only use the confirmed empty self-chat draft. Preserve existing text/attachments.
text_only=len(sys.argv)>9 and sys.argv[9]=='text-only'
full_box=(317,561,830,899)
prior=base/'evidence/preset-flow/weixin-45a541960f374305879a9dc01520bd1d/composer.png'
gallery=(12,17,423,288)
baseline=check_title().crop(full_box)
known_gallery=not ImageChops.difference(baseline.crop(gallery),Image.open(prior).convert('RGB').crop(gallery)).getbbox()
if len(sys.argv)>9 and sys.argv[9]=='replace-test-draft':
    # Only replace our exact previous contents, including the last text line.
    control=base/'evidence/preset-flow/weixin-4d80af2264ab4387b6821ec016d60ae1/composer.png'
    content=(8,3,498,289)
    refs=[control,prior,base/'evidence/preset-flow/weixin-272002b2efb143d4b4c6e6754b50e9d2/composer.png',base/'evidence/preset-flow/weixin-806a2fb5b7bb46b08fd49885cea535e6/composer.png']
    baseline.save(out/'composer-before.png')
    def matches(reference):
        expected=Image.open(reference).convert('RGB').crop(content)
        diff=ImageChops.difference(expected,baseline.crop(content)).convert('L')
        return sum(diff.histogram()[10:])<40
    assert any(matches(reference) for reference in refs), 'Draft changed; preserve it'
    pos=win32gui.GetWindowRect(wx)
    point=(pos[0]+790,pos[1]+837)
    prior_top=bool(win32gui.GetWindowLong(wx,win32con.GWL_EXSTYLE)&win32con.WS_EX_TOPMOST)
    win32gui.SetWindowPos(wx,win32con.HWND_TOPMOST,0,0,0,0,win32con.SWP_NOMOVE|win32con.SWP_NOSIZE)
    try:
        assert root_at(point)==wx
        win32api.SetCursorPos(point)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN,0,0)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
        wait(lambda:win32gui.GetForegroundWindow()==wx,'active self-chat',2)
        win32api.keybd_event(17,0,0,0)
        win32api.keybd_event(65,0,0,0)
        win32api.keybd_event(65,0,2,0)
        win32api.keybd_event(17,0,2,0)
        win32api.keybd_event(8,0,0,0)
        win32api.keybd_event(8,0,2,0)
        time.sleep(.4)
        before=check_title().crop(draft_box)
        before.save(out/'draft-before.png')
    finally:
        if not prior_top: win32gui.SetWindowPos(wx,win32con.HWND_NOTOPMOST,0,0,0,0,win32con.SWP_NOMOVE|win32con.SWP_NOSIZE|win32con.SWP_NOACTIVATE)
placeholder=base/'evidence/preset-flow/weixin-bf00dbd098cf49cea49af27690dd7bdf/draft-before.png'
empty_placeholder=placeholder.exists() and not ImageChops.difference(before,Image.open(placeholder).convert('RGB')).crop((14,0,508,75)).getbbox()
assert (text_only and known_gallery) or empty_placeholder or len(before.crop((12,4,490,65)).getcolors(65536)) <= 4, 'Unrelated draft; preserving it'
if sys.argv[-1]=='seed':
    # Digits commit immediately even when a Chinese IME is active.
    win32gui.SetForegroundWindow(wx)
    check_title()
    left,top,_,_=win32gui.GetWindowRect(wx)
    point=(left+400,top+818)
    assert root_at(point)==wx
    win32api.SetCursorPos(point)
    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN,0,0)
    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
    wait(lambda:win32gui.GetForegroundWindow()==wx,'active draft')
    for key in '7429':
        win32api.keybd_event(ord(key),0,0,0)
        win32api.keybd_event(ord(key),0,win32con.KEYEVENTF_KEYUP,0)
        time.sleep(.05)
    time.sleep(.5)
    seeded=check_title().crop(draft_box)
    seeded.save(out/'seeded-draft.png')
    assert ImageChops.difference(before,seeded).crop((15,0,150,42)).getbbox(), 'Seed did not reach draft'
wx_top = bool(win32gui.GetWindowLong(wx,win32con.GWL_EXSTYLE)&win32con.WS_EX_TOPMOST)
port = 19389
assert not endpoint(port)
child = subprocess.Popen([str(exe),'--isolated-data',str(data)],env=dict(os.environ,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f'--remote-debugging-port={port}'))
main = None
down = False
cursor = win32api.GetCursorPos()
result = dict(sha256=sha,receiver='Weixin 4.2.0.13',chat='文件传输助手',fixture='drop-three',expectedText='三图顺序测试')
try:
    def find_main():
        found = []
        win32gui.EnumWindows(lambda h,_: found.append(h) if win32process.GetWindowThreadProcessId(h)[1]==child.pid and win32gui.GetWindowText(h)=='TempKit' else None,None)
        return found[0] if found else None
    main = wait(find_main,'candidate window')
    wait(lambda:page_ready(port,'/board.html'),'isolated WebView')
    with urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list') as response:
        target = next(p for p in json.load(response) if p['url'].endswith('/board.html'))
    with connect(target['webSocketDebuggerUrl'],max_size=8*1024*1024) as socket:
        def evaluate(expression):
            socket.send(json.dumps({'id':1,'method':'Runtime.evaluate','params':{'expression':expression,'awaitPromise':True,'returnByValue':True}}))
            while True:
                reply=json.loads(socket.recv(timeout=10))
                if reply.get('id')==1:
                    value=reply['result']
                    if 'exceptionDetails' in value: raise RuntimeError(value['exceptionDetails'])
                    return value['result'].get('value')
        wait(lambda:evaluate("typeof document.querySelector('#files')?.onchange==='function'&&!document.body.inert"),'storage')
        win32gui.SetWindowPos(wx,win32con.HWND_TOPMOST,0,0,0,0,win32con.SWP_NOMOVE|win32con.SWP_NOSIZE|win32con.SWP_NOACTIVATE)
        evaluate("document.querySelector('#notch').click()")
        evaluate("if(document.querySelector('#pin').getAttribute('aria-pressed')!=='true')document.querySelector('#pin').click()")
        evaluate("window.flowTrace=[];for(const type of ['pointerdown','pointerup','pointercancel','blur'])window.addEventListener(type,e=>window.flowTrace.push([type,e.target.closest?.('.ability')?.dataset.preset,e.clientX,e.clientY]),true)")
        preset='clay' if text_only else 'drop-three'
        selector=f"#abilities [data-preset='{preset}']"
        element='document.querySelector('+json.dumps(selector)+')'
        wait(lambda:evaluate('!!'+element),'test card')
        evaluate(element+".scrollIntoView({block:'nearest'})")
        time.sleep(.6)
        x,y,scale = evaluate("(()=>{const r="+element+".getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio]})()")
        ox,oy = win32gui.ClientToScreen(main,(0,0))
        start = round(ox+x*scale),round(oy+y*scale)
        l,t,_,_ = win32gui.GetWindowRect(wx)
        end = l+540,t+810
        result.update(start=start,end=end,cardHit=evaluate(f"document.elementFromPoint({x},{y})?.closest('.ability')?.dataset.preset"))
        assert result['cardHit']==preset
        result.update(fixture=preset,priorGallery=known_gallery,expectedText=evaluate(f"window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.find(a=>a.id==='{preset}').prompt)"))
        check_title()
        assert root_at(start)==main and root_at(end)==wx,'Source or self-chat input occluded'
        win32api.SetCursorPos(start)
        time.sleep(.15)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN,0,0)
        down = True
        time.sleep(.18)
        for i in range(1,31):
            win32api.SetCursorPos(tuple(round(a+(b-a)*i/30) for a,b in zip(start,end)))
            time.sleep(.035)
        for _ in range(12):
            win32api.SetCursorPos((end[0]+1,end[1]))
            time.sleep(.06)
            win32api.SetCursorPos(end)
            time.sleep(.06)
        check_title(dragging=True)
        assert root_at(end)==wx
        assert len(sys.argv)>6, 'Explicit release approval required for Weixin self-chat'
        marker=Path(sys.argv[7])
        with marker.open('x',encoding='utf-8') as receipt: receipt.write(str(out))
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
        down = False
        time.sleep(.9)
        after = capture()
        after.crop(full_box).save(out/'composer.png')
        after.crop((310,670,838,906)).save(out/'draft-after.png')
        # Weixin can display a separate confirmation window over its composer.
        owned=[]
        def inspect(h,_):
            if win32process.GetWindowThreadProcessId(h)[1]==win32process.GetWindowThreadProcessId(wx)[1] and win32gui.IsWindowVisible(h):
                owned.append((h,win32gui.GetWindowText(h),win32gui.GetWindowRect(h)))
        win32gui.EnumWindows(inspect,None)
        result['visibleWindows']=[{'handle':h,'title':s,'bounds':r} for h,s,r in owned]
        result['trace']=evaluate('window.flowTrace')
        result['notice']=evaluate("document.querySelector('#notice').textContent")
        result['ole']=json.loads((data/'preset-drag.json').read_text()) if (data/'preset-drag.json').is_file() else None
        second=data/'preset-drag-text.json'
        if second.exists(): result['textOle']=json.loads(second.read_text())
        assert result['ole'], 'Native drag did not finish'
        result['tasks']=len(evaluate("window.__TAURI__.core.invoke('task_snapshot')"))
finally:
    if down:
        # Cancel if a safety check interrupted the gesture.
        win32api.keybd_event(27,0,0,0)
        win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
        win32api.keybd_event(27,0,win32con.KEYEVENTF_KEYUP,0)
    win32api.SetCursorPos(cursor)
    if not wx_top:
        win32gui.SetWindowPos(wx,win32con.HWND_NOTOPMOST,0,0,0,0,win32con.SWP_NOMOVE|win32con.SWP_NOSIZE|win32con.SWP_NOACTIVATE)
    if main: win32gui.PostMessage(main,win32con.WM_CLOSE,0,0)
    if main: result['exitCode']=child.wait(20)
    (out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
