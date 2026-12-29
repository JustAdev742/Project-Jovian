#pragma once

#include <string>
#include <vector>
#include <Windows.h>

namespace Memory
{
	// A search has a number, made of what is searched for and how. In a tab the answers are known beforehand (found.h);
	// NOVA_WRITE_FOUND=<file> writes each search and its answer, and tools/found.mjs makes found.h of that.
	uint32_t NumberOf(const std::string& What);
	bool Recall(uint32_t Number, unsigned long long& Address);
	unsigned long long Remember(uint32_t Number, unsigned long long Address); // gives the address back

	// Whether that many bytes can be read there. For the tab build, which does not catch faults.
	inline bool CanRead(const void* At, size_t Bytes)
	{
		MEMORY_BASIC_INFORMATION Info{};

		if ((unsigned long long)At < 0x10000 || !VirtualQuery(At, &Info, sizeof(Info)) || Info.State != MEM_COMMIT || (Info.Protect & (PAGE_NOACCESS | PAGE_GUARD)))
			return false;

		return (unsigned long long)At + Bytes <= (unsigned long long)Info.BaseAddress + Info.RegionSize;
	}

	unsigned long long FindPattern(std::string signatureStr, bool bRelative = false, uint32_t offset = 0, bool bIsVar = false);
}