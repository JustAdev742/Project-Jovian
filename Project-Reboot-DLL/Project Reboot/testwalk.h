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

	inline void Step(double T)
	{
		auto PC = Helper::GetLocalPlayerController();
		static auto PawnOffset = PC ? PC->GetOffset("Pawn") : 0;
		auto Pawn = PC && PawnOffset ? *Get<UObject*>(PC, PawnOffset) : nullptr;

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
