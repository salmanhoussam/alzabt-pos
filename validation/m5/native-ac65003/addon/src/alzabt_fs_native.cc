// Alzabt EA unified native filesystem addon (Native Milestone 3). Abu Hussein, 2026-12-09.
// SYNTHETIC / ISOLATED PROTOTYPE. Not integrated, not loaded by the application, not released.
//
// One in-process implementation of the shared contract: anchored admission, handle-relative opens,
// leases, owned creation, held read-back, identity-bound deletion, no-replace publication, and an
// explicit ownership model (dependents + pins). The C# helper and the JS libraries of M1/M2 remain
// diagnostic references only. Handle enumeration is NOT part of this addon (diagnostic-only, D-C3).
//
// Ownership model (Milestone 3 item B):
//  - Every hold is an N-API external tagged as a Hold. Each child hold keeps a STRONG reference to
//    its parent hold, so a parent cannot be garbage-collected while a child exists.
//  - release(parent) is REFUSED (ERR_DEPENDENTS_LIVE) while children exist and (ERR_PINNED) while pins
//    exist. A pin represents dependent work outside the addon (e.g. an open SQLite connection).
//  - A second release, or any use after release, throws ERR_RELEASED.
//  - A pin is never collected before unpin() (self-reference): GC cannot end protection while dependent work is
//    registered. A hold WITHOUT pins collected without release is closed by its finalizer and COUNTED as a leak:
//    that ends protection, so the contract requires an explicit pin for every dependent operation.
//  - Process termination closes every handle (kernel). Nothing here survives the process.
//  - All calls are synchronous on the calling JS thread; holds are not shareable across threads.
//
// Admission (item E): every path is opened from a trusted ANCHOR (a volume root, verified by handle
// to be the root of a local fixed volume of an allowed filesystem), one component at a time,
// RELATIVE to the held parent handle (NtCreateFile RootDirectory), never following a reparse point
// (FILE_OPEN_REPARSE_POINT + OBJ_DONT_REPARSE), every component held without FILE_SHARE_DELETE.
//
// WP-N1-R4 (M5 correction round 2, independent findings N1-EXC / N1-NAPI / N1-ADM / N1-MUT7). Abu Hussein, 2026-12-10.
//  - Every OS resource a function acquires (Authz resource manager and client context, LocalAlloc'd descriptors, SIDs
//    and SID strings, token and file handles) is owned by a guard from the instant of acquisition (section "owned local
//    resources"). An early return OR a C++ exception (std::bad_alloc from a string or vector) frees it. Before R4,
//    EffectiveInternal and AclInternal freed them only at their normal end.
//  - No C++ exception crosses the N-API boundary: every exported function runs inside Guarded<>, which converts an
//    escaping exception into ERR_NATIVE (admission keeps its own catch, which also releases the chain).
//  - Every N-API status is checked: argument reading (ARGS), hold/pin unwrapping (GetHold, Unpin) and every returned
//    report (the checked builder B). A failure refuses (ERR_NAPI) after undoing any state change.
//  - Fault-injection seams (test binary only) after EVERY acquisition, as a failure (Fail) AND as a thrown exception
//    (FT), plus two Authz-context LEAK CONTROLS used to prove that the leak observers can see a leak.
//  - stats().resources counts live Authz managers/contexts and LocalAlloc blocks. These counters are maintained BY THE
//    CODE UNDER TEST; the independent observer for memory (private bytes read by another process) is in the harness.
//    Neither, nor the handle count, proves that no leak exists: they detect the leaks they are shown to detect.
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <bcrypt.h>
#include <authz.h>
#include <node_api.h>
#include <string>
#include <vector>
#include <cstdio>
#include <cwchar>
#include <new>
#include <memory>

// ---------------------------------------------------------------- NT declarations (own names, no winternl.h)
struct AzUnicodeString { USHORT Length; USHORT MaximumLength; PWSTR Buffer; };
struct AzObjectAttributes { ULONG Length; HANDLE RootDirectory; AzUnicodeString* ObjectName; ULONG Attributes; PVOID SecurityDescriptor; PVOID SecurityQualityOfService; };
struct AzIoStatus { union { LONG Status; PVOID Pointer; }; ULONG_PTR Information; };
struct AzFileRenameInformation { union { BOOLEAN ReplaceIfExists; ULONG Flags; }; HANDLE RootDirectory; ULONG FileNameLength; WCHAR FileName[1]; };
typedef LONG(NTAPI* NtCreateFileFn)(PHANDLE, ACCESS_MASK, AzObjectAttributes*, AzIoStatus*, PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);
typedef LONG(NTAPI* NtSetInformationFileFn)(HANDLE, AzIoStatus*, PVOID, ULONG, ULONG);
typedef ULONG(NTAPI* RtlNtStatusToDosErrorFn)(LONG);
static NtCreateFileFn pNtCreateFile; static NtSetInformationFileFn pNtSetInformationFile; static RtlNtStatusToDosErrorFn pRtlNtStatusToDosError;
typedef LONG(NTAPI* NtQueryEaFileFn)(HANDLE, AzIoStatus*, PVOID, ULONG, BOOLEAN, PVOID, ULONG, PULONG, BOOLEAN);
static NtQueryEaFileFn pNtQueryEaFile;

// ---------------------------------------------------------------- creation-time owner tag (Milestone 4, P0)
// An NTFS extended attribute named ALZABT.OWNER is attached BY THE SAME NtCreateFile CALL that creates the object
// (EaBuffer argument). There is therefore no instant at which an object created by this protocol exists without its
// tag. Cleanup authority is the tag (and, where recorded, the identity), read through the exclusive deletion handle;
// an object is never deleted because it is empty. NTFS stores EA names upper-cased.
#define ST_NO_EAS_ON_FILE ((LONG)0xC0000052)
static const char OWNER_EA[] = "ALZABT.OWNER";
static std::vector<BYTE> OwnerEaBuffer(const std::string& tag) {
  size_t nameLen = sizeof OWNER_EA - 1, len = 8 + nameLen + 1 + tag.size();
  std::vector<BYTE> b((len + 3) & ~(size_t)3, 0);
  b[4] = 0; b[5] = (BYTE)nameLen; b[6] = (BYTE)(tag.size() & 0xFF); b[7] = (BYTE)(tag.size() >> 8); // NextEntryOffset=0, Flags=0
  memcpy(&b[8], OWNER_EA, nameLen); memcpy(&b[8 + nameLen + 1], tag.data(), tag.size());
  return b;
}
// Returns 1 and the value if the tag is present, 0 if the object has no such EA, -1 (with *st) on a query failure.
static int ReadOwnerTag(HANDLE h, std::string* out, LONG* stOut) {
  std::vector<BYTE> buf(64 * 1024); AzIoStatus io = {};
  LONG st = pNtQueryEaFile(h, &io, buf.data(), (ULONG)buf.size(), FALSE, nullptr, 0, nullptr, TRUE);
  if (st == ST_NO_EAS_ON_FILE) return 0;
  if (st != 0) { *stOut = st; return -1; }
  size_t off = 0;
  for (;;) {
    if (off + 8 > buf.size()) break;
    ULONG next = *(ULONG*)&buf[off]; BYTE nl = buf[off + 5]; USHORT vl = *(USHORT*)&buf[off + 6];
    if (off + 8 + nl + 1 + vl > buf.size()) break;
    if (nl == sizeof OWNER_EA - 1 && memcmp(&buf[off + 8], OWNER_EA, nl) == 0) { out->assign((const char*)&buf[off + 8 + nl + 1], vl); return 1; }
    if (!next) break; off += next;
  }
  return 0;
}

#define AZ_FILE_OPEN 1
#define AZ_FILE_CREATE 2
#define AZ_FILE_DIRECTORY_FILE 0x1
#define AZ_FILE_SYNCHRONOUS_IO_NONALERT 0x20
#define AZ_FILE_NON_DIRECTORY_FILE 0x40
#define AZ_FILE_OPEN_REPARSE_POINT 0x200000
#define AZ_OBJ_CASE_INSENSITIVE 0x40
#define AZ_OBJ_DONT_REPARSE 0x1000
#define AZ_FileRenameInformation 10
#define ST_OBJECT_NAME_NOT_FOUND ((LONG)0xC0000034)
#define ST_OBJECT_PATH_NOT_FOUND ((LONG)0xC000003A)
#define ST_OBJECT_NAME_COLLISION ((LONG)0xC0000035)
#define ST_SHARING_VIOLATION ((LONG)0xC0000043)
#define ST_ACCESS_DENIED ((LONG)0xC0000022)
#define ST_NOT_SAME_DEVICE ((LONG)0xC00000D4)
#define ST_REPARSE_POINT_ENCOUNTERED ((LONG)0xC000050B)
#define ST_DIRECTORY_NOT_EMPTY ((LONG)0xC0000101)
#define ST_FILE_IS_A_DIRECTORY ((LONG)0xC00000BA)
#define ST_NOT_A_DIRECTORY ((LONG)0xC0000103)

// ---------------------------------------------------------------- holds, pins, counters
enum Kind { K_ANCHOR, K_DIR, K_DEST, K_OWNED_DIR, K_LEASE, K_RECORD, K_CREATED_FILE };
static const char* KindName(Kind k) {
  switch (k) { case K_ANCHOR: return "anchor"; case K_DIR: return "dir"; case K_DEST: return "destination"; case K_OWNED_DIR: return "owned-dir";
    case K_LEASE: return "lease"; case K_RECORD: return "record"; default: return "created-file"; }
}
static bool IsDirKind(Kind k) { return k == K_ANCHOR || k == K_DIR || k == K_DEST || k == K_OWNED_DIR; }
struct Hold {
  HANDLE h = INVALID_HANDLE_VALUE; std::wstring identity; Kind kind = K_DIR; std::string mode; bool released = false;
  Hold* parent = nullptr; napi_ref parentRef = nullptr; int dependents = 0; int pins = 0; int nrc = 1; bool chain = false; DWORD volume = 0;
  bool created = false; // WP-N3: this handle came from the create call itself (continuous hold since creation)
};
struct Pin { Hold* hold = nullptr; napi_ref holdRef = nullptr; napi_ref selfRef = nullptr; std::string label; bool done = false; };
static long long g_liveHolds = 0, g_livePins = 0, g_holdLeaks = 0, g_pinLeaks = 0, g_releaseRefused = 0;
static bool g_teardown = false;
static const napi_type_tag TAG_HOLD = { 0x7a1b2c3d4e5f6071ULL, 0x8293a4b5c6d7e8f9ULL };
static const napi_type_tag TAG_PIN = { 0x1f2e3d4c5b6a7988ULL, 0x0123456789abcdefULL };
static void Unref(Hold* x) { if (--x->nrc == 0) delete x; }

// ---------------------------------------------------------------- fault injection (TEST BUILD ONLY)
// WP-N1-R2 (WP-N1 review finding 3): acquisition and setup failures are injected at named sites in a SEPARATE test
// binary (target alzabt_fs_native_fi, define ALZABT_FAULT_INJECTION). In the release binary FI() is a constant false
// and the _fault* exports do not exist (asserted by the harness).
#ifdef ALZABT_FAULT_INJECTION
static std::string g_fiSite; static int g_fiCountdown = 0, g_fiFired = 0;
static long long g_fiRealCloseFailures = 0, g_fiCloseProtectAnomalies = 0;
static bool FI(const char* site) { if (g_fiCountdown > 0 && g_fiSite == site && --g_fiCountdown == 0) { g_fiFired++; return true; } return false; }
#else
static inline bool FI(const char*) { return false; }
#endif
// WP-N1-R4: an injected C++ EXCEPTION at a named site (the same countdown as FI). Placed after every acquisition, so a
// test can prove that the guards free what was acquired before the exception. Release binary: never throws.
static void FT(const char* site) { if (FI(site)) throw std::bad_alloc(); }

// ---------------------------------------------------------------- owned local resources (WP-N1-R4, N1-EXC)
// A guard owns ONE resource from the instant it is acquired (Take) until it is freed (destructor, Reset) or handed to a
// longer-lived owner (Detach). Acquisition always goes through a raw local and Take(): if the API failed, nothing is
// taken (an API's out-value on failure is never freed). Destruction order is the reverse of declaration, so a function
// declares the resource manager before the context, and the context is freed first.
// Counters (stats().resources): live = taken and not yet successfully freed; freeErrors = the free call reported failure
// (the resource stays counted live). SELF-REPORTED: a mutant that drops a free but keeps the decrement is invisible to
// them, and the leak-authz-ctx-silent control simulates exactly that for the independent observer.
enum ResKind { R_AUTHZ_RM = 0, R_AUTHZ_CTX, R_LOCAL, R_KERNEL, R_COUNT };
static long long g_resLive[R_COUNT] = {}, g_resAcquired[R_COUNT] = {}, g_resFreeErrors[R_COUNT] = {};
template <typename T, ResKind K, bool (*FreeFn)(T)> struct Owned {
  T v = nullptr;
  Owned() = default; Owned(const Owned&) = delete; Owned& operator=(const Owned&) = delete;
  void Take(T x) { Reset(); v = x; if (v) { g_resLive[K]++; g_resAcquired[K]++; } }
  bool Reset() { if (!v) return true; T x = v; v = nullptr; if (FreeFn(x)) { g_resLive[K]--; return true; } g_resFreeErrors[K]++; return false; }
  T Detach() { T x = v; v = nullptr; if (x) g_resLive[K]--; return x; } // the new owner is accountable for it
  ~Owned() { Reset(); }
};
static bool FreeAuthzRm(AUTHZ_RESOURCE_MANAGER_HANDLE h) { return AuthzFreeResourceManager(h) != FALSE; }
static bool FreeAuthzCtx(AUTHZ_CLIENT_CONTEXT_HANDLE h) {
#ifdef ALZABT_FAULT_INJECTION
  // LEAK CONTROLS (test binary only, N1-MUT7). Both really leak the context (AuthzFreeContext is NOT called).
  //  leak-authz-ctx        : reported as a free error -> visible to the self-reported counters AND to memory growth.
  //  leak-authz-ctx-silent : reported as freed -> invisible to the counters; ONLY the independent memory observer can
  //                          see it. This is the shape of a source mutant that drops the free but keeps the bookkeeping.
  if (FI("leak-authz-ctx")) return false;
  if (FI("leak-authz-ctx-silent")) return true;
#endif
  return AuthzFreeContext(h) != FALSE;
}
static bool FreeLocal(HLOCAL p) { return LocalFree(p) == nullptr; }
static bool FreeLocalW(LPWSTR p) { return LocalFree(p) == nullptr; }
static bool FreeKernel(HANDLE h) { return CloseHandle(h) != FALSE; }
typedef Owned<AUTHZ_RESOURCE_MANAGER_HANDLE, R_AUTHZ_RM, FreeAuthzRm> AuthzRm;
typedef Owned<AUTHZ_CLIENT_CONTEXT_HANDLE, R_AUTHZ_CTX, FreeAuthzCtx> AuthzCtx;
typedef Owned<HLOCAL, R_LOCAL, FreeLocal> LocalMem;
typedef Owned<LPWSTR, R_LOCAL, FreeLocalW> LocalStr;
typedef Owned<HANDLE, R_KERNEL, FreeKernel> Kernel; // never holds INVALID_HANDLE_VALUE (TakeHandle below)
static void TakeHandle(Kernel& k, HANDLE h) { k.Take(h == INVALID_HANDLE_VALUE ? nullptr : h); }

