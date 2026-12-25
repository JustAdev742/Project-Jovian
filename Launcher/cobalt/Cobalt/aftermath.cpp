// Cobalt is loaded in the place of NVIDIA's Aftermath library, so a build that calls that library calls
// this file. Fortnite 1.10 does, as soon as it sees an NVIDIA card, and closed with 0xC06D007F ("the
// function isn't in the DLL") because Cobalt had none of them. (Measured 2026-12-25. 7.40 plays without
// these, so it does not call them.)
//
// Aftermath only adds detail to graphics-crash reports, and the engine already copes with it being
// unavailable: a failed Initialize turns it off for the session. So every function reports exactly that.
// One body serves all of them because each returns a 32-bit result, and on x64 the caller cleans up its
// own arguments, however many there are.

extern "C" unsigned int NovaAftermathUnavailable()
{
    return 0xBAD00000u; // GFSDK_Aftermath_Result_Fail
}

#define UNAVAILABLE(name) __pragma(comment(linker, "/export:" #name "=NovaAftermathUnavailable"))

// What 1.10 imports.
UNAVAILABLE(GFSDK_Aftermath_DX11_Initialize)
UNAVAILABLE(GFSDK_Aftermath_DX11_CreateContextHandle)
UNAVAILABLE(GFSDK_Aftermath_SetEventMarker)
UNAVAILABLE(GFSDK_Aftermath_GetData)
UNAVAILABLE(GFSDK_Aftermath_GetDeviceStatus)
// Added by later versions of the library.
UNAVAILABLE(GFSDK_Aftermath_DX12_Initialize)
UNAVAILABLE(GFSDK_Aftermath_DX12_CreateContextHandle)
UNAVAILABLE(GFSDK_Aftermath_ReleaseContextHandle)
UNAVAILABLE(GFSDK_Aftermath_GetPageFaultInformation)
