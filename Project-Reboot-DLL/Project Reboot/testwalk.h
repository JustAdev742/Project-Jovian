#pragma once

// Test builds only (NOVA_TEST_JOIN, tools/buildprobe/signin.mjs --join): the player's game walks and jumps by itself, and
// counts how often the match server puts it somewhere else. Every ten seconds:
//   [Walk] 10 s: went 45 m | 580 moves accepted, 3 corrected (worst 2.1 m) | longest silence from the server 180 ms

#include <Windows.h>
#include <cmath>
#include <format>
#include <iostream>
#include <MinHook.h>
#include "helper.h"
#include "patterns.h"
#include "perf.h"

namespace NovaWalk
{
	inline UObject *Adjust, *AdjustShort, *Ack, *Move, *Jump, *StopJump, *Where;
	inline DWORD GameThread = 0;
	inline bool bInside = false;
	inline int Accepted = 0, Corrected = 0;
	inline double Worst = 0, Went = 0, Silence = 0, LastWord = 0, Since = 0, LastStep = 0, Began = 0, LastJump = 0;
	inline FVector At{}, Before{};
	inline bool bHaveBefore = false;

	inline double Far(const FVector& A, const FVector& B) { return std::sqrt(std::pow(A.X - B.X, 2) + std::pow(A.Y - B.Y, 2) + std::pow(A.Z - B.Z, 2)) / 100; }

	// What this player's own game knows, not what the server believes. A match in which nothing changed after the first
	// moment once passed every other check here.
	inline double LastSaw = 0;
	inline bool bJumped = false;

	template <typename T>
	inline T Read(UObject* Object, const char* Name, T Missing)
	{
		auto Offset = Object ? Object->GetOffset(Name, false, false, false) : 0;
		return Offset ? *Get<T>(Object, Offset) : Missing;
	}

	inline float Ask(UObject* Pawn, UObject* Function)
	{
		float Out = -1;
		if (Pawn && Function) ProcessEventO(Pawn, Function, &Out);
		return Out;
	}

	inline void See(double T, UObject* PC, UObject* Pawn)
	{
		auto GameState = Read<UObject*>(Helper::GetWorld(), "GameState", nullptr);

		if (!GameState)
			return;

		const int Phase = Read<uint8_t>(GameState, "GamePhase", 255), Locked = Read<uint8_t>(GameState, "bAircraftIsLocked", 255);

		if (!bJumped && Phase == 3 && !(Locked & 1)) // the two things 1.10 asks before it lets a player out of the bus
		{
			static auto Leave = FindObject("/Script/FortniteGame.FortPlayerControllerAthena.ServerAttemptAircraftJump");
			FRotator Look{};
			bJumped = true;
			std::cout << "[See] the bus is open; jumping" << (Leave ? "" : ": no such function") << std::endl;
			if (Leave) ProcessEventO(PC, Leave, &Look);
		}

		if (T - LastSaw < 5)
			return;

		LastSaw = T;
		static auto HealthFn = FindObject("/Script/FortniteGame.FortPawn.GetHealth");
		static auto ShieldFn = FindObject("/Script/FortniteGame.FortPawn.GetShield");
		static auto MaxShieldFn = FindObject("/Script/FortniteGame.FortPawn.GetMaxShield");
		auto State = Read<UObject*>(PC, "PlayerState", nullptr);

		std::cout << std::format("[See] phase {} | bus locked {} | players left {} | health {:.0f} shield {:.0f} of {:.0f} | on the board {:.0f} and {:.0f} | storm {} | at {:.0f}, {:.0f}, {:.0f} m\n",
			Phase, Locked, Read<int>(GameState, "PlayersLeft", -1), Ask(Pawn, HealthFn), Ask(Pawn, ShieldFn), Ask(Pawn, MaxShieldFn),
			Read<float>(State, "CurrentHealth", -1.f), Read<float>(State, "CurrentShield", -1.f),
			Read<UObject*>(GameState, "SafeZoneIndicator", nullptr) ? "yes" : "no", At.X / 100, At.Y / 100, At.Z / 100) << std::flush;
	}

