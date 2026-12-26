#pragma once

// [Nova] How well the match server keeps up, once every ten seconds while somebody is in the match:
//   [Perf] 10 s: 58 updates/s, worst gap 24 ms | sending the world 3.1 ms, worst 9 (looking 1.2) | 412 of 20311 objects | 1 player(s)
// A player whose server stops for longer than their game remembers their moves (about 1.5 s) is pulled back, so
// "worst gap" is the number to look at when somebody says they are teleported.

#include <Windows.h>
#include <algorithm>
#include <format>
#include <iostream>

namespace NovaPerf
{
	inline double Now() // seconds
	{
		static const double Period = [] { LARGE_INTEGER F; QueryPerformanceFrequency(&F); return 1.0 / double(F.QuadPart); }();
		LARGE_INTEGER T; QueryPerformanceCounter(&T);
		return double(T.QuadPart) * Period;
	}

	struct Span
	{
		double Total = 0, Worst = 0;
		void Add(double Seconds) { Total += Seconds; Worst = (std::max)(Worst, Seconds); }
	};

	inline Span Gap, Sending, Looking;
	inline int Updates = 0, Players = 0, Objects = 0, Sent = 0;
	inline double Since = 0, Last = 0;

	// Once per update of the match, before anything else.
	inline void Update()
	{
		const double T = Now();

		if (Last)
			Gap.Add(T - Last);

		Last = T;
		Updates++;

		if (!Since)
			Since = T;

		if (T - Since < 10)
			return;

		if (Players)
			std::cout << std::format("[Perf] {:.0f} s: {:.0f} updates/s, worst gap {:.0f} ms | sending the world {:.1f} ms, worst {:.0f} (looking {:.1f}) | {} of {} objects | {} player(s)\n",
				T - Since, Updates / (T - Since), Gap.Worst * 1000, Sending.Total * 1000 / Updates, Sending.Worst * 1000, Looking.Total * 1000 / Updates, Sent, Objects, Players);

		Gap = Sending = Looking = {};
		Updates = 0;
		Since = T;
	}
}
