#pragma once

// [Nova] Which mode this server plays, and who is on whose team.
//
// The host agent starts the server with three environment variables (hostRunner.ts, modeEnv):
//
//   NOVA_PLAYLIST   the playlist asset to play. Unset, or not a playlist path: Solo, as always.
//   NOVA_TEAMS=1    give each player (or each full squad) a team of their own.
//   NOVA_TEAM_END=1 end the match when one TEAM is left, instead of one player.
//
// The last two are switches because they have to be proven in a played match. The coordinator hands them
// out per server start, so an admin can turn either off for everyone without a new launcher.
//
// WHY TEAMS NEED HELP. With no matchmaking reservation, the game's own PickTeam puts every player on team
// 3, in Solo as well, so they are all allies (docs/research/03-game-modes.md, "Team assignment is native").
// Its answer is used as the first team, and later players are counted up from there.

#include <Windows.h>
#include <iostream>
#include <format>
#include <string>
#include <unordered_map>
#include <set>
#include "hooks.h"
#include "mem.h"
#include "definitions.h"
#include "helper.h"
#include "server.h"

namespace NovaModes
{
	inline const std::string SoloPath = "/Game/Athena/Playlists/Playlist_DefaultSolo.Playlist_DefaultSolo";

	inline std::string Env(const char* Name)
	{
		char Buf[256];
		const DWORD Len = GetEnvironmentVariableA(Name, Buf, sizeof(Buf));
		return (Len > 0 && Len < sizeof(Buf)) ? std::string(Buf, Len) : std::string();
	}

	inline bool bTeams = false;
	inline bool bTeamEnd = false;

	inline void ReadSettings()
	{
		const std::string Wanted = Env("NOVA_PLAYLIST");
		const bool bLooksRight = Wanted.starts_with("/Game/Athena/Playlists/") &&
			Wanted.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_/.") == std::string::npos;

		if (bLooksRight)
			Defines::Playlist = Wanted;

		bTeams = Env("NOVA_TEAMS") == "1";
		bTeamEnd = Env("NOVA_TEAM_END") == "1";

		std::cout << std::format("[Nova] mode: {} | separate teams: {} | ends on last team: {}\n", Defines::Playlist, bTeams ? "on" : "off", bTeamEnd ? "on" : "off");
	}

	// The playlist object, matched on its whole name. A mode that is not loaded must not leave the match
	// with no playlist at all, so it becomes Solo.
	inline UObject* FindPlaylist(const std::string& Path)
	{
		if (auto Exact = FindObjectSlow("FortPlaylistAthena " + Path, false))
			return Exact;

		if (auto Close = FindObjectSlow(Path))
			return Close;

		std::cout << std::format("[Nova] {} is not loaded in this build - playing Solo instead\n", Path);
		return FindObjectSlow(SoloPath);
	}

	// ---- teams ------------------------------------------------------------------------------------------

	using PickTeamFn = uint8_t(__fastcall*)(UObject* GameMode, uint8_t PreferredTeam, UObject* Controller);
	inline PickTeamFn PickTeamO = nullptr;

	inline std::unordered_map<UObject*, uint8_t> TeamOf;
	inline std::set<uint8_t> TeamsUsed;
	inline int FirstTeam = -1;
	inline int TeamIndex = 0;
	inline int OnThisTeam = 0;

	inline int SquadSize()
	{
		auto PlaylistPtr = Helper::GetPlaylist();

		if (!PlaylistPtr || !*PlaylistPtr)
			return 1;

		static auto MaxSquadSizeOffset = (*PlaylistPtr)->GetOffset("MaxSquadSize");
		const int Size = MaxSquadSizeOffset > 0 ? *Get<int>(*PlaylistPtr, MaxSquadSizeOffset) : 1;
		return Size >= 1 && Size <= 4 ? Size : 1;
	}

	inline uint8_t __fastcall PickTeamDetour(UObject* GameMode, uint8_t PreferredTeam, UObject* Controller)
	{
		const uint8_t Native = PickTeamO(GameMode, PreferredTeam, Controller);

		// Nobody can have joined before the server listens, so a pick this early is the server's own local
		// controller. It plays no part in the match: leave it on the team the game chose, and start after it.
		if (!Server::BeaconHost)
		{
			FirstTeam = Native + 1;
			return Native;
		}

		if (!Controller)
			return Native;

		if (auto Known = TeamOf.find(Controller); Known != TeamOf.end())
			return Known->second;

		if (FirstTeam < 0)
			FirstTeam = Native;

		if (FirstTeam + TeamIndex > 100)
			return Native;

		const uint8_t Team = uint8_t(FirstTeam + TeamIndex);
		TeamOf[Controller] = Team;
		TeamsUsed.insert(Team);

		if (++OnThisTeam >= SquadSize())
		{
			OnThisTeam = 0;
			TeamIndex++;
		}

		std::cout << std::format("[Nova] team {} (the game picked {}), {} per team\n", int(Team), int(Native), SquadSize());
		return Team;
	}

	// The function that uses a given text. 7.40's code is encrypted on disk, so no byte pattern can be taken
	// from the file; the text is not, and Windows' own unwind tables say where the function around it starts.
	inline uintptr_t SearchFunctionUsing(const wchar_t* Text);

