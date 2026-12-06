"""Operate a file chooser only on a newly created TempKit test desktop."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import re
import sys
import time

desktop_name, pid, filename = sys.argv[1:]
assert re.fullmatch(r"QuickGenArke-[a-f0-9]{32}", desktop_name)
u = c.WinDLL("user32", use_last_error=True)
callback = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
def api(name, result, *args):
    fn = getattr(u, name)
    fn.restype, fn.argtypes = result, args
    return fn
open_desktop = api("OpenDesktopW", w.HANDLE, w.LPCWSTR, w.DWORD, w.BOOL, w.DWORD)
enum = api("EnumDesktopWindows", w.BOOL, w.HANDLE, callback, w.LPARAM)
children = api("EnumChildWindows", w.BOOL, w.HWND, callback, w.LPARAM)
klass = api("GetClassNameW", c.c_int, w.HWND, w.LPWSTR, c.c_int)
title = api("GetWindowTextW", c.c_int, w.HWND, w.LPWSTR, c.c_int)
process = api("GetWindowThreadProcessId", w.DWORD, w.HWND, c.POINTER(w.DWORD))
visible = api("IsWindowVisible", w.BOOL, w.HWND)
send = api("SendMessageW", c.c_ssize_t, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
post = api("PostMessageW", w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
desktop = open_desktop(desktop_name, 0, False, 0x41)
assert desktop, c.get_last_error()
def string(fn, hwnd):
    buf = c.create_unicode_buffer(256)
    fn(hwnd, buf, len(buf))
    return buf.value
def windows(fn, parent):
    rows = []
    fn(parent, callback(lambda h, _: rows.append(h) or True), 0)
    return rows
def manager_visible(rows):
    for hwnd in rows:
        owner = w.DWORD()
        process(hwnd, c.byref(owner))
        if owner.value == int(pid): print(ascii((string(title,hwnd),string(klass,hwnd),visible(hwnd))),flush=True)
        if owner.value == int(pid) and '能力管理' in string(title, hwnd) and visible(hwnd):
            return True
    return False
try:
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        dialogs = [h for h in windows(enum, desktop) if visible(h) and string(klass,h) == '#32770']
        if len(dialogs) == 1:
            break
        time.sleep(.1)
    else:
        raise RuntimeError('No file dialog on isolated desktop')
    dialog = dialogs[0]
    time.sleep(.8)
    stayed_open = manager_visible(windows(enum, desktop))
    if filename != '-':
        assert Path(filename).is_file()
        edits = [h for h in windows(children, dialog) if visible(h) and string(klass,h) == 'Edit']
        assert edits
        buf = c.create_unicode_buffer(str(Path(filename).resolve()))
        send(edits[0], 0x000C, 0, c.addressof(buf))
    assert post(dialog, 0x0111, 2 if filename == '-' else 1, 0)
    assert stayed_open, 'Manager hidden while file chooser active'
finally:
    api("CloseDesktop",w.BOOL,w.HANDLE)(desktop)
