// Shaders of lanterns.cpp. fxc turns them into the same kind of code that games ship.
cbuffer Scene : register(b0) { float4x4 eye; float4x4 lamp; float4 sun; float4 time; };
cbuffer Thing : register(b1) { float4x4 place; float4 tint; };
Texture2D paint : register(t0); Texture2D<float> shade : register(t1); TextureCube around : register(t2); Texture3D<float4> fog : register(t3); Texture2DArray sheets : register(t4); Buffer<float4> colors : register(t5);
SamplerState smooth_ : register(s0); SamplerComparisonState nearer : register(s1); SamplerState dots : register(s2);
struct Corner { float3 at : POSITION; float3 up : NORMAL; float2 uv : TEXCOORD0; };
struct Between { float4 at : SV_Position; float3 up : NORMAL; float2 uv : TEXCOORD0; float4 lamp : TEXCOORD1; nointerpolation uint who : WHO; };
Between thing_vs(Corner c, uint who : SV_InstanceID) { Between o; float4 w = mul(place, float4(c.at, 1)); w.x += who * 2.5; o.at = mul(eye, w); o.up = mul((float3x3)place, c.up); o.uv = c.uv; o.lamp = mul(lamp, w); o.who = who; return o; }
float4 thing_ps(Between i) : SV_Target {
    float3 n = normalize(i.up), s = i.lamp.xyz / i.lamp.w; float lit = shade.SampleCmpLevelZero(nearer, s.xy * float2(0.5, -0.5) + 0.5, s.z - 0.004);
    float4 c = paint.Sample(smooth_, i.uv) * tint * colors[i.who & 3]; c.rgb *= 0.25 + 0.75 * lit * saturate(dot(n, sun.xyz)); c.rgb += 0.15 * around.Sample(smooth_, n).rgb; return float4(c.rgb, tint.a);
}
float4 depth_vs(Corner c, uint who : SV_InstanceID) : SV_Position { float4 w = mul(place, float4(c.at, 1)); w.x += who * 2.5; return mul(lamp, w); }
void whole_vs(uint k : SV_VertexID, out float4 at : SV_Position, out float2 uv : TEXCOORD0) { uv = float2((k << 1) & 2, k & 2); at = float4(uv * float2(2, -2) + float2(-1, 1), 0.5, 1); }
float4 last_ps(float4 at : SV_Position, float2 uv : TEXCOORD0) : SV_Target { float4 c = paint.SampleLevel(dots, uv, 0); c.rgb = c.rgb / (c.rgb + 0.6) * 1.5; c.rgb = lerp(c.rgb, fog.SampleLevel(smooth_, float3(uv, 0.5), 0).rgb, 0.2); return float4(c.rgb * (1 - 0.35 * dot(uv - 0.5, uv - 0.5) * 2), 1); }
float4 array_ps(float4 at : SV_Position, float2 uv : TEXCOORD0) : SV_Target { uint w, h, n, m; sheets.GetDimensions(0, w, h, n, m); float4 c = sheets.Sample(dots, float3(frac(uv * 2), floor(uv.x * 2) + 2 * floor(uv.y * 2))); return c * float4(1, 1, n / 4.0, 1) + sheets.Load(int4(at.xy / 32, 1, 0)) * (m / 100.0); }
struct Two { float4 a : SV_Target0; float4 b : SV_Target1; }; Two two_ps(float4 at : SV_Position, float2 uv : TEXCOORD0) { Two o; if (frac(uv.x * 8) < 0.25) discard; o.a = float4(uv, ddx(uv.x) * 64, 0.5); o.b = float4(1 - uv.y, asfloat(asuint(uv.x) & 0xfff00000), 0.25, 1); return o; }

