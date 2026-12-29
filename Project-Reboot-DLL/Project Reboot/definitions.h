#pragma once

#include "structs.h"
#include "log.h"

// #define TEST_NEW_LOOTING
// #define DEVELOPER_LOGGING
// #define MILXNOR_H

#ifdef DEVELOPER_LOGGING
#define DEV_LOG(...) std::cout << std::format(__VA_ARGS__) << '\n';
#else
#define DEV_LOG(...)
#endif

#define LOG(...) std::cout << std::format(__VA_ARGS__) << '\n';

namespace Defines
{
	inline bool bLogProcessEvent = false;
	inline bool bReadyForStartMatch = true;
	inline bool bIsPlayground = false;
	inline bool bIsLateGame = false;
	inline bool bIsCreative = false;
	inline bool bIsGoingToPlayMainEvent = false;
	inline bool bTraveled = false;
	inline bool bWipeInventoryOnAircraft = true;
	inline bool bInfiniteAmmo = false;
	inline bool bInfiniteMats = false;
	inline bool bIsSTW = false; // not implemeneted
	inline bool bRespawning = false;
	inline bool bLogRPCs = false;
	inline bool bCustomLootpool = false;
	inline bool bShouldRestart = false;

	// LISTEN-SERVER / host-can-play. When true, the machine running the server is ALSO a player:
	// GIsClient is left true, the world reports NM_ListenServer, and the host's local player is not
	// stripped out.
	//
	// Currently FALSE (dedicated). The listen-server build was proven to work at the engine level —
	// the host got a real Athena_PlayerController and a pawn — but Reboot's match flow (player
	// registration, bus, loot, match start) is built entirely around players arriving as NETWORK
	// clients through the beacon. A local player never enters that flow, so the host ended up frozen
	// with no inventory and a match that never started. Running dedicated and joining over the
	// network uses the path Reboot actually supports.
#ifdef NOVA_PLAY // [Nova] the browser version: one game runs the match and plays in it (play.h)
	inline bool bHostCanPlay = true;
#else
	inline bool bHostCanPlay = false;
#endif

	// [Nova] The server's OWN local player controller, remembered at the moment ReadyToStartMatch drops
	// it from LocalPlayers. After that drop GetLocalPlayerController() returns null, so a guard that
	// compared against it could never match: the server's controller got a pawn at warmup and again
	// at the drop zone, and every hosted match carried a phantom copy of the host's account (seen
	// 2026-11-08: two "JustADev*" controllers leaving the bus in a one-player match).
	// void* so this header needs no engine types.
	inline void* ServerLocalController = nullptr;

	// [Nova] Was 5. This is a fixed pause before travelling, kept from the removed ImGui host menu (it
	// gave the host time to change settings). The readiness that matters is checked right after it:
	// dllmain waits up to 120s for the local player controller before SwitchLevel. 2s keeps a margin
	// for the hooks to settle and gives 3s back to every match start.
	inline int SecondsUntilTravel = 2;

	// WARMUP HOLD — how long the lobby stays open before the bus launches.
	//
	// Stock behaviour is whatever the playlist's warmup duration says, which on 7.40 solo is ~14
	// seconds measured from the FIRST player being ready. That is far too short for a private
	// server: a second player who is still loading the map misses the bus entirely and drops into
	// a match already in progress. 90s gives people time to actually get in.
	//
	// The countdown is pinned every tick (see Server::Hooks::TickFlush) because the game recomputes
	// WarmupCountdownEndTime as players join, which would otherwise pull the bus back in.
	// How long the lobby stays open before the bus leaves. This is the single biggest chunk of the
	// wait between pressing Play and being in a match — measured end to end on 2026-08-02:
	//
	//     ~48s  the headless Fortnite client boots to the point Reboot can be injected
	//     ~13s  travel + Athena_Terrain load, until "Listening on port: 7777"
	//      90s  this
	//
	// 90 was picked with no evidence. The part it actually has to cover is a second player CONNECTING
	// to a server that is already listening — matchmaking plus a map load, about 10-20s — not another
	// client boot, which has already happened by the time this starts counting. 45 leaves better than
	// double that margin and takes roughly three quarters of a minute off every match.
	//
	// It drives the visible countdown too (see the WarmupCountdownDuration write in processevent.cpp),
	// so the HUD stays honest without a second value to keep in step.
	inline float WarmupWaitSeconds = 45.f;

	// Absolute world time the warmup hold expires. 0 = not warming up. Set when warmup begins.
	inline float WarmupHoldUntil = 0.f;

