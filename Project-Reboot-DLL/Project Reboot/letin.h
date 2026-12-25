#pragma once

// [Nova] Lets a player in when the game has no key to encrypt their connection with.
//
// Fortnite asks for an encrypted connection by putting an EncryptionToken in its first message. The server
// then has to look the key up in its own online session. A 7.40 match gets past that; 1.10's server has no
// such session here, so it answers "InvalidParams / Unable to get user or session" and hangs up on everybody.
// The game's setting for this (net.AllowEncryption) is read at start-up, before Nova's settings arrive.
//
// What the game does with the answer is two steps in one function: with a key it switches encryption on and
// then sends the challenge that starts the login; without one it closes the connection. So a missing key is
// passed on as a found one, and only then the switching-on is left out. The client accepts that: it encrypts
// only after the server tells it to. Players reach a match through Tailscale, which encrypts the traffic.

#include <Windows.h>
#include <cstdint>
#include <iostream>
#include <MinHook.h>
#include "definitions.h"
#include "modes.h"

namespace NovaLetIn
{
	constexpr uint8_t KeyFound = 1; // EEncryptionResponse::Success, the first byte of the answer

	inline bool bWithoutKey = false; // only ever touched on the game thread
	inline void(__fastcall* AnswerO)(void* World, uint8_t* Answer, void* Connection) = nullptr;
	inline void(__fastcall* SwitchOnO)(void* Connection, void* Key) = nullptr;

	inline void __fastcall AnswerDetour(void* World, uint8_t* Answer, void* Connection)
	{
		if (!Answer || *Answer == KeyFound)
			return AnswerO(World, Answer, Connection);

		const uint8_t Was = *Answer;
		*Answer = KeyFound;
		bWithoutKey = true;
		AnswerO(World, Answer, Connection);
		bWithoutKey = false;
		*Answer = Was;

		std::cout << "[Nova] a player is joining without an encryption key (the game's answer was " << int(Was) << ")" << std::endl;
	}

	inline void __fastcall SwitchOnDetour(void* Connection, void* Key)
	{
		if (!bWithoutKey)
			SwitchOnO(Connection, Key);
	}

	inline void Install()
	{
		// 7.40 has been letting players in without this. It stays exactly as it is.
		if (Fortnite_Version > 7.39 && Fortnite_Version < 7.41)
			return;

		__try
		{
			const uintptr_t Base = uintptr_t(GetModuleHandleW(nullptr));
			const uintptr_t Answer = NovaModes::FindFunctionUsing(L"UWorld::SendChallengeControlMessage: encryption failure [%s] %s");
			const uintptr_t SwitchOn = NovaModes::FindFunctionUsing(L"UNetConnection::EnableEncryptionWithKeyServer, connection in invalid state. %s");

			// One without the other is worse than neither: the server would encrypt with a key nobody has.
			if (!Answer || !SwitchOn)
			{
				std::cout << "[Nova] joining without a key: not found (" << (Answer ? "" : "the answer") << (SwitchOn ? "" : " the switch") << ")\n";
				return;
			}

			bool bOk = MH_CreateHook(PVOID(SwitchOn), SwitchOnDetour, (PVOID*)&SwitchOnO) == MH_OK && MH_EnableHook(PVOID(SwitchOn)) == MH_OK;
			bOk = bOk && MH_CreateHook(PVOID(Answer), AnswerDetour, (PVOID*)&AnswerO) == MH_OK && MH_EnableHook(PVOID(Answer)) == MH_OK;
			std::cout << "[Nova] joining without a key: " << (bOk ? "installed" : "could not be installed") << std::hex << " (0x" << Answer - Base << ", 0x" << SwitchOn - Base << ")\n" << std::dec;
		}
		__except (EXCEPTION_EXECUTE_HANDLER)
		{
			std::cout << "[Nova] joining without a key: could not look for it\n";
		}
	}
}
