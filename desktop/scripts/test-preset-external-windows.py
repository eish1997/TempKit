"""Verify native preset drag into an isolated, installed VS Code editor.

Only switches the input desktop for the actual gesture. Both windows must be
on the per-run desktop and both endpoint HWNDs are checked before input.
"""
import argparse
import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
import subprocess
import win32event
import time
import uuid
import urllib.request

import win32api
import win32con
import win32gui
import win32process
import win32service
from playwright.sync_api import sync_playwright

BASE = Path(__file__).resolve().parents[1]
CODE = Path(r'D:\Programs\Microsoft VS Code\Code.exe')
USER = ctypes.windll.user32


def wait(read, label, seconds=20):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = read()
        if value:
            return value
        time.sleep(.1)
    raise RuntimeError('Timed out: ' + label)


def endpoint(port):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/json/version', timeout=.5) as r:
            return json.load(r)['webSocketDebuggerUrl']
    except OSError:
        return None


def page_ready(port, fragment):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list',timeout=.5) as response:
            return any(fragment in page.get('url','') for page in json.load(response))
    except OSError:
        return False


def launch(name, exe, args, env):
    si = win32process.STARTUPINFO()
    si.lpDesktop = name
    proc, thread, pid, _ = win32process.CreateProcess(str(exe), subprocess.list2cmdline([str(exe), *map(str, args)]),
        None, None, False, win32con.CREATE_NO_WINDOW, env, str(exe.parent), si)
    thread.Close()
    return proc, pid


