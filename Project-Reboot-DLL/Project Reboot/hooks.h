#pragma once

// How this match server answers for functions of the game: MinHook on a PC, Nova's layer in a browser tab.
// NOVA_TRY / NOVA_CAUGHT: a PC catches a fault inside; the tab build has no such thing and must not cause one.
#ifdef NOVA_TAB
#include "tab.h"
#define NOVA_TRY if (true)
#define NOVA_CAUGHT else
#else
#include <MinHook.h>
#define NOVA_TRY __try
#define NOVA_CAUGHT __except (EXCEPTION_EXECUTE_HANDLER)
#endif