	inline void Step(double T)
	{
		auto PC = Helper::GetLocalPlayerController();
		static auto PawnOffset = PC ? PC->GetOffset("Pawn") : 0;
		auto Pawn = PC && PawnOffset ? *Get<UObject*>(PC, PawnOffset) : nullptr;

		if (PC)
			See(T, PC, Pawn);

		if (!Pawn)
		{
			bHaveBefore = false;
			return;
		}

		ProcessEventO(Pawn, Where, &At);

		if (bHaveBefore && Far(At, Before) < 20) // anything further in one step is a respawn, not walking
			Went += Far(At, Before);

		Before = At;
		bHaveBefore = true;

		// A square, four seconds a side, so it never gets far or stays against a wall.
		const double Turn = int((T - Began) / 4) % 4 * 1.5707963;
		struct { FVector Direction; float Scale; bool bForce; } In{ FVector(float(std::cos(Turn)), float(std::sin(Turn)), 0.f), 1.f, false };
		ProcessEventO(Pawn, Move, &In);

		if (T - LastJump > 5) { ProcessEventO(Pawn, Jump, nullptr); LastJump = T; }
		else if (T - LastJump > 0.3 && T - LastJump < 0.4) ProcessEventO(Pawn, StopJump, nullptr);
	}

	inline void Detour(UObject* Object, UObject* Function, void* Parameters)
	{
		const bool bAnswer = Function == Ack || Function == Adjust || Function == AdjustShort;

		if (bAnswer && !bInside)
		{
			const double T = NovaPerf::Now();

			if (!GameThread) { GameThread = GetCurrentThreadId(); Since = Began = LastJump = T; std::cout << "[Walk] the server answers; walking\n"; }
			if (LastWord) Silence = (std::max)(Silence, T - LastWord);

			LastWord = T;

			if (Function == Ack) Accepted++;
			else
			{
				Corrected++;
				if (bHaveBefore) Worst = (std::max)(Worst, Far(*(FVector*)(__int64(Parameters) + 4), Before)); // after the time stamp
			}
		}

		ProcessEventO(Object, Function, Parameters);

		if (!GameThread || bInside || GetCurrentThreadId() != GameThread)
			return;

		const double T = NovaPerf::Now();

		if (T - LastStep < 0.004)
			return;

		LastStep = T;
		bInside = true;
		Step(T);

		if (T - Since >= 10)
		{
			Silence = (std::max)(Silence, T - LastWord);
			std::cout << std::format("[Walk] {:.0f} s: went {:.0f} m | {} moves accepted, {} corrected (worst {:.1f} m) | longest silence from the server {:.0f} ms\n", T - Since, Went, Accepted, Corrected, Worst, Silence * 1000) << std::flush;
			Accepted = Corrected = 0; Worst = Went = Silence = 0; Since = T;
		}

		bInside = false;
	}

	inline void Install()
	{
		Adjust = FindObject("/Script/Engine.Character.ClientAdjustPosition");
		AdjustShort = FindObject("/Script/Engine.Character.ClientVeryShortAdjustPosition");
		Ack = FindObject("/Script/Engine.Character.ClientAckGoodMove");
		Move = FindObject("/Script/Engine.Pawn.AddMovementInput");
		Jump = FindObject("/Script/Engine.Character.Jump");
		StopJump = FindObject("/Script/Engine.Character.StopJumping");
		Where = FindObject("/Script/Engine.Actor.K2_GetActorLocation");

		const bool bAll = Adjust && AdjustShort && Ack && Move && Jump && StopJump && Where;
		const bool bOk = bAll && MH_CreateHook(PVOID(ProcessEventAddress), Detour, (PVOID*)&ProcessEventO) == MH_OK && MH_EnableHook(PVOID(ProcessEventAddress)) == MH_OK;
		std::cout << "[Walk] " << (bOk ? "ready" : bAll ? "could not hook the game's events" : "a function is missing") << std::endl;
	}
}
