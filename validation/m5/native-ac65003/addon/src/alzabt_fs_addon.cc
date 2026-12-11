// Alzabt EA native filesystem addon: Node-API FEASIBILITY PROTOTYPE (synthetic only). Abu Hussein, 2026-12-09.
// Same semantics as the C# helper's identity/lease/release (one shared contract), but the handle lives IN the
// process that runs SQLite, so a lease cannot be lost independently of the connection (helper-death evidence).
//
// API (all synchronous; errors are thrown as Error with .win32):
//   identity(path)                     -> { identity, links, isDirectory, isReparse, size }
//   lease(path, expectIdentity?, opts) -> Lease (opaque external). GENERIC_READ, share READ|WRITE (no DELETE),
//                                          OPEN_EXISTING, OPEN_REPARSE_POINT; refuses reparse, multi-link, mismatch.
//   release(lease)                     -> { identity } ; a second release throws (use-after-release is an error)
//   isHeld(lease)                      -> boolean
//   stats()                            -> { live, finalizedWithoutRelease }
// A lease garbage-collected WITHOUT release is closed by its finalizer and COUNTED as a leak: the contract
// requires explicit release; the finalizer is only a safety net.
#include <windows.h>
#include <node_api.h>
#include <string>
#include <cstdio>

static long g_live = 0, g_finalizedLeaks = 0;
struct Lease { HANDLE h; std::wstring identity; bool released; };

#define NAPI_CALL(env, call) do { if ((call) != napi_ok) { napi_throw_error(env, nullptr, "napi call failed"); return nullptr; } } while (0)

