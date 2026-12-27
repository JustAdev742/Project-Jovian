// Nova Hills: a small landscape to fly over, made for trying the layer with a program that has its own window.
// An ordinary Windows program. W A S D and the mouse to fly, Space and C for up and down, Shift for faster, Esc to leave.
// hills.exe --bench 200 : draws that many pictures of a fixed flight without a window, prints the time and a check number.
#include <windows.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <vector>

const int N = 1024, W = 960, H = 540;
static std::vector<float> ground(N * N);
static std::vector<uint32_t> paint(N * N), screen(W * H);
struct Eye { float x, y, z, turn, tilt; };

static float grain(int x, int y) { uint32_t h = (uint32_t)x * 0x9E3779B1u ^ (uint32_t)y * 0x85EBCA77u; h ^= h >> 15; h *= 0x2C1B3C6Du; h ^= h >> 12; return (h & 0xffffff) / 16777216.0f; }
static float noise(float x, float y, int around) { // smooth, and the same again after `around` steps, so that the land has no edge
    int i = (int)floorf(x), j = (int)floorf(y); float u = x - i, v = y - j; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
    auto g = [&](int a, int b) { return grain(a & (around - 1), b & (around - 1)); };
    return (g(i, j) * (1 - u) + g(i + 1, j) * u) * (1 - v) + (g(i, j + 1) * (1 - u) + g(i + 1, j + 1) * u) * v;
}
static uint32_t rgb(float r, float g, float b) { auto c = [](float v) { return (uint32_t)(v < 0 ? 0 : v > 1 ? 255 : v * 255); }; return c(r) << 16 | c(g) << 8 | c(b); }
static uint32_t blend(uint32_t a, uint32_t b, uint32_t k) { // k of 256 parts b
    uint32_t rb = ((a & 0xff00ff) * (256 - k) + (b & 0xff00ff) * k) >> 8, g = ((a & 0xff00) * (256 - k) + (b & 0xff00) * k) >> 8; return (rb & 0xff00ff) | (g & 0xff00);
}

static void make() {
    for (int y = 0; y < N; y++) for (int x = 0; x < N; x++) {
        float h = 0, size = 1; for (int k = 0, cells = 8; k < 7; k++, cells *= 2, size *= 0.47f) h += size * noise(x * cells / (float)N, y * cells / (float)N, cells);
        h = h / 1.87f; float ridge = 1 - fabsf(2 * noise(x * 6 / (float)N * 1.3333334f, y * 6 / (float)N * 1.3333334f, 8) - 1);
        h = h * h * 210 + ridge * ridge * 46 * h; ground[y * N + x] = h < 34 ? 34 : h;
    }
    for (int y = 0; y < N; y++) for (int x = 0; x < N; x++) {
        float h = ground[y * N + x], dx = ground[y * N + ((x + 1) & (N - 1))] - h, dy = ground[((y + 1) & (N - 1)) * N + x] - h;
        float light = (0.62f - 0.55f * dx - 0.3f * dy) / sqrtf(1 + dx * dx + dy * dy), dots = grain(x, y) * 0.08f, steep = fabsf(dx) + fabsf(dy);
        light = light < 0.18f ? 0.18f : light > 1.15f ? 1.15f : light;
        float r, g, b;
        if (h <= 34) { r = 0.09f; g = 0.30f + dots * 0.3f; b = 0.42f + dots * 0.4f; light = 1; }
        else if (h < 37) { r = 0.78f; g = 0.70f; b = 0.50f; }
        else if (steep > 1.7f || h > 128) { r = 0.42f + dots; g = 0.38f + dots; b = 0.40f + dots; if (h > 132 && steep < 1.9f) r = g = b = 0.92f; }
        else { float t = (h - 37) / 90; r = 0.24f + 0.32f * t + dots; g = 0.46f - 0.06f * t + dots; b = 0.20f + dots * 0.5f; }
        paint[y * N + x] = rgb(r * light, g * light, b * light);
    }
}