// ---------------------------------------------------------------- errors
struct Err { std::string code, msg, op; DWORD win32 = 0; LONG nt = 0; std::wstring at; bool set = false; };
static bool Fail(Err* e, const char* code, const std::string& msg, DWORD w = 0, LONG nt = 0, const std::wstring& at = L"") {
  e->code = code; e->msg = msg; e->win32 = w; e->nt = nt; e->at = at; e->set = true; return false;
}
static void ClearPending(napi_env env) { bool p = false; if (napi_is_exception_pending(env, &p) == napi_ok && p) { napi_value ex; napi_get_and_clear_last_exception(env, &ex); } }
// WP-N1-R4 (N1-NAPI): the checked builder. Every N-API call that constructs a returned value goes through ok(); the
// first failure latches `failed` and every later call is skipped. One fault site per builder counts its calls in order,
// so each call can be failed individually. The caller turns `failed` into a refusal (Built / FailBuilt) after undoing
// any state change it made.
struct B {
  napi_env env; const char* site; bool failed = false;
  B(napi_env e, const char* s) : env(e), site(s) {}
  bool ok(napi_status s) { if (failed) return false; if (FI(site)) s = napi_generic_failure; if (s != napi_ok) failed = true; return !failed; }
  napi_value obj() { napi_value v = nullptr; if (!ok(napi_create_object(env, &v))) return nullptr; return v; }
  napi_value arr() { napi_value v = nullptr; if (!ok(napi_create_array(env, &v))) return nullptr; return v; }
  napi_value s16(const std::wstring& s) { napi_value v = nullptr; if (!ok(napi_create_string_utf16(env, (const char16_t*)s.c_str(), s.size(), &v))) return nullptr; return v; }
  napi_value s8(const std::string& s) { napi_value v = nullptr; if (!ok(napi_create_string_utf8(env, s.c_str(), s.size(), &v))) return nullptr; return v; }
  napi_value u32(uint32_t x) { napi_value v = nullptr; if (!ok(napi_create_uint32(env, x, &v))) return nullptr; return v; }
  napi_value i32(int32_t x) { napi_value v = nullptr; if (!ok(napi_create_int32(env, x, &v))) return nullptr; return v; }
  napi_value i64(long long x) { napi_value v = nullptr; if (!ok(napi_create_int64(env, x, &v))) return nullptr; return v; }
  napi_value dbl(double x) { napi_value v = nullptr; if (!ok(napi_create_double(env, x, &v))) return nullptr; return v; }
  napi_value boolean(bool x) { napi_value v = nullptr; if (!ok(napi_get_boolean(env, x, &v))) return nullptr; return v; }
  napi_value null() { napi_value v = nullptr; if (!ok(napi_get_null(env, &v))) return nullptr; return v; }
  void set(napi_value o, const char* k, napi_value v) { if (failed) return; if (!o || !v) { failed = true; return; } ok(napi_set_named_property(env, o, k, v)); }
  void put(napi_value a, uint32_t i, napi_value v) { if (failed) return; if (!a || !v) { failed = true; return; } ok(napi_set_element(env, a, i, v)); }
};
// Builds the JavaScript error. If construction itself fails, the error is still thrown, with its code preserved, through
// napi_throw_error (the last resort; its own status has no further fallback).
static napi_value ThrowErr(napi_env env, const Err& e) {
  ClearPending(env);
  B b(env, "throw-napi"); napi_value err = nullptr, code = b.s8(e.code), msg = b.s8(e.msg);
  if (!b.failed) b.ok(napi_create_error(env, code, msg, &err));
  b.set(err, "win32", b.u32(e.win32));
  char nt[16]; snprintf(nt, sizeof nt, "%08X", (unsigned)e.nt); b.set(err, "ntstatus", b.s8(nt));
  if (!e.at.empty()) b.set(err, "at", b.s16(e.at));
  if (b.failed || !b.ok(napi_throw(env, err))) { ClearPending(env); napi_throw_error(env, e.code.c_str(), e.msg.c_str()); }
  return nullptr;
}
static napi_value ThrowCode(napi_env env, const char* code, const std::string& msg) { Err e; Fail(&e, code, msg); return ThrowErr(env, e); }
// Returns the built value, or refuses with ERR_NAPI if any construction call failed.
static napi_value Built(napi_env env, B& b, napi_value v, const char* what) {
  if (b.failed || !v) { ClearPending(env); return ThrowCode(env, "ERR_NAPI", std::string(what) + " could not be constructed"); }
  return v;
}
static DWORD NtToWin32(LONG st) { return pRtlNtStatusToDosError ? pRtlNtStatusToDosError(st) : 0; }

// ---------------------------------------------------------------- small helpers
static bool GetStr(napi_env env, napi_value v, std::wstring& out) {
  napi_valuetype t; if (napi_typeof(env, v, &t) != napi_ok || t != napi_string) return false;
  size_t len = 0, got = 0; if (FI("arg-string") || napi_get_value_string_utf16(env, v, nullptr, 0, &len) != napi_ok) return false;
  std::vector<char16_t> s(len + 1, u'\0'); if (napi_get_value_string_utf16(env, v, s.data(), len + 1, &got) != napi_ok || got != len) return false;
  out.assign(s.begin(), s.begin() + len); return true;
}
static bool GetU8(napi_env env, napi_value v, std::string& out) {
  napi_valuetype t; if (napi_typeof(env, v, &t) != napi_ok || t != napi_string) return false;
  size_t len = 0, got = 0; if (napi_get_value_string_utf8(env, v, nullptr, 0, &len) != napi_ok) return false;
  std::vector<char> s(len + 1, '\0'); if (napi_get_value_string_utf8(env, v, s.data(), len + 1, &got) != napi_ok || got != len) return false;
  out.assign(s.data(), len); return true;
}
static std::wstring IdOf(DWORD vol, DWORD hi, DWORD lo) { wchar_t b[40]; swprintf(b, 40, L"%08X:%08X%08X", vol, hi, lo); return b; }
// Empty on failure. Every caller on an admission path treats empty as a refusal (ERR_NOT_VOLUME_ROOT, ERR_ALIAS,
// ERR_VOLUME_INFO); the "final-path" seam fails each call in order.
static std::wstring FinalPath(HANDLE h, DWORD flags) {
  if (FI("final-path")) return std::wstring();
  std::vector<wchar_t> b(1024); DWORD n = GetFinalPathNameByHandleW(h, b.data(), (DWORD)b.size(), flags);
  if (n >= b.size()) { b.resize(n + 1); n = GetFinalPathNameByHandleW(h, b.data(), (DWORD)b.size(), flags); }
  return (n == 0 || n >= b.size()) ? std::wstring() : std::wstring(b.data(), n);
}
static bool ValidName(const std::wstring& n) {
  if (n.empty() || n.size() > 255 || n == L"." || n == L"..") return false;
  for (wchar_t c : n) if (c < 0x20 || wcschr(L"\\/:*?\"<>|", c)) return false;
  return n.back() != L' ' && n.back() != L'.';
}

// ---------------------------------------------------------------- hold lifecycle
// WP-N1-R3: CloseHandle's result is checked. A failed close still marks the hold released (a handle VALUE is never
// closed twice: it may already name another object), is counted (closeErrors) and is reported to the caller.
// WP-N1-R4: two different controls, never confused in reports:
//   close-error     : SIMULATED. The real CloseHandle SUCCEEDED; its result is then overwritten with failure. It tests
//                     the reporting path only. It is not a failed close.
//   close-protected : REAL. The handle is protected from close (HANDLE_FLAG_PROTECT_FROM_CLOSE) and CloseHandle is called;
//                     ITS OWN return value is used. The control then lifts the protection and closes the handle for real,
//                     so the control itself leaks nothing. Whether Windows reports the protected close as a failure is
//                     an OBSERVATION the harness records (g_fiRealCloseFailures), not an assumption.
// g_refDeleteErrors: napi_delete_reference failures (a leaked reference keeps a hold struct alive: a leak, never unsafe).
static long long g_closeErrors = 0, g_refDeleteErrors = 0, g_nativeEscapes = 0;
static bool CloseChecked(HANDLE h) {
#ifdef ALZABT_FAULT_INJECTION
  if (FI("close-protected")) {
    BOOL first;
    if (!SetHandleInformation(h, HANDLE_FLAG_PROTECT_FROM_CLOSE, HANDLE_FLAG_PROTECT_FROM_CLOSE)) { g_fiCloseProtectAnomalies++; first = CloseHandle(h); }
    else {
      first = CloseHandle(h);
      DWORD fl = 0;
      if (!first) { g_fiRealCloseFailures++; SetHandleInformation(h, HANDLE_FLAG_PROTECT_FROM_CLOSE, 0); CloseHandle(h); }
      else if (GetHandleInformation(h, &fl)) { g_fiCloseProtectAnomalies++; SetHandleInformation(h, HANDLE_FLAG_PROTECT_FROM_CLOSE, 0); CloseHandle(h); } // "succeeded" but still open
    }
    if (!first) g_closeErrors++; return first != FALSE;
  }
#endif
  BOOL ok = CloseHandle(h); if (FI("close-error")) ok = FALSE; if (!ok) g_closeErrors++; return ok != FALSE;
}
static void DeleteRef(napi_env env, napi_ref r) { if (r && napi_delete_reference(env, r) != napi_ok) g_refDeleteErrors++; }
static void FinalizeHold(napi_env env, void* data, void*) {
  // A finalizer cannot report; failures are counted (closeErrors, refDeleteErrors).
  Hold* x = (Hold*)data;
  if (!x->released) {
    if (!CloseHandle(x->h)) g_closeErrors++; x->released = true; g_liveHolds--; g_holdLeaks++;
    if (x->parent) { x->parent->dependents--; if (x->parentRef && !g_teardown) DeleteRef(env, x->parentRef); x->parentRef = nullptr; Unref(x->parent); x->parent = nullptr; }
  }
  Unref(x);
}
// Takes ownership of x (and of x->h) in every outcome: on failure the handle is closed and nothing stays held.
static bool Wrap(napi_env env, Hold* x, napi_value parentVal, Hold* parent, napi_value* out) {
  if (FI("napi-external") || napi_create_external(env, x, FinalizeHold, nullptr, out) != napi_ok) { if (!CloseHandle(x->h)) g_closeErrors++; delete x; return false; }
  // From here the external owns x. On any later failure the handle is closed NOW (released = true), so the finalizer
  // only frees memory and nothing stays held by an object the caller never received.
  g_liveHolds++;
  if (FI("napi-tag") || napi_type_tag_object(env, *out, &TAG_HOLD) != napi_ok) { if (!CloseHandle(x->h)) g_closeErrors++; x->released = true; g_liveHolds--; return false; }
  if (parent) {
    napi_ref ref = nullptr;
    if (FI("napi-ref") || napi_create_reference(env, parentVal, 1, &ref) != napi_ok) { if (!CloseHandle(x->h)) g_closeErrors++; x->released = true; g_liveHolds--; return false; }
    x->parent = parent; parent->dependents++; parent->nrc++; x->parentRef = ref;
  }
  return true;
}
// WP-N1-R4 (N1-NAPI): napi_get_value_external's status is checked, and a null payload refuses.
static Hold* GetHold(napi_env env, napi_value v, Err* e, bool allowReleased = false) {
  bool ok = false; napi_valuetype t;
  if (!v || napi_typeof(env, v, &t) != napi_ok || t != napi_external || napi_check_object_type_tag(env, v, &TAG_HOLD, &ok) != napi_ok || !ok) { Fail(e, "ERR_NOT_A_HOLD", "argument is not a hold"); return nullptr; }
  void* p = nullptr;
  if (FI("gethold-external") || napi_get_value_external(env, v, &p) != napi_ok || !p) { Fail(e, "ERR_NAPI", "hold payload unreadable"); return nullptr; }
  Hold* x = (Hold*)p;
  if (x->released && !allowReleased) { Fail(e, "ERR_RELEASED", "hold already released"); return nullptr; }
  return x;
}
static void Detach(napi_env env, Hold* x) {
  if (x->parent) { x->parent->dependents--; DeleteRef(env, x->parentRef); x->parentRef = nullptr; Unref(x->parent); x->parent = nullptr; }
}
static bool ReleaseHold(napi_env env, Hold* x, Err* e) {
  if (x->dependents > 0) { g_releaseRefused++; return Fail(e, "ERR_DEPENDENTS_LIVE", std::to_string(x->dependents) + " dependent hold(s) still live"); }
  if (x->pins > 0) { g_releaseRefused++; return Fail(e, "ERR_PINNED", std::to_string(x->pins) + " pin(s) still live (dependent work not finished)"); }
  bool closed = CloseChecked(x->h); x->released = true; g_liveHolds--; Detach(env, x);
  if (!closed) return Fail(e, "ERR_CLOSE", "CloseHandle failed; the hold is marked released and the failure is counted");
  return true;
}

