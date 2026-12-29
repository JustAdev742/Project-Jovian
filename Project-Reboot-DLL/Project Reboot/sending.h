#pragma once

// [Nova] Which objects a player has to be told about, found without walking through the whole world.
//
// Builds up to 3.3 and from 19.40 have no replication graph Nova can use, so replication.cpp does it by hand. It used to
// ask the game for every object in the world, every update: 43,149 of them on 1.10, to find the 400 that matter. That was
// 14 of the 15 ms each update took, and held a match to 27 updates a second on a quiet PC.
//
// The game keeps a list of objects per map section. A part of those lists is looked through each update, all of them
// within LookOverUpdates, and what was just spawned (always added to the end of the main section) is seen at once.

#include <Windows.h>
#include <algorithm>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#include "hooks.h"
#include "mem.h"
#include "helper.h"

namespace NovaSending
{
	constexpr int LookOverUpdates = 8;	// a door that starts to matter is noticed within this many updates
	constexpr int SceneryEvery = 6;		// buildings and containers are compared 10 times a second, not 60

	struct Item
	{
		UObject* Actor;
		UObject* Class;
		int Index;
		bool bScenery;
		bool bNew;
	};

	inline std::vector<Item> Live;
	inline std::unordered_set<UObject*> Known;
	inline int Seen = 0; // objects in the world, for the log

	// Still the same object? One that is gone has left the game's table of objects, so nothing here reads freed memory.
	inline bool Alive(const Item& It) { return GetObjectByIndex(It.Index) == It.Actor && It.Actor->ClassPrivate == It.Class; }

	// The rules the old search had, unchanged.
	inline bool Matters(UObject* Actor)
	{
		static auto DestroyedOffset = Actor->GetOffset("bActorIsBeingDestroyed");
		static auto RemoteRoleOffset = Actor->GetOffset("RemoteRole");
		static auto DormancyOffset = Actor->GetOffset("NetDormancy");
		static auto StartupOffset = Actor->GetOffset("bNetStartup");

		if (((PlaceholderBitfield*)(__int64(Actor) + DestroyedOffset))->Third || *(uint8_t*)(__int64(Actor) + RemoteRoleOffset) == 0)
			return false;

		auto Startup = (PlaceholderBitfield*)(__int64(Actor) + StartupOffset);

		if (*(uint8_t*)(__int64(Actor) + DormancyOffset) == 4 && (Engine_Version < 420 ? Startup->Third : Startup->Second))
			return false;

		return Actor->NamePrivate.ComparisonIndex != 0;
	}

	// The list of objects inside a map section is not a property the game describes, but its first entry always is the
	// section's settings object, which is one. -1: not found, and the old search is used.
	inline int FindListStartingWith(UObject* Level, UObject* Settings)
	{
		for (int Offset = 0x28; Offset < 0x200; Offset += 8)
		{
			NOVA_TRY
			{
				auto List = (TArray<UObject*>*)(__int64(Level) + Offset);
#ifdef NOVA_TAB
				if (!Memory::CanRead(List->Data, sizeof(UObject*)))
					continue;
#endif

				if (List->Data && List->ArrayNum > 0 && List->ArrayMax >= List->ArrayNum && List->ArrayNum < 4000000 && List->Data[0] == Settings)
					return Offset;
			}
			NOVA_CAUGHT {}
		}

		return -1;
	}

	inline int FindActorsOffset(UObject* Level)
	{
		static auto SettingsOffset = Level->GetOffset("WorldSettings");
		auto Settings = SettingsOffset ? *Get<UObject*>(Level, SettingsOffset) : nullptr;
		return Settings ? FindListStartingWith(Level, Settings) : -1;
	}

	inline void Look(UObject* Actor)
	{
		if (!Actor || !Matters(Actor) || !Known.insert(Actor).second)
			return;

		static auto BuildingClass = FindObject("/Script/FortniteGame.BuildingActor");
		Live.push_back({ Actor, Actor->ClassPrivate, Actor->InternalIndex, BuildingClass && Actor->IsA(BuildingClass), true });
	}

