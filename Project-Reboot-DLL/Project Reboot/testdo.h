#pragma once

// Test builds only (NOVA_TEST_DO): once landed, does what a player does, with real key presses and clicks on the game's own
// window, and says after each what changed: "[Do] chest: ok, 4 things came out" or "[Do] chest: NOTHING ...".

#include <functional>
#include "testwalk.h"
#include "inventory.h"
#include "loot.h"

namespace NovaDo
{
	using NovaWalk::Read;
	using Doing = std::function<void()>;
	struct Later { double After; Doing Do; };
	inline std::vector<Later> Plan;
	inline size_t Next = 0;
	inline double Last = 0;

	inline void As(UObject* Object, UObject* Function, void* Parameters) { if (Object && Function) ((decltype(ProcessEventO))ProcessEventAddress)(Object, Function, Parameters); }
	inline UObject* PC() { return Helper::GetLocalPlayerController(); }
	inline UObject* Pawn() { return Read<UObject*>(PC(), "Pawn", nullptr); }
	inline FVector Place(UObject* Actor) { return Actor ? Helper::GetActorLocation(Actor) : FVector{}; }
	inline double Far(UObject* A, UObject* B) { return NovaWalk::Far(Place(A), Place(B)); }
	inline std::string Name(UObject* Object) { return Object ? Object->GetName() : "none"; }

	// ---- keys and the mouse, as Windows would tell the game's window -------------------------------------------------

	inline HWND Window()
	{
		static HWND Found = nullptr;
#ifdef NOVA_TAB
		Found = GetForegroundWindow(); // a tab has only the game's
		return Found;
#endif
		if (!Found)
			EnumWindows([](HWND One, LPARAM) -> BOOL {
				DWORD Whose = 0; char Kind[64] = {};
				GetWindowThreadProcessId(One, &Whose); GetClassNameA(One, Kind, 63);
				if (Whose == GetCurrentProcessId() && std::string(Kind) == "UnrealWindow" && IsWindowVisible(One)) { Found = One; return FALSE; }
				return TRUE; }, 0);
		return Found;
	}

	inline void Key(int Code, bool bDown)
	{
		const LPARAM Scan = LPARAM(MapVirtualKeyW(Code, MAPVK_VK_TO_VSC)) << 16;
		PostMessageW(Window(), bDown ? WM_KEYDOWN : WM_KEYUP, Code, bDown ? 1 | Scan : 1 | Scan | 0xC0000000);
	}

	inline void Mouse(bool bDown)
	{
		RECT In{}; GetClientRect(Window(), &In);
		PostMessageW(Window(), bDown ? WM_LBUTTONDOWN : WM_LBUTTONUP, bDown ? MK_LBUTTON : 0, MAKELPARAM(In.right / 2, In.bottom / 2));
	}

	// ---- what there is ------------------------------------------------------------------------------------------------

	inline UObject* Nearest(const char* Class, std::function<bool(UObject*)> Fits = nullptr, double Within = 1e9)
	{
		auto Kind = FindObject(Class);
		UObject* Best = nullptr;
		if (!Kind) { std::cout << "[Do] no such class: " << Class << std::endl; return nullptr; }
		auto All = Helper::GetAllActorsOfClass(Kind);
		for (int i = 0; i < All.Num(); i++)
			if (auto One = All.At(i); One && Far(One, Pawn()) < Within && (!Fits || Fits(One))) { Within = Far(One, Pawn()); Best = One; }
		return Best;
	}

	inline int HowMany(const char* Class, double Within)
	{
		auto Kind = FindObject(Class);
		int Count = 0;
		if (!Kind) return -1;
		auto All = Helper::GetAllActorsOfClass(Kind);
		for (int i = 0; i < All.Num(); i++) if (All.At(i) && Far(All.At(i), Pawn()) < Within) Count++;
		return Count;
	}

	inline int Have(const char* Item)
	{
		auto Definition = FindObject(Item);
		auto Instance = Definition ? Inventory::FindItemInInventory(PC(), Definition) : nullptr;
		return Instance ? *FFortItemEntry::GetCount(UFortItem::GetItemEntry(Instance)) : 0;
	}

	inline const char *Wood = "/Game/Items/ResourcePickups/WoodItemData.WoodItemData";

