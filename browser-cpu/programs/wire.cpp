// A program that uses the network in the ways games do: waiting, not waiting, select, events, and talking to itself.
// Needs test/network.mjs, whose server it talks to: wire.exe <port of the server> <a port where nobody is> <port of a match>
// The "match" sends every datagram back with its bytes turned round.
#define _WINSOCK_DEPRECATED_NO_WARNINGS
#include <winsock2.h>
#include <ws2tcpip.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>
#pragma comment(lib, "ws2_32")

static sockaddr_in home(int port) { sockaddr_in a{}; a.sin_family = AF_INET; a.sin_port = htons((u_short)port); a.sin_addr.s_addr = htonl(INADDR_LOOPBACK); return a; }
static SOCKET tcp() { return socket(AF_INET, SOCK_STREAM, IPPROTO_TCP); }
static int go(SOCKET s, int port) { sockaddr_in a = home(port); return connect(s, (sockaddr*)&a, sizeof a) ? WSAGetLastError() : 0; }
static void quiet(SOCKET s, u_long on = 1) { ioctlsocket(s, FIONBIO, &on); }
static unsigned sum(const std::string& s) { unsigned h = 2166136261u; for (unsigned char c : s) h = (h ^ c) * 16777619u; return h; }
static std::string all(SOCKET s) { std::string t; char b[5000]; int n; while ((n = recv(s, b, sizeof b, 0)) > 0) t.append(b, n); if (n < 0) printf("  recv failed %d\n", WSAGetLastError()); return t; }
static int look(SOCKET s, bool reading, bool writing, int ms) {
    fd_set r, w, e; FD_ZERO(&r); FD_ZERO(&w); FD_ZERO(&e); if (reading) FD_SET(s, &r); if (writing) FD_SET(s, &w); FD_SET(s, &e); timeval t{ ms / 1000, ms % 1000 * 1000 };
    const int n = select(0, &r, &w, &e, &t); return n < 0 ? -WSAGetLastError() : (FD_ISSET(s, &r) ? 1 : 0) | (FD_ISSET(s, &w) ? 2 : 0) | (FD_ISSET(s, &e) ? 4 : 0) | n << 4;
}
static int fault(SOCKET s) { int e = -1, n = sizeof e; getsockopt(s, SOL_SOCKET, SO_ERROR, (char*)&e, &n); return e; }

