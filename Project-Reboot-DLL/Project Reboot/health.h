#pragma once

// [Nova] Season 1: 100 health and no shield, as in Battle Royale.
//
// About a second after a character is made, 1.10 loads its Save the World hero's starting numbers over whatever the
// match server had set: 440 health and 172 shield. So each new character is watched for ten seconds and put right when
// that happens. In this version the attribute called Shield is the most shield a player can have, and CurrentShield is
// how much they have; with Shield at 0 a shield potion could never do anything.
//
// Builds made with NOVA_HEALTH_REPORT also say what the numbers are:
//   [Health] 3 s: Health 100 (base 100, up to 100) | MaxHealth 100 (...) | Shield 100 (...) | CurrentShield 0 (...)

#include <format>
#include <iostream>
#include <string>
#include <vector>
#include "helper.h"
#include "perf.h"

namespace NovaHealth
{
	struct Watched { UObject* Pawn; double Since; int Reports; };
	inline std::vector<Watched> Pawns;

	struct Attribute
	{
		const char* Name;
		int At;
		float Most, Start;
	};

	struct Layout
	{
		int Set = FindOffsetStruct2("Class /Script/FortniteGame.FortPawn", "HealthSet", false, false, false);
		int Current = FindOffsetStruct2("ScriptStruct /Script/GameplayAbilities.GameplayAttributeData", "CurrentValue", false, false, false);
		int Base = FindOffsetStruct2("ScriptStruct /Script/GameplayAbilities.GameplayAttributeData", "BaseValue", false, false, false);
		int Maximum = FindOffsetStruct2("ScriptStruct /Script/FortniteGame.FortGameplayAttributeData", "Maximum", false, false, false);
		std::vector<Attribute> All{ { "Health", 0, 100, 100 }, { "MaxHealth", 0, 100, 100 }, { "Shield", 0, 100, 100 }, { "CurrentShield", 0, 100, 0 } };
		bool bComplete = Set && Current && Base && Maximum;

		Layout()
		{
			for (auto& One : All)
				if (!(One.At = FindOffsetStruct2("Class /Script/FortniteGame.FortHealthSet", One.Name, false, false, false)))
					bComplete = false;
		}
	};

	inline const Layout& Where() { static const Layout L; return L; }
	inline float& Value(UObject* Set, const Attribute& One, int Field) { return *(float*)(__int64(Set) + One.At + Field); }

	inline void Report(UObject* Set, const char* When)
	{
#ifdef NOVA_HEALTH_REPORT
		std::string Line;
		for (auto& One : Where().All)
			Line += std::format("{}{} {:.0f} (base {:.0f}, up to {:.0f})", Line.empty() ? "" : " | ", One.Name, Value(Set, One, Where().Current), Value(Set, One, Where().Base), Value(Set, One, Where().Maximum));
		std::cout << "[Health] " << When << ": " << Line << std::endl;
#endif
	}

	// A character that was just made.
	inline void Watch(UObject* Pawn)
	{
		if (Fortnite_Version < 2)
			Pawns.push_back({ Pawn, NovaPerf::Now(), 0 });
	}

	// Once per update of the match.
	inline void Update()
	{
		for (size_t i = 0; i < Pawns.size();)
		{
			auto& [Pawn, Since, Reports] = Pawns[i];
			const double Age = NovaPerf::Now() - Since;

			if (Age > 10 || !Where().bComplete || IsBadReadPtr(Pawn, 0x400) || !Helper::GetControllerFromPawn(Pawn))
			{
				Pawns.erase(Pawns.begin() + i);
				continue;
			}

			i++;
			auto Set = *Get<UObject*>(Pawn, Where().Set);

			if (!Set)
				continue;

			// Nobody in Season 1 can have more than 100 of either, so this never undoes damage or a potion.
			if (Value(Set, Where().All[0], Where().Base) > 100 || Value(Set, Where().All[3], Where().Base) > 100)
			{
				Report(Set, "before");

				for (auto& One : Where().All)
				{
					Value(Set, One, Where().Base) = Value(Set, One, Where().Current) = One.Start;
					Value(Set, One, Where().Maximum) = One.Most;
				}

				if (auto State = Helper::GetPlayerStateFromController(Helper::GetControllerFromPawn(Pawn)))
					for (auto [Name, Number] : { std::pair{ "CurrentHealth", 100.f }, { "MaxHealth", 100.f }, { "CurrentShield", 0.f }, { "MaxShield", 100.f } })
						if (auto At = State->GetOffset(Name, false, false, false))
							*Get<float>(State, At) = Number;

				std::cout << "[Nova] this version gave a player its Save the World health; set back to 100" << std::endl;
			}

			if (Reports < 2 && Age > (Reports ? 8 : 3))
				Report(Set, Reports++ ? "8 s" : "3 s");
		}
	}
}
