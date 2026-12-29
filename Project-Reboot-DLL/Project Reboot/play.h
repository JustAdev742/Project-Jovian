#pragma once

// [Nova] NOVA_PLAY builds: the player of this very game plays in the match it runs. One game instead of two, so a match
// needs no second computer and no second game's memory. Used by the browser version.
//
// The match server was written for players who arrive over the network, and Fortnite for servers nobody plays on. Two
// things are therefore missing for the player who is already here, and this file does them:
//
//  1. Nobody asks for their pawn. A player's game says "ready" over the network once the island is loaded; here
//     Step() says it for them.
//  2. Nobody tells their screen what changed. A player's game hears of every change from the server, and calls the
//     change's OnRep function, which is what moves the timer, the bus and the quick bar. Here the values are already
//     the new ones, so nothing is ever called. Notice() compares them with how they were an update ago and calls it.

#include <Windows.h>
#include <iostream>
#include <map>
#include <set>
#include <vector>
#include "helper.h"
#include "hooks.h"
#include "inventory.h"
#include "modes.h"
#include "patterns.h"
#include "perf.h"

bool ServerReadyToStartMatch(UObject* PlayerController, UFunction* Function, void* Parameters);

namespace NovaPlay
{
	template <typename T>
	inline T Read(UObject* Object, const char* Name, T Missing)
	{
		auto Offset = Object ? Object->GetOffset(Name, false, false, false) : 0;
		return Offset ? *Get<T>(Object, Offset) : Missing;
	}

	// As the game itself calls a function, past the match server's hooks. UObject::ProcessEvent goes straight to the game.
	inline void As(UObject* Object, UFunction* Function, void* Parameters = nullptr)
	{
		((decltype(ProcessEventO))ProcessEventAddress)(Object, Function, Parameters);
	}

	// ---- 2. what a player's game would have been told ----------------------------------------------------------------

	// Where the engine keeps these in a property and in a struct. The same from 4.16 to 4.21; Fits() checks before use.
	constexpr int SizeAt = 0x34, FlagsAt = 0x38, OffsetAt = 0x44, NotifyAt = 0x48, NextAt = 0x50, ChildrenAt = 0x38, FirstAt = 0x58;
	constexpr uint64_t Net = 0x20, Notifies = 0x100000000;

	struct Field { int Offset, Size; UFunction* Tell; bool bWantsOld; std::string Name; };
	inline std::map<UObject*, std::vector<Field>> Fields; // per class

	struct Seen { UObject* Class; int Index; std::vector<uint8_t> Was; };
	inline std::map<UObject*, Seen> Watching;

	template <typename T>
	inline T& Part(void* Of, int At) { return *(T*)(__int64(Of) + At); }

	inline bool Fits(UObject* GameState)
	{
		static int Known = -1;

		if (Known == -1)
		{
			auto Phase = GameState->GetProperty("GamePhase");
			Known = Engine_Version < 422 && Phase && (Part<uint64_t>(Phase, FlagsAt) & (Net | Notifies)) == (Net | Notifies)
				&& Part<FName>(Phase, NotifyAt).ToString() == "OnRep_GamePhase";
			std::cout << "[Play] this game's properties " << (Known ? "read as expected\n" : "look different: its screen is not told of changes\n");
		}

		return Known == 1;
	}

	// These are told by the game itself or by the match server, or belong to somebody else's pawn: saying it twice is worse.
	inline bool Leave(const std::string& Name)
	{
		static const std::set<std::string> Names = { "OnRep_ReplicatedMovement", "OnRep_AttachmentReplication", "OnRep_Pawn", "OnRep_PlayerState",
			"OnRep_Controller", "OnRep_Owner", "OnRep_Instigator", "OnRep_ReplicatedBasedMovement", "OnRep_RootMotion", "OnRep_ReplicatedWorldTimeSeconds" };
		return Names.contains(Name);
	}

