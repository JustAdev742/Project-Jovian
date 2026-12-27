@echo off
rem Builds the speed tests and the correctness tests into bench\out (needs Visual Studio 2022 with C++).
call "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat" >nul
cd /d "%~dp0" & if not exist out mkdir out
cl /nologo /O2 /GS- /Gy /fp:precise /Foout\ kernels.c /link /DLL /NODEFAULTLIB /ENTRY:_DllMainCRTStartup /BASE:0x140000000 /DYNAMICBASE:NO /FIXED /OUT:out\kernels.dll /IMPLIB:out\kernels.lib || exit /b 1
cl /nologo /O2 /Foout\ native.c /link /OUT:out\native.exe || exit /b 1
cl /nologo /O2 /Foout\ ..\test\prove.c /link /OUT:out\prove.exe || exit /b 1
rem The same small programs twice: optimised, and the way a debug build looks.
cl /nologo /O2 /GS- /Gs1000000 /fp:precise /Foout\quick.obj ..\test\programs.c /link /DLL /NODEFAULTLIB /ENTRY:_DllMainCRTStartup /BASE:0x140000000 /DYNAMICBASE:NO /FIXED /OUT:out\quick.dll /IMPLIB:out\quick.lib || exit /b 1
cl /nologo /Od /Oi /GS- /Gs1000000 /fp:precise /Foout\plain.obj ..\test\programs.c /link /DLL /NODEFAULTLIB /ENTRY:_DllMainCRTStartup /BASE:0x140000000 /DYNAMICBASE:NO /FIXED /OUT:out\plain.dll /IMPLIB:out\plain.lib || exit /b 1