	inline std::string Bag()
	{
		std::string Line;
		auto All = Inventory::GetItemInstances(PC());
		for (int i = 0; All && i < All->Num(); i++)
			if (auto One = All->At(i)) Line += std::format(" {}x{}", Name(*UFortItem::GetDefinition(One)), *FFortItemEntry::GetCount(UFortItem::GetItemEntry(One)));
		return Line;
	}

	inline int Ammo() { return Read<int>(Helper::GetCurrentWeapon(Pawn()), "AmmoCount", -1); }

	inline float Health(UObject* Building)
	{
		static auto Ask = FindObject("/Script/FortniteGame.BuildingActor.GetHealth");
		float Out = -1;
		if (Building) As(Building, Ask, &Out);
		return Out;
	}

	// ---- moving there and looking at it -------------------------------------------------------------------------------

	inline UObject* Target = nullptr;

	inline void LookAt(FVector There)
	{
		static auto Turn = FindObject("/Script/Engine.Controller.SetControlRotation");
		auto Here = Place(Pawn());
		const double X = There.X - Here.X, Y = There.Y - Here.Y, Z = There.Z - Here.Z - 60;
		FRotator Look{};
		Look.Yaw = float(std::atan2(Y, X) * 57.29578); Look.Pitch = float(std::atan2(Z, std::sqrt(X * X + Y * Y)) * 57.29578);
		As(PC(), Turn, &Look);
	}

	inline void GoTo(UObject* Actor, float Away, float Up = 60)
	{
		static auto Move = FindObject("/Script/Engine.Actor.K2_TeleportTo");
		if (!Actor || !Pawn()) return;
		auto There = Place(Actor);
		// from the side that its front points to: a chest stands with its back to the wall
		auto Front = Helper::GetActorRightVector(Actor);
		struct { FVector To; FRotator Look; bool bDone; } In{ FVector(There.X + Front.X * Away, There.Y + Front.Y * Away, There.Z + Up), FRotator{}, false };
		As(Pawn(), Move, &In);
		if (!In.bDone) { In.To = FVector(There.X - Front.X * Away, There.Y - Front.Y * Away, There.Z + Up); As(Pawn(), Move, &In); }
		std::cout << std::format("[Do]   at {} ({}), {:.1f} m away\n", Name(Actor), In.bDone ? "moved" : "could not stand there", Far(Actor, Pawn()));
	}

	inline void Picture(const char* Of) { std::cout << "[Do]   picture " << Of << std::endl;
#ifndef NOVA_TAB
		Helper::ExecuteConsoleCommand(L"shot showui"); // in a tab the test page takes it
#endif
	}
	inline void Result(const char* What, bool bOk, const std::string& Why) { std::cout << "[Do] " << What << (bOk ? ": ok, " : ": NOT WORKING, ") << Why << std::endl; }

	// ---- what a player does -------------------------------------------------------------------------------------------

	inline int Before = 0, Before2 = 0;

	inline float Was = 0;

	inline void Press(int Code, double For = 0.1)
	{
		Plan.push_back({ 0.05, [=]() { Key(Code, true); } });
		Plan.push_back({ For, [=]() { Key(Code, false); } });
	}

	inline void Click(double For = 0.1)
	{
		Plan.push_back({ 0.05, []() { Mouse(true); } });
		Plan.push_back({ For, []() { Mouse(false); } });
	}

	inline void Give(const char* Item, int Count)
	{
		auto Definition = FindObject(Item);
		std::cout << "[Do]   given " << Name(Definition) << std::endl;
		if (Definition) Helper::SummonPickup(nullptr, Definition, Place(Pawn()), EFortPickupSourceTypeFlag::Other, EFortPickupSpawnSource::Unset, Count, true);
	}

