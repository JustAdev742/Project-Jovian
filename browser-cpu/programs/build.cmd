@echo off
rem Builds the example programs into bench\out (needs Visual Studio 2022 with C++). Ordinary Windows programs: nothing in them knows about the layer.
call "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat" >nul 2>nul
cd /d "%~dp0" & if not exist ..\bench\out mkdir ..\bench\out
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ probe.cpp /link /OUT:..\bench\out\probe.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ crowd.cpp /link /OUT:..\bench\out\crowd.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ faults.cpp /link /OUT:..\bench\out\faults.exe || exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /MT /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /Fo..\bench\out\ hills.cpp /link user32.lib gdi32.lib /OUT:..\bench\out\hills.exe || exit /b 1
