"""Resize the asset library on its isolated acceptance desktop."""
import ctypes
from ctypes import wintypes as w
import re
import sys

desktop_name, pid, width, height = sys.argv[1:]
assert re.fullmatch(r"QuickGenArke-[a-f0-9]{32}", desktop_name)
user = ctypes.WinDLL("user32", use_last_error=True)
callback = ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
def api(name, result, *args):
    function = getattr(user, name)
    function.argtypes, function.restype = args, result
    return function
open_desktop = api("OpenDesktopW", w.HANDLE, w.LPCWSTR, w.DWORD, w.BOOL, w.DWORD)
desktop = open_desktop(desktop_name, 0, False, 0x41)
assert desktop
try:
    matches = []
    @callback
    def collect(window, _):
        owner = w.DWORD()
        api("GetWindowThreadProcessId", w.DWORD, w.HWND, ctypes.POINTER(w.DWORD))(window, ctypes.byref(owner))
        if owner.value == int(pid):
            title = ctypes.create_unicode_buffer(256)
            api("GetWindowTextW", ctypes.c_int, w.HWND, w.LPWSTR, ctypes.c_int)(window, title, len(title))
            if title.value == "TempKit · 资产库":
                matches.append(window)
        return True
    assert api("EnumDesktopWindows", w.BOOL, w.HANDLE, callback, w.LPARAM)(desktop, collect, 0)
    assert len(matches) == 1
    dpi = api("GetDpiForWindow", w.UINT, w.HWND)(matches[0])
    outer, client = w.RECT(), w.RECT()
    assert api("GetWindowRect",w.BOOL,w.HWND,ctypes.POINTER(w.RECT))(matches[0], ctypes.byref(outer)) and api("GetClientRect",w.BOOL,w.HWND,ctypes.POINTER(w.RECT))(matches[0], ctypes.byref(client))
    origin = w.POINT(0, 0)
    assert api("ClientToScreen", w.BOOL, w.HWND, ctypes.POINTER(w.POINT))(matches[0], ctypes.byref(origin))
    assert origin.y - outer.top < 16*dpi/96, "native title bar occupies client space"
    assert api("SetWindowPos", w.BOOL, w.HWND, w.HWND, ctypes.c_int, ctypes.c_int,
               ctypes.c_int, ctypes.c_int, w.UINT)(matches[0], None, 0, 0, round(int(width)*dpi/96)+outer.right-outer.left-client.right, round(int(height)*dpi/96)+outer.bottom-outer.top-client.bottom, 0x16)
finally:
    api("CloseDesktop", w.BOOL, w.HANDLE)(desktop)