	inline std::vector<Field>& FieldsOf(UObject* Object)
	{
		auto Class = Object->ClassPrivate;
		auto Known = Fields.find(Class);

		if (Known != Fields.end())
			return Known->second;

		auto& List = Fields[Class];

		for (void* At = Part<void*>(Class, FirstAt); At; At = Part<void*>(At, NextAt))
		{
			if ((Part<uint64_t>(At, FlagsAt) & (Net | Notifies)) != (Net | Notifies))
				continue;

			const auto Name = Part<FName>(At, NotifyAt).ToString();

			if (Leave(Name))
				continue;

			UFunction* Tell = nullptr;

			for (auto Super = Class; Super && !Tell; Super = Part<UObject*>(Super, SuperStructOffset))
				Tell = (UFunction*)FindObject(Name, nullptr, Super);

			if (Tell)
				List.push_back({ Part<int>(At, OffsetAt), Part<int>(At, SizeAt) * Part<int>(At, 0x30), Tell, Part<void*>(Tell, ChildrenAt) != nullptr, Name });
		}

		std::cout << "[Play] " << Class->GetName() << ": " << List.size() << " things to tell\n";
		return List;
	}

	inline void Notice(UObject* Object)
	{
		if (!Object)
			return;

		auto& List = FieldsOf(Object);
		auto& Known = Watching[Object];
		size_t Total = 0;

		for (auto& One : List)
			Total += One.Size;

		if (Known.Class != Object->ClassPrivate || Known.Index != Object->InternalIndex) // new, or another object in the same place
		{
			Known = { Object->ClassPrivate, Object->InternalIndex, std::vector<uint8_t>(Total, 0) };
			size_t At = 0;

			// As a player's game starts from what every such object begins with, and hears of the rest.
			auto Usual = GetDefaultObject(Object->ClassPrivate);

			for (auto& One : List)
			{
				memcpy(&Known.Was[At], (void*)(__int64(Usual ? Usual : Object) + One.Offset), One.Size);
				At += One.Size;
			}
		}

		size_t At = 0;
		std::vector<uint8_t> Old;

		for (auto& One : List)
		{
			auto Now = (void*)(__int64(Object) + One.Offset);

			if (memcmp(&Known.Was[At], Now, One.Size))
			{
				Old.assign(Known.Was.begin() + At, Known.Was.begin() + At + One.Size);
				Old.resize((std::max)(One.Size, 64), 0);
				memcpy(&Known.Was[At], Now, One.Size); // first: what is told may change it again

				static std::map<UFunction*, int> Said;
				if (Said[One.Tell]++ < 3)
					std::cout << "[Play] " << Object->GetName() << " " << One.Name << std::endl;

				Object->ProcessEvent(One.Tell, One.bWantsOld ? Old.data() : nullptr);
			}

			At += One.Size;
		}
	}

	// ---- the player has gone back to the menu ------------------------------------------------------------------------

	inline bool bInMatch = false;

	// Called when the menu asks for something the match server answers. From here on the game is only a game again. Nothing
	// of this copy is used twice: the next match begins with a fresh one, so nothing is left over from this match.
	inline void BackInTheMenu()
	{
		if (!bInMatch)
			return;

		bInMatch = false;
		std::cout << "[Play] back in the menu: this match server stops here\n" << std::flush;
		MH_DisableHook(MH_ALL_HOOKS);
#ifdef NOVA_TAB
		NovaTab::Tell(0, 0);
#endif
	}

	// For what a game mode does: is this the menu's, and not the match's? Then the game does it itself.
	inline bool InTheMenu(UObject* GameMode)
	{
		static auto AthenaGameMode = FindObject("/Script/FortniteGame.FortGameModeAthena");

		if (!AthenaGameMode || !GameMode || GameMode->IsA(AthenaGameMode))
			return false;

		BackInTheMenu();
		return true;
	}

	// "Leave Match" in the game's own menu asks the server to be let go, and the server's answer is what brings the menu back.
	inline bool LetGo(UObject* PC, UFunction*, void*)
	{
		static auto Back = FindObject<UFunction>("/Script/Engine.PlayerController.ClientReturnToMainMenu");

		if (!Back || PC != Helper::GetLocalPlayerController())
			return false;

		std::cout << "[Play] the player leaves the match" << std::endl;
		FString Why{};
		As(PC, Back, &Why);
		return true;
	}

	// ---- what a match server never draws: the players and the small map ----------------------------------------------

	// The places below are those of 1.10. Zero in every other version.
	inline __int64 The110()
	{
		static const __int64 Start = []() -> __int64 {
			const auto At = __int64(GetModuleHandleW(0));
			return ((IMAGE_NT_HEADERS*)(At + ((IMAGE_DOS_HEADER*)At)->e_lfanew))->FileHeader.TimeDateStamp == 0x5a2714e6 ? At : 0;
		}();
		return Start;
	}