def run(exe, sha, out):
    name = 'TempKitFlow' + uuid.uuid4().hex
    original = win32service.OpenInputDesktop(0, False, win32con.DESKTOP_SWITCHDESKTOP)
    desk = win32service.CreateDesktop(name, 0, win32con.GENERIC_ALL, None)
    desktop_before = win32service.GetThreadDesktop(win32api.GetCurrentThreadId())
    old_cursor = win32api.GetCursorPos()
    selected = button_down = False
    result = {'exe': str(exe), 'sha256': sha, 'receiver': str(CODE), 'injectedMouse': True}
    candidate_window = editor_window = None
    candidate = editor = None
    def windows(pid):
        return [h for h in desk.EnumDesktopWindows() if win32process.GetWindowThreadProcessId(h)[1] == pid and win32gui.IsWindowVisible(h)]
    try:
        desk.SetThreadDesktop()
        USER.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
        data = out / 'candidate'
        profile = out / 'editor'
        settings = profile / 'User'
        settings.mkdir(parents=True)
        (settings/'settings.json').write_text(json.dumps({'workbench.startupEditor':'none','update.mode':'none',
            'security.workspace.trust.enabled':False,'files.autoSave':'afterDelay','files.autoSaveDelay':200,
            'explorer.confirmDragAndDrop':False,'telemetry.telemetryLevel':'off','editor.minimap.enabled':False,'workbench.secondarySideBar.defaultVisibility':'hidden'}))
        folder = out / 'files'
        folder.mkdir()
        received_dir=folder/'received'
        received_dir.mkdir()
        legacy_dir=folder/'legacy-received'
        legacy_dir.mkdir()
        sample = folder / 'draft.txt'
        sample.write_text('LEFT  RIGHT', encoding='utf-8')
        source_port, editor_port = 19376, 19377
        if endpoint(source_port) or endpoint(editor_port):
            raise RuntimeError('diagnostic port occupied')
        editor, eid = launch(name, CODE, ['--user-data-dir',profile,'--extensions-dir',out/'extensions','--disable-extensions',
            '--disable-updates','--skip-welcome','--skip-release-notes','--new-window',f'--remote-debugging-port={editor_port}',folder,sample],os.environ.copy())
        env = dict(os.environ, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f'--remote-debugging-port={source_port}')
        candidate, cid = launch(name, exe, ['--isolated-data',data],env)
        with sync_playwright() as pw:
            wait(lambda:page_ready(source_port,'/board.html'),'board target')
            wait(lambda:page_ready(editor_port,'workbench'),'editor target')
            source = pw.chromium.connect_over_cdp(wait(lambda:endpoint(source_port),'board CDP'))
            target = pw.chromium.connect_over_cdp(wait(lambda:endpoint(editor_port),'editor CDP'))
            discovery=source.new_browser_cdp_session()
            def board_page():
                discovery.send('Target.getTargets')
                return next((p for context in source.contexts for p in context.pages if '/board.html' in p.url),None)
            board = wait(board_page,'board page')
            page = wait(lambda:next((p for p in target.contexts[0].pages if 'workbench' in p.url),None),'VS Code page')
            candidate_window = wait(lambda:next((h for h in windows(cid) if win32gui.GetWindowText(h)=='TempKit'),None),'candidate HWND')
            editor_window = wait(lambda:next((h for h in windows(eid) if 'draft.txt' in win32gui.GetWindowText(h)),None),'editor HWND')
            win32gui.SetWindowPos(editor_window,win32con.HWND_TOP,40,240,920,680,win32con.SWP_NOACTIVATE|win32con.SWP_SHOWWINDOW)
            page.wait_for_selector('.view-line',timeout=20000)
            wait(lambda:board.evaluate("typeof document.querySelector('#files')?.onchange==='function'&&!document.body.inert"),"board storage ready")
            board.evaluate("document.querySelector('#notch').click()")
            board.evaluate("if(document.querySelector('#pin').getAttribute('aria-pressed')!=='true')document.querySelector('#pin').click()")
            selector='#abilities .ability[data-preset=clay]'
            board.wait_for_selector(selector)
            board.wait_for_timeout(350)
            def screen_point(page,hwnd,expression):
                x,y,scale=page.evaluate(expression)
                ox,oy=win32gui.ClientToScreen(hwnd,(0,0))
                return round(ox+x*scale),round(oy+y*scale)
            start=screen_point(board,candidate_window,"""()=>{const r=document.querySelector('#abilities .ability[data-preset=clay]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio]}""")
            end=screen_point(page,editor_window,"""()=>{const line=Array.from(document.querySelectorAll('.view-line')).find(e=>e.innerText.replaceAll('\u00a0',' ').includes('LEFT'));if(!line)throw Error('draft not visible');const w=document.createTreeWalker(line,NodeFilter.SHOW_TEXT);const t=w.nextNode(),r=document.createRange();r.setStart(t,5);r.collapse(true);const b=r.getBoundingClientRect();return [b.x,b.y+b.height/2,devicePixelRatio]}""")
            prompt=board.evaluate("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.find(a=>a.id==='clay').prompt)")
            result.update(sourcePoint=start,receiverPoint=end,expectedText=prompt,original=sample.read_text())
            board.evaluate("""window.externalTrace=[];for(const type of ['pointerdown','pointerup','pointercancel','blur'])window.addEventListener(type,e=>window.externalTrace.push([type,e.target?.closest?.('.ability')?.dataset.preset||'',e.clientX,e.clientY]),true);""")
            page.evaluate("window.testEnterCount=0;document.addEventListener('dragenter',()=>window.testEnterCount++,true)")
            def drag(start,end,cancel=False,return_to=None,expect_error=False,check_competitor=False):
                nonlocal selected,button_down
                desk.SwitchDesktop()
                selected=True
                time.sleep(.25)
                def top_at(point):
                    handle=win32gui.WindowFromPoint(point)
                    return win32gui.GetAncestor(handle,win32con.GA_ROOT) if handle else 0
                # Pass-through changes native hit testing at the current cursor.
                win32api.SetCursorPos(end)
                time.sleep(.25)
                receiver_root=top_at(end)
                win32api.SetCursorPos(start)
                time.sleep(.25)
                if top_at(start)!=candidate_window or receiver_root!=editor_window:
                    result['miss']={'start':start,'end':end,'startRoot':int(top_at(start)),'endRoot':int(receiver_root),'source':int(candidate_window),'target':int(editor_window),
                        'panel':board.evaluate("({dock:document.querySelector('#dock').getBoundingClientRect().toJSON(),visible:document.querySelector('#panel').getBoundingClientRect().toJSON(),pin:document.querySelector('#pin').getAttribute('aria-pressed')})")}
                    raise RuntimeError('Native hit test does not identify both isolated windows')
                previous_enters=page.evaluate("window.testEnterCount")
                previous_presses=board.evaluate("window.externalTrace.filter(e=>e[0]==='pointerdown').length")
                win32api.SetCursorPos(start)
                time.sleep(.16)
                win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN,0,0)
                button_down=True
                time.sleep(.16)
                if board.evaluate("window.externalTrace.filter(e=>e[0]==='pointerdown').length")==previous_presses:
                    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
                    button_down=False
                    desk.SwitchDesktop()
                    win32api.SetCursorPos(start)
                    time.sleep(.25)
                    assert top_at(start)==candidate_window
                    win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN,0,0)
                    button_down=True
                    time.sleep(.12)
                    assert board.evaluate("window.externalTrace.filter(e=>e[0]==='pointerdown').length")>previous_presses,'Isolated card did not receive mouse down'
                for i in range(1,21):
                    win32api.SetCursorPos(tuple(round(a+(b-a)*i/20) for a,b in zip(start,end)))
                    time.sleep(.035)
                began=time.monotonic()
                while page.evaluate("window.testEnterCount")==previous_enters and time.monotonic()-began<8:
                    if expect_error and board.evaluate("document.querySelector('#notice').textContent.includes('预设拖出未完成')"):
                        break
                    win32api.SetCursorPos((end[0]+1,end[1]));time.sleep(.05)
                    win32api.SetCursorPos(end);time.sleep(.05)
                result.setdefault('waitForReceiverMs',[]).append(round((time.monotonic()-began)*1000))
                result['sourceTrace']=board.evaluate('window.externalTrace') if page.evaluate("window.testEnterCount")==previous_enters else result.get('sourceTrace',[])
                if top_at(end)!=editor_window:
                    raise RuntimeError('Receiver window moved')
                if not (out/'held-over-editor.png').exists() and page.evaluate("window.testEnterCount")>previous_enters:
                    from PIL import ImageGrab
                    ImageGrab.grab(bbox=(end[0]-120,end[1]-86,end[0]+120,end[1]+86),include_layered_windows=True).save(out/'held-over-editor.png')
                if check_competitor:
                    board.evaluate("""()=>{window.competingDrag=null;void window.__TAURI__.core.invoke('preset_drag_out',{id:'drop-three',x:0,y:0}).then(r=>{window.competingDrag=r},error=>{window.competingDrag=String(error)})}""")
                if return_to:
                    assert page.evaluate("window.testEnterCount")>previous_enters
                    win32api.SetCursorPos(return_to)
                    time.sleep(.25)
                    assert top_at(return_to)==candidate_window
                if cancel:
                    win32api.keybd_event(win32con.VK_ESCAPE,0,0,0)
                    win32api.SetCursorPos((end[0]+1,end[1]))
                    time.sleep(.25)
                    win32api.keybd_event(win32con.VK_ESCAPE,0,win32con.KEYEVENTF_KEYUP,0)
                    time.sleep(.1)
                win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
                button_down=False
                time.sleep(.65)
                if check_competitor:
                    result['competingDrag']=wait(lambda:board.evaluate('window.competingDrag'),'competing drag settled',5)
                    assert ('已有拖放进行中' in str(result['competingDrag']) or result['competingDrag']=={'outcome':'Cancelled'})


            drag(start,end)
            time.sleep(.5)
            received=sample.read_text(encoding='utf-8')
            result['actual']=received
            result['ole']=json.loads((data/'preset-drag.json').read_text()) if (data/'preset-drag.json').exists() else None
            result['textInserted']=received=='LEFT '+prompt+' RIGHT'
            result['taskCount']=len(board.evaluate("window.__TAURI__.core.invoke('task_snapshot')"))
            result['sourceTrace']=board.evaluate('window.externalTrace')
            if not result['textInserted']:
                page.screenshot(path=str(out/'receiver.png'))
                raise RuntimeError('Editor did not save expected insertion')
            originals=[BASE.parent/'design'/'preset-flow'/(n+'.jpg') for n in ['ridge','mist','dusk']]
            hashes=[hashlib.sha256(f.read_bytes()).hexdigest() for f in originals]
            args={'ability':{'id':'drop-three','name':'外拖三图','cover':'','prompt':'三图顺序测试'},'images':[
                ['data:image/jpeg;base64,'+base64.b64encode(f.read_bytes()).decode(),f.name] for f in originals]}
            board.evaluate("window.__TAURI__.core.invoke('open_manager',{mode:'library'}).then(()=>window.__TAURI__.core.invoke('show_manager'))")
            library=wait(lambda:next((p for p in source.contexts[0].pages if '/manager.html' in p.url),None),'library page')
            library.evaluate("args=>window.__TAURI__.core.invoke('add_reference_preset',args)",args)
            library.evaluate("window.__TAURI__.core.invoke('close_manager')")
            board.evaluate("document.querySelector('#notch').click()")
            card=board.locator('[data-preset="drop-three"]').first
            card.scroll_into_view_if_needed()
            start=screen_point(board,candidate_window,"""()=>{const r=document.querySelector('#abilities [data-preset="drop-three"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio]}""")
            page.keyboard.press('Control+Shift+e')
            item=page.get_by_role('treeitem',name='received',exact=True).first
            try:
                item.wait_for(timeout=5000)
            except Exception:
                result['visibleEditor']=page.locator('body').inner_text()[:2600]
                result['treeLabels']=page.get_by_role('treeitem').evaluate_all("rows=>rows.map(el=>el.getAttribute('aria-label'))")
                page.screenshot(path=str(out/'file-receiver.png'))
                raise
            box=item.bounding_box()
            if not box:
                raise RuntimeError('missing folder bounds')
            ox,oy=win32gui.ClientToScreen(editor_window,(0,0))
            scale=page.evaluate('devicePixelRatio')
            end=(round(ox+(box['x']+box['width']/2)*scale),round(oy+(box['y']+box['height']/2)*scale))
            page.evaluate("""window.fixtureDrops=[];document.addEventListener('drop',e=>window.fixtureDrops.push({files:[...e.dataTransfer.files].map(f=>f.name),text:e.dataTransfer.getData('text/plain')}),true)""")
            drag(start,end)
            result['fileOle']=json.loads((data/'preset-drag.json').read_text())
            result['dropEvents']=page.evaluate("window.fixtureDrops")
            wait(lambda:len(list(received_dir.glob('*.jpg')))==3,'three editor workspace files',5)
            files=[received_dir/name for name in result['dropEvents'][-1]['files']]
            result['receivedHashes']=[hashlib.sha256(f.read_bytes()).hexdigest() for f in files]
            prior_events=len(result['dropEvents'])
            board.evaluate("document.querySelector('#notch').click()")
            card.scroll_into_view_if_needed()
            board.wait_for_timeout(350)
            start=screen_point(board,candidate_window,"""()=>{const r=document.querySelector('#abilities [data-preset="drop-three"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio]}""")
            drag(start,end,cancel=True,check_competitor=True)
            result['cancelled']=json.loads((data/'preset-drag.json').read_text())
            assert result['cancelled']['effect']==0 and page.evaluate("window.fixtureDrops.length")==prior_events
            result['sourceHashes']=[hashlib.sha256(f.read_bytes()).hexdigest() for f in originals]
            assert hashes==result['receivedHashes']==result['sourceHashes']
            def source_card():
                card.scroll_into_view_if_needed()
                board.wait_for_timeout(300)
                return screen_point(board,candidate_window,"""()=>{const r=document.querySelector('#abilities [data-preset="drop-three"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio]}""")
            def snapshot():
                return board.evaluate("window.__TAURI__.core.invoke('scene_snapshot')")
            board.evaluate("document.querySelector('#notch').click()")
            blob_ids=board.evaluate("""(async()=>{const invoke=window.__TAURI__.core.invoke,c=await invoke('load_config');const a=c.abilities.find(a=>a.id==='drop-three');return Promise.all(a.referenceResourceIds.map(id=>invoke('resource_read',{id}).then(r=>r.record.resource.blob_id)))})()""")
            source_blob=data/'resource-store'/'blobs'/blob_ids[1]
            aside=source_blob.with_suffix('.unavailable')
            source_blob.rename(aside)
            try:
                drag(source_card(),end,expect_error=True)
                result['secondFileError']=board.locator('#notice').text_content()
                assert '预设拖出未完成' in result['secondFileError'] and page.evaluate('window.fixtureDrops.length')==prior_events
            finally:
                aside.rename(source_blob)
            assert hashlib.sha256(source_blob.read_bytes()).hexdigest()==hashes[1]
            board.evaluate("""b64=>{const d=new DataTransfer();d.items.add(new File([Uint8Array.from(atob(b64),c=>c.charCodeAt(0))],'ridge.jpg',{type:'image/jpeg'}));document.dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}))}""",base64.b64encode(originals[0].read_bytes()).decode())
            wait(lambda:board.locator('.board-image').count()==1,'open board')
            win32gui.SetWindowPos(editor_window,win32con.HWND_TOPMOST,0,0,0,0,win32con.SWP_NOMOVE|win32con.SWP_NOSIZE|win32con.SWP_NOACTIVATE)
            board.evaluate("document.querySelector('#notch').click()")
            home=screen_point(board,candidate_window,"""()=>{for(let x=innerWidth-210;x>innerWidth*.65;x-=22)for(let y=210;y<innerHeight-140;y+=35)if(document.elementFromPoint(x,y)?.id==='canvas')return [x,y,devicePixelRatio];throw Error('no visible open canvas')}""")
            drag(source_card(),end,return_to=home)
            restored=wait(lambda:(s if len((s:=snapshot())['presetNodes'])==1 else None),'one returned node')
            assert len(restored['items'])==1 and page.evaluate('window.fixtureDrops.length')==prior_events
            result['returnToBoard']={'nodes':len(restored['presetNodes']),'items':len(restored['items']),'outsideDrops':0}
            board.evaluate("document.querySelector('#notch').click();if(document.querySelector('#pin').getAttribute('aria-pressed')!=='true')document.querySelector('#pin').click();document.querySelector('#canvas-mode').click()")
            wait(lambda:board.evaluate("document.body.classList.contains('desktop-mode')"),'desktop pass-through')
            def exposed_editor_point():
                left,top,right,bottom=win32gui.GetWindowRect(editor_window)
                for py in range(top+90,bottom-60,60):
                    for px in range(left+80,right-50,96):
                        point=(px,py)
                        win32api.SetCursorPos(point)
                        time.sleep(.035)
                        h=win32gui.WindowFromPoint(point)
                        if h and win32gui.GetAncestor(h,win32con.GA_ROOT)==editor_window:
                            return point
                raise RuntimeError('No exposed region of receiver in desktop mode')
            pass_target=exposed_editor_point()
            board.evaluate("""window.passTrace=[];for(const type of ['pointerdown','pointerup','keydown','keyup','click','blur'])window.addEventListener(type,e=>window.passTrace.push([type,e.key,e.target?.id,e.target?.closest?.('.ability')?.dataset.preset,document.body.classList.contains('desktop-mode')]),true);new MutationObserver(()=>window.passTrace.push(['mode',document.body.className])).observe(document.body,{attributes:true,attributeFilter:['class']})""")
            drag(source_card(),pass_target,cancel=True)
            result['passTrace']=board.evaluate('window.passTrace')
            result['passDropCount']=page.evaluate('window.fixtureDrops.length')
            assert board.evaluate("document.body.classList.contains('desktop-mode')") and page.evaluate('window.fixtureDrops.length')==prior_events
            assert json.loads((data/'preset-drag.json').read_text())['effect']==0
            assert win32gui.IsWindowVisible(candidate_window)
            result['passThroughCancel']=True
            exports=data/'resource-store'/'drag-exports'
            result['delayedExportHashes']=[hashlib.sha256((exports/f.name).read_bytes()).hexdigest() for f in files]
            assert result['delayedExportHashes']==hashes
            result['explicitCleanup']=board.evaluate("window.__TAURI__.core.invoke('image_storage',{action:'drag-clean'})")
            assert result['explicitCleanup']['removed']==3
            assert [hashlib.sha256(p.read_bytes()).hexdigest() for p in files]==hashes
            assert [hashlib.sha256((data/'resource-store'/'blobs'/b).read_bytes()).hexdigest() for b in blob_ids]==hashes
            board.evaluate("document.querySelector('#canvas-mode').click()")
            win32gui.SetWindowPos(editor_window,win32con.HWND_TOPMOST,0,0,0,0,win32con.SWP_NOMOVE|win32con.SWP_NOSIZE|win32con.SWP_NOACTIVATE)
            face=screen_point(board,candidate_window,"""()=>{const r=document.querySelector('.flow-node').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio]}""")
            def click_window(point,owner):
                win32api.SetCursorPos(point)
                time.sleep(.2)
                h=win32gui.WindowFromPoint(point)
                assert h and win32gui.GetAncestor(h,win32con.GA_ROOT)==owner
                win32api.mouse_event(win32con.MOUSEEVENTF_LEFTDOWN,0,0)
                win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
            source.contexts[0].new_cdp_session(board).send('Emulation.setFocusEmulationEnabled',{'enabled':False})
            click_window(face,candidate_window)
            wait(lambda:board.evaluate("document.hasFocus()&&!!document.querySelector('.node-detail')"),'focused native details')
            click_window(end,editor_window)
            wait(lambda:win32gui.GetForegroundWindow()==editor_window,'focused VS Code window')
            result['boardAfterFocusChange']=board.evaluate("({focused:document.hasFocus(),details:document.querySelectorAll('.node-detail').length})")
            wait(lambda:board.evaluate("!document.querySelector('.node-detail')"),'native blur closes details')
            result['externalFocusClosedDetails']=True
            legacy_ref=board.evaluate("window.__TAURI__.core.invoke('load_config').then(c=>c.abilities.find(a=>a.id==='drop-three').referenceResourceIds[1])")
            board.evaluate("window.__TAURI__.core.invoke('open_manager',{mode:'library'}).then(()=>window.__TAURI__.core.invoke('show_manager'))")
            library=wait(lambda:next((p for p in source.contexts[0].pages if '/manager.html' in p.url),None),'library reopened')
            library.evaluate("id=>window.__TAURI__.core.invoke('add_ability',{ability:{id:'legacy-export',name:'旧单图',prompt:'单图',referenceResourceId:id,cover:''}})",legacy_ref)
            library.evaluate("window.__TAURI__.core.invoke('close_manager')")
            board.evaluate("document.querySelector('#notch').click()")
            legacy_card=board.locator('#abilities [data-preset="legacy-export"]')
            legacy_card.scroll_into_view_if_needed()
            board.wait_for_timeout(350)
            start=screen_point(board,candidate_window,"""()=>{const r=document.querySelector('#abilities [data-preset="legacy-export"]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,devicePixelRatio]}""")
            destination=page.get_by_role('treeitem',name='legacy-received',exact=True).first
            destination.scroll_into_view_if_needed()
            bounds=destination.bounding_box()
            dest=(round(ox+(bounds['x']+bounds['width']/2)*scale),round(oy+(bounds['y']+bounds['height']/2)*scale))
            drag(start,dest)
            wait(lambda:len(list(legacy_dir.glob('*.jpg')))==1,'legacy single-file receiver')
            last_drop=page.evaluate('window.fixtureDrops.at(-1)')
            assert len(last_drop['files'])==1 and last_drop['text']=='单图'
            result['legacySingleHash']=hashlib.sha256((legacy_dir/last_drop['files'][0]).read_bytes()).hexdigest()
            assert result['legacySingleHash']==hashes[1]
            result['taskCount']=len(board.evaluate("window.__TAURI__.core.invoke('task_snapshot')"))
            assert result['taskCount']==0
    finally:
        if button_down:
            win32api.mouse_event(win32con.MOUSEEVENTF_LEFTUP,0,0)
        if selected:
            original.SwitchDesktop()
        for handle,proc in [(candidate_window,candidate),(editor_window,editor)]:
            if proc:
                owned=windows(win32process.GetProcessId(proc))
                for h in owned:
                    if h==handle or handle is None:
                        win32gui.PostMessage(h,win32con.WM_CLOSE,0,0)
                result.setdefault('shutdown',[]).append(win32event.WaitForSingleObject(proc,10000))
                proc.Close()
        (out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
        desktop_before.SetThreadDesktop()
        win32api.SetCursorPos(old_cursor)
        desk.CloseDesktop()
        original.CloseDesktop()


if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('candidate',type=Path)
    ap.add_argument('sha')
    args=ap.parse_args()
    exe=args.candidate.resolve(strict=True)
    if hashlib.sha256(exe.read_bytes()).hexdigest().lower()!=args.sha.lower():
        raise SystemExit('candidate identity changed')
    out=BASE/'evidence'/'preset-flow'/('external-'+uuid.uuid4().hex)
    out.mkdir(parents=True)
    print(out,flush=True)
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=1) as pool:
        pool.submit(run,exe,args.sha,out).result()