static void draw(const Eye& e) {
    const float scale = W * 0.62f, far_ = 1500; const float horizon = H * 0.5f + e.tilt * scale;
    static uint32_t sky[H * 3];
    for (int k = 0; k < H * 3; k++) { float t = k / (H * 1.5f); if (t > 1) t = 1; sky[k] = rgb(0.80f - 0.52f * t, 0.84f - 0.36f * t, 0.88f - 0.10f * t); }
    const uint32_t haze = sky[0];
    for (int x = 0; x < W; x++) {
        const float a = (x - W * 0.5f) / scale, dx = cosf(e.turn) - sinf(e.turn) * a, dy = sinf(e.turn) + cosf(e.turn) * a;
        int top = H;
        for (float z = 1, step = 0.45f; z < far_ && top > 0; z += step, step *= 1.0065f) {
            const float px = e.x + dx * z, py = e.y + dy * z; const int i = (int)floorf(px), j = (int)floorf(py);
            const int at = (j & (N - 1)) * N + (i & (N - 1)); float h = ground[at];
            if (z < 160) { // near by, the land is smooth between its points
                const float u = px - i, v = py - j; const int r = (j & (N - 1)) * N + ((i + 1) & (N - 1)), d = ((j + 1) & (N - 1)) * N + (i & (N - 1)), b = ((j + 1) & (N - 1)) * N + ((i + 1) & (N - 1));
                h = (h * (1 - u) + ground[r] * u) * (1 - v) + (ground[d] * (1 - u) + ground[b] * u) * v;
            }
            int y = (int)(horizon + (e.z - h) / z * scale); if (y >= top) continue; if (y < 0) y = 0;
            float f = z / far_; const uint32_t c = blend(paint[at], haze, (uint32_t)(f * f * 256));
            for (uint32_t* p = &screen[y * W + x]; y < top; y++, p += W) *p = c;
            top = (int)(horizon + (e.z - h) / z * scale); if (top < 0) top = 0;
        }
        for (int y = 0; y < top; y++) { int k = (int)horizon - y; screen[y * W + x] = sky[k < 0 ? 0 : k >= H * 3 ? H * 3 - 1 : k]; }
    }
}
static float height(float x, float y) { return ground[((int)floorf(y) & (N - 1)) * N + ((int)floorf(x) & (N - 1))]; }

static Eye eye = { 200, 330, 120, 0.7f, -0.06f };
static bool down[256], running = true;

static LRESULT CALLBACK window(HWND w, UINT m, WPARAM a, LPARAM b) {
    switch (m) {
    case WM_KEYDOWN: down[a & 255] = true; if (a == VK_ESCAPE) DestroyWindow(w); return 0;
    case WM_KEYUP: down[a & 255] = false; return 0;
    case WM_KILLFOCUS: memset(down, 0, sizeof down); return 0;
    case WM_INPUT: {
        RAWINPUT r; UINT n = sizeof r;
        if (GetRawInputData((HRAWINPUT)b, RID_INPUT, &r, &n, sizeof(RAWINPUTHEADER)) != (UINT)-1 && r.header.dwType == RIM_TYPEMOUSE) {
            eye.turn += r.data.mouse.lLastX * 0.0022f; eye.tilt -= r.data.mouse.lLastY * 0.0022f; eye.tilt = eye.tilt < -0.8f ? -0.8f : eye.tilt > 0.8f ? 0.8f : eye.tilt;
        }
        return 0;
    }
    case WM_DESTROY: running = false; PostQuitMessage(0); return 0;
    }
    return DefWindowProcW(w, m, a, b);
}

static int bench(int frames) {
    LARGE_INTEGER f, a, b; QueryPerformanceFrequency(&f);
    QueryPerformanceCounter(&a); make(); QueryPerformanceCounter(&b);
    const double land = (b.QuadPart - a.QuadPart) * 1000.0 / f.QuadPart; uint32_t check = 2166136261u;
    QueryPerformanceCounter(&a);
    for (int k = 0; k < frames; k++) { Eye e = { 200 + k * 2.5f, 330 + k * 1.25f, 118 + 20 * sinf(k * 0.05f), 0.7f + k * 0.012f, -0.08f }; draw(e); check = (check ^ screen[(k * 7919) % (W * H)]) * 16777619u; }
    QueryPerformanceCounter(&b);
    for (uint32_t c : screen) check = (check ^ c) * 16777619u;
    const double ms = (b.QuadPart - a.QuadPart) * 1000.0 / f.QuadPart;
    printf("land %.0f ms | %d pictures in %.0f ms, %.1f a second | check %08x\n", land, frames, ms, frames * 1000 / ms, check);
    return 0;
}

