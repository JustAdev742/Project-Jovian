#pragma once

// Test builds only (NOVA_TEST_PLAY): the player of a game that runs its own match leaves the bus, glides, walks and
// builds by itself, says every five seconds what their game knows, and takes pictures of their screen.

#include "testwalk.h"
#ifdef NOVA_TEST_DO
#include "testdo.h"
#endif

namespace NovaTestPlay
{
	using NovaWalk::Read;
	inline double Began = 0, LastWalk = 0, LastShot = 0, LandedAt = 0, LastJump = 0;
	inline int Shots = 0;

	inline void As(UObject* Object, UObject* Function, void* Parameters) // the way the game itself does it, hooks and all
	{
		if (Object && Function) ((decltype(ProcessEventO))ProcessEventAddress)(Object, Function, Parameters);
	}

	// 1.10 only: the function that decides whether the loading screen shows keeps its reason as text. Printed when it changes.
	inline bool (*WhyLoadingO)(void* Screen) = nullptr;

	inline bool WhyLoading(void* Screen)
	{
		static std::string Last;
		const bool bShows = WhyLoadingO(Screen);
		auto Reason = (FString*)(__int64(Screen) + 0x58);
		const std::string Now = (bShows ? "shows: " : "hidden: ") + (Reason->Data.Data && Reason->Data.ArrayNum > 1 ? Reason->ToString() : std::string("no reason"));

		if (Now != Last)
			std::cout << "[Test] loading screen " << (Last = Now) << std::endl;

		return bShows;
	}

	inline void ListenToLoading()
	{
		static bool bDone = false;

		if (bDone)
			return;

		bDone = true;
		*(uint8_t*)(__int64(GetModuleHandleW(0)) + 0x5af3c88) = 7; // what the game does about outfits goes into its log
		void* At = (void*)(__int64(GetModuleHandleW(0)) + 0x646890);
		std::cout << "[Test] listening to the loading screen: " << (MH_CreateHook(At, WhyLoading, (void**)&WhyLoadingO) == MH_OK && MH_EnableHook(At) == MH_OK) << std::endl;
	}

	// Which properties lie at a place in an object, and what is there now.
	inline void At(UObject* Object, int Place)
	{
		if (!Object) return;
		for (void* One = NovaPlay::Part<void*>(Object->ClassPrivate, NovaPlay::FirstAt); One; One = NovaPlay::Part<void*>(One, NovaPlay::NextAt))
			if (NovaPlay::Part<int>(One, NovaPlay::OffsetAt) == Place)
				std::cout << std::format("[Test] {} +{:x} {} mask {:x} now {:x}\n", Object->GetName(), Place, ((UObject*)One)->NamePrivate.ToString(), ((UObject*)One)->ClassPrivate->NamePrivate.ToString() == "BoolProperty" ? int(GetFieldMask(One)) : 0, *(unsigned*)(__int64(Object) + Place)) << std::flush;
	}

	// Asks the match screen's trigger, and each of the two smaller questions inside it (1.10 only).
	inline void AskTrigger(UObject* PC)
	{
		const auto Start = __int64(GetModuleHandleW(0));
		static auto Kind = FindObject("/Script/FortniteUI.FortUIStateTrigger_Athena");
		static UObject* Trigger = nullptr;
		static std::string Last;

		if (!Trigger)
			for (auto Object : Helper::GetAllObjectsOfClass(Kind))
				if (Object && Object->GetFullName().find("Transient") != std::string::npos)
					Trigger = Object;

		auto Local = Read<UObject*>(PC, "Player", nullptr);
		if (!Trigger || !Local) return;

		// This test goes into the match straight from signing in. A player comes from the lobby, and has answered the questions of the
		// first start by then (the graphics benchmark, +278, and what follows it, +279). Only in memory: the game's own function
		// also saves the settings, which are shared with the player's real game.
		if (!*(uint8_t*)(__int64(Local) + 0x278) || !*(uint8_t*)(__int64(Local) + 0x279))
		{
			*(uint8_t*)(__int64(Local) + 0x278) = 1; *(uint8_t*)(__int64(Local) + 0x279) = 1;
			std::cout << "[Test] the questions of the first start are answered" << std::endl;
		}

		// The player's part: is the account's profile there (+1d8), and have both of its halves arrived (+278, +279)?
		const auto Profile = *(void**)(__int64(Local) + 0x1d8);
		const auto Now = std::format("all {} player {} (profile {} state {} halves {} {}) world {} waiting switch {}", (*(bool(***)(void*))Trigger)[0x240 / 8](Trigger), ((bool(*)(void*))(Start + 0x21af2a0))(Trigger),
			Profile != nullptr, Profile ? ((int(*)(void*))(Start + 0x1ff9c50))(Profile) : -1, *(uint8_t*)(__int64(Local) + 0x278), *(uint8_t*)(__int64(Local) + 0x279), ((bool(*)(void*))(Start + 0x21afd10))(Trigger), *(int*)(__int64(PC) + 0x530) & 1);

		if (Now != Last)
			std::cout << "[Test] match screen: " << (Last = Now) << std::endl;
	}