	// Whoever runs a match decides from how far players hear of each other (50 m before the bus), and 1.10 uses the same
	// number for how far their figures are drawn, which no server ever notices. Here it is the player's own screen: with a
	// short view the figure was gone from half a metre on. So after it the game does what it does for somebody who joins.
	inline void HowFar(UObject* Pawn)
	{
		((void(*)(UObject*))(The110() + 0x4575e0))(Pawn);
		((void(*)(UObject*))(The110() + 0x85ed80))(Pawn);
	}

	inline void ShowFigures()
	{
		auto Place = (void**)(The110() + 0x3014c48); // FortPlayerPawnAthena's own table, 878
		DWORD Was = 0;

		if (!The110() || __int64(*Place) != The110() + 0x4575e0 || !VirtualProtect(Place, 8, PAGE_READWRITE, &Was))
			return;

		*Place = (void*)HowFar;
		VirtualProtect(Place, 8, Was, &Was);
		std::cout << "[Play] figures are drawn as far as for somebody who joins" << std::endl;
	}

	// The game makes the picture behind the small map only for somebody who joins ("am I the one who runs this match? then
	// not", in 1.10 at 42af7e). Without it the map is a white square. These are the steps that are left out there.
	inline void MakeMap(UObject* GameState)
	{
		const auto Start = The110();

		if (!Start)
			return;

		auto& Picture = *(UObject**)(__int64(GameState) + 0x14a8); // MinimapBackgroundImage
		auto& Made = *(UObject**)(__int64(GameState) + 0x14b0);    // MinimapBackgroundMID
		auto Material = *(UObject**)(__int64(GameState) + 0x14b8); // MiniMapBackgroundDrawingMaterial
		const auto Brush = __int64(GameState) + 0x1430;            // MinimapBackgroundBrush, what it shows is at +48

		if (Made || !Material)
			return;

		auto Settings = ((UObject*(*)(UObject*, bool, bool))(Start + 0x1d442e0))(Helper::GetWorld(), false, true);

		if (!Settings || !Settings->IsA(FindObject("/Script/FortniteGame.FortWorldSettings")))
			return;

		((void*(*)(__int64, __int64))(Start + 0x2d30f0))(Brush, __int64(Settings) + 0x5d8); // the island's own picture
		Picture = *(UObject**)(Brush + 0x48);
		Made = ((UObject*(*)(UObject*, UObject*))(Start + 0x1a9abc0))(Material, GameState);

		if (!Made || !Picture)
			return;

		((void(*)(UObject*, uint64_t, UObject*))(Start + 0x1ab2a60))(Made, *(uint64_t*)(Start + 0x46ec490), Picture);
		((void(*)(UObject*))(Start + 0x457d30))(GameState); // where the storm is
		*(UObject**)(Brush + 0x48) = Made;
		std::cout << "[Play] the small map shows " << Picture->GetName() << std::endl;
	}

	// ---- the player's bag and hands ----------------------------------------------------------------------------------

	inline bool Is(UObject* Object, const char* Name) // a yes or no of the game's
	{
		auto Property = Object ? Object->GetProperty(Name) : nullptr;
		return Property && ReadBitfield((void*)(__int64(Object) + Part<int>(Property, OffsetAt)), GetFieldMask(Property));
	}

	// 1.10 counts wood, stone and ammunition on the screen again when its bag says what came, changed or went. A game that
	// joined writes these three lists down as it hears of them. Here nobody does, and the numbers stayed at 0.
	inline void TellBag(UObject* PC, UObject* World)
	{
		static std::map<UObject*, int> Had;
		static auto Tell = FindObject<UFunction>("/Script/FortniteGame.FortInventory.HandleInventoryLocalUpdate");
		auto Items = World && The110() && Tell ? Inventory::GetItemInstances(PC) : nullptr;

		if (!Items)
			return;

		std::map<UObject*, int> Have;
		auto Came = (TArray<UObject*>*)(__int64(World) + 0x510), Changed = Came + 1, Went = Came + 2;
		Came->ArrayNum = Changed->ArrayNum = Went->ArrayNum = 0;

		for (int i = 0; i < Items->Num(); i++)
		{
			auto One = Items->At(i);

			if (!One)
				continue;

			const int Count = Have[One] = *FFortItemEntry::GetCount(UFortItem::GetItemEntry(One));
			auto Known = Had.find(One);

			if (Known == Had.end())
				Came->Add(One);
			else if (Known->second != Count)
				Changed->Add(One);
		}

		for (auto& [One, Count] : Had)
			if (!Have.contains(One))
				Went->Add(One);

		if (Came->Num() || Changed->Num() || Went->Num())
		{
			As(World, Tell);
			Came->ArrayNum = Changed->ArrayNum = Went->ArrayNum = 0;
		}

		Had = std::move(Have);
	}