	// WARMUP FILL TRACKING (instrumentation only -- it does NOT shorten the hold).
	//
	// A solo self-host sat through the entire hold with nobody else coming -- the player joined a
	// second or two in and then watched an empty lobby until the timer ran out. That was the single
	// largest slice of the "two minutes to load" complaint, and none of it was doing anything.
	//
	// What the hold is actually for is the gap between the FIRST player arriving and the LAST, so
	// the honest signal is whether anyone is still arriving. Every new arrival resets an idle timer;
	// the bus leaves when that timer runs out, or at the ceiling above, whichever comes first. A
	// lobby that keeps filling keeps waiting. One that has stopped filling stops waiting.
	//
	// How long after the last arrival the lobby is considered settled. Logged, not acted on -- see
	// the long note in server.cpp for why ending the hold on this made the wait WORSE for the
	// player rather than better.
	inline float WarmupIdleSeconds = 15.f;

	// Highest player count seen this warmup, and when it last went up. Reset per match.
	inline int   WarmupSeenPlayers = 0;
	inline float WarmupLastJoinAt = 0.f;

	// MATCH-END AUTO-RESTART. Without this the server is finished after one match and every
	// subsequent game costs a full re-host (process launch + ~60-90s of map load). Server::Restart()
	// already existed and worked — it was just only reachable from the debug GUI's button.
	// RE-ENABLED. The leave/match-end crash it used to sit on top of is fixed (the death handler now
	// guards DeadPlayerState + the Place offset — proven by "[Death] place ok" surviving a leave).
	// Flow: last player dies/leaves -> death handler fires ClientNotifyWon + EndMatch -> GamePhase
	// goes to EndGame -> OnGamePhaseChanged spawns MatchRestartThread -> Server::Restart(). The
	// 120s watchdog TerminateProcess still backstops a stuck recycle.
	inline bool bAutoRestartAfterMatch = true;

	// Grace period before recycling, so whoever won actually sees the Victory Royale screen.
	inline int SecondsBeforeRestart = 20;

	// MCP CXC_Public hook (Server::Hooks::SendRequestNow). Installs cleanly — a live match logged
	// "[MCP] SendRequestNow found ... MH_OK" and ran to completion — but it did NOT fix profile
	// loading: GetAthenaLoadoutWithOverrides() still failed for every controller afterwards. Off by
	// default because it is an engine-internals hook currently buying us nothing; the HTTP locker
	// bridge is what actually applies the player's skin. Flip to true to experiment further.
	inline bool bForceMcpPublicContext = false;

	inline std::string MapName;

	inline std::string Playlist = Defines::bIsCreative ? ("/Game/Athena/Playlists/Creative/Playlist_PlaygroundV2.Playlist_PlaygroundV2") :
		Defines::bIsPlayground ? ("/Game/Athena/Playlists/Playground/Playlist_Playground.Playlist_Playground") :
		("/Game/Athena/Playlists/Playlist_DefaultSolo.Playlist_DefaultSolo");
		// ("/Game/Athena/Playlists/Playlist_DefaultDuo.Playlist_DefaultDuo");
		// ("/Game/Athena/Playlists/DefaultBots/Playlist_Bots_DefaultSolo.Playlist_Bots_DefaultSolo");
		// ("Playlist_SolidGold_Solo");

	inline std::string urlForPortal = "";

	// DON'T CHANGE BELOW THIS

	inline bool bMatchmakingSupported = false;
	inline bool bShouldSpawnFloorLoot = false;
	inline bool bShouldSpawnVehicles = false;
	inline bool bShouldSpawnForagedItems = false;
	inline bool bIsRestarting = false;
	inline bool bShouldStartBus = false;
	inline UObject* Portal = nullptr;

	inline float test1 = 0;
	inline bool test2 = false;
	inline int AmountOfRestarts = 0;

	inline std::vector<std::pair<UObject*, std::string>> ObjectsToLoad;
	inline std::vector<ActorSpawnStruct> ActorsToSpawn;

	inline bool (*InitHost)(UObject* Beacon);
	inline void (*PauseBeaconRequests)(UObject* Beacon, bool bPause);
	inline void* (*SetWorld)(UObject* NetDriver, UObject* World);
	inline bool (*InitListen)(UObject* Driver, void* InNotify, FURL& LocalURL, bool bReuseAddressAndPort, FString& Error);
	inline void (*TickFlush)(UObject* NetDriver, float DeltaSeconds);
	inline void* (*SendRequestNow)(void* Arg1, void* MCPData, int ContextCredentials);
	inline void (*ServerReplicateActors)(UObject* ReplicationDriver);
	inline char (*KickPlayer)(UObject* GameSession, UObject* Controller, FText a3);
	inline char (*ValidationFailure)(__int64* a1, __int64 a2);
	inline __int64 (*NoReservation)(__int64* a1, __int64 a2, char a3, __int64 a4);
	inline __int64 (*CantBuild)(UObject*, UObject*, FVector, FRotator, char, TArray<UObject*>*, char*);
	inline __int64 (*CantBuildDouble)(UObject*, UObject*, DVector, DRotator, char, TArray<UObject*>*, char*);
	inline void (*HandleReloadCost)(UObject* Weapon, int AmountToRemove);
	inline UObject* (*ReplaceBuildingActor)(UObject* BuildingSMActor, unsigned int a2, UObject* a3, unsigned int a4, int a5, unsigned __int8 bMirrored, UObject* Controller);