	// Fills Out with what is due this update. False: this build's lists were not found.
	inline bool Collect(UObject* World, std::vector<UObject*>& Out)
	{
		static auto LevelsOffset = World->GetOffsetSlow("Levels");
		static auto MainOffset = World->GetOffsetSlow("PersistentLevel");
		static int ActorsOffset = 0;
		static UObject* ForWorld = nullptr;
		static int MainSeen = 0, AtLevel = 0, AtActor = 0;
		static uint32_t Update = 0;

		auto Main = MainOffset ? *Get<UObject*>(World, MainOffset) : nullptr;

		if (!Main || !LevelsOffset || ActorsOffset < 0)
			return false;

		if (!ActorsOffset)
		{
			ActorsOffset = FindActorsOffset(Main);
			std::cout << "[Nova] the map's own lists of objects: " << (ActorsOffset < 0 ? "not found, searching the whole world instead" : "found") << std::endl;

			if (ActorsOffset < 0)
				return false;
		}

		if (World != ForWorld) // another map: nothing known about the last one is true any more
		{
			ForWorld = World;
			Live.clear();
			Known.clear();
			MainSeen = AtLevel = AtActor = Seen = 0;
		}

		auto Levels = Get<TArray<UObject*>>(World, LevelsOffset);
		auto ListOf = [](UObject* Level) { return (TArray<UObject*>*)(__int64(Level) + ActorsOffset); };

		// What was spawned since the last update.
		auto MainList = ListOf(Main);

		for (int i = MainSeen <= MainList->Num() ? MainSeen : 0; i < MainList->Num(); i++)
			Look(MainList->At(i));

		MainSeen = MainList->Num();

		// This update's part of everything else. The first time, all of it.
		int Total = 0;

		for (int i = 0; i < Levels->Num(); i++)
			if (auto Level = Levels->At(i))
				Total += ListOf(Level)->Num();

		int Left = Seen ? Total / LookOverUpdates + 1 : Total;
		Seen = Total;

		for (int Rounds = 0; Left > 0 && Rounds <= Levels->Num();)
		{
			if (AtLevel >= Levels->Num())
				AtLevel = AtActor = 0;

			auto Level = Levels->Num() ? Levels->At(AtLevel) : nullptr;
			auto List = Level ? ListOf(Level) : nullptr;

			for (; List && AtActor < List->Num() && Left > 0; AtActor++, Left--)
				Look(List->At(AtActor));

			if (Left > 0)
			{
				AtLevel++;
				AtActor = 0;
				Rounds++;
			}
		}

		Update++;
		size_t Kept = 0;

		for (size_t i = 0; i < Live.size(); i++)
		{
			auto& It = Live[i];

			if (!Alive(It) || !Matters(It.Actor))
			{
				Known.erase(It.Actor);
				continue;
			}

			if (!It.bScenery || It.bNew || (Update + It.Index) % SceneryEvery == 0)
				Out.push_back(It.Actor);

			It.bNew = false;
			Live[Kept++] = It;
		}

		Live.resize(Kept);
		return true;
	}

	// ── What the player's game has loaded ────────────────────────────────────────────────────────────────────
	// Objects that belong to a map section can only be received once that section has loaded on the player's side. Sent
	// earlier they fail for good ("Static actor failed to load"): a chest or a door that never works for that player.
	// The game reports each section as it comes and goes; the engine's own replication waits for it, so this does too.

	inline std::unordered_map<UObject*, std::unordered_set<uint64_t>> Loaded; // by player controller
	inline std::unordered_map<UObject*, double> FirstSeen;
	constexpr double NoReportsAfter = 30; // a game that never reports anything gets everything after this long

	inline uint64_t Key(const FName& Name) { return uint64_t(Name.Number) << 32 | Name.ComparisonIndex; }

	struct VisibilityReport { FName Package; uint8_t bVisible; };

	inline void Reported(UObject* PC, const VisibilityReport& R)
	{
		if (!Loaded.contains(PC))
			std::cout << "[Nova] a player's game reports which parts of the map it has loaded" << std::endl;

		if (R.bVisible & 1)
			Loaded[PC].insert(Key(R.Package));
		else
			Loaded[PC].erase(Key(R.Package));
	}

	// The game's own handling still runs after both.
	inline bool ServerUpdateLevelVisibility(UObject* PC, UFunction*, void* Parameters)
	{
		if (Parameters)
			Reported(PC, *(VisibilityReport*)Parameters);

		return false;
	}

	inline bool ServerUpdateMultipleLevelsVisibility(UObject* PC, UFunction*, void* Parameters)
	{
		// Asked of the game, because it is not what the two fields add up to: 1.10 says 16 bytes, not 12.
		static auto Size = Helper::GetSizeOfClass(FindObject("/Script/Engine.UpdateLevelVisibilityLevelInfo"));
		auto List = (TArray<uint8_t>*)Parameters;

		if (Size < int(sizeof(VisibilityReport)) || Size > 64)
		{
			static bool Said = false;
			if (!Said) { Said = true; std::cout << "[Nova] cannot read the reports of loaded map parts: size " << Size << std::endl; }
			return false;
		}

		for (int i = 0; List && i < List->Num(); i++)
			Reported(PC, *(VisibilityReport*)((uint8_t*)List->Data + __int64(i) * Size));

		return false;
	}

	inline bool CanReceive(UObject* PC, UObject* Actor, UObject* World, double Now)
	{
		static auto StartupOffset = Actor->GetOffset("bNetStartup");
		auto Startup = (PlaceholderBitfield*)(__int64(Actor) + StartupOffset);

		if (Fortnite_Version > 3.3 || !PC || !(Engine_Version < 420 ? Startup->Third : Startup->Second))
			return true;

		auto Outermost = [](UObject* Object) { while (Object->OuterPrivate) Object = Object->OuterPrivate; return Object; };
		auto Package = Outermost(Actor);

		if (Package == Outermost(World))
			return true;

		auto Found = Loaded.find(PC);

		if (Found == Loaded.end() || Found->second.empty())
			return Now - FirstSeen.try_emplace(PC, Now).first->second > NoReportsAfter;

		return Found->second.contains(Key(Package->NamePrivate));
	}

	inline void Forget(const std::vector<UObject*>& Here) // players who have left
	{
		auto Gone = [&Here](const auto& Entry) { return std::find(Here.begin(), Here.end(), Entry.first) == Here.end(); };
		std::erase_if(Loaded, Gone);
		std::erase_if(FirstSeen, Gone);
	}
}