	// The objects that decide when the interface changes to another screen, and what each of them does its own way.
	inline void ListTriggers()
	{
		static auto Base = FindObject("/Script/FortniteUI.FortUIStateTrigger");
		static auto Plain = FindObject("/Script/FortniteUI.Default__FortUIStateTrigger");
		std::cout << "[Test] triggers: class " << Base << " plain " << Plain << std::endl;
		if (!Base) return;
		const auto Start = __int64(GetModuleHandleW(0));

		for (auto Object : Helper::GetAllObjectsOfClass(Base))
		{
			if (!Object) continue;
			std::string Line;
			auto Own = *(void***)Object, Usual = Plain ? *(void***)Plain : nullptr;
			for (int i = 0; Usual && i < 90; i++) if (Own[i] != Usual[i]) Line += std::format(" {:x}:{:x}", i * 8, __int64(Own[i]) - Start);
			std::cout << "[Test] trigger " << Object->GetFullName() << " table " << std::format("{:x}", __int64(Own) - Start) << Line << std::endl;
		}
	}

	// Every switch and small number of an object whose name has one of these words: what the loading screen waits for.
	inline void Switches(UObject* Object)
	{
		if (!Object) return;
		static const char* Words[] = { "Load", "Ready", "Spawned", "Begun", "ManagerState", "Cinematic", "Disconnect", "Started", "GameplayState", "Finished", "Initialized", "UIState" };
		std::string Line;

		for (void* At = NovaPlay::Part<void*>(Object->ClassPrivate, NovaPlay::FirstAt); At; At = NovaPlay::Part<void*>(At, NovaPlay::NextAt))
		{
			const auto Name = ((UObject*)At)->NamePrivate.ToString();
			const int Size = NovaPlay::Part<int>(At, NovaPlay::SizeAt), Offset = NovaPlay::Part<int>(At, NovaPlay::OffsetAt);

			if (Size > 4 || std::none_of(std::begin(Words), std::end(Words), [&](auto W) { return Name.contains(W); })) continue;

			int Value = 0;
			memcpy(&Value, (void*)(__int64(Object) + Offset), Size);
			if (((UObject*)At)->ClassPrivate->NamePrivate.ToString() == "BoolProperty") Value = (Value & GetFieldMask(At)) != 0;
			Line += std::format(" {}={}", Name, Value);
		}

		std::cout << "[Test] " << Object->GetName() << ":" << Line << std::endl;
	}

	inline void Step()
	{
		ListenToLoading();
		if (auto Own = Helper::GetLocalPlayerController()) AskTrigger(Own);
		const double T = NovaPerf::Now();

		if (!Began) Began = T;

		auto PC = Helper::GetLocalPlayerController();
		auto Pawn = Read<UObject*>(PC, "Pawn", nullptr);
		auto GameState = Helper::GetGameState();

		if (!PC || !GameState) return;

		static auto Where = FindObject("/Script/Engine.Actor.K2_GetActorLocation");
		if (Pawn) As(Pawn, Where, &NovaWalk::At);

		NovaWalk::bJumped = true; // See() would leave the bus as a player from outside does
		NovaWalk::See(T, PC, Pawn);

		static bool bLeft = false;
		static double Open = 0;
		const int Phase = Read<uint8_t>(GameState, "GamePhase", 255), Locked = Read<uint8_t>(GameState, "bAircraftIsLocked", 255);

		if (Phase == 3 && !(Locked & 1) && !Open) Open = T;

		if (!bLeft && Open && T - Open > 8)
		{
			static auto Leave = FindObject("/Script/FortniteGame.FortPlayerControllerAthena.ServerAttemptAircraftJump");
			FRotator Look{};
			bLeft = true;
			std::cout << "[Test] leaving the bus" << std::endl;
			As(PC, Leave, &Look);
		}

		// NOVA_TEST_LEAVE=<seconds>: so long after the island is there, "Leave Match" is pressed (1.10 only: what its button ends up in).
		static const double LeaveAfter = []() { char Text[16] = {}; return GetEnvironmentVariableA("NOVA_TEST_LEAVE", Text, 15) ? atof(Text) : 0.0; }();
		static bool bGone = false;

		if (LeaveAfter && !bGone && Pawn && NovaPlay::LoadedAt && T - NovaPlay::LoadedAt > LeaveAfter)
		{
			bGone = true;
			const auto Start = __int64(GetModuleHandleW(0));
			for (auto Talk : { 0x5af3b88, 0x5da2840, 0x5da27d0 }) *(uint8_t*)(Start + Talk) = 7; // what it says about it goes into its log
			std::cout << "[Test] pressing Leave Match" << std::endl;
			((void(*)(UObject*))(Start + 0x44cea0))(PC);
		}

#ifdef NOVA_TEST_DO
		static double LeftAt = 0;
		if (bLeft && !LeftAt) LeftAt = T;
		NovaDo::Step(T, LeftAt && T - LeftAt > 3);
		return;
#endif

		if (T - LastShot > 12 && Shots < 40)
		{
			LastShot = T;
			Switches(PC); Switches(Read<UObject*>(PC, "PlayerState", nullptr)); Switches(GameState); Switches(Read<UObject*>(GameState, "WorldManager", nullptr)); Switches(Helper::GetWorld());
			std::cout << "[Test] picture " << Shots++ << " phase " << Phase << std::endl;
			Helper::ExecuteConsoleCommand(L"shot showui");
		}

		if (Pawn && T - LastWalk > 0.01)
		{
			LastWalk = T;
			static auto Move = FindObject("/Script/Engine.Pawn.AddMovementInput");
			const double Turn = int((T - Began) / 4) % 4 * 1.5707963;
			struct { FVector Direction; float Scale; bool bForce; } In{ FVector(float(std::cos(Turn)), float(std::sin(Turn)), 0.f), 1.f, false };
			As(Pawn, Move, &In);
		}
	}
}
