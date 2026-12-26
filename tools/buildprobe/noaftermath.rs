//! Stands in for NVIDIA's Aftermath library during `signin.mjs --inject`, where Cobalt is not in that slot: the 1.10
//! on the dev PC has lost its own copy. Says "not available" to everything, as aftermath.cpp does.
#![crate_type = "cdylib"]
#![allow(non_snake_case)]
macro_rules! unavailable { ($($name:ident)*) => { $(#[no_mangle] pub extern "C" fn $name() -> u32 { 0xBAD0_0000 })* } }
unavailable!(GFSDK_Aftermath_DX11_Initialize GFSDK_Aftermath_DX11_CreateContextHandle GFSDK_Aftermath_SetEventMarker
    GFSDK_Aftermath_GetData GFSDK_Aftermath_GetDeviceStatus GFSDK_Aftermath_DX12_Initialize
    GFSDK_Aftermath_DX12_CreateContextHandle GFSDK_Aftermath_ReleaseContextHandle GFSDK_Aftermath_GetPageFaultInformation);