int main(int argc, char** argv) {
    _set_FMA3_enable(0); // the same sums on every processor, so that the check numbers can be compared
    if (argc > 2 && !strcmp(argv[1], "--bench")) return bench(atoi(argv[2]));
    make();
    WNDCLASSW c = {}; c.lpfnWndProc = window; c.hInstance = GetModuleHandleW(nullptr); c.lpszClassName = L"NovaHills"; c.hCursor = LoadCursorW(nullptr, (LPCWSTR)IDC_ARROW); RegisterClassW(&c);
    RECT r = { 0, 0, W, H }; AdjustWindowRect(&r, WS_OVERLAPPEDWINDOW, FALSE);
    HWND w = CreateWindowExW(0, c.lpszClassName, L"Nova Hills", WS_OVERLAPPEDWINDOW | WS_VISIBLE, CW_USEDEFAULT, CW_USEDEFAULT, r.right - r.left, r.bottom - r.top, nullptr, nullptr, c.hInstance, nullptr);
    if (!w) { printf("no window (%lu)\n", GetLastError()); return 1; }
    ShowWindow(w, SW_SHOW); ShowCursor(FALSE);
    RAWINPUTDEVICE mouse = { 1, 2, 0, w }; RegisterRawInputDevices(&mouse, 1, sizeof mouse);
    HDC dc = GetDC(w); BITMAPINFO info = {}; info.bmiHeader = { sizeof(BITMAPINFOHEADER), W, -H, 1, 32, BI_RGB };
    LARGE_INTEGER f, last, now, second; QueryPerformanceFrequency(&f); QueryPerformanceCounter(&last); second = last; int frames = 0; double busy = 0;
    while (running) {
        for (MSG m; PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE);) { if (m.message == WM_QUIT) running = false; TranslateMessage(&m); DispatchMessageW(&m); }
        if (!running) break;
        QueryPerformanceCounter(&now); float t = (float)((now.QuadPart - last.QuadPart) / (double)f.QuadPart); last = now; if (t > 0.1f) t = 0.1f;
        const float look = 1.6f * t; eye.turn += (float)(down[VK_RIGHT] - down[VK_LEFT]) * look; eye.tilt += (float)(down[VK_UP] - down[VK_DOWN]) * look; // the arrow keys do what the mouse does
        eye.tilt = eye.tilt < -0.8f ? -0.8f : eye.tilt > 0.8f ? 0.8f : eye.tilt;
        const float go = (down[VK_SHIFT] ? 190.0f : 70.0f) * t, on = (float)(down['W'] - down['S']), side = (float)(down['D'] - down['A']);
        eye.x += (cosf(eye.turn) * on - sinf(eye.turn) * side) * go; eye.y += (sinf(eye.turn) * on + cosf(eye.turn) * side) * go; eye.z += (float)(down[VK_SPACE] - down['C']) * go * 0.7f;
        const float low = height(eye.x, eye.y) + 6; if (eye.z < low) eye.z = low; if (eye.z > 400) eye.z = 400;
        draw(eye); LARGE_INTEGER done; QueryPerformanceCounter(&done); busy += (done.QuadPart - now.QuadPart) * 1000.0 / f.QuadPart;
        RECT s; GetClientRect(w, &s); StretchDIBits(dc, 0, 0, s.right, s.bottom, 0, 0, W, H, screen.data(), &info, DIB_RGB_COLORS, SRCCOPY);
        frames++;
        if (now.QuadPart - second.QuadPart > f.QuadPart) { wchar_t title[96]; swprintf(title, 96, L"Nova Hills: %d pictures a second, %.1f ms to draw one", frames, busy / frames); SetWindowTextW(w, title); second = now; frames = 0; busy = 0; }
    }
    ReleaseDC(w, dc); return 0;
}