	inline bool (*IsNetRelevantFor)(UObject*, UObject*, UObject*, void*); // end var is location
	inline void (*ActorChannelClose)(UObject*, EChannelCloseReason);

	inline void(*CallPreReplication)(UObject* actor, UObject* driver);
	inline char(*ReplicateActor)(UObject* ActorChannel);
	inline UObject* (*CreateChannelByName)(UObject* Connection, FName* ChName, EChannelCreateFlags CreateFlags, int32_t ChannelIndex); // = -1);
	inline void (*SetChannelActor)(UObject* ActorChannel, UObject* InActor, ESetChannelActorFlags Flags);
	inline UObject* (*CreateChannel)(UObject* Connection, EChannelType Type, bool bOpenedLocally, int32_t ChannelIndex);
	inline void (*SendClientAdjustment)(UObject* PlayerController);

	inline bool (*InternalTryActivateAbility)(UObject* comp, FGameplayAbilitySpecHandle Handle, PadHex18 InPredictionKey, UObject** /* UGameplayAbility** */ OutInstancedAbility, void* OnGameplayAbilityEndedDelegate, __int64* TriggerEventData); // // https://github.com/EpicGames/UnrealEngine/blob/46544fa5e0aa9e6740c19b44b0628b72e7bbd5ce/Engine/Plugins/Runtime/GameplayAbilities/Source/GameplayAbilities/Private/AbilitySystemComponent_Abilities.cpp#L1327
	inline bool (*InternalTryActivateAbilityFTS)(UObject* comp, FGameplayAbilitySpecHandle Handle, PadHex10 InPredictionKey, UObject** /* UGameplayAbility** */ OutInstancedAbility, void* OnGameplayAbilityEndedDelegate, __int64* TriggerEventData); // // https://github.com/EpicGames/UnrealEngine/blob/46544fa5e0aa9e6740c19b44b0628b72e7bbd5ce/Engine/Plugins/Runtime/GameplayAbilities/Source/GameplayAbilities/Private/AbilitySystemComponent_Abilities.cpp#L1327
	// inline bool (*InternalTryActivateAbilityTest)(UObject* comp, FGameplayAbilitySpecHandle Handle, void* InPredictionKey,
		// UObject** OutInstancedAbility, void* OnGameplayAbilityEndedDelegate, __int64* TriggerEventData);

	inline bool (*InternalTryActivateAbilityTest)(UObject* comp, FGameplayAbilitySpecHandle Handle, PadHex18 InPredictionKey, ...);

	inline FGameplayAbilitySpecHandle* (*GiveAbilityOld)(UObject* comp, FGameplayAbilitySpecHandle* outHandle, PadHex78 inSpec); // 419
	inline FGameplayAbilitySpecHandle* (*GiveAbility)(UObject* comp, FGameplayAbilitySpecHandle* outHandle, PadHexC8 inSpec); // 4.20-4.25 etc.
	inline FGameplayAbilitySpecHandle* (*GiveAbilityS13)(UObject* comp, FGameplayAbilitySpecHandle* outHandle, PadHexC0 inSpec);
	inline FGameplayAbilitySpecHandle* (*GiveAbilityS14ABOVE)(UObject* comp, FGameplayAbilitySpecHandle* outHandle, PadHexE0 inSpec);
	inline FGameplayAbilitySpecHandle* (*GiveAbilityS17ABOVE)(UObject* comp, FGameplayAbilitySpecHandle* outHandle, PadHexE8 inSpec);
}

template <typename T = void>
T* Alloc(size_t Bytes)
{
	return (T*)FMemory::Realloc(nullptr, Bytes, 0);
}

inline FString* GetRequestURL(UObject* Connection)
{
	if (Engine_Version <= 420)
		return (FString*)(__int64(Connection) + 432);
	if (Fortnite_Season >= 5 && Engine_Version < 424)
		return (FString*)(__int64(Connection) + 424);
	else if (Engine_Version >= 424)
		return (FString*)(__int64(Connection) + 440);

	return nullptr;
}