// ---------------------------------------------------------------- describe
struct Info { BY_HANDLE_FILE_INFORMATION i; std::wstring identity; };
static bool Query(HANDLE h, Info* o, Err* e) {
  if (FI("query") || !GetFileInformationByHandle(h, &o->i)) return Fail(e, "ERR_QUERY", "GetFileInformationByHandle", GetLastError());
  o->identity = IdOf(o->i.dwVolumeSerialNumber, o->i.nFileIndexHigh, o->i.nFileIndexLow); return true;
}
// Diagnostic description. finalPath/volumePath are "" when unreadable (never used for a decision here).
static napi_value DescribeObj(B& b, Hold* x, const Info& f) {
  napi_value o = b.obj();
  b.set(o, "identity", b.s16(f.identity));
  b.set(o, "created", b.boolean(x && x->created));
  b.set(o, "links", b.u32(f.i.nNumberOfLinks));
  b.set(o, "isDirectory", b.boolean((f.i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0));
  b.set(o, "isReparse", b.boolean((f.i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0));
  b.set(o, "size", b.dbl((double)(((unsigned long long)f.i.nFileSizeHigh << 32) | f.i.nFileSizeLow)));
  std::wstring dos = FinalPath(x->h, 0); if (dos.rfind(L"\\\\?\\", 0) == 0) dos = dos.substr(4);
  b.set(o, "finalPath", b.s16(dos));
  b.set(o, "volumePath", b.s16(FinalPath(x->h, VOLUME_NAME_GUID)));
  b.set(o, "kind", b.s8(KindName(x->kind)));
  b.set(o, "mode", b.s8(x->mode));
  b.set(o, "dependents", b.i32(x->dependents));
  b.set(o, "pins", b.i32(x->pins));
  return b.failed ? nullptr : o;
}

// ---------------------------------------------------------------- modes
struct Mode { const char* name; ACCESS_MASK access; ULONG share; ULONG disp; ULONG opts; bool dir; Kind kind; };
static const ACCESS_MASK DIR_READ = FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | READ_CONTROL | FILE_READ_EA;
static const Mode MODES[] = {
  { "traverse",    DIR_READ,                                                  FILE_SHARE_READ | FILE_SHARE_WRITE, AZ_FILE_OPEN,   0,                          true,  K_DIR },
  { "destination", DIR_READ | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY,          FILE_SHARE_READ | FILE_SHARE_WRITE, AZ_FILE_OPEN,   0,                          true,  K_DEST },
  { "owned-dir",   DIR_READ | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | DELETE, FILE_SHARE_READ | FILE_SHARE_WRITE, AZ_FILE_OPEN,   0,                          true,  K_OWNED_DIR },
  { "create-dir",  DIR_READ | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | DELETE, FILE_SHARE_READ | FILE_SHARE_WRITE, AZ_FILE_CREATE, AZ_FILE_DIRECTORY_FILE,     true,  K_OWNED_DIR },
  // A directory that RECEIVES a rename must not be held with DELETE (measured 0xC0000043), so a package directory is
  // created as a destination: the creator cannot delete it through this hold, and nobody can rename/delete it while held.
  { "create-destination", DIR_READ | FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE, AZ_FILE_CREATE, AZ_FILE_DIRECTORY_FILE, true,  K_DEST },
  { "lease",       GENERIC_READ,                                             FILE_SHARE_READ | FILE_SHARE_WRITE, AZ_FILE_OPEN,   AZ_FILE_NON_DIRECTORY_FILE, false, K_LEASE },
  { "snapshot",    GENERIC_READ,                                              FILE_SHARE_READ,                    AZ_FILE_OPEN,   AZ_FILE_NON_DIRECTORY_FILE, false, K_LEASE },
  { "record",      GENERIC_READ,                                              FILE_SHARE_READ,                    AZ_FILE_OPEN,   AZ_FILE_NON_DIRECTORY_FILE, false, K_RECORD },
  // WP-N3-R2: an existing file opened with NO sharing at all — the cross-process retention lock. A crashed holder's
  // handle is closed by the kernel, so the lock can never stay taken after its process is gone.
  { "exclusive",   GENERIC_READ,                                              0,                                  AZ_FILE_OPEN,   AZ_FILE_NON_DIRECTORY_FILE, false, K_RECORD },
  { "create-file", GENERIC_READ | GENERIC_WRITE | DELETE,                     FILE_SHARE_READ,                    AZ_FILE_CREATE, AZ_FILE_NON_DIRECTORY_FILE, false, K_CREATED_FILE },
};
static const Mode* FindMode(const std::string& n) { for (auto& m : MODES) if (n == m.name) return &m; return nullptr; }

static LONG NtOpenRel(HANDLE root, const std::wstring& name, ACCESS_MASK acc, ULONG share, ULONG disp, ULONG opts, HANDLE* out,
                      std::vector<BYTE>* ea = nullptr) {
  if (FI("child-open")) { *out = INVALID_HANDLE_VALUE; return (LONG)0xC0000022; } // STATUS_ACCESS_DENIED
  AzUnicodeString us; us.Buffer = (PWSTR)name.c_str(); us.Length = (USHORT)(name.size() * sizeof(wchar_t)); us.MaximumLength = us.Length;
  AzObjectAttributes oa = {}; oa.Length = sizeof oa; oa.RootDirectory = root; oa.ObjectName = &us; oa.Attributes = AZ_OBJ_CASE_INSENSITIVE | AZ_OBJ_DONT_REPARSE;
  AzIoStatus io = {}; *out = INVALID_HANDLE_VALUE;
  return pNtCreateFile(out, acc | SYNCHRONIZE, &oa, &io, nullptr, FILE_ATTRIBUTE_NORMAL, share, disp, opts | AZ_FILE_SYNCHRONOUS_IO_NONALERT | AZ_FILE_OPEN_REPARSE_POINT,
                       ea ? ea->data() : nullptr, ea ? (ULONG)ea->size() : 0);
}
static const char* OpenCode(LONG st) {
  switch (st) {
    case ST_OBJECT_NAME_NOT_FOUND: case ST_OBJECT_PATH_NOT_FOUND: return "ERR_ABSENT";
    case ST_OBJECT_NAME_COLLISION: return "ERR_EXISTS";
    case ST_SHARING_VIOLATION: return "ERR_IN_USE";
    case ST_ACCESS_DENIED: return "ERR_ACCESS_DENIED";
    case ST_REPARSE_POINT_ENCOUNTERED: return "ERR_REPARSE";
    case ST_FILE_IS_A_DIRECTORY: case ST_NOT_A_DIRECTORY: return "ERR_KIND";
    default: return "ERR_OPEN";
  }
}
// Opens `name` relative to the held parent and validates the object ON THE HANDLE.
static bool OpenChildInternal(napi_env env, napi_value parentVal, Hold* parent, const std::wstring& name, const Mode* m,
                              const std::wstring* expectIdentity, bool chain, napi_value* out, Err* e, const std::string* ownerTag = nullptr) {
  if (!IsDirKind(parent->kind)) return Fail(e, "ERR_KIND", "parent hold is not a directory");
  if (!ValidName(name)) return Fail(e, "ERR_NAME", "invalid component name", 0, 0, name);
  // Milestone 4 invariant: the protocol never creates an untagged object, and never tags an existing one.
  bool creating = m->disp == AZ_FILE_CREATE;
  if (creating && (!ownerTag || ownerTag->empty() || ownerTag->size() > 200)) return Fail(e, "ERR_ARG", "creation requires an ownerTag (1..200 bytes)");
  if (!creating && ownerTag) return Fail(e, "ERR_ARG", "ownerTag is only valid when creating");
  std::vector<BYTE> ea; if (creating) ea = OwnerEaBuffer(*ownerTag);
  // WP-N1-R4: the handle is owned by a guard from the instant it is opened; every refusal AND any exception closes it.
  Kernel h;
  { HANDLE raw; LONG st = NtOpenRel(parent->h, name, m->access | (creating ? FILE_WRITE_EA : 0), m->share, m->disp, m->opts, &raw, creating ? &ea : nullptr);
    if (st != 0) return Fail(e, OpenCode(st), std::string("open ") + m->name, NtToWin32(st), st, name);
    TakeHandle(h, raw); }
  FT("child-throw-after-open");
  Info f; if (!Query(h.v, &f, e)) return false;
  bool isDir = (f.i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
  if (f.i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) return Fail(e, "ERR_REPARSE", "reparse point", 0, 0, name);
  if (isDir != m->dir) return Fail(e, "ERR_KIND", m->dir ? "not a directory" : "not a file", 0, 0, name);
  if (!m->dir && f.i.nNumberOfLinks != 1) return Fail(e, "ERR_MULTI_LINK", "file has " + std::to_string(f.i.nNumberOfLinks) + " links", 0, 0, name);
  if (f.i.dwVolumeSerialNumber != parent->volume) return Fail(e, "ERR_CROSS_VOLUME", "child is on another volume", 0, 0, name);
  if (expectIdentity && *expectIdentity != f.identity) return Fail(e, "ERR_IDENTITY_MISMATCH", "identity mismatch", 0, 0, name);
  std::unique_ptr<Hold> x(new Hold()); x->identity = f.identity; x->kind = m->kind; x->mode = m->name; x->chain = chain; x->volume = f.i.dwVolumeSerialNumber;
  x->created = creating;
  x->h = h.Detach(); // nothing below throws before Wrap takes ownership
  if (!Wrap(env, x.release(), parentVal, parent, out)) return Fail(e, "ERR_NAPI", "external");
  return true;
}

// ---------------------------------------------------------------- anchor
static bool AnchorInternal(napi_env env, const std::wstring& spec, const std::wstring& allowFs, const std::wstring* expectVolume, napi_value* out, Err* e) {
  std::wstring open;
  if (spec.size() == 2 && iswalpha(spec[0]) && spec[1] == L':') open = L"\\\\?\\" + spec + L"\\";
  else if (spec.rfind(L"\\\\?\\Volume{", 0) == 0 && spec.size() == 49 && spec[47] == L'}' && spec[48] == L'\\') open = spec;
  else return Fail(e, "ERR_ANCHOR_SPEC", "anchor must be 'X:' or '\\\\?\\Volume{GUID}\\'", 0, 0, spec);
  Kernel h; // WP-N1-R4: owned from the instant it is opened (refusals and exceptions close it)
  { HANDLE raw = FI("anchor-open") ? (SetLastError(ERROR_ACCESS_DENIED), INVALID_HANDLE_VALUE) : CreateFileW(open.c_str(), DIR_READ | SYNCHRONIZE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (raw == INVALID_HANDLE_VALUE) return Fail(e, "ERR_ANCHOR_OPEN", "open anchor", GetLastError(), 0, spec);
    TakeHandle(h, raw); }
  FT("anchor-throw-after-open");
  // The handle must be the ROOT of a volume: its GUID final path is exactly \\?\Volume{...}\ .
  // A subst drive or a drive letter mapped onto a folder resolves to a path BELOW a volume root.
  std::wstring guid = FinalPath(h.v, VOLUME_NAME_GUID);
  if (guid.size() != 49 || guid.rfind(L"\\\\?\\Volume{", 0) != 0 || guid[48] != L'\\') return Fail(e, "ERR_NOT_VOLUME_ROOT", "anchor is not the root of a volume (subst/mapped/unsupported)", 0, 0, guid.empty() ? spec : guid);
  wchar_t fs[MAX_PATH + 1] = {}; DWORD serial = 0, maxc = 0, flags = 0;
  if (FI("anchor-volinfo") || !GetVolumeInformationByHandleW(h.v, nullptr, 0, &serial, &maxc, &flags, fs, MAX_PATH + 1)) return Fail(e, "ERR_VOLUME_INFO", "volume information", GetLastError());
  if (_wcsicmp(fs, allowFs.c_str()) != 0) return Fail(e, "ERR_FS_UNSUPPORTED", "filesystem not allowed", 0, 0, fs);
  UINT dt = GetDriveTypeW(guid.c_str());
  if (dt != DRIVE_FIXED) return Fail(e, "ERR_DRIVE_TYPE", "volume is not a local fixed drive (type " + std::to_string(dt) + ")");
  if (expectVolume && _wcsicmp(expectVolume->c_str(), guid.c_str()) != 0) return Fail(e, "ERR_VOLUME_MISMATCH", "volume differs from the expected one", 0, 0, guid);
  Info f; if (!Query(h.v, &f, e)) return false;
  std::unique_ptr<Hold> x(new Hold()); x->identity = f.identity; x->kind = K_ANCHOR; x->mode = "anchor"; x->volume = serial;
  x->h = h.Detach();
  if (!Wrap(env, x.release(), nullptr, nullptr, out)) return Fail(e, "ERR_NAPI", "external");
  return true;
}

// ---------------------------------------------------------------- ACL report (item E: effective writers)
// "" when the SID cannot be converted. WP-N1-R4: the LocalAlloc'd string is owned by a guard (the std::wstring copy can
// throw), and every caller treats "" as a refusal or as untrusted (never as trusted).
static std::wstring SidStr(PSID s) {
  LocalStr p; std::wstring r;
  { LPWSTR raw = nullptr; if (FI("sidstr") || !s || !ConvertSidToStringSidW(s, &raw)) return r; p.Take(raw); }
  FT("sidstr-throw");
  r = p.v; return r;
}
static std::wstring CurrentUserSid() {
  Kernel tok; std::wstring r;
  { HANDLE raw = nullptr; if (FI("current-user") || !OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw)) return r; TakeHandle(tok, raw); }
  FT("current-user-throw");
  DWORD n = 0; GetTokenInformation(tok.v, TokenUser, nullptr, 0, &n); if (n == 0) return r;
  std::vector<BYTE> b(n);
  if (GetTokenInformation(tok.v, TokenUser, b.data(), n, &n)) r = SidStr(((TOKEN_USER*)b.data())->User.Sid);
  return r;
}
static const ACCESS_MASK WRITE_LIKE = FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_EA | FILE_DELETE_CHILD | FILE_WRITE_ATTRIBUTES | DELETE | WRITE_DAC | WRITE_OWNER | GENERIC_WRITE | GENERIC_ALL;
static bool TrustedSid(const std::wstring& s, const std::wstring& me) {
  return s == me || s == L"S-1-5-18" || s == L"S-1-5-32-544" || s == L"S-1-5-80-956008885-3418522649-1831038044-1850103781-227114246";
}
// Returns { owner, ownerTrusted, untrustedWriters: [{ sid, mask }] }. Allow ACEs that apply to this object
// (not inherit-only) granting any write-like right to a SID other than the current user, SYSTEM,
// Administrators or TrustedInstaller are reported. Deny ACEs are ignored (conservative over-report).
// WP-N1-R4 (N1-EXC, N1-NAPI): the descriptor is owned by a guard (owner and dacl point INTO it, so they are used only
// while it lives); a current-user, owner or ACE SID that cannot be read, or an ACE that cannot be read, REFUSES
// (R3 skipped an unreadable ACE, which could hide a writer); every report call is checked (site "acl-napi").
static bool AclInternal(napi_env env, Hold* x, napi_value* out, bool* clean, Err* e) {
  PSID owner = nullptr; PACL dacl = nullptr; LocalMem sd;
  { PSECURITY_DESCRIPTOR raw = nullptr;
    DWORD r = FI("acl-sd") ? ERROR_ACCESS_DENIED : GetSecurityInfo(x->h, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, nullptr, &dacl, nullptr, &raw);
    if (r != ERROR_SUCCESS) return Fail(e, "ERR_ACL", "GetSecurityInfo", r);
    sd.Take(raw); }
  FT("acl-throw-after-sd");
  std::wstring me = CurrentUserSid(); if (me.empty()) return Fail(e, "ERR_ACL", "current user SID unreadable");
  std::wstring os = SidStr(owner); if (os.empty()) return Fail(e, "ERR_ACL", "owner SID unreadable");
  B b(env, "acl-napi"); napi_value o = b.obj(), arr = b.arr(); uint32_t n = 0;
  bool nullDacl = dacl == nullptr;
  if (dacl) for (DWORD i = 0; i < dacl->AceCount; i++) {
    ACE_HEADER* a = nullptr; if (!GetAce(dacl, i, (LPVOID*)&a) || !a) return Fail(e, "ERR_ACL", "ACE " + std::to_string(i) + " unreadable", GetLastError());
    if (a->AceType != ACCESS_ALLOWED_ACE_TYPE || (a->AceFlags & INHERIT_ONLY_ACE)) continue;
    FT("acl-throw-ace");
    ACCESS_ALLOWED_ACE* aa = (ACCESS_ALLOWED_ACE*)a; std::wstring sid = SidStr((PSID)&aa->SidStart);
    if (sid.empty()) return Fail(e, "ERR_ACL", "ACE " + std::to_string(i) + " SID unreadable");
    if ((aa->Mask & WRITE_LIKE) && !TrustedSid(sid, me)) {
      napi_value w = b.obj(); b.set(w, "sid", b.s16(sid)); b.set(w, "mask", b.u32(aa->Mask)); b.put(arr, n++, w);
    }
  }
  bool ownerTrusted = TrustedSid(os, me);
  b.set(o, "owner", b.s16(os)); b.set(o, "ownerTrusted", b.boolean(ownerTrusted));
  b.set(o, "nullDacl", b.boolean(nullDacl));
  b.set(o, "untrustedWriters", arr); b.set(o, "currentUser", b.s16(me));
  if (b.failed) { ClearPending(env); return Fail(e, "ERR_NAPI", "ACL report could not be constructed"); }
  *out = o; *clean = ownerTrusted && n == 0 && !nullDacl; return true;
}

// ---------------------------------------------------------------- N-API entry points
// WP-N1-R4 (N1-NAPI, N1-ADM): napi_get_cb_info's status is checked, and MORE arguments than the function takes refuse
// (one extra slot is requested to detect them). Missing trailing arguments read as undefined and each function
// validates them. Exact-count functions (admission, anchorVolume) keep their own exact checks.
#define ARGS(N) size_t argc = (N) + 1; napi_value argv[(N) + 1] = {}; \
  if (FI("args") || napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) return ThrowCode(env, "ERR_NAPI", "arguments unreadable"); \
  if (argc > (N)) return ThrowCode(env, "ERR_ARG", "too many arguments (at most " #N ")"); \
  Err e;
// WP-N1-R4: no C++ exception crosses the N-API boundary. Every exported function is registered as Guarded<F>.
// Locally owned resources were already freed by their guards during unwinding; a hold created but not yet returned is
// unreachable and is closed by its finalizer (counted in holdsFinalizedWithoutRelease). Admission has its own catch that
// also releases the chain. g_nativeEscapes counts exceptions that reached this last-resort barrier.
template <napi_value (*F)(napi_env, napi_callback_info)>
static napi_value Guarded(napi_env env, napi_callback_info info) {
  try { return F(env, info); }
  catch (...) { g_nativeEscapes++; ClearPending(env); napi_throw_error(env, "ERR_NATIVE", "native exception in an addon entry point"); return nullptr; }
}

// ---------------------------------------------------------------- admission input contract (WP-N1-R3)
// WP-N1-R2 parsed a JavaScript options OBJECT at this boundary. The independent review (REJECT, d2f4b5a) showed that
// object parsing is not deterministic here: a Proxy can answer own-presence and has-presence differently,
// napi_has_element searches the prototype chain (a hole can inherit a value), symbol keys were skipped, and the
// plain-object test accepted a Date. Each fix would extend a permissive parser once more. WP-N1-R3 instead REMOVES
// objects from the native admission boundary (management direction 2026-12-10: a small deterministic contract):
//  - every admission argument is a JavaScript PRIMITIVE: a string, a number or null. Reading a primitive runs no user
//    code, so there is no getter, trap, prototype, hole or symbol to reason about;
//  - the argument COUNT is exact: a missing or an extra argument refuses. `undefined` is never accepted;
//  - lists are single strings: the enrollment chain is the identities joined by '|' (each exactly as this addon
//    produces it: 8 hex digits ':' 16 hex digits); principals are 'self' or SID strings joined by '|';
//  - the object-taking form used by application code lives in JavaScript (addon/lib/admission.cjs). It is a
//    cooperative convenience that produces these primitives; it is NOT the boundary.
// Operational: admitTrusted(path, leafMode, chain, volume, policyFrom, principals)      exactly 6 arguments, all required
// Diagnostic:  admitPath(path, leafMode, chain|null, volume|null, allowFs|null, policyFrom|null, principals|null,
//              aclFrom|null)  exactly 8 arguments; null = that check is not requested; policyFrom and principals are
//              both null or both given. leafMode is always required.
// anchorVolume(spec, volume|null, allowFs|null)   exactly 3 arguments.
// Every argument is validated BEFORE anything is opened, so an input refusal never holds anything.
// NOT claimed: protection against deliberately hostile in-process JavaScript (it can call the addon with any values
// it likes); principal coverage beyond the listed principals at check time (see EffectiveInternal).
// (ClearPending is defined with the error helpers.)
// A component index: a JavaScript number that is a finite integer in [0, maxInclusive]. Anything else is refused.
static bool GetIndex(napi_env env, napi_value v, size_t maxInclusive, int* out) {
  napi_valuetype t; if (!v || napi_typeof(env, v, &t) != napi_ok || t != napi_number) return false;
  double d = 0; if (napi_get_value_double(env, v, &d) != napi_ok) return false;
  if (!(d >= 0) || d > (double)maxInclusive || d != (double)(long long)d) return false; // NaN fails !(d >= 0)
  *out = (int)d; return true;
}
// 1 = a valid value, 0 = null (only where nullable), -1 = anything else (undefined, wrong type, unreadable).
static int ArgStr(napi_env env, napi_value v, bool nullable, std::wstring* out) {
  napi_valuetype t; if (!v || napi_typeof(env, v, &t) != napi_ok) return -1;
  if (t == napi_null) return nullable ? 0 : -1;
  if (t != napi_string) return -1;
  return GetStr(env, v, *out) ? 1 : -1;
}
static int ArgIndex(napi_env env, napi_value v, bool nullable, size_t maxInclusive, int* out) {
  napi_valuetype t; if (!v || napi_typeof(env, v, &t) != napi_ok) return -1;
  if (t == napi_null) return nullable ? 0 : -1;
  return GetIndex(env, v, maxInclusive, out) ? 1 : -1;
}
static std::vector<std::wstring> SplitBar(const std::wstring& s) {
  std::vector<std::wstring> r; std::wstring c;
  for (wchar_t ch : s) { if (ch == L'|') { r.push_back(c); c.clear(); } else c += ch; }
  r.push_back(c); return r;
}
static bool ValidIdentity(const std::wstring& s) {
  if (s.size() != 25 || s[8] != L':') return false;
  for (size_t i = 0; i < s.size(); i++) { if (i == 8) continue; wchar_t c = s[i]; if (!((c >= L'0' && c <= L'9') || (c >= L'A' && c <= L'F'))) return false; }
  return true;
}
static bool ValidVolumeGuidPath(const std::wstring& v) {
  // \\?\Volume{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}\  (49 characters)
  if (v.size() != 49 || v.rfind(L"\\\\?\\Volume{", 0) != 0 || v[47] != L'}' || v[48] != L'\\') return false;
  for (size_t i = 11; i < 47; i++) { wchar_t c = v[i]; bool dash = (i == 19 || i == 24 || i == 29 || i == 34); if (dash ? c != L'-' : !iswxdigit(c)) return false; }
  return true;
}
static bool ValidFsName(const std::wstring& s) {
  if (s.empty() || s.size() > 32) return false;
  for (wchar_t c : s) if (!((c >= L'0' && c <= L'9') || (c >= L'A' && c <= L'Z') || (c >= L'a' && c <= L'z'))) return false;
  return true;
}
static bool AsciiName(const std::wstring& w, std::string* out) {
  out->clear(); for (wchar_t c : w) { if (c < 0x20 || c > 0x7E) return false; out->push_back((char)c); } return true;
}
static napi_value AnchorVolume(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3] = {}; Err e;
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) return ThrowCode(env, "ERR_NAPI", "arguments unreadable");
  if (argc != 3) return ThrowCode(env, "ERR_ARG", "anchorVolume(spec, volume|null, allowFs|null): exactly 3 arguments");
  std::wstring spec, vol, fsName; int vs, fss;
  if (ArgStr(env, argv[0], false, &spec) != 1) return ThrowCode(env, "ERR_ARG", "anchor spec must be a string");
  if ((vs = ArgStr(env, argv[1], true, &vol)) < 0 || (vs == 1 && !ValidVolumeGuidPath(vol))) return ThrowCode(env, "ERR_ARG", "volume must be null or a volume GUID path \\\\?\\Volume{GUID}\\");
  if ((fss = ArgStr(env, argv[2], true, &fsName)) < 0 || (fss == 1 && !ValidFsName(fsName))) return ThrowCode(env, "ERR_ARG", "allowFs must be null or a filesystem name");
  napi_value out = nullptr; if (!AnchorInternal(env, spec, fss == 1 ? fsName : std::wstring(L"NTFS"), vs == 1 ? &vol : nullptr, &out, &e)) return ThrowErr(env, e); return out;
}
// Internal (non-admission) option records, e.g. openChild(parent, name, mode, { expectIdentity, ownerTag }).
// undefined or an absent argument = no options. Otherwise the value must be an object whose prototype is the realm's
// Object.prototype or null, whose own keys (symbols included) are all in the allowed set, and for which own-presence
// and has-presence AGREE for every allowed key (a disagreement — e.g. a Proxy — refuses). A present key whose value is
// undefined refuses. Each value is read once. Cooperative-coding level: hostile in-process JS is not a boundary.
struct Rec { std::vector<std::pair<std::string, napi_value>> kv; napi_value get(const char* k) const { for (auto& p : kv) if (p.first == k) return p.second; return nullptr; } };
static bool ReadRecord(napi_env env, napi_value v, bool present, std::initializer_list<const char*> allowed, Rec* r, Err* e, const char* what) {
  std::string w(what);
  napi_valuetype t; if (!present || !v || (napi_typeof(env, v, &t) == napi_ok && t == napi_undefined)) return true;
  if (napi_typeof(env, v, &t) != napi_ok || t != napi_object) return Fail(e, "ERR_ARG", w + ": options must be an object");
  bool arr = false; if (napi_is_array(env, v, &arr) != napi_ok || arr) { ClearPending(env); return Fail(e, "ERR_ARG", w + ": options must not be an array"); }
  napi_value g, oc, op, proto; bool eq = false; napi_valuetype pt;
  if (napi_get_global(env, &g) != napi_ok || napi_get_named_property(env, g, "Object", &oc) != napi_ok || napi_get_named_property(env, oc, "prototype", &op) != napi_ok
      || napi_get_prototype(env, v, &proto) != napi_ok || napi_typeof(env, proto, &pt) != napi_ok) { ClearPending(env); return Fail(e, "ERR_ARG", w + ": options prototype unreadable"); }
  if (pt != napi_null && (napi_strict_equals(env, proto, op, &eq) != napi_ok || !eq)) return Fail(e, "ERR_ARG", w + ": options must be a plain object (prototype Object.prototype or null)");
  napi_value names; uint32_t n = 0;
  if (napi_get_all_property_names(env, v, napi_key_own_only, napi_key_all_properties, napi_key_numbers_to_strings, &names) != napi_ok || napi_get_array_length(env, names, &n) != napi_ok) { ClearPending(env); return Fail(e, "ERR_ARG", w + ": keys unreadable"); }
  for (uint32_t i = 0; i < n; i++) {
    napi_value k; napi_valuetype kt; std::string ks;
    if (napi_get_element(env, names, i, &k) != napi_ok || napi_typeof(env, k, &kt) != napi_ok) { ClearPending(env); return Fail(e, "ERR_ARG", w + ": key unreadable"); }
    if (kt != napi_string || !GetU8(env, k, ks)) return Fail(e, "ERR_ARG", w + ": symbol or non-string keys are not permitted");
    bool ok = false; for (const char* a : allowed) if (ks == a) ok = true;
    if (!ok) return Fail(e, "ERR_ARG", w + ": option '" + ks + "' is unknown or not permitted here");
  }
  for (const char* a : allowed) {
    napi_value key; bool own = false, any = false;
    if (napi_create_string_utf8(env, a, NAPI_AUTO_LENGTH, &key) != napi_ok || napi_has_own_property(env, v, key, &own) != napi_ok || napi_has_property(env, v, key, &any) != napi_ok) { ClearPending(env); return Fail(e, "ERR_ARG", w + ": option '" + a + "' unreadable"); }
    if (own != any) return Fail(e, "ERR_ARG", w + ": option '" + a + "' is inherited or reported inconsistently");
    if (!own) continue;
    napi_value val; napi_valuetype vt;
    if (napi_get_property(env, v, key, &val) != napi_ok || napi_typeof(env, val, &vt) != napi_ok) { ClearPending(env); return Fail(e, "ERR_ARG", w + ": option '" + a + "' unreadable"); }
    if (vt == napi_undefined) return Fail(e, "ERR_ARG", w + ": option '" + a + "' is present but undefined");
    r->kv.push_back({ a, val });
  }
  return true;
}
static napi_value OpenChild(napi_env env, napi_callback_info info) {
  ARGS(4) Hold* p = GetHold(env, argv[0], &e); if (!p) return ThrowErr(env, e);
  std::wstring name; std::string mode; if (!GetStr(env, argv[1], name) || !GetU8(env, argv[2], mode)) return ThrowCode(env, "ERR_ARG", "openChild(parent, name, mode, opts?)");
  const Mode* m = FindMode(mode); if (!m) return ThrowCode(env, "ERR_ARG", "unknown mode " + mode);
  Rec o; if (!ReadRecord(env, argv[3], argc >= 4, { "expectIdentity", "ownerTag" }, &o, &e, "openChild")) return ThrowErr(env, e);
  std::wstring expect; std::string tag; napi_value ev = o.get("expectIdentity"), tv = o.get("ownerTag");
  if (ev && !GetStr(env, ev, expect)) return ThrowCode(env, "ERR_ARG", "expectIdentity must be a string");
  if (tv && !GetU8(env, tv, tag)) return ThrowCode(env, "ERR_ARG", "ownerTag must be a string");
  napi_value out = nullptr; if (!OpenChildInternal(env, argv[0], p, name, m, ev ? &expect : nullptr, false, &out, &e, tv ? &tag : nullptr)) return ThrowErr(env, e); return out;
}
// ownerTag(hold) -> string | null: the creation-time owner tag of a HELD object, read through its own handle.
static napi_value OwnerTagFn(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  std::string tag; LONG st = 0; int r = ReadOwnerTag(x->h, &tag, &st);
  if (r < 0) { Fail(&e, "ERR_EA", "extended attribute query", NtToWin32(st), st); return ThrowErr(env, e); }
  B b(env, "tag-napi"); return Built(env, b, r == 0 ? b.null() : b.s8(tag), "owner tag");
}
// Releases every hold in reverse acquisition order and RETURNS the number of releases that reported an error
// (a refused release, or a CloseHandle failure: see ReleaseHold). It never stops early.
static int ReleaseChain(napi_env env, std::vector<napi_value>& vals) {
  int failures = 0;
  for (size_t i = vals.size(); i-- > 0;) { Err e; Hold* x = GetHold(env, vals[i], &e); if (!x) { failures++; continue; } if (!ReleaseHold(env, x, &e)) failures++; }
  return failures;
}
static bool EffectiveInternal(Hold* x, const std::wstring& principal, ACCESS_MASK* granted, DWORD* accessErr, std::vector<std::wstring>* groups, Err* e, bool* groupsReadable = nullptr);
// Authz reply classification (M4 review P1): with MAXIMUM_ALLOWED, ERROR_SUCCESS means "mask is what is granted";
// ERROR_ACCESS_DENIED with an empty mask means "nothing granted" (a trusted outcome for a write check). Every other
// reply (including ACCESS_DENIED with a non-empty mask) is indeterminate and refuses: 0 = use mask, 1 = refuse.
static int ClassifyAuthzReply(DWORD aerr, ACCESS_MASK mask) {
  if (aerr == ERROR_SUCCESS) return 0;
  if (aerr == ERROR_ACCESS_DENIED && mask == 0) return 0;
  return 1;
}
static napi_value ClassifyAuthzReplyFn(napi_env env, napi_callback_info info) {
  ARGS(2) uint32_t a = 0, m = 0;
  if (napi_get_value_uint32(env, argv[0], &a) != napi_ok || napi_get_value_uint32(env, argv[1], &m) != napi_ok) return ThrowCode(env, "ERR_ARG", "(error, mask) required");
  B b(env, "classify-napi"); return Built(env, b, b.s8(ClassifyAuthzReply(a, m) == 0 ? "use-mask" : "refuse"), "classification");
}
// Refusal after acquisition: release everything acquired so far, report release failures in the error, throw.
static napi_value RefuseHeld(napi_env env, std::vector<napi_value>& vals, Err& e) {
  int rf = ReleaseChain(env, vals);
  if (rf) e.msg += " (" + std::to_string(rf) + " release(s) reported an error)";
  return ThrowErr(env, e);
}
static napi_value AdmitCore(napi_env env, napi_callback_info info, bool trusted) {
  const size_t NA = trusted ? 6 : 8;
  size_t argc = 8; napi_value argv[8] = {}; Err e;
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok) return ThrowCode(env, "ERR_NAPI", "arguments unreadable");
  if (argc != NA) return ThrowCode(env, "ERR_ARG", trusted ? "admitTrusted(path, leafMode, chain, volume, policyFrom, principals): exactly 6 arguments"
                                                           : "admitPath(path, leafMode, chain|null, volume|null, allowFs|null, policyFrom|null, principals|null, aclFrom|null): exactly 8 arguments");
  std::wstring req, lmW; std::string leafMode;
  if (ArgStr(env, argv[0], false, &req) != 1) return ThrowCode(env, "ERR_ARG", "path must be a string");
  if (ArgStr(env, argv[1], false, &lmW) != 1 || !AsciiName(lmW, &leafMode)) return ThrowCode(env, "ERR_ARG", "leafMode must be a string");
  const Mode* leaf = FindMode(leafMode); if (!leaf || leaf->disp != AZ_FILE_OPEN) return ThrowCode(env, "ERR_ARG", "leafMode must be an open mode");
  if (req.size() < 3 || !iswalpha(req[0]) || req[1] != L':' || req[2] != L'\\' || req.find(L'/') != std::wstring::npos || req.find(L"\\\\") != std::wstring::npos)
    { Fail(&e, "ERR_PATH_SYNTAX", "not an absolute drive path X:\\...", 0, 0, req); return ThrowErr(env, e); }
  std::vector<std::wstring> parts; std::wstring cur;
  for (size_t i = 3; i <= req.size(); i++) { if (i == req.size() || req[i] == L'\\') { if (!cur.empty()) parts.push_back(cur); else if (i != req.size()) { Fail(&e, "ERR_PATH_SYNTAX", "empty component", 0, 0, req); return ThrowErr(env, e); } cur.clear(); } else cur += req[i]; }
  for (auto& p : parts) if (!ValidName(p)) { Fail(&e, "ERR_PATH_SYNTAX", "invalid component", 0, 0, p); return ThrowErr(env, e); }
  const size_t nComp = parts.size() + 1; // the anchor is component 0
  // chain
  std::wstring chainS; std::vector<std::wstring> expect;
  int cs = ArgStr(env, argv[2], !trusted, &chainS);
  if (cs < 0) return ThrowCode(env, "ERR_ARG", trusted ? "chain (the complete enrollment chain, identities joined by '|') is required" : "chain must be null or identities joined by '|'");
  if (cs == 1) {
    expect = SplitBar(chainS);
    for (size_t k = 0; k < expect.size(); k++) if (!ValidIdentity(expect[k])) return ThrowCode(env, "ERR_ARG", "chain element " + std::to_string(k) + " is not an identity (8 hex ':' 16 hex)");
    if (expect.size() != nComp) { Fail(&e, "ERR_LOCATION", "chain has " + std::to_string(expect.size()) + " identities; the path has " + std::to_string(nComp) + " components", 0, 0, req); return ThrowErr(env, e); }
  }
  // volume, filesystem
  std::wstring vol; int vs = ArgStr(env, argv[3], !trusted, &vol);
  if (vs < 0 || (vs == 1 && !ValidVolumeGuidPath(vol))) return ThrowCode(env, "ERR_ARG", trusted ? "volume (a volume GUID path \\\\?\\Volume{GUID}\\) is required" : "volume must be null or a volume GUID path");
  std::wstring allowFs = L"NTFS";
  if (!trusted) { std::wstring f; int fss = ArgStr(env, argv[4], true, &f); if (fss < 0 || (fss == 1 && !ValidFsName(f))) return ThrowCode(env, "ERR_ARG", "allowFs must be null or a filesystem name"); if (fss == 1) allowFs = f; }
  // access policy
  const int fromAt = trusted ? 4 : 5, prAt = trusted ? 5 : 6;
  int accessFrom = -1; int fs_ = ArgIndex(env, argv[fromAt], !trusted, parts.size(), &accessFrom);
  if (fs_ < 0) return ThrowCode(env, "ERR_ARG", "policyFrom must be an integer component index within the path" + std::string(trusted ? " (required)" : " or null"));
  std::wstring prS; int ps_ = ArgStr(env, argv[prAt], !trusted, &prS);
  if (ps_ < 0) return ThrowCode(env, "ERR_ARG", "principals must be 'self' or SIDs joined by '|'" + std::string(trusted ? " (required)" : " or null"));
  if ((fs_ == 1) != (ps_ == 1)) return ThrowCode(env, "ERR_ARG", "policyFrom and principals must both be given or both be null");
  std::vector<std::wstring> principals;
  if (ps_ == 1) {
    principals = SplitBar(prS);
    for (size_t k = 0; k < principals.size(); k++) {
      const std::wstring& ps = principals[k];
      if (ps.empty()) return ThrowCode(env, "ERR_ARG", "principals element " + std::to_string(k) + " is empty");
      if (ps != L"self") { LocalMem g; PSID raw = nullptr; if (!ConvertStringSidToSidW(ps.c_str(), &raw)) return ThrowCode(env, "ERR_ARG", "principals element " + std::to_string(k) + " is not a valid SID"); g.Take(raw); }
    }
  }
  int aclFrom = -1;
  if (!trusted) { int as = ArgIndex(env, argv[7], true, parts.size(), &aclFrom); if (as < 0) return ThrowCode(env, "ERR_ARG", "aclFrom must be null or an integer component index within the path"); }
  // ---- acquisition. Capacities are reserved BEFORE the first acquisition, so no container growth can throw while a
  // hold exists outside `vals`. A C++ exception after acquisition (std::bad_alloc) is caught and releases the chain.
  std::vector<napi_value> vals; std::vector<std::wstring> ids, names; std::vector<napi_value> acls;
  vals.reserve(nComp); ids.reserve(nComp); names.reserve(nComp); acls.assign(nComp, nullptr);
  try {
    napi_value a;
    if (!AnchorInternal(env, req.substr(0, 2), allowFs, vs == 1 ? &vol : nullptr, &a, &e)) return ThrowErr(env, e);
    vals.push_back(a);
    { Err t; Hold* ah = GetHold(env, a, &t); if (!ah) { Fail(&e, "ERR_NAPI", "anchor hold unreadable"); return RefuseHeld(env, vals, e); } ah->chain = true; }
    for (size_t i = 0; i <= parts.size(); i++) {
      if (FI("cpp-alloc")) throw std::bad_alloc();
      Hold* x = GetHold(env, vals.back(), &e); if (!x) return RefuseHeld(env, vals, e);
      if (i > 0) {
        napi_value child; const Mode* m = i == parts.size() ? leaf : FindMode("traverse");
        if (!OpenChildInternal(env, vals.back(), x, parts[i - 1], m, nullptr, true, &child, &e)) { e.msg += " (component " + std::to_string(i) + ")"; return RefuseHeld(env, vals, e); }
        vals.push_back(child); x = GetHold(env, child, &e); if (!x) return RefuseHeld(env, vals, e);
      }
      const std::wstring at = i == 0 ? req.substr(0, 2) : parts[i - 1];
      names.push_back(at); ids.push_back(x->identity);
      if (cs == 1 && expect[i] != x->identity) { Fail(&e, "ERR_LOCATION", "component identity differs from the authorized location", 0, 0, at); return RefuseHeld(env, vals, e); }
      if (aclFrom >= 0 && (int)i >= aclFrom) {
        // DIAGNOSTIC descriptor scan (admitPath only; never on the operational boundary). Not effective access.
        napi_value rep; bool clean = false;
        if (!AclInternal(env, x, &rep, &clean, &e)) return RefuseHeld(env, vals, e);
        acls[i] = rep;
        if (!clean) { Fail(&e, "ERR_UNTRUSTED_ACL", "a component grants write access to an untrusted principal or has an untrusted owner", 0, 0, at); return RefuseHeld(env, vals, e); }
      }
      // From component accessFrom down, each listed principal's EFFECTIVE access (Windows Authz) must include no
      // write-like right. Any Authz failure or indeterminate reply refuses (fail closed).
      if (accessFrom >= 0 && (int)i >= accessFrom) {
        for (const std::wstring& ps : principals) {
          ACCESS_MASK g = 0; DWORD aerr = 0; // WP-N1-R4: admission does not request the diagnostic group list (nullptr)
          if (!EffectiveInternal(x, ps, &g, &aerr, nullptr, &e)) { e.code = "ERR_AUTHZ"; return RefuseHeld(env, vals, e); }
          if (ClassifyAuthzReply(aerr, g) != 0) { Fail(&e, "ERR_AUTHZ", "indeterminate Authz reply " + std::to_string(aerr), aerr, 0, at + L" <- " + ps); return RefuseHeld(env, vals, e); }
          if (g & WRITE_LIKE) { Fail(&e, "ERR_UNTRUSTED_ACCESS", "a listed principal has effective write-like access", 0, 0, at + L" <- " + ps); return RefuseHeld(env, vals, e); }
        }
      }
    }
    // Alias check: the leaf's final path must equal the request (case-insensitive). Every component was opened by its
    // own single name relative to a held parent, so an 8.3 short name anywhere yields a different final path.
    Hold* lh = GetHold(env, vals.back(), &e); if (!lh) return RefuseHeld(env, vals, e);
    std::wstring fp = FinalPath(lh->h, 0); if (fp.rfind(L"\\\\?\\", 0) == 0) fp = fp.substr(4);
    std::wstring a1 = fp, a2 = req; while (a1.size() > 3 && a1.back() == L'\\') a1.pop_back(); while (a2.size() > 3 && a2.back() == L'\\') a2.pop_back();
    if (fp.empty() || _wcsicmp(a1.c_str(), a2.c_str()) != 0) { Fail(&e, "ERR_ALIAS", "final path differs from the requested path", 0, 0, fp); return RefuseHeld(env, vals, e); }
    Hold* ah = GetHold(env, vals[0], &e); if (!ah) return RefuseHeld(env, vals, e);
    std::wstring volName = FinalPath(ah->h, VOLUME_NAME_GUID);
    if (!ValidVolumeGuidPath(volName)) { Fail(&e, "ERR_VOLUME_INFO", "anchor volume name unreadable"); return RefuseHeld(env, vals, e); }
    if (FI("cpp-alloc")) throw std::bad_alloc();
    // ---- result construction: EVERY N-API status is checked (one fault-injection site, "res-napi", counts every
    // call in order, so each intermediate call can be failed individually). Any failure releases the whole chain.
    bool ok = true;
    auto OK = [&](napi_status s) { if (!ok) return false; if (FI("res-napi")) s = napi_generic_failure; if (s != napi_ok) ok = false; return ok; };
    auto STR = [&](const std::wstring& s, napi_value* v) { return OK(napi_create_string_utf16(env, (const char16_t*)s.c_str(), s.size(), v)); };
    napi_value r = nullptr, holds = nullptr, chainArr = nullptr, aclArr = nullptr, sv = nullptr;
    OK(napi_create_object(env, &r)); OK(napi_create_array(env, &holds)); OK(napi_create_array(env, &chainArr)); OK(napi_create_array(env, &aclArr));
    for (uint32_t i = 0; ok && i < vals.size(); i++) OK(napi_set_element(env, holds, i, vals[i]));
    for (uint32_t i = 0; ok && i < nComp; i++) {
      napi_value c = nullptr, nv = nullptr, iv = nullptr;
      OK(napi_create_object(env, &c)); STR(names[i], &nv); STR(ids[i], &iv);
      OK(napi_set_named_property(env, c, "name", nv)); OK(napi_set_named_property(env, c, "identity", iv)); OK(napi_set_element(env, chainArr, i, c));
      if (ok && acls[i]) OK(napi_set_element(env, aclArr, i, acls[i]));
    }
    OK(napi_set_named_property(env, r, "leaf", vals.back())); OK(napi_set_named_property(env, r, "holds", holds));
    OK(napi_set_named_property(env, r, "chain", chainArr));
    STR(a1, &sv); OK(napi_set_named_property(env, r, "canonicalPath", sv));
    OK(napi_set_named_property(env, r, "acl", aclArr));
    STR(volName, &sv); OK(napi_set_named_property(env, r, "volume", sv));
    if (!ok) { ClearPending(env); Fail(&e, "ERR_NAPI", "admission result could not be constructed; every hold was released"); return RefuseHeld(env, vals, e); }
    return r;
  } catch (...) {
    ClearPending(env); Fail(&e, "ERR_NATIVE", "native exception during admission; every hold was released");
    int rf = ReleaseChain(env, vals); if (rf) e.msg += " (" + std::to_string(rf) + " release(s) reported an error)";
    return ThrowErr(env, e);
  }
}
static napi_value AdmitPath(napi_env env, napi_callback_info info) { return AdmitCore(env, info, false); }
static napi_value AdmitTrusted(napi_env env, napi_callback_info info) { return AdmitCore(env, info, true); }
#ifdef ALZABT_FAULT_INJECTION
static napi_value FaultInject(napi_env env, napi_callback_info info) {
  ARGS(2) std::string site; int32_t nth = 0;
  if (!GetU8(env, argv[0], site) || napi_get_value_int32(env, argv[1], &nth) != napi_ok || nth < 0) return ThrowCode(env, "ERR_ARG", "_faultInject(site, nth)");
  g_fiSite = site; g_fiCountdown = nth; napi_value v = nullptr; if (napi_get_undefined(env, &v) != napi_ok) return nullptr; return v;
}
static napi_value FaultFired(napi_env env, napi_callback_info) { int fired = g_fiFired; g_fiFired = 0; g_fiCountdown = 0; B b(env, "faultfired-napi-unused"); return Built(env, b, b.i32(fired), "fault count"); }
#endif

// WP-N1-R4: R3 ignored Query's result and described an uninitialised Info. Now the description is built only from a
// successful query; the release happens regardless (it must not depend on a diagnostic), and an unavailable
// description is REPORTED after the release (ERR_QUERY / ERR_NAPI, message says the hold was released).
static napi_value Release(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  Info f; Err qe; bool described = Query(x->h, &f, &qe);
  B b(env, "describe-napi"); napi_value d = described ? DescribeObj(b, x, f) : nullptr;
  if (!ReleaseHold(env, x, &e)) return ThrowErr(env, e);
  if (!described) { qe.msg += " (the hold WAS released; its description is unavailable)"; return ThrowErr(env, qe); }
  return Built(env, b, d, "description (the hold WAS released)");
}
// Releases a hold and then its chain ancestors (admission chain only) that have no other dependents or pins.
static napi_value ReleaseChainFn(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  Hold* p = x->parent; if (p) p->nrc++; // keep the parent struct alive across the release
  if (!ReleaseHold(env, x, &e) && !x->released) { if (p) Unref(p); return ThrowErr(env, e); }
  uint32_t released = 1;
  while (p) {
    Hold* next = p->parent; if (next) next->nrc++;
    bool ok = !p->released && p->chain && p->dependents == 0 && p->pins == 0;
    if (ok) { Err t; bool r = ReleaseHold(env, p, &t); ok = r || p->released; if (ok) released++; } // a close error still released it
    Unref(p); p = ok ? next : nullptr; if (!ok && next) Unref(next);
  }
  // The releases above already happened; a construction failure here is reported, not undone (stats().closeErrors and
  // liveHolds stay accurate). The return contract is unchanged from R3 (count; a close error does not stop the walk).
  B b(env, "releasechain-napi"); return Built(env, b, b.u32(released), "release count (the releases WERE performed)");
}
static napi_value Describe(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  Info f; if (!Query(x->h, &f, &e)) return ThrowErr(env, e);
  B b(env, "describe-napi"); return Built(env, b, DescribeObj(b, x, f), "description");
}
static napi_value IsHeld(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e, true);
  if (!x && e.code == "ERR_NAPI") return ThrowErr(env, e); // an unreadable payload is not "not held": refuse
  B b(env, "isheld-napi"); return Built(env, b, b.boolean(x && !x->released), "isHeld");
}
static napi_value VolumeInfo(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  wchar_t fs[MAX_PATH + 1] = {}; DWORD serial = 0, maxc = 0, flags = 0;
  if (!GetVolumeInformationByHandleW(x->h, nullptr, 0, &serial, &maxc, &flags, fs, MAX_PATH + 1)) { Fail(&e, "ERR_VOLUME_INFO", "volume information", GetLastError()); return ThrowErr(env, e); }
  std::wstring guid = FinalPath(x->h, VOLUME_NAME_GUID); size_t close = guid.find(L'}');
  std::wstring root = close == std::wstring::npos ? L"" : guid.substr(0, close + 2);
  B b(env, "volinfo-napi"); napi_value o = b.obj(); b.set(o, "fileSystem", b.s16(fs));
  wchar_t s[12]; swprintf(s, 12, L"%08X", serial); b.set(o, "serial", b.s16(s));
  b.set(o, "flags", b.u32(flags));
  b.set(o, "volume", b.s16(root));
  b.set(o, "driveType", b.u32(root.empty() ? 0 : GetDriveTypeW(root.c_str())));
  return Built(env, b, o, "volume information");
}
static napi_value AclReport(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  napi_value o = nullptr; bool clean = false; if (!AclInternal(env, x, &o, &clean, &e)) return ThrowErr(env, e);
  B b(env, "aclreport-napi"); b.set(o, "clean", b.boolean(clean));
  b.set(o, "note", b.s8("DIAGNOSTIC descriptor scan (allow ACEs only); not effective access. Use effectiveAccess()."));
  return Built(env, b, o, "ACL report");
}

