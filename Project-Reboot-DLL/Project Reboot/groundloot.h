#pragma once

// [Nova] Things lying on the ground, for versions on engine 4.19 (1.10 and its neighbours). Every spot of the island is
// rolled for once, but only when a player comes near it: an island has thousands, and most are never seen by anybody. So a
// match starts at once, and holds only what somebody can walk up to.

#include <set>
#include <tuple>
#include "helper.h"
#include "loot.h"
#include "perf.h"

namespace GroundLoot
{
	struct Spot { FVector At; };
	inline std::vector<Spot> Spots;
	inline std::set<std::tuple<int, int, int>> Known; // also those that were rolled for: a part of the island may come back

	inline void Drop(FVector There)
	{
		BothVector At{};
		At.fV = There;
		At.fV.Z += 50;

		auto Put = [&](UObject* What, int Count, bool bFull = false) {
			return Helper::SummonPickup(nullptr, What, At, EFortPickupSourceTypeFlag::FloorLoot, EFortPickupSpawnSource::Unset, Count, bFull);
		};

		const int Roll = GetRandomInt(1, 100); // the same shares as on later versions (server.cpp)

		if (Roll <= 6)
		{
			auto Ammo = Looting::GetRandomItem(ItemType::Ammo);
			Put(Ammo.Definition, Ammo.DropCount);
		}
		else if (Roll <= 11)
		{
			auto Trap = Looting::GetRandomItem(ItemType::Trap);
			Put(Trap.Definition, Trap.DropCount);
		}
		else if (Roll <= 35)
		{
			auto Consumable = Looting::GetRandomItem(ItemType::Consumable);
			Put(Consumable.Definition, Consumable.DropCount);
		}
		else
		{
			auto Weapon = Looting::GetRandomItem(ItemType::Weapon);

			if (Put(Weapon.Definition, 1, true))
			{
				auto Ammo = Helper::GetAmmoForDefinition(Weapon.Definition);
				Put(Ammo.first, Ammo.second);
			}
		}
	}

	inline int Parts() // how many parts of the island are here now
	{
		auto World = Helper::GetWorld();
		static auto Offset = World ? World->GetOffset("Levels", false, false, false) : 0;
		return Offset ? Get<TArray<UObject*>>(World, Offset)->Num() : 0;
	}

	// Once per update of the match.
	inline void Step()
	{
		static double Looked = 0, Gathered = 0;
		static int Had = -1;
		const double T = NovaPerf::Now();

		if (!Looting::bInitialized || T - Looked < 0.1)
			return;

		Looked = T;

		if (const int Now = Parts(); T - Gathered > 1 && (Now != Had || T - Gathered > 20))
		{
			Had = Now;
			Gathered = T;
			const size_t Before = Spots.size();

			for (auto Name : { "/Game/Athena/Environments/Blueprints/Tiered_Athena_FloorLoot_Warmup.Tiered_Athena_FloorLoot_Warmup_C",
				"/Game/Athena/Environments/Blueprints/Tiered_Athena_FloorLoot_01.Tiered_Athena_FloorLoot_01_C" })
			{
				auto Class = FindObject(Name);

				if (!Class)
					continue;

				auto All = Helper::GetAllActorsOfClass(Class);

				for (int i = 0; i < All.Num(); i++)
				{
					if (!All.At(i))
						continue;

					const auto At = Helper::GetActorLocation(All.At(i));

					if (Known.insert({ int(At.X / 10), int(At.Y / 10), int(At.Z / 10) }).second)
						Spots.push_back({ At });
				}

				All.Free();
			}

			if (Spots.size() != Before)
				std::cout << "[Loot] " << Spots.size() - Before << " new spots on the ground, " << Known.size() << " in all\n";
		}

		static auto PlayerArrayOffset = Helper::GetGameState()->GetOffset("PlayerArray");
		auto Everybody = Get<TArray<UObject*>>(Helper::GetGameState(), PlayerArrayOffset);
		int Left = 4; // at most so many at a time: each is a thing that falls down

		for (int i = 0; i < Everybody->Num() && Left; i++)
		{
			auto State = Everybody->At(i);
			auto Controller = State ? Helper::GetOwner(State) : nullptr;
			auto Pawn = Controller ? Helper::GetPawnFromController(Controller) : nullptr;

			if (!Pawn)
				continue;

			const auto Here = Helper::GetActorLocation(Pawn);

			for (size_t k = 0; k < Spots.size() && Left; k++)
			{
				const double X = Spots[k].At.X - Here.X, Y = Spots[k].At.Y - Here.Y, Z = Spots[k].At.Z - Here.Z;

				if (X * X + Y * Y > 12000.0 * 12000.0 || Z * Z > 15000.0 * 15000.0) // 120 m around, and not from the bus
					continue;

				const auto At = Spots[k].At;
				Spots[k--] = Spots.back();
				Spots.pop_back();

				if (GetRandomInt(1, 100) <= 30)
				{
					Drop(At);
					Left--;
				}
			}
		}
	}
}