static napi_value ThrowWin32(napi_env env, const char* what, DWORD err) {
  char msg[160]; snprintf(msg, sizeof msg, "%s (win32 %lu)", what, (unsigned long)err);
  napi_value m, e, code; napi_create_string_utf8(env, msg, NAPI_AUTO_LENGTH, &m); napi_create_error(env, nullptr, m, &e);
  napi_create_uint32(env, err, &code); napi_set_named_property(env, e, "win32", code); napi_throw(env, e); return nullptr;
}
static bool GetPath(napi_env env, napi_value v, std::wstring& out) {
  size_t len = 0; if (napi_get_value_string_utf16(env, v, nullptr, 0, &len) != napi_ok) return false;
  std::u16string s(len, u'\0'); napi_get_value_string_utf16(env, v, &s[0], len + 1, &len);
  out.assign(s.begin(), s.end()); return true;
}
static HANDLE OpenNoFollow(const std::wstring& p, DWORD access, DWORD share) {
  return CreateFileW(p.c_str(), access, share, nullptr, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
}
static napi_value Describe(napi_env env, HANDLE h, std::wstring* idOut) {
  BY_HANDLE_FILE_INFORMATION i; if (!GetFileInformationByHandle(h, &i)) return ThrowWin32(env, "GetFileInformationByHandle", GetLastError());
  wchar_t id[64]; swprintf(id, 64, L"%08X:%08X%08X", i.dwVolumeSerialNumber, i.nFileIndexHigh, i.nFileIndexLow);
  if (idOut) *idOut = id;
  napi_value o, v; napi_create_object(env, &o);
  napi_create_string_utf16(env, (const char16_t*)id, wcslen(id), &v); napi_set_named_property(env, o, "identity", v);
  napi_create_uint32(env, i.nNumberOfLinks, &v); napi_set_named_property(env, o, "links", v);
  napi_get_boolean(env, (i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0, &v); napi_set_named_property(env, o, "isDirectory", v);
  napi_get_boolean(env, (i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0, &v); napi_set_named_property(env, o, "isReparse", v);
  napi_create_double(env, (double)(((unsigned long long)i.nFileSizeHigh << 32) | i.nFileSizeLow), &v); napi_set_named_property(env, o, "size", v);
  return o;
}
static napi_value Identity(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1]; NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  std::wstring p; if (argc < 1 || !GetPath(env, argv[0], p)) { napi_throw_type_error(env, nullptr, "path string required"); return nullptr; }
  HANDLE h = OpenNoFollow(p, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE);
  if (h == INVALID_HANDLE_VALUE) return ThrowWin32(env, "open", GetLastError());
  napi_value r = Describe(env, h, nullptr); CloseHandle(h); return r;
}
static void Finalize(napi_env, void* data, void*) {
  Lease* l = (Lease*)data;
  if (!l->released) { CloseHandle(l->h); g_live--; g_finalizedLeaks++; }
  delete l;
}
static napi_value LeaseFn(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2]; NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  std::wstring p, expect; if (argc < 1 || !GetPath(env, argv[0], p)) { napi_throw_type_error(env, nullptr, "path string required"); return nullptr; }
  bool haveExpect = false;
  if (argc >= 2) { napi_valuetype t; napi_typeof(env, argv[1], &t); if (t == napi_string) { GetPath(env, argv[1], expect); haveExpect = true; } }
  HANDLE h = OpenNoFollow(p, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE);
  if (h == INVALID_HANDLE_VALUE) return ThrowWin32(env, "lease open", GetLastError());
  BY_HANDLE_FILE_INFORMATION i; GetFileInformationByHandle(h, &i);
  std::wstring id; napi_value d = Describe(env, h, &id); (void)d;
  if ((i.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) || i.nNumberOfLinks != 1) { CloseHandle(h); napi_throw_error(env, "ERR_NOT_PLAIN", "not a plain single-link file"); return nullptr; }
  if (haveExpect && expect != id) { CloseHandle(h); napi_throw_error(env, "ERR_IDENTITY_MISMATCH", "identity mismatch"); return nullptr; }
  Lease* l = new Lease{ h, id, false }; g_live++;
  napi_value ext; if (napi_create_external(env, l, Finalize, nullptr, &ext) != napi_ok) { CloseHandle(h); g_live--; delete l; napi_throw_error(env, nullptr, "external"); return nullptr; }
  return ext;
}
static Lease* GetLease(napi_env env, napi_value v) {
  napi_valuetype t; napi_typeof(env, v, &t); if (t != napi_external) return nullptr;
  void* p = nullptr; napi_get_value_external(env, v, &p); return (Lease*)p;
}
static napi_value Release(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1]; NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  Lease* l = argc ? GetLease(env, argv[0]) : nullptr; if (!l) { napi_throw_type_error(env, nullptr, "lease required"); return nullptr; }
  if (l->released) { napi_throw_error(env, "ERR_RELEASED", "lease already released"); return nullptr; }
  napi_value r = Describe(env, l->h, nullptr); CloseHandle(l->h); l->released = true; g_live--; return r;
}
static napi_value IsHeld(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1]; NAPI_CALL(env, napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
  Lease* l = argc ? GetLease(env, argv[0]) : nullptr; napi_value b; napi_get_boolean(env, l && !l->released, &b); return b;
}
static napi_value Stats(napi_env env, napi_callback_info) {
  napi_value o, v; napi_create_object(env, &o);
  napi_create_int64(env, g_live, &v); napi_set_named_property(env, o, "live", v);
  napi_create_int64(env, g_finalizedLeaks, &v); napi_set_named_property(env, o, "finalizedWithoutRelease", v); return o;
}
static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor d[] = {
    { "identity", 0, Identity, 0, 0, 0, napi_default, 0 }, { "lease", 0, LeaseFn, 0, 0, 0, napi_default, 0 },
    { "release", 0, Release, 0, 0, 0, napi_default, 0 }, { "isHeld", 0, IsHeld, 0, 0, 0, napi_default, 0 },
    { "stats", 0, Stats, 0, 0, 0, napi_default, 0 },
  };
  napi_define_properties(env, exports, sizeof d / sizeof d[0], d); return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
