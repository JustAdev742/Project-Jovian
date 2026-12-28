// Nova Lanterns: a few turning crates and a shadow, made for trying the layer's Direct3D 11. An ordinary Windows program.
// lanterns.exe : a window. Esc to leave.   lanterns.exe --check : draws without a window and prints what came out.
// lanterns.exe --bench 600 : draws that many pictures as fast as it can and prints how long it took.
#include <windows.h>
#include <d3d11.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <vector>
#include "../bench/out/lanterns.h"
#define OK(x) do { HRESULT r_ = (x); if (FAILED(r_)) { printf("line %d failed: %08lx\n", __LINE__, (unsigned long)r_); fflush(stdout); ExitProcess(2); } } while (0)

static ID3D11Device* dev; static ID3D11DeviceContext* ctx;
struct M { float m[16]; }; // rows; HLSL reads columns, so they are turned before they go up
static M mul(const M& a, const M& b) { M r; for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) { float s = 0; for (int k = 0; k < 4; k++) s += a.m[i * 4 + k] * b.m[k * 4 + j]; r.m[i * 4 + j] = s; } return r; }
static M turned(const M& a) { M r; for (int i = 0; i < 16; i++) r.m[i] = a.m[(i % 4) * 4 + i / 4]; return r; }
static M move(float x, float y, float z, float s, float a) { float c = cosf(a), d = sinf(a); return {{ c * s, 0, d * s, x, 0, s, 0, y, -d * s, 0, c * s, z, 0, 0, 0, 1 }}; }
static M look(float x, float y, float z, float tilt) { float c = cosf(tilt), d = sinf(tilt); return {{ 1, 0, 0, -x, 0, c, d, -(c * y + d * z), 0, -d, c, d * y - c * z, 0, 0, 0, 1 }}; }
static M lens(float wide, float high, float n, float f) { return {{ wide, 0, 0, 0, 0, high, 0, 0, 0, 0, f / (f - n), -n * f / (f - n), 0, 0, 1, 0 }}; }
static M flat(float size, float n, float f) { return {{ 1 / size, 0, 0, 0, 0, 1 / size, 0, 0, 0, 0, 1 / (f - n), -n / (f - n), 0, 0, 0, 1 }}; }
struct Scene { M eye, lamp; float sun[4], time[4]; }; struct Thing { M place; float tint[4]; }; struct Corner { float at[3], up[3], uv[2]; };

static ID3D11Buffer* buffer(UINT size, UINT bind, D3D11_USAGE use = D3D11_USAGE_DEFAULT, const void* first = nullptr, UINT misc = 0, UINT step = 0, UINT cpu = 0) {
    D3D11_BUFFER_DESC d = { size, use, bind, use == D3D11_USAGE_DYNAMIC ? (UINT)D3D11_CPU_ACCESS_WRITE : cpu, misc, step }; D3D11_SUBRESOURCE_DATA s = { first, 0, 0 }; ID3D11Buffer* b; OK(dev->CreateBuffer(&d, first ? &s : nullptr, &b)); return b;
}
template <class T> static void put(ID3D11Buffer* b, const T& v) { D3D11_MAPPED_SUBRESOURCE m; OK(ctx->Map(b, 0, D3D11_MAP_WRITE_DISCARD, 0, &m)); memcpy(m.pData, &v, sizeof v); ctx->Unmap(b, 0); }
static ID3D11Texture2D* sheet(UINT w, UINT h, UINT mips, UINT layers, DXGI_FORMAT f, UINT bind, const D3D11_SUBRESOURCE_DATA* first = nullptr, UINT misc = 0, D3D11_USAGE use = D3D11_USAGE_DEFAULT, UINT cpu = 0) {
    D3D11_TEXTURE2D_DESC d = { w, h, mips, layers, f, { 1, 0 }, use, bind, cpu, misc }; ID3D11Texture2D* t; OK(dev->CreateTexture2D(&d, first, &t)); return t;
}
static ID3D11ShaderResourceView* seen(ID3D11Resource* r, const D3D11_SHADER_RESOURCE_VIEW_DESC* d = nullptr) { ID3D11ShaderResourceView* v; OK(dev->CreateShaderResourceView(r, d, &v)); return v; }
static ID3D11RenderTargetView* drawn(ID3D11Resource* r) { ID3D11RenderTargetView* v; OK(dev->CreateRenderTargetView(r, nullptr, &v)); return v; }

static void show(const char* name, ID3D11Texture2D* t, int step = 32) { // the picture as numbers: the middle dot of every square
    D3D11_TEXTURE2D_DESC d; t->GetDesc(&d); ID3D11Texture2D* c = sheet(d.Width, d.Height, 1, 1, d.Format, 0, nullptr, 0, D3D11_USAGE_STAGING, D3D11_CPU_ACCESS_READ); ctx->CopySubresourceRegion(c, 0, 0, 0, 0, t, 0, nullptr);
    D3D11_MAPPED_SUBRESOURCE m; OK(ctx->Map(c, 0, D3D11_MAP_READ, 0, &m)); printf("picture %s %ux%u\n", name, d.Width, d.Height);
    for (UINT y = step / 2; y < d.Height; y += step) { for (UINT x = step / 2; x < d.Width; x += step) { const uint8_t* p = (uint8_t*)m.pData + y * m.RowPitch + x * 4; printf(" %02x%02x%02x%02x", p[0], p[1], p[2], p[3]); } printf("\n"); }
    ctx->Unmap(c, 0); c->Release();
}

