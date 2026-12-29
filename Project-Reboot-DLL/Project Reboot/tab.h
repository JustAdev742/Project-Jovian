#pragma once

// The match server inside a browser tab (NOVA_TAB). There the game runs in Nova's own layer (browser-cpu), which can let
// somebody else answer for a function without changing the game's code. So MinHook is not needed, and not linked: these
// have its names, so that the rest of the match server is the same as on a PC.

#include <Windows.h>
#include <cstdio>

typedef enum { MH_UNKNOWN = -1, MH_OK = 0, MH_ERROR_NOT_CREATED = 4, MH_ERROR_NOT_EXECUTABLE = 7, MH_ERROR_UNSUPPORTED_FUNCTION = 8 } MH_STATUS;

#define MH_ALL_HOOKS nullptr

namespace NovaTab
{
	struct Turned { void* Target; void* To; bool bOn; };

	inline Turned List[64];
	inline int Count = 0;

	// 1: every call goes through it from now on. 2: calls that were translated before may still reach the game's own.
	inline auto Turn = (int(*)(void* Target, void* To, void** Original))nullptr;

	// Tells the page how the match is going: its phase (EAthenaGamePhase) and how many play in it. 0, 0: there is none any more.
	inline auto Say = (void(*)(int Phase, int Players))nullptr;

	inline void Tell(int Phase, int Players)
	{
		if (Say)
			Say(Phase, Players);
	}

	inline Turned* Find(void* Target)
	{
		for (int i = 0; i < Count; i++)
			if (List[i].Target == Target)
				return &List[i];

		return nullptr;
	}
}

inline MH_STATUS MH_Initialize()
{
	NovaTab::Turn = decltype(NovaTab::Turn)(GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "NovaTurn"));
	NovaTab::Say = decltype(NovaTab::Say)(GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "NovaTell"));
	return NovaTab::Turn ? MH_OK : MH_ERROR_UNSUPPORTED_FUNCTION;
}

inline MH_STATUS MH_CreateHook(void* Target, void* To, void** Original)
{
	if (!Target || !NovaTab::Turn || NovaTab::Count == 64)
		return MH_ERROR_NOT_EXECUTABLE;

	// Asked for with nobody in its place yet, only to learn where the game's own function will be.
	const int Result = NovaTab::Turn(Target, nullptr, Original);
	printf("[Tab] 0x%llx is answered for%s\n", (unsigned long long)Target - (unsigned long long)GetModuleHandleW(NULL), Result == 1 ? "" : ", but it is not in turns.mjs");

	if (auto Known = NovaTab::Find(Target))
		Known->To = To;
	else
		NovaTab::List[NovaTab::Count++] = { Target, To, false };

	return MH_OK;
}

inline MH_STATUS MH_EnableHook(void* Target)
{
	auto Known = NovaTab::Find(Target);

	if (!Known)
		return MH_ERROR_NOT_CREATED;

	Known->bOn = true;
	NovaTab::Turn(Target, Known->To, nullptr);
	return MH_OK;
}

inline MH_STATUS MH_DisableHook(void* Target)
{
	for (int i = 0; i < NovaTab::Count; i++)
		if (NovaTab::List[i].bOn && (Target == MH_ALL_HOOKS || NovaTab::List[i].Target == Target))
		{
			NovaTab::List[i].bOn = false;
			NovaTab::Turn(NovaTab::List[i].Target, nullptr, nullptr);
		}

	return MH_OK;
}

inline const char* MH_StatusToString(MH_STATUS Status)
{
	return Status == MH_OK ? "MH_OK" : Status == MH_ERROR_NOT_CREATED ? "MH_ERROR_NOT_CREATED" : Status == MH_ERROR_NOT_EXECUTABLE ? "MH_ERROR_NOT_EXECUTABLE" : "MH_ERROR_UNSUPPORTED_FUNCTION";
}