	inline uintptr_t FindFunctionUsing(const wchar_t* Text)
	{
		std::string What = "uses ";

		for (auto Letter = Text; *Letter; Letter++)
			What += char(*Letter);

		const auto Number = Memory::NumberOf(What);

		if (unsigned long long Address; Memory::Recall(Number, Address))
			return Address;

		return Memory::Remember(Number, SearchFunctionUsing(Text));
	}

	inline uintptr_t SearchFunctionUsing(const wchar_t* Text)
	{
		const auto Base = reinterpret_cast<uint8_t*>(GetModuleHandleW(nullptr));
		const auto Nt = reinterpret_cast<IMAGE_NT_HEADERS*>(Base + reinterpret_cast<IMAGE_DOS_HEADER*>(Base)->e_lfanew);
		const auto Sections = IMAGE_FIRST_SECTION(Nt);
		const size_t Bytes = (wcslen(Text) + 1) * sizeof(wchar_t);
		const uint8_t* Found = nullptr;

		for (int s = 0; s < Nt->FileHeader.NumberOfSections && !Found; s++)
		{
			if ((Sections[s].Characteristics & IMAGE_SCN_MEM_EXECUTE) || Sections[s].Misc.VirtualSize < Bytes)
				continue;

			const auto Start = Base + Sections[s].VirtualAddress;

			for (size_t i = 0; i + Bytes <= Sections[s].Misc.VirtualSize; i += 2)
			{
				if (*reinterpret_cast<const wchar_t*>(Start + i) == Text[0] && memcmp(Start + i, Text, Bytes) == 0)
				{
					Found = Start + i;
					break;
				}
			}
		}

		if (!Found)
			return 0;

		for (int s = 0; s < Nt->FileHeader.NumberOfSections; s++)
		{
			if (!(Sections[s].Characteristics & IMAGE_SCN_MEM_EXECUTE) || Sections[s].Misc.VirtualSize < 8)
				continue;

			const auto Start = Base + Sections[s].VirtualAddress;

			for (size_t i = 0; i + 7 <= Sections[s].Misc.VirtualSize; i++)
			{
				const uint8_t* p = Start + i;

				// lea reg, [rip + disp32]
				if ((p[0] != 0x48 && p[0] != 0x4C) || p[1] != 0x8D || (p[2] & 0xC7) != 0x05 || p + 7 + *reinterpret_cast<const int32_t*>(p + 3) != Found)
					continue;

				DWORD64 ImageBase = 0;
				auto Entry = RtlLookupFunctionEntry(DWORD64(p), &ImageBase, nullptr);

				// A large function is described in pieces; each later piece points back at the first.
				for (int Hops = 0; Entry && Hops < 32; Hops++)
				{
					const auto Info = reinterpret_cast<const uint8_t*>(ImageBase + Entry->UnwindData);

					if (!((Info[0] >> 3) & UNW_FLAG_CHAININFO))
						return uintptr_t(ImageBase + Entry->BeginAddress);

					Entry = PRUNTIME_FUNCTION(Info + 4 + ((Info[2] + 1) & ~1) * 2);
				}
			}
		}

		return 0;
	}

	inline void InstallTeams()
	{
		// Switched off means nothing is searched and nothing is hooked: the server is then exactly the one that
		// has been hosting Solo all along.
		if (!bTeams)
			return;

		NOVA_TRY
		{
			const uintptr_t Address = FindFunctionUsing(L"PickTeam for [%s] used beacon value [%d]");

			printf("[Nova] PickTeam: %s0x%llx\n", Address ? "" : "not found ", Address ? Address - uintptr_t(GetModuleHandleW(nullptr)) : 0ull);

			if (!Address)
			{
				bTeams = false;
				return;
			}

			const auto Created = MH_CreateHook(PVOID(Address), PickTeamDetour, (PVOID*)&PickTeamO);
			bTeams = Created == MH_OK && MH_EnableHook(PVOID(Address)) == MH_OK;
			printf("[Nova] separate teams: %s\n", bTeams ? "installed" : MH_StatusToString(Created));
		}
		NOVA_CAUGHT
		{
			bTeams = false;
			printf("[Nova] could not look for PickTeam - leaving teams to the game\n");
		}
	}

	// True when the players still alive are all on one team. Only once there have been two teams of ours:
	// with the game's own teams everybody is on the same one, and this would end the match at first blood.
	inline bool LastTeamStanding(TArray<UObject*>* AlivePlayers, UObject* DeadController)
	{
		if (!bTeamEnd || !bTeams || TeamsUsed.size() < 2 || !AlivePlayers)
			return false;

		int Team = -1;

		for (int i = 0; i < AlivePlayers->Num(); i++)
		{
			auto Player = AlivePlayers->At(i);

			if (!Player || Player == DeadController)
				continue;

			auto Known = TeamOf.find(Player);

			if (Known == TeamOf.end())
				return false; // not a player we placed, so this cannot be judged

			if (Team != -1 && Known->second != Team)
				return false;

			Team = Known->second;
		}

		return Team != -1;
	}
}