struct World {
    ID3D11VertexShader *vThing, *vDepth, *vWhole; ID3D11PixelShader *pThing, *pLast, *pArray, *pTwo; ID3D11ComputeShader *cCount, *cAgree; ID3D11InputLayout* shape;
    ID3D11Buffer *corners, *order, *scene, *thing, *loose; ID3D11ShaderResourceView *paint, *shade, *around, *fog, *sheets, *colors, *lit; ID3D11DepthStencilView *shadeOn, *depth; ID3D11RenderTargetView* litOn; ID3D11Texture2D* litT;
    ID3D11SamplerState *smooth_, *nearer, *dots; ID3D11DepthStencilState *deep, *still; ID3D11BlendState* glass; ID3D11RasterizerState *solid, *pushed, *cut; int w, h;

    void make(int width, int height) {
        w = width; h = height;
        OK(dev->CreateVertexShader(thing_vs, sizeof thing_vs, nullptr, &vThing)); OK(dev->CreateVertexShader(depth_vs, sizeof depth_vs, nullptr, &vDepth)); OK(dev->CreateVertexShader(whole_vs, sizeof whole_vs, nullptr, &vWhole));
        OK(dev->CreatePixelShader(thing_ps, sizeof thing_ps, nullptr, &pThing)); OK(dev->CreatePixelShader(last_ps, sizeof last_ps, nullptr, &pLast)); OK(dev->CreatePixelShader(array_ps, sizeof array_ps, nullptr, &pArray)); OK(dev->CreatePixelShader(two_ps, sizeof two_ps, nullptr, &pTwo)); OK(dev->CreateComputeShader(count_cs, sizeof count_cs, nullptr, &cCount)); OK(dev->CreateComputeShader(agree_cs, sizeof agree_cs, nullptr, &cAgree));
        D3D11_INPUT_ELEMENT_DESC e[] = { { "POSITION", 0, DXGI_FORMAT_R32G32B32_FLOAT, 0, 0, D3D11_INPUT_PER_VERTEX_DATA, 0 }, { "NORMAL", 0, DXGI_FORMAT_R32G32B32_FLOAT, 0, D3D11_APPEND_ALIGNED_ELEMENT, D3D11_INPUT_PER_VERTEX_DATA, 0 }, { "TEXCOORD", 0, DXGI_FORMAT_R32G32_FLOAT, 0, D3D11_APPEND_ALIGNED_ELEMENT, D3D11_INPUT_PER_VERTEX_DATA, 0 } };
        OK(dev->CreateInputLayout(e, 3, thing_vs, sizeof thing_vs, &shape));
        std::vector<Corner> c; std::vector<uint16_t> o;
        for (int f = 0; f < 6; f++) { int a = f / 2; float s = f & 1 ? 1.f : -1.f; uint16_t at = (uint16_t)c.size(); for (int k = 0; k < 4; k++) { Corner q = {}; float u = k & 1 ? 1.f : -1.f, v = k & 2 ? 1.f : -1.f; q.at[a] = s; q.at[(a + 1) % 3] = u * s; q.at[(a + 2) % 3] = v; q.up[a] = s; q.uv[0] = k & 1; q.uv[1] = k >> 1; c.push_back(q); } for (int k : { 0, 1, 2, 2, 1, 3 }) o.push_back((uint16_t)(at + k)); }
        corners = buffer((UINT)(c.size() * sizeof(Corner)), D3D11_BIND_VERTEX_BUFFER, D3D11_USAGE_IMMUTABLE, c.data()); order = buffer((UINT)(o.size() * 2), D3D11_BIND_INDEX_BUFFER, D3D11_USAGE_IMMUTABLE, o.data());
        scene = buffer(sizeof(Scene), D3D11_BIND_CONSTANT_BUFFER); thing = buffer(sizeof(Thing), D3D11_BIND_CONSTANT_BUFFER, D3D11_USAGE_DYNAMIC); loose = buffer(4096, D3D11_BIND_VERTEX_BUFFER, D3D11_USAGE_DYNAMIC);
        std::vector<uint32_t> p(64 * 64); for (int y = 0; y < 64; y++) for (int x = 0; x < 64; x++) { int edge = x < 5 || y < 5 || x > 58 || y > 58, slat = (x + y) % 16 < 3; p[y * 64 + x] = edge ? 0xff4a86c0 : slat ? 0xff3a6ea6 : 0xff6fb4ea + ((x * 7 ^ y * 13) & 15); }
        ID3D11Texture2D* t = sheet(64, 64, 0, 1, DXGI_FORMAT_R8G8B8A8_UNORM_SRGB, D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET, nullptr, D3D11_RESOURCE_MISC_GENERATE_MIPS); ctx->UpdateSubresource(t, 0, nullptr, p.data(), 256, 0); paint = seen(t); ctx->GenerateMips(paint);
        D3D11_SHADER_RESOURCE_VIEW_DESC sv = {}; sv.Format = DXGI_FORMAT_R32_FLOAT; sv.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D; sv.Texture2D.MipLevels = 1; D3D11_DEPTH_STENCIL_VIEW_DESC dv = {}; dv.Format = DXGI_FORMAT_D32_FLOAT; dv.ViewDimension = D3D11_DSV_DIMENSION_TEXTURE2D;
        t = sheet(512, 512, 1, 1, DXGI_FORMAT_R32_TYPELESS, D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_DEPTH_STENCIL); shade = seen(t, &sv); OK(dev->CreateDepthStencilView(t, &dv, &shadeOn));
        t = sheet(w, h, 1, 1, DXGI_FORMAT_D24_UNORM_S8_UINT, D3D11_BIND_DEPTH_STENCIL); OK(dev->CreateDepthStencilView(t, nullptr, &depth)); litT = sheet(w, h, 1, 1, DXGI_FORMAT_R16G16B16A16_FLOAT, D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET); lit = seen(litT); litOn = drawn(litT);
        uint32_t side[6][16]; D3D11_SUBRESOURCE_DATA s6[6]; for (int f = 0; f < 6; f++) { for (int k = 0; k < 16; k++) side[f][k] = 0xff000000 | (f * 40) << 16 | (k * 12) << 8 | (f & 1 ? 200 : 60); s6[f] = { side[f], 16, 0 }; } t = sheet(4, 4, 1, 6, DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_BIND_SHADER_RESOURCE, s6, D3D11_RESOURCE_MISC_TEXTURECUBE);
        sv = {}; sv.Format = DXGI_FORMAT_R8G8B8A8_UNORM; sv.ViewDimension = D3D11_SRV_DIMENSION_TEXTURECUBE; sv.TextureCube.MipLevels = 1; around = seen(t, &sv);
        uint32_t cloud[64]; for (int k = 0; k < 64; k++) cloud[k] = 0xff000000 | (k * 4) << 16 | (k % 16 * 16) << 8 | (k % 4 * 60); D3D11_TEXTURE3D_DESC d3 = { 4, 4, 4, 1, DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_USAGE_DEFAULT, D3D11_BIND_SHADER_RESOURCE, 0, 0 }; D3D11_SUBRESOURCE_DATA s3 = { cloud, 16, 64 }; ID3D11Texture3D* t3; OK(dev->CreateTexture3D(&d3, &s3, &t3)); fog = seen(t3);
        uint64_t bc[4][5]; D3D11_SUBRESOURCE_DATA sb[8]; for (int l = 0; l < 4; l++) { for (int k = 0; k < 4; k++) bc[l][k] = (uint64_t)(0xf800u >> (l * 5 % 16) | (0x07e0u + k * 64) << 16) | (uint64_t)(0x1b1b1b1bu * (k + 1) ^ l * 0x01020304u) << 32; bc[l][4] = 0xffffffff0000ffffull ^ (uint64_t)l << 8; sb[l * 2] = { bc[l], 16, 0 }; sb[l * 2 + 1] = { &bc[l][4], 8, 0 }; } sheets = seen(sheet(8, 8, 2, 4, DXGI_FORMAT_BC1_UNORM, D3D11_BIND_SHADER_RESOURCE, sb));
        uint8_t warm[16] = { 255, 220, 180, 255, 180, 255, 200, 255, 190, 200, 255, 255, 255, 255, 255, 255 }; sv = {}; sv.Format = DXGI_FORMAT_R8G8B8A8_UNORM; sv.ViewDimension = D3D11_SRV_DIMENSION_BUFFER; sv.Buffer.NumElements = 4; colors = seen(buffer(16, D3D11_BIND_SHADER_RESOURCE, D3D11_USAGE_DEFAULT, warm), &sv);
        D3D11_SAMPLER_DESC q = {}; q.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR; q.AddressU = q.AddressV = q.AddressW = D3D11_TEXTURE_ADDRESS_WRAP; q.MaxLOD = D3D11_FLOAT32_MAX; q.MaxAnisotropy = 1; q.ComparisonFunc = D3D11_COMPARISON_NEVER; OK(dev->CreateSamplerState(&q, &smooth_)); q.Filter = D3D11_FILTER_MIN_MAG_MIP_POINT; q.AddressU = q.AddressV = q.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP; OK(dev->CreateSamplerState(&q, &dots)); q.Filter = D3D11_FILTER_COMPARISON_MIN_MAG_LINEAR_MIP_POINT; q.ComparisonFunc = D3D11_COMPARISON_LESS_EQUAL; OK(dev->CreateSamplerState(&q, &nearer));
        D3D11_DEPTH_STENCIL_DESC ds = {}; ds.DepthEnable = TRUE; ds.DepthWriteMask = D3D11_DEPTH_WRITE_MASK_ALL; ds.DepthFunc = D3D11_COMPARISON_LESS; ds.StencilEnable = TRUE; ds.StencilReadMask = ds.StencilWriteMask = 255; ds.FrontFace = ds.BackFace = { D3D11_STENCIL_OP_KEEP, D3D11_STENCIL_OP_KEEP, D3D11_STENCIL_OP_REPLACE, D3D11_COMPARISON_ALWAYS }; OK(dev->CreateDepthStencilState(&ds, &deep));
        ds.DepthWriteMask = D3D11_DEPTH_WRITE_MASK_ZERO; ds.DepthFunc = D3D11_COMPARISON_ALWAYS; ds.FrontFace = ds.BackFace = { D3D11_STENCIL_OP_KEEP, D3D11_STENCIL_OP_KEEP, D3D11_STENCIL_OP_KEEP, D3D11_COMPARISON_EQUAL }; OK(dev->CreateDepthStencilState(&ds, &still));
        D3D11_BLEND_DESC b = {}; b.RenderTarget[0] = { TRUE, D3D11_BLEND_SRC_ALPHA, D3D11_BLEND_INV_SRC_ALPHA, D3D11_BLEND_OP_ADD, D3D11_BLEND_ONE, D3D11_BLEND_INV_SRC_ALPHA, D3D11_BLEND_OP_ADD, D3D11_COLOR_WRITE_ENABLE_ALL }; OK(dev->CreateBlendState(&b, &glass));
        D3D11_RASTERIZER_DESC r = {}; r.FillMode = D3D11_FILL_SOLID; r.CullMode = D3D11_CULL_BACK; r.DepthClipEnable = TRUE; OK(dev->CreateRasterizerState(&r, &solid)); r.ScissorEnable = TRUE; OK(dev->CreateRasterizerState(&r, &cut)); r.ScissorEnable = FALSE; r.CullMode = D3D11_CULL_FRONT; r.DepthBias = 4; r.SlopeScaledDepthBias = 1; OK(dev->CreateRasterizerState(&r, &pushed));
    }
    void place(float x, float y, float z, float s, float a, float r, float g, float b, float o) { Thing t = { turned(move(x, y, z, s, a)), { r, g, b, o } }; put(thing, t); }
    void things(float t) { place(0, -11, 6, 10, 0, .9f, .9f, .95f, 1); ctx->DrawIndexed(36, 0, 0); place(-2.4f, 0, 6, .8f, t, 1, 1, 1, 1); ctx->DrawIndexedInstanced(36, 3, 0, 0, 0); place(.3f, 2.1f, 5.6f, .5f, -1.7f * t, 1, .8f, .5f, 1); ctx->DrawIndexed(36, 0, 0); }
    void draw(float t, ID3D11RenderTargetView* to) {
        ID3D11ShaderResourceView* none[6] = {}; ID3D11SamplerState* s[] = { smooth_, nearer, dots }; ID3D11Buffer* cb[] = { scene, thing }; UINT step = sizeof(Corner), zero = 0; const float black[4] = {}, sky[4] = { .16f, .20f, .30f, 1 };
        float a = .9f, c = cosf(a), d = sinf(a); Scene v = {}; M lamp = {{ 1, 0, 0, 0, 0, c, d, -c * 0 - d * 6 + 0, 0, -d, c, 14 - c * 6, 0, 0, 0, 1 }}; v.lamp = turned(mul(flat(9, 1, 40), lamp)); v.eye = turned(mul(lens((float)h / w * 1.5f, 1.5f, .1f, 100), look(0, 3.2f, -1.5f, .33f))); v.sun[1] = d; v.sun[2] = -c; v.time[0] = t; ctx->UpdateSubresource(scene, 0, nullptr, &v, 0, 0);
        ctx->PSSetShaderResources(0, 6, none); ctx->IASetInputLayout(shape); ctx->IASetVertexBuffers(0, 1, &corners, &step, &zero); ctx->IASetIndexBuffer(order, DXGI_FORMAT_R16_UINT, 0); ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST); ctx->VSSetConstantBuffers(0, 2, cb); ctx->PSSetConstantBuffers(0, 2, cb); ctx->PSSetSamplers(0, 3, s);
        D3D11_VIEWPORT p = { 0, 0, 512, 512, 0, 1 }; ctx->RSSetViewports(1, &p); ctx->OMSetRenderTargets(0, nullptr, shadeOn); ctx->ClearDepthStencilView(shadeOn, D3D11_CLEAR_DEPTH, 1, 0); ctx->OMSetDepthStencilState(deep, 1); ctx->RSSetState(pushed); ctx->VSSetShader(vDepth, nullptr, 0); ctx->PSSetShader(nullptr, nullptr, 0); things(t);
        p.Width = (float)w; p.Height = (float)h; ctx->RSSetViewports(1, &p); ctx->OMSetRenderTargets(1, &litOn, depth); ctx->ClearRenderTargetView(litOn, sky); ctx->ClearDepthStencilView(depth, D3D11_CLEAR_DEPTH | D3D11_CLEAR_STENCIL, 1, 0); ctx->RSSetState(solid); ctx->VSSetShader(vThing, nullptr, 0); ctx->PSSetShader(pThing, nullptr, 0); ID3D11ShaderResourceView* r[] = { paint, shade, around, fog, sheets, colors }; ctx->PSSetShaderResources(0, 6, r); things(t);
        ctx->OMSetBlendState(glass, nullptr, ~0u); ctx->OMSetDepthStencilState(still, 1); D3D11_RECT box = { w / 8, h / 4, w / 2, h * 3 / 4 }; ctx->RSSetScissorRects(1, &box); ctx->RSSetState(cut); place(-1.5f, .5f, 3.5f, .9f, .4f, .4f, .9f, 1.6f, .4f); ctx->DrawIndexed(36, 0, 0); ctx->OMSetBlendState(nullptr, nullptr, ~0u); ctx->OMSetDepthStencilState(nullptr, 0); ctx->RSSetState(nullptr);
        if (!to) return; ctx->OMSetRenderTargets(1, &to, nullptr); ctx->ClearRenderTargetView(to, black); r[0] = lit; ctx->PSSetShaderResources(0, 1, r); whole(pLast);
    }
    void whole(ID3D11PixelShader* p) { ctx->IASetInputLayout(nullptr); ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST); ctx->VSSetShader(vWhole, nullptr, 0); ctx->PSSetShader(p, nullptr, 0); ctx->Draw(3, 0); }

    void check() {
        ID3D11Texture2D *a = sheet(w, h, 1, 1, DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_BIND_RENDER_TARGET), *b = sheet(w, h, 1, 1, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_BIND_RENDER_TARGET); ID3D11RenderTargetView* v[] = { drawn(a), drawn(b) }; const float red[4] = { 1, 0, 0, 1 }, half[4] = { .5f, .5f, .25f, 1 };
        draw(.6f, v[0]); show("scene", a); ID3D11ShaderResourceView* r[] = { paint, shade, around, fog, sheets, colors }; ctx->PSSetShaderResources(0, 6, r); D3D11_VIEWPORT p = { 0, 0, (float)w, (float)h, 0, 1 }; ctx->RSSetViewports(1, &p);
        whole(pArray); show("sheets", a);
        uint16_t far_[4][16]; for (int k = 0; k < 64; k++) far_[k / 16][k % 16] = (uint16_t)(k * 1021 + 300); D3D11_SUBRESOURCE_DATA four[4]; for (int k = 0; k < 4; k++) four[k] = { far_[k], 8, 0 }; // two bytes without a type, seen as distances from 0 to 1
        D3D11_SHADER_RESOURCE_VIEW_DESC as = {}; as.Format = DXGI_FORMAT_R16_UNORM; as.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2DARRAY; as.Texture2DArray.MipLevels = 1; as.Texture2DArray.ArraySize = 4; ID3D11ShaderResourceView* bare = seen(sheet(4, 4, 1, 4, DXGI_FORMAT_R16_TYPELESS, D3D11_BIND_SHADER_RESOURCE, four), &as); ctx->PSSetShaderResources(4, 1, &bare); whole(pArray); show("sheets without a type", a); ctx->PSSetShaderResources(4, 1, &sheets);
        uint8_t ink[4][16]; for (int k = 0; k < 64; k++) ink[k / 16][k % 16] = (uint8_t)(k * 37 + 5); for (int k = 0; k < 4; k++) four[k] = { ink[k], 4, 0 }; // letters: one part, which counts as how solid a dot is
        ID3D11ShaderResourceView* letters = seen(sheet(4, 4, 1, 4, DXGI_FORMAT_A8_UNORM, D3D11_BIND_SHADER_RESOURCE, four)); ctx->PSSetShaderResources(4, 1, &letters); whole(pArray); show("letters", a); ctx->PSSetShaderResources(4, 1, &sheets);
        ctx->ClearRenderTargetView(v[0], red); ctx->ClearRenderTargetView(v[1], half); ctx->OMSetRenderTargets(2, v, nullptr); whole(pTwo); show("two, first", a); show("two, second", b);
        // corners that are added while the card still has the earlier ones, and constants that change between draws
        ctx->OMSetRenderTargets(1, v, nullptr); ctx->ClearRenderTargetView(v[0], half); UINT step = sizeof(Corner); Scene s = {}; for (int k = 0; k < 4; k++) s.eye.m[k * 5] = s.lamp.m[k * 5] = 1; s.sun[2] = 1; ctx->UpdateSubresource(scene, 0, nullptr, &s, 0, 0); ctx->IASetInputLayout(shape); ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP); ctx->VSSetShader(vThing, nullptr, 0); ctx->PSSetShader(pThing, nullptr, 0); ctx->RSSetState(solid);
        for (UINT k = 0; k < 8; k++) { D3D11_MAPPED_SUBRESOURCE m; OK(ctx->Map(loose, 0, k ? D3D11_MAP_WRITE_NO_OVERWRITE : D3D11_MAP_WRITE_DISCARD, 0, &m)); for (int q = 0; q < 4; q++) { Corner c = { { -1 + (k + (q & 1)) * .25f, q & 2 ? -.8f : .8f - k * .1f, .5f }, { 0, 0, 1 }, { (float)(q & 1), (float)(q >> 1) } }; ((Corner*)m.pData)[k * 4 + q] = c; } ctx->Unmap(loose, 0); UINT from = k & 1 ? k * 4 * step : 0; ctx->IASetVertexBuffers(0, 1, &loose, &step, &from); Thing t = { turned(move(0, 0, 0, 1, 0)), { k / 7.f, 1 - k / 7.f, .5f, 1 } }; put(thing, t); ctx->Draw(4, k & 1 ? 0 : k * 4); }
        show("added", a);
        // how many dots were drawn
        D3D11_QUERY_DESC qd = { D3D11_QUERY_OCCLUSION, 0 }; ID3D11Query* q; OK(dev->CreateQuery(&qd, &q)); D3D11_RECT box = { 10, 10, 30, 20 }; ctx->RSSetScissorRects(1, &box); ctx->RSSetState(cut); for (int k = 0; k < 2; k++) { ctx->Begin(q); if (!k) whole(pLast); ctx->End(q); UINT64 n = 0; while (ctx->GetData(q, &n, sizeof n, 0) == S_FALSE) {} printf("seen %s\n", n ? "yes" : "no"); }
        for (int k = 0; k < 6; k++) { for (int j = 0; j < 3; j++) { ctx->Begin(q); if ((k + j) & 1) whole(pLast); ctx->End(q); ctx->Flush(); } UINT64 n = 0; while (ctx->GetData(q, &n, sizeof n, 0) == S_FALSE) {} printf("seen again %s\n", n ? "yes" : "no"); } // asked anew before the last answer has come
        compute(); deep_(); smaller();
    }
    void smaller() { // a picture made smaller and smaller, each size out of the one before it; then one that reads what it draws on
        ID3D11Texture2D* t = sheet(32, 32, 4, 1, DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE); ID3D11RenderTargetView* on[4]; ID3D11ShaderResourceView* of[4]; const float first[4] = { .9f, .5f, .2f, 1 }, other[4] = { .1f, .1f, .1f, 1 };
        for (UINT k = 0; k < 4; k++) { D3D11_RENDER_TARGET_VIEW_DESC a = {}; a.Format = DXGI_FORMAT_R8G8B8A8_UNORM; a.ViewDimension = D3D11_RTV_DIMENSION_TEXTURE2D; a.Texture2D.MipSlice = k; OK(dev->CreateRenderTargetView(t, &a, &on[k])); D3D11_SHADER_RESOURCE_VIEW_DESC b = {}; b.Format = a.Format; b.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D; b.Texture2D.MostDetailedMip = k; b.Texture2D.MipLevels = 1; of[k] = seen(t, &b); ctx->ClearRenderTargetView(on[k], k ? other : first); }
        ID3D11ShaderResourceView* none[4] = {}; ID3D11SamplerState* s[] = { smooth_, nearer, dots }; ctx->ClearState(); ctx->PSSetSamplers(0, 3, s);
        for (int again = 0; again < 2; again++) {
            for (UINT k = 1; k < 4; k++) { D3D11_VIEWPORT p = { 0, 0, (float)(32 >> k), (float)(32 >> k), 0, 1 }; ID3D11ShaderResourceView* r[4] = { of[again ? k : k - 1], nullptr, nullptr, fog }; ctx->PSSetShaderResources(0, 4, none); ctx->OMSetRenderTargets(1, &on[k], nullptr); ctx->RSSetViewports(1, &p); ctx->PSSetShaderResources(0, 4, r); whole(pLast); }
            for (UINT k = 0; k < 4; k++) { ID3D11Texture2D* c = sheet(32 >> k, 32 >> k, 1, 1, DXGI_FORMAT_R8G8B8A8_UNORM, 0); ctx->CopySubresourceRegion(c, 0, 0, 0, 0, t, k, nullptr); char name[40]; sprintf(name, "%s, size %u", again ? "reads itself" : "smaller", k); show(name, c, 4 >> (k > 2)); c->Release(); }
        }
    }
    void deep_() { // one draw that fills every layer of a deep picture, and one that only fills two of them
        D3D11_TEXTURE3D_DESC d = { 8, 8, 4, 1, DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_USAGE_DEFAULT, D3D11_BIND_RENDER_TARGET, 0, 0 }; ID3D11Texture3D* t; OK(dev->CreateTexture3D(&d, nullptr, &t)); ID3D11RenderTargetView* v = drawn(t); const float grey[4] = { .25f, .25f, .25f, 1 }; ID3D11VertexShader* a; ID3D11GeometryShader* g; ID3D11PixelShader* b;
        OK(dev->CreateVertexShader(slice_vs, sizeof slice_vs, nullptr, &a)); OK(dev->CreateGeometryShader(slice_gs, sizeof slice_gs, nullptr, &g)); OK(dev->CreatePixelShader(slice_ps, sizeof slice_ps, nullptr, &b)); ctx->IASetInputLayout(nullptr); ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST); ctx->VSSetShader(a, nullptr, 0); ctx->GSSetShader(g, nullptr, 0); ctx->PSSetShader(b, nullptr, 0); ctx->RSSetState(nullptr); ctx->OMSetBlendState(nullptr, nullptr, ~0u); ctx->OMSetDepthStencilState(nullptr, 0);
        for (int k = 0; k < 2; k++) { D3D11_VIEWPORT p = { k * 2.f, 0, 8.f - k * 4, 8, 0, 1 }; ctx->OMSetRenderTargets(1, &v, nullptr); ctx->RSSetViewports(1, &p); ctx->ClearRenderTargetView(v, grey); ctx->DrawInstanced(3, k ? 2 : 4, 0, 0); for (UINT z = 0; z < 4; z++) { ID3D11Texture2D* c = sheet(8, 8, 1, 1, DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_BIND_SHADER_RESOURCE); D3D11_BOX box = { 0, 0, z, 8, 8, z + 1 }; ctx->CopySubresourceRegion(c, 0, 0, 0, 0, t, 0, &box); char name[32]; sprintf(name, "layer %d of draw %d", z, k); show(name, c, 2); c->Release(); } }
        ctx->GSSetShader(nullptr, nullptr, 0);
    }
    void compute() {
        struct Bit { uint32_t n; float x; int32_t p[2]; } in[64]; uint32_t plain[80], few[16]; for (int k = 0; k < 64; k++) in[k] = { k * 2654435761u, k * .37f - 5, { k * 31 - 700, 900 - k * 17 } }; for (int k = 0; k < 80; k++) plain[k] = k * 0x01000193u; for (int k = 0; k < 16; k++) few[k] = 0x03020100u * (k + 1) + 0x11;
        ID3D11Buffer *src = buffer(sizeof in, D3D11_BIND_SHADER_RESOURCE, D3D11_USAGE_DEFAULT, in, D3D11_RESOURCE_MISC_BUFFER_STRUCTURED, 16), *made = buffer(sizeof in, D3D11_BIND_UNORDERED_ACCESS, D3D11_USAGE_DEFAULT, nullptr, D3D11_RESOURCE_MISC_BUFFER_STRUCTURED, 16), *raw = buffer(sizeof plain, D3D11_BIND_SHADER_RESOURCE, D3D11_USAGE_DEFAULT, plain, D3D11_RESOURCE_MISC_BUFFER_ALLOW_RAW_VIEWS), *rest = buffer(272, D3D11_BIND_UNORDERED_ACCESS, D3D11_USAGE_DEFAULT, nullptr, D3D11_RESOURCE_MISC_BUFFER_ALLOW_RAW_VIEWS), *small_ = buffer(sizeof few, D3D11_BIND_SHADER_RESOURCE, D3D11_USAGE_DEFAULT, few), *typed = buffer(256, D3D11_BIND_UNORDERED_ACCESS);
        D3D11_SHADER_RESOURCE_VIEW_DESC s = {}; s.Format = DXGI_FORMAT_R32_TYPELESS; s.ViewDimension = D3D11_SRV_DIMENSION_BUFFEREX; s.BufferEx.NumElements = 80; s.BufferEx.Flags = D3D11_BUFFEREX_SRV_FLAG_RAW; ID3D11ShaderResourceView* v[3] = { seen(src), seen(raw, &s) }; s = {}; s.Format = DXGI_FORMAT_R8_UINT; s.ViewDimension = D3D11_SRV_DIMENSION_BUFFER; s.Buffer.NumElements = 64; v[2] = seen(small_, &s);
        ID3D11Texture2D* t = sheet(8, 8, 1, 1, DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_BIND_UNORDERED_ACCESS); ID3D11UnorderedAccessView* u[4]; D3D11_UNORDERED_ACCESS_VIEW_DESC d = {}; OK(dev->CreateUnorderedAccessView(made, nullptr, &u[0])); d.Format = DXGI_FORMAT_R32_TYPELESS; d.ViewDimension = D3D11_UAV_DIMENSION_BUFFER; d.Buffer.NumElements = 68; d.Buffer.Flags = D3D11_BUFFER_UAV_FLAG_RAW; OK(dev->CreateUnorderedAccessView(rest, &d, &u[1])); OK(dev->CreateUnorderedAccessView(t, nullptr, &u[2])); d.Format = DXGI_FORMAT_R32_UINT; d.Buffer.NumElements = 64; d.Buffer.Flags = 0; OK(dev->CreateUnorderedAccessView(typed, &d, &u[3]));
        struct { uint32_t many, salt; int32_t low; float half; } w_ = { 64, 0x5bd1e995, -7, .5f }; ID3D11Buffer* cb = buffer(16, D3D11_BIND_CONSTANT_BUFFER, D3D11_USAGE_DEFAULT, &w_); const UINT zero[4] = {}; ctx->ClearUnorderedAccessViewUint(u[1], zero);
        ctx->CSSetShader(cCount, nullptr, 0); ctx->CSSetConstantBuffers(0, 1, &cb); ctx->CSSetShaderResources(0, 3, v); ctx->CSSetUnorderedAccessViews(0, 4, u, nullptr); ctx->Dispatch(4, 1, 1);
        ID3D11Buffer *two = buffer(128, D3D11_BIND_UNORDERED_ACCESS), *one = buffer(64, D3D11_BIND_UNORDERED_ACCESS); ID3D11UnorderedAccessView* less; // the same shader, writing numbers of two bytes and of one
        ctx->ClearState(); ctx->CSSetShader(cCount, nullptr, 0); ctx->CSSetConstantBuffers(0, 1, &cb); ctx->CSSetShaderResources(0, 3, v); d.Format = DXGI_FORMAT_R16_UINT; OK(dev->CreateUnorderedAccessView(two, &d, &less)); ctx->CSSetUnorderedAccessViews(3, 1, &less, nullptr); ctx->Dispatch(4, 1, 1);
        d.Format = DXGI_FORMAT_R8_UINT; OK(dev->CreateUnorderedAccessView(one, &d, &less)); ctx->CSSetUnorderedAccessViews(3, 1, &less, nullptr); ctx->Dispatch(4, 1, 1);
        ID3D11Buffer* told = buffer(512, D3D11_BIND_UNORDERED_ACCESS, D3D11_USAGE_DEFAULT, nullptr, D3D11_RESOURCE_MISC_BUFFER_ALLOW_RAW_VIEWS); d.Format = DXGI_FORMAT_R32_TYPELESS; d.Buffer.NumElements = 128; d.Buffer.Flags = D3D11_BUFFER_UAV_FLAG_RAW; OK(dev->CreateUnorderedAccessView(told, &d, &less)); // threads that wait for each other inside ifs and loops
        ctx->ClearState(); ctx->CSSetShader(cAgree, nullptr, 0); ctx->CSSetConstantBuffers(0, 1, &cb); ctx->CSSetUnorderedAccessViews(0, 1, &less, nullptr); ctx->Dispatch(4, 1, 1);
        ID3D11Buffer* from[] = { made, rest, typed, two, one, told }; const char* names[] = { "made", "rest", "typed", "typed of two bytes", "typed of one byte", "told together" }; const UINT sizes[] = { sizeof in, 272, 256, 128, 64, 512 };
        for (int k = 0; k < 6; k++) { ID3D11Buffer* c = buffer(sizes[k], 0, D3D11_USAGE_STAGING, nullptr, 0, 0, D3D11_CPU_ACCESS_READ); ctx->CopyResource(c, from[k]); D3D11_MAPPED_SUBRESOURCE m; OK(ctx->Map(c, 0, D3D11_MAP_READ, 0, &m)); printf("numbers %s\n", names[k]); for (UINT q = 0; q < sizes[k] / 4; q++) printf("%s%08x", q % 8 ? " " : q ? "\n " : " ", ((uint32_t*)m.pData)[q]); printf("\n"); ctx->Unmap(c, 0); c->Release(); }
        show("written", t, 1);
    }
};

