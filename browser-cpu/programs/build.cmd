@echo off
rem Builds the example programs into bench\out (needs Visual Studio 2022 with C++). Ordinary Windows programs: nothing in them knows about the layer.
call "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>nul
cd /d "%~dp0" & if not exist ..\bench\out mkdir ..\bench\out
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ probe.cpp /link /OUT:..\bench\out\probe.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ crowd.cpp /link /OUT:..\bench\out\crowd.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ faults.cpp /link /OUT:..\bench\out\faults.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ wire.cpp /link /OUT:..\bench\out\wire.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ hills.cpp /link user32.lib gdi32.lib /OUT:..\bench\out\hills.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ places.cpp /link /OUT:..\bench\out\places.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ regions.cpp /link /OUT:..\bench\out\regions.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ grow.cpp /link /OUT:..\bench\out\grow.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ calls.cpp /link /OUT:..\bench\out\calls.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ leaks.cpp /link /OUT:..\bench\out\leaks.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ race.cpp /link /OUT:..\bench\out\race.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ turns.cpp /link ..\..\Project-Reboot-DLL\other\lib\minhook.x64.lib /OUT:..\bench\out\turns.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ sounds.cpp /link ole32.lib /OUT:..\bench\out\sounds.exe || exit /b 1
if exist ..\bench\out\lanterns.h del ..\bench\out\lanterns.h
for %%s in (thing_vs:vs_5_0 depth_vs:vs_5_0 whole_vs:vs_5_0 thing_ps:ps_5_0 last_ps:ps_5_0 array_ps:ps_5_0 two_ps:ps_5_0 count_cs:cs_5_0 agree_cs:cs_5_0 slice_vs:vs_5_0 slice_gs:gs_5_0 slice_ps:ps_5_0) do for /f "tokens=1,2 delims=:" %%a in ("%%s") do (
  fxc /nologo /T %%b /E %%a /Vn %%a /Fh ..\bench\out\part.h /Fo ..\bench\out\lanterns-%%a.dxbc lanterns.hlsl >nul || exit /b 1
  type ..\bench\out\part.h >> ..\bench\out\lanterns.h
)
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ lanterns.cpp /link user32.lib gdi32.lib d3d11.lib dxgi.lib /OUT:..\bench\out\lanterns.exe || exit /b 1