int main(int count, char** args) {
    const int port = count > 1 ? atoi(args[1]) : 0, nobody = count > 2 ? atoi(args[2]) : 0, match = count > 3 ? atoi(args[3]) : 0;
    printf("before starting: %d\n", socket(AF_INET, SOCK_STREAM, 0) == INVALID_SOCKET ? 1 : 0);
    WSADATA d{}; const int started = WSAStartup(MAKEWORD(2, 2), &d); printf("start %d, version %x\n", started, d.wVersion);

    printf("names\n");
    for (const char* name : { "127.0.0.1", "localhost", "10.1.2.3" }) {
        addrinfo hint{}, *r = nullptr; hint.ai_family = AF_INET; hint.ai_socktype = SOCK_STREAM; const int e = getaddrinfo(name, "8080", &hint, &r); char t[64] = "";
        if (!e) inet_ntop(AF_INET, &((sockaddr_in*)r->ai_addr)->sin_addr, t, sizeof t); printf("  %s: %d %s %d %d\n", name, e, t, r ? ntohs(((sockaddr_in*)r->ai_addr)->sin_port) : 0, r ? (int)r->ai_addrlen : 0); if (r) freeaddrinfo(r);
    }
    { addrinfo hint{}, *r = nullptr; hint.ai_flags = AI_NUMERICHOST; hint.ai_family = AF_INET; printf("  a name where only numbers may be: %d\n", getaddrinfo("nobody.example", nullptr, &hint, &r)); }
    { in_addr a{}; printf("  %d %x, %d, %lx\n", inet_pton(AF_INET, "1.2.3.4", &a), a.s_addr, inet_pton(AF_INET, "1.2.3", &a), inet_addr("9.8.7.6")); }

    printf("waiting\n");
    { SOCKET s = tcp(); printf("  connect %d", go(s, port)); const std::string q = "GET /hello HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"; printf(", send %d\n", send(s, q.data(), (int)q.size(), 0)); const std::string a = all(s); const size_t k = a.find("\r\n\r\n"); printf("  %s | %s\n", a.substr(0, a.find("\r\n")).c_str(), k == a.npos ? "-" : a.substr(k + 4).c_str());
      sockaddr_in p{}; int n = sizeof p; printf("  the other side: %d, port %d\n", getpeername(s, (sockaddr*)&p, &n), ntohs(p.sin_port) == port); n = sizeof p; printf("  this side: %d, has a port %d\n", getsockname(s, (sockaddr*)&p, &n), p.sin_port != 0); printf("  close %d, again %d", closesocket(s), closesocket(s)); printf(" %d\n", WSAGetLastError()); }
    { SOCKET s = tcp(); printf("  nobody there: %d\n", go(s, nobody)); closesocket(s); }
    { SOCKET s = tcp(); char b[4]; printf("  not connected: recv %d", recv(s, b, 4, 0)); printf(" %d, send %d", WSAGetLastError(), send(s, b, 4, 0)); printf(" %d\n", WSAGetLastError()); closesocket(s); }

    printf("a lot\n");
    { SOCKET s = tcp(); go(s, port); const int big = 3000000; std::string q = "POST /back HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: " + std::to_string(big) + "\r\n\r\n", body; for (int k = 0; k < big; k++) body += (char)(k * 7 + k / 251);
      std::thread away([&] { std::string t = q + body; for (size_t k = 0; k < t.size();) { const int n = send(s, t.data() + k, (int)(t.size() - k < 100000 ? t.size() - k : 100000), 0); if (n <= 0) { printf("  send failed %d\n", WSAGetLastError()); break; } k += n; } });
      const std::string a = all(s); away.join(); const size_t k = a.find("\r\n\r\n"); printf("  back: %d bytes, the same %d\n", (int)(a.size() - k - 4), sum(a.substr(k + 4)) == sum(body)); closesocket(s); }

    printf("not waiting\n");
    { SOCKET s = tcp(); quiet(s); printf("  connect %d", go(s, port)); printf(", then %x", look(s, true, true, 5000)); printf(", fault %d\n", fault(s)); char b[4000]; printf("  recv %d", recv(s, b, 10, 0)); printf(" %d\n", WSAGetLastError());
      const char* q = "GET /slow HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"; send(s, q, (int)strlen(q), 0); printf("  soon %x", look(s, true, false, 20)); printf(", later %x\n", look(s, true, false, 5000)); u_long n = 0; ioctlsocket(s, FIONREAD, &n); printf("  something waits %d, a look at it %d", n > 0, recv(s, b, 4, MSG_PEEK)); printf(" %.4s", b); recv(s, b, 4, 0); printf(", then %.4s\n", b); 
      while (look(s, true, false, 5000) == 0x11 && recv(s, b, sizeof b, 0) > 0) {} printf("  at the end %x", look(s, true, false, 5000)); printf(", recv %d\n", recv(s, b, 10, 0)); closesocket(s); }
    { SOCKET s = tcp(); quiet(s); const int c = go(s, nobody), l = look(s, false, true, 9000); printf("  nobody there: connect %d, then %x, fault %d", c, l, fault(s)); printf(", after that %d\n", fault(s)); closesocket(s); }

    printf("events\n");
    { SOCKET s = tcp(); WSAEVENT e = WSACreateEvent(); WSANETWORKEVENTS w; printf("  select %d", WSAEventSelect(s, e, FD_CONNECT | FD_READ | FD_WRITE | FD_CLOSE)); printf(", connect %d\n", go(s, port)); long seen = 0; std::string t; char b[3000]; bool asked = false;
      for (int k = 0; k < 200 && !(seen & FD_CLOSE); k++) { if (WSAWaitForMultipleEvents(1, &e, FALSE, 5000, FALSE) != WSA_WAIT_EVENT_0) { printf("  nothing came\n"); break; } WSAEnumNetworkEvents(s, e, &w); seen |= w.lNetworkEvents;
        if (!asked && seen & FD_CONNECT) { asked = true; printf("  connected, code %d\n", w.iErrorCode[FD_CONNECT_BIT]); const char* q = "GET /hello HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"; send(s, q, (int)strlen(q), 0); } if (w.lNetworkEvents & (FD_READ | FD_CLOSE)) { int n; while ((n = recv(s, b, sizeof b, 0)) > 0) t.append(b, n); } }
      printf("  told of %lx, answer %.15s\n", seen, t.c_str()); printf("  nothing more: %d\n", WSAWaitForMultipleEvents(1, &e, FALSE, 30, FALSE) == WSA_WAIT_TIMEOUT); closesocket(s); WSACloseEvent(e); }

    printf("itself\n");
    { SOCKET l = tcp(); sockaddr_in a = home(0); int n = sizeof a; printf("  bind %d", bind(l, (sockaddr*)&a, sizeof a)); printf(", listen %d", listen(l, 5)); printf(", name %d\n", getsockname(l, (sockaddr*)&a, &n)); const int at = ntohs(a.sin_port); printf("  empty: %x\n", look(l, true, false, 10));
      std::thread other([at] { SOCKET s = tcp(); go(s, at); send(s, "one two", 7, 0); shutdown(s, SD_SEND); const std::string t = all(s); printf("  the caller got \"%s\"\n", t.c_str()); closesocket(s); });
      SOCKET s = accept(l, nullptr, nullptr); const std::string t = all(s); printf("  the callee got \"%s\"\n", t.c_str()); send(s, "three", 5, 0); closesocket(s); other.join(); closesocket(l); }
    { SOCKET x = socket(AF_INET, SOCK_DGRAM, 0), y = socket(AF_INET, SOCK_DGRAM, 0); sockaddr_in a = home(0); int n = sizeof a; bind(x, (sockaddr*)&a, sizeof a); getsockname(x, (sockaddr*)&a, &n); sendto(y, "first", 5, 0, (sockaddr*)&a, sizeof a); sendto(y, "second", 6, 0, (sockaddr*)&a, sizeof a);
      char b[20] = ""; sockaddr_in f{}; n = sizeof f; int k = recvfrom(x, b, 20, 0, (sockaddr*)&f, &n); printf("  datagram %d %.*s from a port %d\n", k, k, b, f.sin_port != 0); k = recvfrom(x, b, 3, 0, nullptr, nullptr); printf("  too long for the room: %d %d %.3s\n", k, WSAGetLastError(), b); quiet(x); printf("  none left: %d", recvfrom(x, b, 20, 0, nullptr, nullptr)); printf(" %d\n", WSAGetLastError()); closesocket(x); closesocket(y); }

    printf("closed by another thread\n"); // while somebody waits for it: that must not last for ever
    auto closed = [](const char* what, SOCKET s, auto wait) { int r = 0, e = 0; std::thread t([&] { r = wait(); e = r < 0 ? WSAGetLastError() : 0; }); Sleep(120); closesocket(s); t.join(); printf("  %s: %d, %d\n", what, r, e); };
    { SOCKET s = tcp(); go(s, port); closed("recv", s, [s] { char b[4]; return recv(s, b, 4, 0); }); }
    { SOCKET s = socket(AF_INET, SOCK_DGRAM, 0); sockaddr_in a = home(0); bind(s, (sockaddr*)&a, sizeof a); closed("recvfrom", s, [s] { char b[4]; return recvfrom(s, b, 4, 0, nullptr, nullptr); }); }
    { SOCKET s = tcp(); sockaddr_in a = home(0); bind(s, (sockaddr*)&a, sizeof a); listen(s, 1); closed("accept", s, [s] { return accept(s, nullptr, nullptr) == INVALID_SOCKET ? -1 : 1; }); }
    { SOCKET s = tcp(); go(s, port); closed("select", s, [s] { return look(s, true, false, 5000); }); }

    printf("a match\n");
    { SOCKET s = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP); quiet(s); sockaddr_in a = home(0), to = home(match), from{}; a.sin_addr.s_addr = 0; int v = 0x8000; printf("  bind %d", bind(s, (sockaddr*)&a, sizeof a)); printf(", room %d", setsockopt(s, SOL_SOCKET, SO_RCVBUF, (char*)&v, sizeof v));
      char b[2000]; int n = sizeof from; printf(", nothing yet %d", recvfrom(s, b, sizeof b, 0, (sockaddr*)&from, &n)); printf(" %d\n", WSAGetLastError()); printf("  sent %d", sendto(s, "hello", 5, 0, (sockaddr*)&to, sizeof to)); printf(", heard %x", look(s, true, false, 5000));
      n = sizeof from; memset(b, 0, sizeof b); int k = recvfrom(s, b, sizeof b, 0, (sockaddr*)&from, &n); printf(", %d \"%s\" from %s, the right port %d\n", k, b, inet_ntoa(from.sin_addr), from.sin_port == to.sin_port);
      int good = 0, bad = 0; for (int round = 0; round < 300; round++) { const int size = 1 + round * 97 % 1400; for (int j = 0; j < size; j++) b[j] = (char)(round + j * 3); sendto(s, b, size, 0, (sockaddr*)&to, sizeof to);
        if (!(look(s, true, false, 5000) & 1)) { bad++; continue; } char c[2000]; k = recvfrom(s, c, sizeof c, 0, nullptr, nullptr); bool same = k == size; for (int j = 0; same && j < size; j++) same = c[j] == b[size - 1 - j]; same ? good++ : bad++; }
      printf("  back and forth: %d right, %d wrong\n", good, bad); for (int j = 0; j < 40; j++) { b[0] = (char)j; sendto(s, b, 1200, 0, (sockaddr*)&to, sizeof to); } int come = 0; while (come < 40 && look(s, true, false, 3000) & 1) if (recvfrom(s, b, sizeof b, 0, nullptr, nullptr) == 1200) come++; printf("  40 at once: %d came back\n", come);
      printf("  connected %d", connect(s, (sockaddr*)&to, sizeof to)); send(s, "abc", 3, 0); look(s, true, false, 5000); k = recv(s, b, sizeof b, 0); printf(", %d %.*s\n", k, k > 0 ? k : 0, b); closesocket(s); }

    printf("options\n");
    { SOCKET s = tcp(); int v = 1, n = sizeof v; printf("  set %d", setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (char*)&v, sizeof v)); v = 0; printf(", get %d", getsockopt(s, IPPROTO_TCP, TCP_NODELAY, (char*)&v, &n)); printf(" %d", v != 0); n = sizeof v; getsockopt(s, SOL_SOCKET, SO_TYPE, (char*)&v, &n); printf(", kind %d\n", v);
      DWORD late = 60; setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (char*)&late, sizeof late); go(s, port); char b[4]; printf("  patience: recv %d", recv(s, b, 4, 0)); printf(" %d\n", WSAGetLastError()); closesocket(s); }
    printf("goodbye %d\n", WSACleanup()); return 0;
}