static LRESULT CALLBACK heard(HWND w, UINT m, WPARAM a, LPARAM b) { if (m == WM_DESTROY || (m == WM_KEYDOWN && a == VK_ESCAPE)) { PostQuitMessage(0); return 0; } return DefWindowProcA(w, m, a, b); }
int main(int argc, char** argv) {
    static World world; const bool check = argc > 1 && !strcmp(argv[1], "--check"); D3D_FEATURE_LEVEL level = D3D_FEATURE_LEVEL_11_0, got;
    if (check) { OK(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, &level, 1, D3D11_SDK_VERSION, &dev, &got, &ctx)); printf("level %x\n", got); world.make(320, 256); world.check(); printf("done\n"); fflush(stdout); return 0; }
    if (argc > 2 && !strcmp(argv[1], "--bench")) {
        OK(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, &level, 1, D3D11_SDK_VERSION, &dev, &got, &ctx)); world.make(960, 540); ID3D11Texture2D* t = sheet(960, 540, 1, 1, DXGI_FORMAT_R8G8B8A8_UNORM, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE); ID3D11RenderTargetView* v = drawn(t); LARGE_INTEGER a, b, hz; QueryPerformanceFrequency(&hz);
        world.draw(0, v); show("before", t, 120); QueryPerformanceCounter(&a); const int n = atoi(argv[2]); for (int k = 0; k < n; k++) world.draw(k / 60.f, v); show("after", t, 120); QueryPerformanceCounter(&b); // showing it waits until everything is drawn
        const double ms = 1000.0 * (b.QuadPart - a.QuadPart) / hz.QuadPart; printf("%d pictures in %.0f ms, %.1f a second\n", n, ms, n * 1000 / ms); fflush(stdout); return 0;
    }
    WNDCLASSA c = {}; c.lpfnWndProc = heard; c.hInstance = GetModuleHandleA(nullptr); c.lpszClassName = "lanterns"; c.hCursor = LoadCursorA(nullptr, (LPCSTR)IDC_ARROW); RegisterClassA(&c); RECT r = { 0, 0, 960, 540 }; AdjustWindowRect(&r, WS_OVERLAPPEDWINDOW, FALSE); HWND w = CreateWindowA("lanterns", "Nova Lanterns", WS_OVERLAPPEDWINDOW | WS_VISIBLE, 100, 100, r.right - r.left, r.bottom - r.top, nullptr, nullptr, c.hInstance, nullptr);
    DXGI_SWAP_CHAIN_DESC d = {}; d.BufferDesc.Width = 960; d.BufferDesc.Height = 540; d.BufferDesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM; d.SampleDesc.Count = 1; d.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT; d.BufferCount = 1; d.OutputWindow = w; d.Windowed = TRUE;
    OK(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, &level, 1, D3D11_SDK_VERSION, &dev, &got, &ctx)); IDXGIDevice* i; IDXGIAdapter* a; IDXGIFactory* f; IDXGISwapChain* s; OK(dev->QueryInterface(__uuidof(IDXGIDevice), (void**)&i)); OK(i->GetAdapter(&a)); OK(a->GetParent(__uuidof(IDXGIFactory), (void**)&f)); OK(f->CreateSwapChain(dev, &d, &s));
    ID3D11Texture2D* back; OK(s->GetBuffer(0, __uuidof(ID3D11Texture2D), (void**)&back)); ID3D11RenderTargetView* to = drawn(back); world.make(960, 540); LARGE_INTEGER t0, t, hz; QueryPerformanceFrequency(&hz); QueryPerformanceCounter(&t0);
    for (;;) { MSG m; while (PeekMessageA(&m, nullptr, 0, 0, PM_REMOVE)) { if (m.message == WM_QUIT) return 0; TranslateMessage(&m); DispatchMessageA(&m); } QueryPerformanceCounter(&t); world.draw((float)((double)(t.QuadPart - t0.QuadPart) / hz.QuadPart), to); s->Present(1, 0); }
}
