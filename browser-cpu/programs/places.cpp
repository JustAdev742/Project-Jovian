// Where things are: the desktop, a window's outline, whose the mouse is, and messages asked for by kind. A program that
// gets one of these wrong never finds the button under the mouse. Its window stays hidden.
#include <windows.h>
#include <cstdio>
#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")

static const char* yes(bool b) { return b ? "yes" : "no"; }
static void outline(const char* name, HRGN r, const POINT (&at)[9]) {
    printf("%s:", name); for (auto& p : at) printf(" %d", PtInRegion(r, p.x, p.y) ? 1 : 0); printf(", thrown away %s\n", yes(DeleteObject(r)));
}

static int told = 0, lastW = 0, lastH = 0;
static LRESULT CALLBACK sized(HWND o, UINT m, WPARAM a, LPARAM b) { if (m == WM_SIZE) { told++; lastW = LOWORD(b); lastH = HIWORD(b); } return DefWindowProcW(o, m, a, b); }

int main() {
    int w = GetSystemMetrics(SM_CXSCREEN), h = GetSystemMetrics(SM_CYSCREEN), left = GetSystemMetrics(SM_XVIRTUALSCREEN), top = GetSystemMetrics(SM_YVIRTUALSCREEN), across = GetSystemMetrics(SM_CXVIRTUALSCREEN), down = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    printf("a screen: %s, the desktop covers it: %s, screens: %s\n", yes(w > 0 && h > 0), yes(left <= 0 && top <= 0 && left + across >= w && top + down >= h), yes(GetSystemMetrics(SM_CMONITORS) >= 1));
    printf("mouse here: %s, buttons: %s\n", yes(GetSystemMetrics(SM_MOUSEPRESENT) != 0), yes(GetSystemMetrics(SM_CMOUSEBUTTONS) >= 2));

    const POINT at[9] = { { 0, 0 }, { 50, 30 }, { 99, 59 }, { 100, 59 }, { 99, 60 }, { -1, 5 }, { 5, -1 }, { 1, 1 }, { 98, 1 } };
    outline("box", CreateRectRgn(0, 0, 100, 60), at);
    outline("box the other way round", CreateRectRgn(100, 60, 0, 0), at);
    outline("round corners", CreateRoundRectRgn(0, 0, 101, 61, 24, 24), at);
    outline("empty", CreateRectRgn(0, 0, 0, 0), at);

    WNDCLASSW c = {}; c.lpfnWndProc = DefWindowProcW; c.hInstance = GetModuleHandleW(nullptr); c.lpszClassName = L"places"; RegisterClassW(&c);
    HWND window = CreateWindowExW(0, L"places", L"places", WS_OVERLAPPEDWINDOW, 20, 20, 400, 300, nullptr, nullptr, c.hInstance, nullptr);
    printf("window: %s, someone has the mouse: %s\n", yes(window != nullptr), yes(GetCapture() != nullptr));
    HWND before = SetCapture(window); printf("had it before: %s, has it now: %s\n", yes(before != nullptr), yes(GetCapture() == window));
    bool gone = ReleaseCapture(); printf("let go: %s, someone has it: %s\n", yes(gone), yes(GetCapture() != nullptr));

    MSG m; while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
    PostMessageW(window, WM_APP + 1, 11, 22); PostMessageW(window, WM_APP + 2, 33, 44);
    printf("sent straight by others: %s\n", yes(PeekMessageW(&m, nullptr, 0, 0, PM_NOREMOVE | PM_QS_SENDMESSAGE)));
    printf("looked at: %s", yes(PeekMessageW(&m, nullptr, 0, 0, PM_NOREMOVE))); printf(" %u %d\n", m.message - WM_APP, (int)m.wParam);
    while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) if (m.message > WM_APP) printf("taken: %u %d %d\n", m.message - WM_APP, (int)m.wParam, (int)m.lParam);
    printf("closed: %s\n", yes(DestroyWindow(window)));

    // a window that is given a size hears of it before the call returns, and only when the size is a new one
    c.lpfnWndProc = sized; c.lpszClassName = L"sized"; RegisterClassW(&c); HWND bare = CreateWindowExW(0, L"sized", L"sized", WS_POPUP, 0, 0, 640, 360, nullptr, nullptr, c.hInstance, nullptr);
    auto tell = [&](const char* what) { RECT r; GetClientRect(bare, &r); printf("%s: told %d times, last %dx%d, it is %ldx%ld\n", what, told, lastW, lastH, r.right, r.bottom); told = 0; }; told = 0;
    SetWindowPos(bare, nullptr, 0, 0, 800, 450, SWP_NOZORDER | SWP_NOACTIVATE); tell("larger");
    SetWindowPos(bare, nullptr, 0, 0, 800, 450, SWP_NOZORDER | SWP_NOACTIVATE); tell("the same again");
    SetWindowPos(bare, nullptr, 10, 10, 1, 1, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE); tell("only moved");
    SetWindowPos(bare, nullptr, 0, 0, 320, 200, SWP_NOZORDER | SWP_NOACTIVATE); tell("smaller"); DestroyWindow(bare);
    return 5;
}