	// 1.10 switches its controls for building on and off in a game that joined a match, or that plays alone. This one hosts
	// the match it is playing in, which 1.10 didn't think of: one could look at a wall, and a click did nothing.
	inline void BuildControls(UObject* PC)
	{
		static UObject* For = nullptr;
		static bool bOn = false;
		auto Bars = The110() ? Read<UObject*>(PC, "QuickBars", nullptr) : nullptr;

		if (!Bars || !Read<UObject*>(PC, "BuildPreviewModeInputComponent", nullptr))
			return;

		// The row in use is the one that has a slot in use, which is its first number. The second: walls, floors, stairs and roofs.
		const bool bBuilds = Read<int>(Bars, "PrimaryQuickBar", -1) == -1 && Read<int>(Bars, "SecondaryQuickBar", -1) != -1;

		if (For == PC && bOn == bBuilds)
			return;

		if (bBuilds)
			(*(void(***)(UObject*))PC)[0x15a0 / 8](PC);
		else if (For == PC)
			((void(*)(UObject*))((uintptr_t)GetModuleHandleW(0) + 0x88a590))(PC);

		For = PC;
		bOn = bBuilds;
		std::cout << "[Play] controls for building: " << (bOn ? "on" : "off") << std::endl;
	}

	// Whoever lands has empty hands until something is put into them. Later versions do that in the player's own game.
	inline void TakePickaxe(UObject* Controller, UObject* Pawn)
	{
		static std::map<UObject*, double> Empty;
		const double T = NovaPerf::Now();

		if (!The110() || !Controller || !Pawn || Helper::GetCurrentWeapon(Pawn) || Is(Pawn, "bIsSkydiving") || Is(Pawn, "bIsParachuteOpen")
			|| Is(Pawn, "bIsDying") || Helper::IsInAircraft(Controller))
		{
			Empty.erase(Pawn);
			return;
		}

		auto& Since = Empty.try_emplace(Pawn, T).first->second;

		if (T - Since < 0.25)
			return;

		Since = T + 1; // and not again at once
		auto Items = Inventory::GetItemInstances(Controller);
		auto Pickaxe = Helper::GetPickaxeDef(Controller);

		for (int i = 0; Items && Pickaxe && i < Items->Num(); i++)
			if (auto One = Items->At(i); One && *UFortItem::GetDefinition(One) == Pickaxe)
			{
				std::cout << "[Play] " << Pawn->GetName() << " takes the pickaxe" << std::endl;
				Inventory::EquipWeapon(Controller, One);
				return;
			}
	}

	// ---- 1. saying "ready" ------------------------------------------------------------------------------------------

	inline double IslandSince = 0;
	inline bool bReady = false;
	inline bool bLoaded = false;
	inline double LoadedAt = 0;
	inline int Again = 0;

	inline void TellPhase(UObject* GameState)
	{
		static auto Tell = FindObject<UFunction>("/Script/FortniteGame.FortGameStateAthena.OnRep_GamePhase");
		uint8_t Before[8] = {}; // what it was before the island: none

		if (Tell)
			GameState->ProcessEvent(Tell, Before);
	}

	// A player's figure gets its body when their game hears whose it is, and nobody tells this game. So everybody in the match,
	// here or joined, is dressed when they get a figure: on the island, and a new one when they leave the bus.
	inline void Dress(UObject* State, UObject* Pawn)
	{
		static std::map<UObject*, UObject*> Dressed;

		if (Dressed[State] == Pawn)
			return;

		Dressed[State] = Pawn;

		for (auto& One : FieldsOf(State))
		{
			uint8_t None[256] = {};

			if (Pawn && One.Name == "OnRep_CharacterParts" && One.Size <= (int)sizeof(None))
				State->ProcessEvent(One.Tell, One.bWantsOld ? None : nullptr);
		}
	}