// ---------------------------------------------------------------- effective access (Milestone 4, P1)
// Windows Authz evaluates the object's actual security descriptor (owner, group, DACL: every ACE type, deny
// ordering, inheritance as stored on the object) against an access-check context:
//   principal "self"  -> a context built from THIS process's token (real groups, real privileges);
//   principal "S-..." -> a context built from that SID with Authz's own group expansion (AuthzInitializeContextFromSid).
// The SID form is a MODEL of that principal: it is not that account's logon token (no session/logon groups such as
// INTERACTIVE, no privileges, no integrity level). Nothing here changes any ACL, account or setting.
// WP-N1-R4 (N1-EXC): every acquired resource is owned by a guard (declared rm, ctx, sd, sid, tok: destroyed tok, sid,
// sd, ctx, rm — the context before its resource manager). An early return or an exception anywhere (the group vector,
// a SID string, an injected FT) frees exactly what was acquired. Each acquisition has a FAILURE seam (authz-after-*)
// and an EXCEPTION seam (authz-throw-after-*). `groups` is optional (admission passes nullptr: it never needs them);
// when requested and the group list cannot be read, *groupsReadable is false (diagnostic only, never a decision).
static bool EffectiveInternal(Hold* x, const std::wstring& principal, ACCESS_MASK* granted, DWORD* accessErr, std::vector<std::wstring>* groups, Err* e, bool* groupsReadable) {
  if (FI("authz")) return Fail(e, "ERR_AUTHZ", "injected Authz failure");
  AuthzRm rm; AuthzCtx ctx; LocalMem sd; LocalMem sid; Kernel tok; LUID zero = {};
  { AUTHZ_RESOURCE_MANAGER_HANDLE raw = nullptr;
    if (!AuthzInitializeResourceManager(AUTHZ_RM_FLAG_NO_AUDIT, nullptr, nullptr, nullptr, L"alzabt-fs-native", &raw)) return Fail(e, "ERR_AUTHZ", "resource manager", GetLastError());
    rm.Take(raw); }
  if (FI("authz-after-rm")) return Fail(e, "ERR_AUTHZ", "injected failure after the resource manager");
  FT("authz-throw-after-rm");
  if (principal == L"self") {
    { HANDLE raw = nullptr; if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw)) return Fail(e, "ERR_AUTHZ", "process token", GetLastError()); TakeHandle(tok, raw); }
    if (FI("authz-after-token")) return Fail(e, "ERR_AUTHZ", "injected failure after the token");
    FT("authz-throw-after-token");
    { AUTHZ_CLIENT_CONTEXT_HANDLE raw = nullptr; if (!AuthzInitializeContextFromToken(0, tok.v, rm.v, nullptr, zero, nullptr, &raw)) return Fail(e, "ERR_AUTHZ", "context from token", GetLastError()); ctx.Take(raw); }
  } else {
    { PSID raw = nullptr; if (!ConvertStringSidToSidW(principal.c_str(), &raw)) return Fail(e, "ERR_ARG", "invalid SID", GetLastError()); sid.Take(raw); }
    if (FI("authz-after-sid")) return Fail(e, "ERR_AUTHZ", "injected failure after the SID");
    FT("authz-throw-after-sid");
    { AUTHZ_CLIENT_CONTEXT_HANDLE raw = nullptr; if (!AuthzInitializeContextFromSid(0, (PSID)sid.v, rm.v, nullptr, zero, nullptr, &raw)) return Fail(e, "ERR_AUTHZ", "context from SID", GetLastError()); ctx.Take(raw); }
  }
  if (FI("authz-after-ctx")) return Fail(e, "ERR_AUTHZ", "injected failure after the client context");
  FT("authz-throw-after-ctx");
  { PSECURITY_DESCRIPTOR raw = nullptr;
    DWORD r = GetSecurityInfo(x->h, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, nullptr, nullptr, nullptr, nullptr, &raw);
    if (r != ERROR_SUCCESS) return Fail(e, "ERR_ACL", "GetSecurityInfo", r);
    sd.Take(raw); }
  if (FI("authz-after-sd")) return Fail(e, "ERR_AUTHZ", "injected failure after the security descriptor");
  FT("authz-throw-after-sd");
  AUTHZ_ACCESS_REQUEST req = {}; req.DesiredAccess = MAXIMUM_ALLOWED;
  ACCESS_MASK mask = 0; DWORD aerr = 0; AUTHZ_ACCESS_REPLY rep = {}; rep.ResultListLength = 1; rep.GrantedAccessMask = &mask; rep.Error = &aerr;
  if (!AuthzAccessCheck(0, ctx.v, &req, nullptr, (PSECURITY_DESCRIPTOR)sd.v, nullptr, 0, &rep, nullptr)) return Fail(e, "ERR_AUTHZ", "access check", GetLastError());
  *granted = mask; *accessErr = aerr;
  if (FI("authz-reply")) *accessErr = ERROR_PRIVILEGE_NOT_HELD; // live seam: an indeterminate reply reaches admission
  if (groups) {
    bool readable = false; DWORD need = 0;
    AuthzGetInformationFromContext(ctx.v, AuthzContextInfoGroupsSids, 0, &need, nullptr);
    if (need) {
      FT("authz-throw-groups");
      std::vector<BYTE> g(need);
      if (AuthzGetInformationFromContext(ctx.v, AuthzContextInfoGroupsSids, need, &need, g.data())) {
        readable = true; TOKEN_GROUPS* tg = (TOKEN_GROUPS*)g.data();
        for (DWORD i = 0; i < tg->GroupCount; i++) { FT("authz-throw-groupstr"); groups->push_back(SidStr(tg->Groups[i].Sid)); }
      }
    }
    if (groupsReadable) *groupsReadable = readable;
  }
  return true; // guards free sd, sid, tok, ctx, rm (in that order)
}
// effectiveAccess(hold, principal) -> { principal, granted, writeLike, readLike, error, groups, groupsReadable }
static napi_value EffectiveAccess(napi_env env, napi_callback_info info) {
  ARGS(2) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  std::wstring p; if (!GetStr(env, argv[1], p)) return ThrowCode(env, "ERR_ARG", "principal ('self' or a SID string) required");
  ACCESS_MASK g = 0; DWORD aerr = 0; std::vector<std::wstring> groups; bool gr = false;
  if (!EffectiveInternal(x, p, &g, &aerr, &groups, &e, &gr)) return ThrowErr(env, e);
  B b(env, "effective-napi"); napi_value o = b.obj();
  b.set(o, "principal", b.s16(p));
  b.set(o, "granted", b.u32(g));
  b.set(o, "writeLike", b.boolean((g & WRITE_LIKE) != 0));
  b.set(o, "readLike", b.boolean((g & (FILE_READ_DATA | GENERIC_READ)) != 0));
  b.set(o, "error", b.u32(aerr));
  napi_value arr = b.arr(); for (uint32_t i = 0; !b.failed && i < groups.size(); i++) b.put(arr, i, b.s16(groups[i]));
  b.set(o, "groups", arr); b.set(o, "groupsReadable", b.boolean(gr));
  return Built(env, b, o, "effective access");
}
// Lists a HELD directory through its handle (FileIdBothDirectoryInfo): names and identities, no path re-resolution.
static napi_value List(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  if (!IsDirKind(x->kind)) return ThrowCode(env, "ERR_KIND", "not a directory hold");
  B b(env, "list-napi"); napi_value arr = b.arr(); uint32_t n = 0; std::vector<BYTE> buf(64 * 1024); bool first = true;
  for (;;) {
    if (!GetFileInformationByHandleEx(x->h, first ? FileIdBothDirectoryRestartInfo : FileIdBothDirectoryInfo, buf.data(), (DWORD)buf.size())) {
      DWORD w = GetLastError(); if (w == ERROR_NO_MORE_FILES) break; Fail(&e, "ERR_LIST", "directory enumeration", w); return ThrowErr(env, e);
    }
    first = false; BYTE* p = buf.data();
    for (;;) {
      FILE_ID_BOTH_DIR_INFO* d = (FILE_ID_BOTH_DIR_INFO*)p; std::wstring nm(d->FileName, d->FileNameLength / sizeof(wchar_t));
      if (nm != L"." && nm != L"..") {
        napi_value o = b.obj(); b.set(o, "name", b.s16(nm));
        b.set(o, "identity", b.s16(IdOf(x->volume, (DWORD)(d->FileId.QuadPart >> 32), (DWORD)d->FileId.QuadPart)));
        b.set(o, "isDirectory", b.boolean((d->FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0));
        b.set(o, "isReparse", b.boolean((d->FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0));
        b.set(o, "size", b.dbl((double)d->EndOfFile.QuadPart));
        b.set(o, "allocated", b.dbl((double)d->AllocationSize.QuadPart)); // WP-N3-R2
        b.put(arr, n++, o);
        if (b.failed) return Built(env, b, nullptr, "directory listing");
      }
      if (!d->NextEntryOffset) break; p += d->NextEntryOffset;
    }
  }
  return Built(env, b, arr, "directory listing");
}
static bool ReadAt(HANDLE h, unsigned long long off, void* b, DWORD len, DWORD* got) {
  OVERLAPPED o = {}; o.Offset = (DWORD)off; o.OffsetHigh = (DWORD)(off >> 32); return ReadFile(h, b, len, got, &o) || GetLastError() == ERROR_HANDLE_EOF;
}
// readAll(fileHold, maxBytes?) — WP-N1-R4: maxBytes, when given, must be a finite number >= 0 (R3 silently used the
// default for a wrong type); the buffer creation status and pointer are checked (R3 wrote through an unchecked pointer).
static napi_value ReadAll(napi_env env, napi_callback_info info) {
  ARGS(2) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  if (IsDirKind(x->kind)) return ThrowCode(env, "ERR_KIND", "not a file hold");
  double maxd = 1 << 20;
  { napi_valuetype t; if (napi_typeof(env, argv[1], &t) != napi_ok) return ThrowCode(env, "ERR_NAPI", "argument unreadable");
    if (t != napi_undefined && (t != napi_number || napi_get_value_double(env, argv[1], &maxd) != napi_ok || !(maxd >= 0) || maxd > 9007199254740991.0))
      return ThrowCode(env, "ERR_ARG", "readAll(hold, maxBytes?): maxBytes must be a finite number >= 0"); }
  LARGE_INTEGER sz; if (!GetFileSizeEx(x->h, &sz)) { Fail(&e, "ERR_QUERY", "size", GetLastError()); return ThrowErr(env, e); }
  if ((double)sz.QuadPart > maxd) return ThrowCode(env, "ERR_TOO_LARGE", "file larger than the limit");
  void* data = nullptr; napi_value buf = nullptr;
  if (FI("buffer-napi") || napi_create_buffer(env, (size_t)sz.QuadPart, &data, &buf) != napi_ok || (!data && sz.QuadPart > 0)) { ClearPending(env); return ThrowCode(env, "ERR_NAPI", "buffer could not be created"); }
  unsigned long long off = 0; while (off < (unsigned long long)sz.QuadPart) {
    DWORD got = 0; if (!ReadAt(x->h, off, (BYTE*)data + off, (DWORD)(sz.QuadPart - off), &got)) { Fail(&e, "ERR_READ", "read", GetLastError()); return ThrowErr(env, e); }
    if (got == 0) return ThrowCode(env, "ERR_READ", "short read (file shrank)"); off += got;
  }
  return buf;
}
static bool FullWrite(HANDLE h, unsigned long long off, const BYTE* b, size_t len, Err* e) {
  while (len) { OVERLAPPED o = {}; o.Offset = (DWORD)off; o.OffsetHigh = (DWORD)(off >> 32); DWORD put = 0;
    if (!WriteFile(h, b, (DWORD)(len > (1u << 20) ? (1u << 20) : len), &put, &o)) return Fail(e, "ERR_WRITE", "write", GetLastError());
    if (put == 0) return Fail(e, "ERR_WRITE", "write made no progress"); // WP-N1-R4: never loop forever on a zero-byte write
    b += put; len -= put; off += put; }
  return true;
}
// WP-N1-R4: every status checked (R3 ignored napi_is_buffer, napi_get_buffer_info and GetFileSizeEx, and then compared
// an uninitialised size).
static napi_value WriteAll(napi_env env, napi_callback_info info) {
  ARGS(2) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  if (x->kind != K_CREATED_FILE) return ThrowCode(env, "ERR_KIND", "only a created-file hold can be written");
  bool isBuf = false; if (napi_is_buffer(env, argv[1], &isBuf) != napi_ok || !isBuf) return ThrowCode(env, "ERR_ARG", "buffer required");
  void* data = nullptr; size_t len = 0;
  if (FI("buffer-napi") || napi_get_buffer_info(env, argv[1], &data, &len) != napi_ok || (!data && len > 0)) { ClearPending(env); return ThrowCode(env, "ERR_NAPI", "buffer unreadable"); }
  LARGE_INTEGER sz; if (!GetFileSizeEx(x->h, &sz)) { Fail(&e, "ERR_QUERY", "size", GetLastError()); return ThrowErr(env, e); }
  if (sz.QuadPart != 0) return ThrowCode(env, "ERR_NOT_EMPTY", "created file already has content");
  if (FI("write-partial")) { FullWrite(x->h, 0, (const BYTE*)data, len / 2, &e); return ThrowCode(env, "ERR_WRITE", "injected failure after a partial write"); } // WP-N3-R2 test seam
  if (!FullWrite(x->h, 0, (const BYTE*)data, len, &e)) return ThrowErr(env, e);
  if (!FlushFileBuffers(x->h)) { Fail(&e, "ERR_FLUSH", "flush", GetLastError()); return ThrowErr(env, e); }
  B b(env, "write-napi"); return Built(env, b, b.dbl((double)len), "write result (the bytes WERE written and flushed)");
}
// WP-N1-R4: every BCrypt status is checked (R3 ignored BCryptHashData and BCryptFinishHash, so a failed hash step
// would have produced a hash of something else). Any failure refuses (ERR_HASH).
struct Sha { BCRYPT_ALG_HANDLE a = nullptr; BCRYPT_HASH_HANDLE h = nullptr; bool good = true;
  Sha() = default; Sha(const Sha&) = delete; Sha& operator=(const Sha&) = delete;
  bool Init() { if (FI("hash")) return false; return BCryptOpenAlgorithmProvider(&a, BCRYPT_SHA256_ALGORITHM, nullptr, 0) == 0 && BCryptCreateHash(a, &h, nullptr, 0, nullptr, 0, 0) == 0; }
  void Add(const BYTE* b, ULONG n) { if (good && (FI("hash") || BCryptHashData(h, (PUCHAR)b, n, 0) != 0)) good = false; }
  bool Hex(std::string* out) { BYTE d[32]; if (!good || FI("hash") || BCryptFinishHash(h, d, 32, 0) != 0) return false; char s[65]; for (int i = 0; i < 32; i++) snprintf(s + 2 * i, 3, "%02x", d[i]); out->assign(s, 64); return true; }
  ~Sha() { if (h) BCryptDestroyHash(h); if (a) BCryptCloseAlgorithmProvider(a, 0); } };
static napi_value ShaResult(napi_env env, double bytes, const std::string& hex) {
  B b(env, "sha-napi"); napi_value o = b.obj(); b.set(o, "bytes", b.dbl(bytes)); b.set(o, "sha256", b.s8(hex)); return Built(env, b, o, "hash result");
}
// Read-back: SHA-256 of the HELD object's bytes, read through its own handle from offset 0.
static napi_value Sha256(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  if (IsDirKind(x->kind)) return ThrowCode(env, "ERR_KIND", "not a file hold");
  Sha s; if (!s.Init()) return ThrowCode(env, "ERR_HASH", "bcrypt");
  std::vector<BYTE> b(1 << 20); unsigned long long off = 0;
  for (;;) { DWORD got = 0; if (!ReadAt(x->h, off, b.data(), (DWORD)b.size(), &got)) { Fail(&e, "ERR_READ", "read", GetLastError()); return ThrowErr(env, e); } if (!got) break; s.Add(b.data(), got); off += got; }
  std::string hex; if (!s.Hex(&hex)) return ThrowCode(env, "ERR_HASH", "hash computation failed");
  return ShaResult(env, (double)off, hex);
}
// Copies the bytes of a held source into a held created file. The source's size and last-write time are
// compared before and after (ERR_SOURCE_CHANGED). The returned hash is COPY-TIME; read-back is sha256().
static napi_value CopyFrom(napi_env env, napi_callback_info info) {
  ARGS(2) Hold* src = GetHold(env, argv[0], &e); if (!src) return ThrowErr(env, e);
  Hold* dst = GetHold(env, argv[1], &e); if (!dst) return ThrowErr(env, e);
  if (IsDirKind(src->kind) || dst->kind != K_CREATED_FILE) return ThrowCode(env, "ERR_KIND", "copyFrom(fileHold, createdFileHold)");
  Info b1; if (!Query(src->h, &b1, &e)) return ThrowErr(env, e);
  Sha s; if (!s.Init()) return ThrowCode(env, "ERR_HASH", "bcrypt");
  std::vector<BYTE> b(1 << 20); unsigned long long off = 0;
  for (;;) { DWORD got = 0; if (!ReadAt(src->h, off, b.data(), (DWORD)b.size(), &got)) { Fail(&e, "ERR_READ", "read source", GetLastError()); return ThrowErr(env, e); }
    if (!got) break; if (!FullWrite(dst->h, off, b.data(), got, &e)) return ThrowErr(env, e); s.Add(b.data(), got); off += got; }
  if (!FlushFileBuffers(dst->h)) { Fail(&e, "ERR_FLUSH", "flush", GetLastError()); return ThrowErr(env, e); }
  Info b2; if (!Query(src->h, &b2, &e)) return ThrowErr(env, e);
  if (b1.i.nFileSizeLow != b2.i.nFileSizeLow || b1.i.nFileSizeHigh != b2.i.nFileSizeHigh || CompareFileTime(&b1.i.ftLastWriteTime, &b2.i.ftLastWriteTime) != 0)
    return ThrowCode(env, "ERR_SOURCE_CHANGED", "source changed during the copy");
  std::string hex; if (!s.Hex(&hex)) return ThrowCode(env, "ERR_HASH", "hash computation failed");
  return ShaResult(env, (double)off, hex);
}
static bool SetDelete(HANDLE h, Err* e, LONG* stOut) {
  FILE_DISPOSITION_INFO d = { TRUE };
  if (!SetFileInformationByHandle(h, FileDispositionInfo, &d, sizeof d)) { DWORD w = GetLastError(); *stOut = 0; return Fail(e, w == ERROR_DIR_NOT_EMPTY ? "ERR_DIR_NOT_EMPTY" : "ERR_DELETE", "disposition", w); }
  return true;
}
// deleteChild(dirHold, name, { ownerTag, identity? }). Milestone 4 (M3 review P0): the ONLY deletion authority is the
// creation-time owner tag, plus the recorded identity where one exists. The child is opened EXCLUSIVELY (share 0)
// relative to the held directory; tag, identity, kind and links are all checked on that handle and the deletion is
// applied through it. Emptiness is never authority: { emptyOnly } is refused. A directory deletion still fails if
// anything is inside (never recursive).
// WP-N1-R4: the exclusive handle is owned by a guard (refusals and exceptions close it); the FINAL close, which is
// when the delete takes effect, is checked and a failure is reported (ERR_CLOSE: the disposition WAS set).
static napi_value DeleteChild(napi_env env, napi_callback_info info) {
  // WP-N3 (management: continuous-hold deletion authority). Deleting a child by NAME after the creating handle is gone
  // relies on an owner tag (copyable), a recorded identity (observed, not created) or a sidecar observation; none of
  // them proves this protocol created the object. Every such request is refused; uncertain objects are retained and
  // reported (eaRetention.cjs). The M4 implementation below is kept unreachable as history.
  // WP-N3-R3: the arguments are read through the checked ARGS (N3-R2 called napi_get_cb_info unchecked here).
  ARGS(3)
  if (true) return ThrowCode(env, "ERR_NOT_AUTHORIZED", "deletion after loss of continuity is not authorized (WP-N3): retain and report");
  Hold* d = GetHold(env, argv[0], &e); if (!d) return ThrowErr(env, e);
  if (!IsDirKind(d->kind)) return ThrowCode(env, "ERR_KIND", "parent is not a directory hold");
  std::wstring name; if (!GetStr(env, argv[1], name) || !ValidName(name)) return ThrowCode(env, "ERR_NAME", "invalid child name");
  Rec ro; if (!ReadRecord(env, argv[2], argc >= 3, { "emptyOnly", "identity", "ownerTag", "foreignCreation" }, &ro, &e, "deleteChild")) return ThrowErr(env, e);
  if (ro.get("emptyOnly")) return ThrowCode(env, "ERR_ARG", "emptyOnly deletion authority was removed (M3 review P0)");
  std::wstring expect; napi_value iv = ro.get("identity"); bool haveId = iv && GetStr(env, iv, expect);
  if (iv && !haveId) return ThrowCode(env, "ERR_ARG", "identity must be a string");
  std::string tagWant; napi_value tv = ro.get("ownerTag"); bool haveTag = tv && GetU8(env, tv, tagWant) && !tagWant.empty();
  if (tv && !haveTag) return ThrowCode(env, "ERR_ARG", "ownerTag must be a non-empty string");
  // Authority class A2 (contract v3 §7.2): an object created by SQLite (a sidecar) inside our tagged directory cannot
  // carry our tag. It may be deleted only by the identity WE recorded (in a tagged record) while our lease held it, and
  // only if it carries NO owner tag at all (it is SQLite's object, not a stray copy of ours).
  bool foreign = false; { napi_value fv = ro.get("foreignCreation"); if (fv && napi_get_value_bool(env, fv, &foreign) != napi_ok) return ThrowCode(env, "ERR_ARG", "foreignCreation must be a boolean"); }
  if (foreign ? (!haveId || haveTag) : !haveTag)
    return ThrowCode(env, "ERR_ARG", "deleteChild requires { ownerTag, identity? } or { identity, foreignCreation: true }");
  Kernel h;
  { HANDLE raw; LONG st = NtOpenRel(d->h, name, DELETE | FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY | FILE_READ_EA, 0, AZ_FILE_OPEN, 0, &raw);
    if (st != 0) { Fail(&e, OpenCode(st), "exclusive open", NtToWin32(st), st, name); return ThrowErr(env, e); }
    TakeHandle(h, raw); }
  FT("delete-throw-after-open");
  Info f; if (!Query(h.v, &f, &e)) return ThrowErr(env, e);
  bool isDir = (f.i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
  unsigned long long size = ((unsigned long long)f.i.nFileSizeHigh << 32) | f.i.nFileSizeLow;
  std::string tagHave; LONG tst = 0; int tr = ReadOwnerTag(h.v, &tagHave, &tst);
  const char* bad = nullptr;
  if (f.i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) bad = "ERR_REPARSE";
  else if (tr < 0) bad = "ERR_EA";
  else if (foreign && tr != 0) bad = "ERR_OWNER_MISMATCH"; // a tagged object is never a foreign (SQLite) creation
  else if (!foreign && tr == 0) bad = "ERR_NOT_OWNED";      // no creation tag: never ours to delete
  else if (!foreign && tagHave != tagWant) bad = "ERR_OWNER_MISMATCH";
  else if (haveId && expect != f.identity) bad = "ERR_IDENTITY_MISMATCH";
  else if (!isDir && f.i.nNumberOfLinks != 1) bad = "ERR_MULTI_LINK";
  if (bad) { Fail(&e, bad, "refused", 0, tst, name); return ThrowErr(env, e); }
  LONG s2; if (!SetDelete(h.v, &e, &s2)) return ThrowErr(env, e);
  if (!h.Reset()) { g_closeErrors++; return ThrowCode(env, "ERR_CLOSE", "the delete disposition WAS set, but closing the exclusive handle failed"); }
  B b(env, "delete-napi"); napi_value o = b.obj(); b.set(o, "identity", b.s16(f.identity));
  b.set(o, "isDirectory", b.boolean(isDir)); b.set(o, "size", b.dbl((double)size));
  return Built(env, b, o, "deletion result (the object WAS deleted)");
}
// Deletes an owned held object (created file or owned directory) through its own handle, then releases it.
// WP-N1-R4: the release (whose close applies the deletion) is checked; a failed close is reported (ERR_CLOSE).
static napi_value DeleteHeld(napi_env env, napi_callback_info info) {
  ARGS(3) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  if (x->kind != K_CREATED_FILE && x->kind != K_OWNED_DIR) return ThrowCode(env, "ERR_KIND", "only created files and owned directories can be deleted");
  if (!x->created) return ThrowCode(env, "ERR_NOT_CREATED", "this hold did not create the object: no deletion authority (WP-N3)");
  std::wstring expect; if (!GetStr(env, argv[1], expect)) return ThrowCode(env, "ERR_ARG", "expected identity required");
  std::string tagWant; if (!GetU8(env, argv[2], tagWant) || tagWant.empty()) return ThrowCode(env, "ERR_ARG", "ownerTag required (M4: deleteHeld(hold, identity, ownerTag))");
  if (x->dependents > 0 || x->pins > 0) { g_releaseRefused++; return ThrowCode(env, x->pins ? "ERR_PINNED" : "ERR_DEPENDENTS_LIVE", "dependents or pins still live"); }
  Info f; if (!Query(x->h, &f, &e)) return ThrowErr(env, e);
  if (f.identity != expect) return ThrowCode(env, "ERR_IDENTITY_MISMATCH", "identity mismatch");
  { std::string have; LONG tst = 0; int tr = ReadOwnerTag(x->h, &have, &tst);
    if (tr <= 0 || have != tagWant) return ThrowCode(env, tr < 0 ? "ERR_EA" : tr == 0 ? "ERR_NOT_OWNED" : "ERR_OWNER_MISMATCH", "owner tag check failed"); }
  LONG st; if (!SetDelete(x->h, &e, &st)) return ThrowErr(env, e);
  if (!ReleaseHold(env, x, &e)) { e.msg += " (the delete disposition WAS set; the hold is marked released)"; return ThrowErr(env, e); }
  B b(env, "deleteheld-napi"); return Built(env, b, b.boolean(true), "deletion result (the object WAS deleted)");
}
// WP-N3: disposeCreated(hold) — the ONLY deletion authority. The hold must have been returned by the create call that
// created the object and must never have been released (continuous hold since creation). The object is disposed through
// that same handle (no name lookup). A directory must be empty (ERR_DIR_NOT_EMPTY otherwise: retained). Returns the
// identity disposed.
static napi_value DisposeCreated(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  if (!x->created) return ThrowCode(env, "ERR_NOT_CREATED", "this hold did not create the object: no deletion authority");
  if (x->kind != K_CREATED_FILE && x->kind != K_OWNED_DIR) return ThrowCode(env, "ERR_KIND", "only a created file or a created (create-dir) directory can be disposed");
  if (x->dependents > 0 || x->pins > 0) { g_releaseRefused++; return ThrowCode(env, x->pins ? "ERR_PINNED" : "ERR_DEPENDENTS_LIVE", "dependents or pins still live"); }
  Info f; if (!Query(x->h, &f, &e)) return ThrowErr(env, e);
  if (f.identity != x->identity) return ThrowCode(env, "ERR_IDENTITY_MISMATCH", "the held object changed identity");
  if (FI("dispose")) return ThrowCode(env, "ERR_DISPOSE", "injected disposal failure (nothing deleted; the hold is kept)"); // WP-N3-R2 test seam
  LONG st; if (!SetDelete(x->h, &e, &st)) return ThrowErr(env, e);
  // WP-N3-R3: the release (whose close applies the deletion) is checked and a failure reported (ERR_CLOSE).
  std::wstring id = x->identity;
  if (!ReleaseHold(env, x, &e)) { e.msg += " (the delete disposition WAS set; the hold is marked released)"; return ThrowErr(env, e); }
  B b(env, "dispose-napi"); return Built(env, b, b.s16(id), "disposal result (the object WAS disposed)");
}
// WP-N3: free bytes available to this process on the volume of a held object (a measurement, not an authority).
static napi_value FreeSpace(napi_env env, napi_callback_info info) {
  ARGS(1) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  // The volume GUID root is the first 49 characters of the GUID final path. (WP-N3-R2: the comment here used to END with
  // a backslash, which continued it onto the next line and silently removed the length check: MSVC C4010.)
  std::wstring vol = FinalPath(x->h, VOLUME_NAME_GUID);
  if (vol.size() < 49) return ThrowCode(env, "ERR_QUERY", "volume path");
  vol = vol.substr(0, 49);
  ULARGE_INTEGER avail, total, freeAll; if (FI("freespace") || !GetDiskFreeSpaceExW(vol.c_str(), &avail, &total, &freeAll)) return ThrowCode(env, "ERR_QUERY", "GetDiskFreeSpaceEx");
  DWORD spc = 0, bps = 0, fc = 0, tc = 0; double cluster = GetDiskFreeSpaceW(vol.c_str(), &spc, &bps, &fc, &tc) ? (double)spc * bps : 0; // WP-N3-R2 (0 = unknown; callers use 4096)
  // WP-N3-R3: checked builder (N3-R2 built this report with unchecked N-API calls)
  B b(env, "freespace-napi"); napi_value o = b.obj();
  b.set(o, "available", b.dbl((double)avail.QuadPart)); b.set(o, "clusterBytes", b.dbl(cluster)); b.set(o, "total", b.dbl((double)total.QuadPart));
  return Built(env, b, o, "free space");
}
// Non-replacing, handle-relative rename of an owned held object into a held destination directory. The struct
// layout comes from the compiler (no hard-coded offsets). The dependency moves to the destination hold.
// WP-N1-R4: the destination reference is created BEFORE the rename (R3 created it after, unchecked: a failure left a
// child without a reference keeping its new parent alive). After a successful rename the bookkeeping moves at once,
// before anything else can fail; a later description failure is reported as such (the rename WAS done).
static napi_value RenameNoReplace(napi_env env, napi_callback_info info) {
  ARGS(3) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  Hold* d = GetHold(env, argv[1], &e); if (!d) return ThrowErr(env, e);
  if (x->kind != K_CREATED_FILE && x->kind != K_OWNED_DIR) return ThrowCode(env, "ERR_KIND", "only created files and owned directories can be published");
  if (d->kind != K_DEST && d->kind != K_OWNED_DIR) return ThrowCode(env, "ERR_KIND", "destination must be a destination or owned-dir hold");
  std::wstring name; if (!GetStr(env, argv[2], name) || !ValidName(name)) return ThrowCode(env, "ERR_NAME", "invalid name");
  if (x->volume != d->volume) return ThrowCode(env, "ERR_CROSS_VOLUME", "source and destination are on different volumes");
  Info before; if (!Query(x->h, &before, &e)) return ThrowErr(env, e);
  size_t len = FIELD_OFFSET(AzFileRenameInformation, FileName) + name.size() * sizeof(wchar_t);
  std::vector<BYTE> buf(len + sizeof(wchar_t), 0); AzFileRenameInformation* ri = (AzFileRenameInformation*)buf.data();
  ri->ReplaceIfExists = FALSE; ri->RootDirectory = d->h; ri->FileNameLength = (ULONG)(name.size() * sizeof(wchar_t)); memcpy(ri->FileName, name.c_str(), ri->FileNameLength);
  napi_ref newRef = nullptr;
  if (FI("rename-ref") || napi_create_reference(env, argv[1], 1, &newRef) != napi_ok) { ClearPending(env); return ThrowCode(env, "ERR_NAPI", "destination reference could not be created; nothing was renamed"); }
  AzIoStatus io = {}; LONG st = pNtSetInformationFile(x->h, &io, ri, (ULONG)len, AZ_FileRenameInformation);
  if (st != 0) {
    DeleteRef(env, newRef);
    const char* code = st == ST_OBJECT_NAME_COLLISION ? "ERR_COLLISION" : st == ST_NOT_SAME_DEVICE ? "ERR_CROSS_VOLUME" : st == ST_SHARING_VIOLATION ? "ERR_IN_USE" : st == ST_ACCESS_DENIED ? "ERR_ACCESS_DENIED" : "ERR_RENAME";
    Fail(&e, code, "rename", NtToWin32(st), st, name); return ThrowErr(env, e);
  }
  Detach(env, x); x->parent = d; d->dependents++; d->nrc++; x->parentRef = newRef;
  Info after; if (!Query(x->h, &after, &e)) { e.msg += " (the rename WAS done)"; return ThrowErr(env, e); }
  B b(env, "rename-napi"); napi_value o = DescribeObj(b, x, after); b.set(o, "identityUnchanged", b.boolean(after.identity == before.identity));
  return Built(env, b, o, "rename result (the rename WAS done)");
}
// ---------------------------------------------------------------- pins
static void FinalizePin(napi_env env, void* data, void*) {
  Pin* p = (Pin*)data;
  if (!p->done) { p->done = true; g_livePins--; g_pinLeaks++; p->hold->pins--; if (p->holdRef && !g_teardown) DeleteRef(env, p->holdRef); Unref(p->hold); }
  delete p;
}
// pin(hold, label). WP-N1-R4: the label must be a string (R3 ignored a failed read); every N-API step is checked and a
// failure UNDOES the pin before refusing, so a pin the caller never received never protects (or leaks) anything.
static napi_value PinFn(napi_env env, napi_callback_info info) {
  ARGS(2) Hold* x = GetHold(env, argv[0], &e); if (!x) return ThrowErr(env, e);
  std::string label; if (!GetU8(env, argv[1], label)) return ThrowCode(env, "ERR_ARG", "pin(hold, label): label must be a string");
  std::unique_ptr<Pin> up(new Pin()); up->label = label;
  napi_ref holdRef = nullptr;
  if (FI("pin-napi") || napi_create_reference(env, argv[0], 1, &holdRef) != napi_ok) { ClearPending(env); return ThrowCode(env, "ERR_NAPI", "pin could not be created; nothing is pinned"); }
  napi_value ext = nullptr;
  if (FI("pin-napi") || napi_create_external(env, up.get(), FinalizePin, nullptr, &ext) != napi_ok) { DeleteRef(env, holdRef); ClearPending(env); return ThrowCode(env, "ERR_NAPI", "pin could not be created; nothing is pinned"); }
  Pin* p = up.release(); // owned by the external from here: its finalizer deletes it
  p->hold = x; p->holdRef = holdRef; x->pins++; x->nrc++; g_livePins++;
  // A pin is IMMORTAL until unpin(): it holds a strong reference to itself, and through holdRef to its hold (and so to
  // the whole parent chain). Dropping every JS reference to the pin, the hold or the chain cannot end protection while
  // dependent work is registered; the only other end is process exit. Forgetting unpin() is a leak, never a release.
  if (FI("pin-napi") || napi_type_tag_object(env, ext, &TAG_PIN) != napi_ok || FI("pin-napi") || napi_create_reference(env, ext, 1, &p->selfRef) != napi_ok) {
    p->done = true; g_livePins--; x->pins--; DeleteRef(env, p->holdRef); p->holdRef = nullptr; Unref(x);
    if (p->selfRef) { DeleteRef(env, p->selfRef); p->selfRef = nullptr; }
    ClearPending(env); return ThrowCode(env, "ERR_NAPI", "pin could not be created; nothing is pinned");
  }
  return ext;
}
static napi_value Unpin(napi_env env, napi_callback_info info) {
  ARGS(1) bool ok = false; napi_valuetype t;
  if (napi_typeof(env, argv[0], &t) != napi_ok || t != napi_external || napi_check_object_type_tag(env, argv[0], &TAG_PIN, &ok) != napi_ok || !ok) return ThrowCode(env, "ERR_NOT_A_PIN", "argument is not a pin");
  void* v = nullptr; if (FI("unpin-external") || napi_get_value_external(env, argv[0], &v) != napi_ok || !v) return ThrowCode(env, "ERR_NAPI", "pin payload unreadable; nothing was unpinned");
  Pin* p = (Pin*)v;
  if (p->done) return ThrowCode(env, "ERR_RELEASED", "pin already removed");
  long long rd0 = g_refDeleteErrors;
  p->done = true; g_livePins--; p->hold->pins--; DeleteRef(env, p->holdRef); p->holdRef = nullptr; Unref(p->hold);
  if (p->selfRef) { DeleteRef(env, p->selfRef); p->selfRef = nullptr; }
  if (g_refDeleteErrors != rd0) return ThrowCode(env, "ERR_NAPI", "the pin WAS removed, but a reference could not be deleted (counted in refDeleteErrors)");
  napi_value u = nullptr; if (napi_get_undefined(env, &u) != napi_ok) return nullptr; return u;
}
static napi_value Stats(napi_env env, napi_callback_info info) {
  ARGS(0) (void)e;
  B b(env, "stats-napi"); napi_value o = b.obj();
  b.set(o, "liveHolds", b.i64(g_liveHolds));
  b.set(o, "livePins", b.i64(g_livePins));
  b.set(o, "holdsFinalizedWithoutRelease", b.i64(g_holdLeaks));
  b.set(o, "pinsFinalizedWithoutUnpin", b.i64(g_pinLeaks));
  b.set(o, "releaseRefused", b.i64(g_releaseRefused));
  b.set(o, "closeErrors", b.i64(g_closeErrors));
  b.set(o, "refDeleteErrors", b.i64(g_refDeleteErrors));
  b.set(o, "nativeExceptionsAtBoundary", b.i64(g_nativeEscapes));
  // WP-N1-R4: SELF-REPORTED resource counters (see "owned local resources"). Not an independent observation.
  napi_value r = b.obj();
  static const char* NAMES[R_COUNT] = { "authzResourceManagers", "authzContexts", "localAllocations", "transientKernelHandles" };
  for (int k = 0; k < R_COUNT; k++) {
    napi_value one = b.obj(); b.set(one, "live", b.i64(g_resLive[k])); b.set(one, "acquired", b.i64(g_resAcquired[k])); b.set(one, "freeErrors", b.i64(g_resFreeErrors[k]));
    b.set(r, NAMES[k], one);
  }
  b.set(o, "resources", r);
  return Built(env, b, o, "stats");
}
#ifdef ALZABT_FAULT_INJECTION
// Test binary only: observations of the REAL close-failure control (see CloseChecked).
static napi_value FaultStats(napi_env env, napi_callback_info info) {
  ARGS(0) (void)e;
  B b(env, "faultstats-napi"); napi_value o = b.obj();
  b.set(o, "realCloseFailures", b.i64(g_fiRealCloseFailures)); b.set(o, "closeProtectAnomalies", b.i64(g_fiCloseProtectAnomalies));
  return Built(env, b, o, "fault stats");
}
#endif
static void Teardown(void*) { g_teardown = true; }
#define FN(name, fn) { name, 0, Guarded<fn>, 0, 0, 0, napi_default, 0 }
static napi_value Init(napi_env env, napi_value exports) {
  HMODULE nt = GetModuleHandleW(L"ntdll.dll");
  pNtCreateFile = (NtCreateFileFn)GetProcAddress(nt, "NtCreateFile");
  pNtSetInformationFile = (NtSetInformationFileFn)GetProcAddress(nt, "NtSetInformationFile");
  pNtQueryEaFile = (NtQueryEaFileFn)GetProcAddress(nt, "NtQueryEaFile");
  pRtlNtStatusToDosError = (RtlNtStatusToDosErrorFn)GetProcAddress(nt, "RtlNtStatusToDosError");
  if (!pNtCreateFile || !pNtSetInformationFile || !pNtQueryEaFile) { napi_throw_error(env, "ERR_PLATFORM", "ntdll entry points unavailable"); return nullptr; }
  if (napi_add_env_cleanup_hook(env, Teardown, nullptr) != napi_ok) { napi_throw_error(env, "ERR_NAPI", "cleanup hook could not be registered"); return nullptr; }
  // WP-N1-R4: every export runs inside Guarded<> (no C++ exception crosses the boundary).
  napi_property_descriptor d[] = {
    FN("anchorVolume", AnchorVolume), FN("openChild", OpenChild), FN("admitPath", AdmitPath), FN("release", Release),
    FN("releaseChain", ReleaseChainFn), FN("describe", Describe), FN("isHeld", IsHeld), FN("volumeInfo", VolumeInfo),
    FN("aclReport", AclReport), FN("list", List), FN("effectiveAccess", EffectiveAccess), FN("admitTrusted", AdmitTrusted),
#ifdef ALZABT_FAULT_INJECTION
    FN("_faultInject", FaultInject), FN("_faultFired", FaultFired), FN("_faultStats", FaultStats),
#endif
    FN("classifyAuthzReply", ClassifyAuthzReplyFn), FN("readAll", ReadAll), FN("writeAll", WriteAll), FN("sha256", Sha256),
    FN("copyFrom", CopyFrom), FN("deleteChild", DeleteChild), FN("deleteHeld", DeleteHeld),
    FN("disposeCreated", DisposeCreated), FN("freeSpace", FreeSpace), FN("renameNoReplace", RenameNoReplace),
    FN("pin", PinFn), FN("unpin", Unpin), FN("stats", Stats), FN("ownerTag", OwnerTagFn),
  };
  if (napi_define_properties(env, exports, sizeof d / sizeof d[0], d) != napi_ok) { ClearPending(env); napi_throw_error(env, "ERR_NAPI", "exports could not be defined"); return nullptr; }
  B b(env, "init-napi"); b.set(exports, "version", b.s8("alzabt-fs-native m5-n3r3 (synthetic prototype)"));
  if (b.failed) { ClearPending(env); napi_throw_error(env, "ERR_NAPI", "version could not be set"); return nullptr; }
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