	inline void Make()
	{
		Plan.push_back({ 1.0, []() { std::cout << "[Do] starting; bag:" << Bag() << " | window " << (Window() ? "found" : "NOT found") << std::endl; Picture("landed"); } });

		// out of the air: beside a chest, where there are houses and things to find
		Plan.push_back({ 0.2, []() { GoTo(Nearest("/Script/FortniteGame.BuildingContainer", [](UObject* One) { return One->GetFullName().contains("Tiered_Chest"); }), 110, 90); } });
		Plan.push_back({ 5.0, []() { Picture("on the ground"); } });

		// building: each piece in up to three directions, for where one can stand depends on the place
		Plan.push_back({ 0.3, []() { Inventory::GiveItem(PC(), FindObject(Wood), EFortQuickBars::Secondary, -1, 200); GoTo(Nearest("/Script/FortniteGame.BuildingSMActor", [](UObject* One) { return One->GetFullName().contains("Tree"); }), 900, 200); } }); // in the open: where there is a floor already, no second one fits
		Plan.push_back({ 1.5, []() { Before2 = Have(Wood); } });
		Press('Q');
		Plan.push_back({ 0.8, []() {} });
		for (int Piece = 0; Piece < 4; Piece++)
		{
			static const char* Kinds[] = { "Wall", "Floor", "Stairs", "Roof" };
			if (Piece == 3) Plan.push_back({ 0.8, []() { GoTo(Nearest("/Script/FortniteGame.BuildingSMActor", [](UObject* One) { return One->GetFullName().contains("Tree"); }), -1500, 200); } }); // away from the stairs, which take the same room
			Press(VK_F1 + Piece);
			for (int Turn = 0; Turn < 3; Turn++)
			{
				Plan.push_back({ 0.1, [=]() { FVector Ahead = Place(Pawn()); Ahead.X += Turn == 1 ? 0 : Turn ? -500.f : 500.f; Ahead.Y += Turn == 1 ? 500.f : 0; Ahead.Z += Piece == 1 ? -150.f : 60.f; LookAt(Ahead); if (!Turn) Before = HowMany("/Script/FortniteGame.BuildingSMActor", 12); } });
				Plan.push_back({ 0.5, [=]() { if (Turn == 1) Picture(Kinds[Piece]); } });
				Click(0.2);
			}
			Plan.push_back({ 0.6, [=]() { const int Now = HowMany("/Script/FortniteGame.BuildingSMActor", 12); Result(Kinds[Piece], Have(Wood) < Before2, std::format("pieces {} -> {}, wood {} -> {}, holding {}", Before, Now, Before2, Have(Wood), Name(Helper::GetCurrentWeapon(Pawn())))); Before2 = Have(Wood); } });
		}

		Press('Q');
		// harvesting
		Plan.push_back({ 0.5, []() { Target = Nearest("/Script/FortniteGame.BuildingSMActor", [](UObject* One) { return One->GetFullName().contains("Tree"); }); GoTo(Target, 130, 120); } });
		Plan.push_back({ 1.0, []() { auto At = Place(Target); At.Z = Place(Pawn()).Z + 40; LookAt(At); Before = Have(Wood); Was = Health(Target); } });
		Click(2.6);
		Plan.push_back({ 0.6, []() { Result("harvesting a tree", Have(Wood) > Before, std::format("wood {} -> {}, the tree's health {:.0f} -> {:.0f}, holding {}", Before, Have(Wood), Was, Health(Target), Name(Helper::GetCurrentWeapon(Pawn())))); Picture("tree"); } });

		// a chest
		Plan.push_back({ 0.3, []() { Target = Nearest("/Script/FortniteGame.BuildingContainer", [](UObject* One) { return One->GetFullName().contains("Tiered_Chest"); }); GoTo(Target, 110, 90); } });
		Plan.push_back({ 1.2, []() { LookAt(Place(Target)); Before = HowMany("/Script/FortniteGame.FortPickup", 8); } });
		Plan.push_back({ 0.6, []() { Picture("before the chest"); } });
		Press('E', 1.6);
		Plan.push_back({ 1.2, []() { const int Now = HowMany("/Script/FortniteGame.FortPickup", 8); Result("opening a chest", Now > Before, std::format("things lying around {} -> {}", Before, Now)); Picture("chest"); } });

		// picking up
		Plan.push_back({ 0.3, []() { Target = Nearest("/Script/FortniteGame.FortPickup"); std::cout << "[Do]   bag:" << Bag() << std::endl; GoTo(Target, 60, 100); } });
		Plan.push_back({ 0.8, []() { LookAt(Place(Target)); Before = Inventory::GetItemInstances(PC())->Num(); Before2 = Have(Wood); } });
		Press('E', 0.3);
		Plan.push_back({ 1.2, []() { const int Now = Inventory::GetItemInstances(PC())->Num(); Result("picking something up", Now > Before || Have(Wood) > Before2, std::format("{} -> {} things in the bag:{}", Before, Now, Bag())); Picture("picked up"); } });

		// a weapon: shooting and loading again
		Plan.push_back({ 0.3, []() {
			auto Rifle = StaticLoadObject(FindObject("/Script/FortniteGame.FortItemDefinition"), nullptr, "/Game/Athena/Items/Weapons/WID_Assault_Auto_Athena_C_Ore_T02.WID_Assault_Auto_Athena_C_Ore_T02");
			auto Rounds = FindObject("/Game/Athena/Items/Ammo/AthenaAmmoDataBulletsMedium.AthenaAmmoDataBulletsMedium");
			std::cout << "[Do]   rifle " << Name(Rifle) << ", rounds " << Name(Rounds) << std::endl;
			if (Rounds) Inventory::GiveItem(PC(), Rounds, EFortQuickBars::Secondary, -1, 90);
			if (Rifle) Inventory::GiveItem(PC(), Rifle, EFortQuickBars::Primary, 1, 1, true, 30); } });
		Press('2');
		Plan.push_back({ 1.5, []() { Result("taking out a weapon", Name(Helper::GetCurrentWeapon(Pawn())).contains("Assault") || Ammo() > 0, std::format("holding {}, {} rounds in it", Name(Helper::GetCurrentWeapon(Pawn())), Ammo())); Picture("weapon"); Before = Ammo(); } });
		Click(1.0);
		Plan.push_back({ 0.5, []() { Result("shooting", Ammo() < Before && Ammo() >= 0, std::format("rounds {} -> {}", Before, Ammo())); Picture("shot"); Before = Ammo(); } });
		Press('R');
		Plan.push_back({ 3.5, []() { Result("loading again", Ammo() > Before, std::format("rounds {} -> {}; bag:{}", Before, Ammo(), Bag())); } });

		// a door
		Plan.push_back({ 0.5, []() { Target = Nearest("/Script/FortniteGame.BuildingWall", [](UObject* One) { return Read<UObject*>(One, "DoorComponent", nullptr) != nullptr; }); std::cout << "[Do]   door " << (Target ? Target->GetFullName() : "none") << std::endl; GoTo(Target, 120, 100); } });
		Plan.push_back({ 1.0, []() { auto At = Place(Target); At.Z = Place(Pawn()).Z; LookAt(At); Before = NovaPlay::Is(Target, "bDoorOpen"); } });
		Plan.push_back({ 0.5, []() { Picture("before the door"); } });
		Press('E', 0.3);
		Plan.push_back({ 1.0, []() { const int Now = NovaPlay::Is(Target, "bDoorOpen"); Result("opening a door", Now != Before, std::format("open {} -> {} ({})", Before, Now, Name(Target))); Picture("door"); } });

		// healing
		Plan.push_back({ 0.3, []() {
			auto Bandage = FindObject("/Game/Athena/Items/Consumables/Bandage/Athena_Bandage.Athena_Bandage");
			std::cout << "[Do]   bandage " << Name(Bandage) << std::endl;
			if (Bandage) Inventory::GiveItem(PC(), Bandage, EFortQuickBars::Primary, 2, 5);
			Helper::SetHealth(Pawn(), 40); } });
		Press('3');
		Plan.push_back({ 1.5, []() { static auto Ask = FindObject("/Script/FortniteGame.FortPawn.GetHealth"); Was = NovaWalk::Ask(Pawn(), Ask); Picture("bandage"); } });
		Click(0.2);
		Plan.push_back({ 5.0, []() { static auto Ask = FindObject("/Script/FortniteGame.FortPawn.GetHealth"); const float Now = NovaWalk::Ask(Pawn(), Ask); Result("healing", Now > Was, std::format("health {:.0f} -> {:.0f}, holding {}", Was, Now, Name(Helper::GetCurrentWeapon(Pawn())))); Picture("healed"); } });

		Press('B');
		Plan.push_back({ 1.5, []() { Picture("emote"); std::cout << "[Do] finished; bag:" << Bag() << std::endl; } });
	}

	inline void Step(double T, bool bLanded)
	{
		if (!bLanded || !Pawn() || !PC()) return;
		if (Plan.empty()) { Make(); Last = T; }
		if (Next < Plan.size() && T - Last >= Plan[Next].After) { Last = T; Plan[Next++].Do(); }
	}
}