	// Once per update of the match.
	inline void Step()
	{
		static auto AthenaController = FindObject("/Script/FortniteGame.FortPlayerControllerAthena");
		auto PC = Helper::GetLocalPlayerController();
		auto GameState = Helper::GetGameState();

		if (!PC || !GameState || !AthenaController || !PC->IsA(AthenaController))
			return;

		auto State = Read<UObject*>(PC, "PlayerState", nullptr);

		if (!State)
			return;

		if (!bInMatch)
			ShowFigures();

		bInMatch = true;
#ifdef NOVA_TAB
		{
			const int Phase = Read<uint8_t>(GameState, "GamePhase", 0), Players = Read<int>(Helper::GetGameMode(), "NumPlayers", 1);
			static int Told = -1;

			if (Phase * 1000 + Players != Told)
			{
				Told = Phase * 1000 + Players;
				NovaTab::Tell(Phase, Players);
			}
		}
#endif

		const double T = NovaPerf::Now();

		if (!IslandSince)
			IslandSince = T;

		auto Pawn = Read<UObject*>(PC, "Pawn", nullptr);

		if (!bReady && T - IslandSince > 1)
		{
			bReady = true;
			static auto Ready = FindObject<UFunction>("/Script/FortniteGame.FortPlayerController.ServerReadyToStartMatch");
			std::cout << "[Play] the player of this game is ready" << (Pawn ? " and has a pawn already\n" : "\n") << std::flush;

			if (Ready && !Pawn)
				As(PC, Ready);
		}

		// A player who joins says when their game has loaded the island, and the loading screen waits for the answer.
		// The player of this game loaded it together with the match, so nobody says it: it is said here, once there is a pawn.
		if (bReady && !bLoaded && Pawn)
		{
			bLoaded = true;
			LoadedAt = T;
			MakeMap(GameState);
			static auto Loaded = FindObject<UFunction>("/Script/FortniteGame.FortPlayerController.ServerSetClientHasFinishedLoading");
			struct { bool bHasFinished; } Said{ true };
			std::cout << "[Play] the island is loaded" << (Loaded ? "\n" : ", but this version has no way to say so\n") << std::flush;

			if (Loaded)
				As(PC, Loaded, &Said);
		}

		static const bool bTell = NovaModes::Env("NOVA_PLAY_QUIET").empty();

		// 1.10 leaves the number of living players at 0. It is on the screen, and the match ends when it falls to one.
		if (auto Left = Helper::GetPlayersLeft())
		{
			const int Phase = Read<uint8_t>(GameState, "GamePhase", 0), Players = Read<int>(Helper::GetGameMode(), "NumPlayers", 1);

			if ((Phase == 2 || Phase == 3) && *Left < Players) // warm-up and bus: nobody has died yet
				*Left = Players;
		}

		if (!bReady || !bTell || !Fits(GameState))
			return;

		// The screen of the match is made after the first of these were told. A player who joins hears of the phase after that;
		// here it is said again once the loading screen is gone, or the timer stays empty until the bus leaves.
		if (LoadedAt && Again < 3 && T - LoadedAt > (Again == 0 ? 2 : Again == 1 ? 6 : 12))
		{
			Again++;
			TellPhase(GameState);
		}

		Notice(GameState);
		Notice(PC);

		auto Everybody = Read<TArray<UObject*>>(GameState, "PlayerArray", {});

		for (int i = 0; i < Everybody.Num(); i++)
		{
			auto Who = Everybody.At(i);
			auto Theirs = Read<UObject*>(Read<UObject*>(Who, "Owner", nullptr), "Pawn", nullptr);

			if (!Who)
				continue;

			Notice(Who);
			Notice(Theirs);
			Dress(Who, Theirs);
			TakePickaxe(Read<UObject*>(Who, "Owner", nullptr), Theirs);
			Notice(Read<UObject*>(Theirs, "CurrentWeapon", nullptr));
		}

		BuildControls(PC);
		TellBag(PC, Read<UObject*>(PC, "WorldInventory", nullptr));
		Notice(Read<UObject*>(PC, "WorldInventory", nullptr));
		Notice(Read<UObject*>(PC, "QuickBars", nullptr));
	}
}