struct Bit { uint n; float x; int2 p; };
StructuredBuffer<Bit> given : register(t0); ByteAddressBuffer raw : register(t1); Buffer<uint> small : register(t2); RWStructuredBuffer<Bit> made : register(u0); RWByteAddressBuffer rest : register(u1); RWTexture2D<float4> sheet : register(u2); RWBuffer<uint> typed : register(u3);
cbuffer Work : register(b0) { uint many; uint salt; int low; float half_; };
groupshared uint shared_[16];
[numthreads(16, 1, 1)] void count_cs(uint3 id : SV_DispatchThreadID, uint in_ : SV_GroupIndex, uint3 g : SV_GroupID) {
    Bit b = given[id.x]; uint x = b.n ^ salt; [loop] for (uint k = 0; k < (id.x & 7); k++) { x = x * 1664525u + 1013904223u; if (x & 0x80000000) x = reversebits(x); else x ^= countbits(x) << 3; }
    shared_[in_] = x; GroupMemoryBarrierWithGroupSync(); b.n = shared_[(in_ + 5) & 15]; b.x = b.x * half_ + (float)(int)(id.x - 20); b.p = int2(b.p.x / low, b.p.y % low) + int2(firstbithigh(id.x + 1), firstbitlow(id.x | 64)); made[id.x] = b;
    uint old; rest.InterlockedAdd(0, id.x, old); rest.InterlockedMax(4, x >> 8); rest.InterlockedXor(8, x); int o2; rest.InterlockedMin(12, (int)b.p.x, o2); rest.Store(16 + id.x * 4, raw.Load(id.x * 4 + 4) + small[id.x] + f32tof16(b.x)); typed[id.x] = small[id.x] * 3 + many;
    switch (id.x & 3) { case 0: x += 7; break; case 1: case 2: x = x / 3 + x % 11; break; default: x = (uint)f16tof32(x & 0x7bff); break; } sheet[uint2(id.x & 7, id.x >> 3)] = float4((x & 255) / 255.0, g.x / 4.0, in_ / 15.0, 1);
}

// Waiting for the group inside ifs, loops and a switch, where the choice comes from the group's shared memory.
RWByteAddressBuffer told : register(u0); groupshared uint sum_, most_, way_, own_[8];
[numthreads(8, 1, 1)] void agree_cs(uint3 id : SV_DispatchThreadID, uint in_ : SV_GroupIndex, uint3 g : SV_GroupID) {
    uint x = id.x * 2654435761u ^ salt; if (in_ == 0) { sum_ = 0; most_ = 0; way_ = g.x & 3; } own_[in_] = x & 1023; GroupMemoryBarrierWithGroupSync();
    uint round = 0; [loop] while (round < 12) {
        GroupMemoryBarrierWithGroupSync(); uint got; InterlockedAdd(sum_, own_[in_] >> 3, got); InterlockedMax(most_, own_[in_]); GroupMemoryBarrierWithGroupSync();
        uint all_ = sum_; [branch] if (all_ > 1500) break;
        [branch] if (all_ & 1) { uint next = own_[(in_ + 3) & 7] + 1; GroupMemoryBarrierWithGroupSync(); own_[in_] = next; GroupMemoryBarrierWithGroupSync(); x += own_[(in_ + 1) & 7]; } else { x ^= all_; } round++;
    }
    GroupMemoryBarrierWithGroupSync(); [branch] switch (way_) { case 0: x += 5; break; case 1: own_[in_] = x; GroupMemoryBarrierWithGroupSync(); x = own_[7 - in_]; break; default: x -= most_; break; }
    told.Store(id.x * 16, x); told.Store(id.x * 16 + 4, sum_); told.Store(id.x * 16 + 8, most_); told.Store(id.x * 16 + 12, ((x & 0x3fffffff) << 4) | (round & 15));
}

struct Flat { float2 uv : TEXCOORD0; float4 at : SV_Position; uint layer : TEXCOORD1; }; struct Slice { float2 uv : TEXCOORD0; float4 at : SV_Position; uint layer : SV_RenderTargetArrayIndex; };
Flat slice_vs(uint k : SV_VertexID, uint n : SV_InstanceID) { Flat o; o.uv = float2((k << 1) & 2, k & 2); o.at = float4(o.uv * float2(2, -2) + float2(-1, 1), 0, 1); o.layer = n; return o; }
[maxvertexcount(3)] void slice_gs(triangle Flat i[3], inout TriangleStream<Slice> s) { for (int k = 0; k < 3; k++) { Slice o; o.uv = i[k].uv; o.at = i[k].at; o.layer = i[0].layer; s.Append(o); } }
float4 slice_ps(Slice i) : SV_Target { return float4(i.uv, frac(i.uv.x * 4) / 4 + i.layer / 5., 1); } // the layer it is drawing on is something a shader can ask for
