#include "mem.h"
#include <cstdio>

#ifdef NOVA_TAB
#include "found.h" // what these searches give in the versions that run in a tab, so that nothing has to be searched there
#endif

static unsigned long long Search(const std::string& signatureStr, bool bRelative, uint32_t offset, bool bIsVar);

static unsigned long MadeAt()
{
	const auto Base = (unsigned long long)GetModuleHandleW(NULL);
	return ((PIMAGE_NT_HEADERS)(Base + ((PIMAGE_DOS_HEADER)Base)->e_lfanew))->FileHeader.TimeDateStamp;
}

uint32_t Memory::NumberOf(const std::string& What)
{
	uint32_t Number = 0x811c9dc5;

	for (const char Letter : What)
		Number = (Number ^ (uint8_t)Letter) * 16777619;

	return Number;
}

bool Memory::Recall(uint32_t Number, unsigned long long& Address)
{
#ifdef NOVA_TAB
	static const auto Made = MadeAt();

	for (const auto& One : Found)
		if (One.Made == Made && One.Number == Number)
		{
			Address = One.At ? (unsigned long long)GetModuleHandleW(NULL) + One.At : 0;
			return true;
		}

	printf("[Tab] searching for %08x, which found.h does not have\n", Number);
#endif
	return false;
}

unsigned long long Memory::Remember(uint32_t Number, unsigned long long Address)
{
	static char File[MAX_PATH] = "";
	static const DWORD Length = GetEnvironmentVariableA("NOVA_WRITE_FOUND", File, MAX_PATH);

	if (Length && Length < MAX_PATH)
		if (FILE* Out = nullptr; !fopen_s(&Out, File, "a") && Out)
		{
			fprintf(Out, "%08lx %08x %llx\n", MadeAt(), Number, Address ? Address - (unsigned long long)GetModuleHandleW(NULL) : 0);
			fclose(Out);
		}

	return Address;
}

unsigned long long Memory::FindPattern(std::string signatureStr, bool bRelative, uint32_t offset, bool bIsVar)
{
	if (signatureStr.empty())
		return 0;

	const auto Number = NumberOf(signatureStr + (bRelative ? "r" : "-") + (bIsVar ? "v" : "-") + std::to_string(offset));

	if (unsigned long long Address; Recall(Number, Address))
		return Address;

	return Remember(Number, Search(signatureStr, bRelative, offset, bIsVar));
}

static unsigned long long Search(const std::string& signatureStr, bool bRelative, uint32_t offset, bool bIsVar)
{
	auto signature = signatureStr.c_str();
	auto base_address = (uint64_t)GetModuleHandleW(NULL);
	static auto patternToByte = [](const char* pattern)
	{
		auto bytes = std::vector<int>{};
		const auto start = const_cast<char*>(pattern);
		const auto end = const_cast<char*>(pattern) + strlen(pattern);

		for (auto current = start; current < end; ++current)
		{
			if (*current == '?')
			{
				++current;
				if (*current == '?') ++current;
				bytes.push_back(-1);
			}
			else { bytes.push_back(strtoul(current, &current, 16)); }
		}
		return bytes;
	};

	const auto dosHeader = (PIMAGE_DOS_HEADER)base_address;
	const auto ntHeaders = (PIMAGE_NT_HEADERS)((std::uint8_t*)base_address + dosHeader->e_lfanew);

	const auto sizeOfImage = ntHeaders->OptionalHeader.SizeOfImage;
	auto patternBytes = patternToByte(signature);
	const auto scanBytes = reinterpret_cast<std::uint8_t*>(base_address);

	const auto s = patternBytes.size();
	const auto d = patternBytes.data();

	for (auto i = 0ul; i < sizeOfImage - s; ++i)
	{
		bool found = true;
		for (auto j = 0ul; j < s; ++j)
		{
			if (scanBytes[i + j] != d[j] && d[j] != -1)
			{
				found = false;
				break;
			}
		}
		if (found)
		{
			auto address = (uint64_t)&scanBytes[i];
			if (bIsVar)
				address = (address + offset + *(int*)(address + 3));
			if (bRelative && !bIsVar)
				address = ((address + offset + 4) + *(int*)(address + offset));
			return address;
		}
	}
	return NULL;
}