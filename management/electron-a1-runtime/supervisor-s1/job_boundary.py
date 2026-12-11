"""S1-B1: owned Win32 job and creation attributes. Source only; no launcher.
The native backend is not qualified. Tests use injected fake calls exclusively.
The caller must own the three worker stdio handles; this module borrows them.
"""
import ctypes as C
import os

DWORD = C.c_uint32
BOOL = C.c_int32
HANDLE = C.c_void_p
SIZE_T = C.c_size_t
P = C.c_void_p
JOB_FLAGS = 0x00002000 | 0x00000008 | 0x00000400
JOB_LIST = 0x0002000D
HANDLE_LIST = 0x00020002
CREATION_FLAGS = 0x00080000 | 0x00000004 | 0x00000400
STARTF_USESTDHANDLES = 0x100
ERROR_INSUFFICIENT_BUFFER = 122

class BoundaryError(RuntimeError):
    pass

class BasicLimits(C.Structure):
    _fields_ = [('process_time', C.c_int64), ('job_time', C.c_int64),
                ('flags', DWORD), ('min_ws', SIZE_T), ('max_ws', SIZE_T),
                ('active_limit', DWORD), ('affinity', SIZE_T),
                ('priority', DWORD), ('scheduling', DWORD)]

class IoCounters(C.Structure):
    _fields_ = [(x, C.c_uint64) for x in ('reads', 'writes', 'other', 'read_bytes', 'write_bytes', 'other_bytes')]

class ExtendedLimits(C.Structure):
    _fields_ = [('basic', BasicLimits), ('io', IoCounters)] + [(x, SIZE_T) for x in ('process_memory', 'job_memory', 'peak_process', 'peak_job')]

class StartupInfo(C.Structure):
    _fields_ = [('cb', DWORD), ('reserved', P), ('desktop', C.c_wchar_p), ('title', P)] + [(x, DWORD) for x in ('x','y','x_size','y_size','x_count','y_count','fill','flags')] + [('show', C.c_uint16), ('reserved2_size', C.c_uint16), ('reserved2', P), ('stdin', HANDLE), ('stdout', HANDLE), ('stderr', HANDLE)]

class StartupInfoEx(C.Structure):
    _fields_ = [('startup', StartupInfo), ('attributes', P)]

class VersionInfo(C.Structure):
    # WCHAR is 16 bits on Windows, not the host-dependent ctypes wchar size.
    _fields_ = [('size', DWORD), ('major', DWORD), ('minor', DWORD), ('build', DWORD), ('platform', DWORD), ('csd', C.c_uint16 * 128)]

class NativeApi:
    """No process creation, token mutation, privilege elevation or CLI in B1."""
    def __init__(self):
        if os.name != 'nt' or C.sizeof(HANDLE) != 8:
            raise BoundaryError('PLATFORM_UNQUALIFIED')
        k = C.WinDLL('kernel32', use_last_error=True)
        n = C.WinDLL('ntdll')
        self.rtl = n.RtlGetVersion
        self.rtl.argtypes = [C.POINTER(VersionInfo)]
        self.rtl.restype = C.c_int32
        self.create = self._bind(k.CreateJobObjectW, [P, C.c_wchar_p], HANDLE)
        self.set_info = self._bind(k.SetInformationJobObject, [HANDLE, C.c_int, P, DWORD], BOOL)
        self.query = self._bind(k.QueryInformationJobObject, [HANDLE, C.c_int, P, DWORD, C.POINTER(DWORD)], BOOL)
        self.handle_info = self._bind(k.GetHandleInformation, [HANDLE, C.POINTER(DWORD)], BOOL)
        self.init = self._bind(k.InitializeProcThreadAttributeList, [P, DWORD, DWORD, C.POINTER(SIZE_T)], BOOL)
        self.update = self._bind(k.UpdateProcThreadAttribute, [P, DWORD, SIZE_T, P, SIZE_T, P, C.POINTER(SIZE_T)], BOOL)
        self.delete = self._bind(k.DeleteProcThreadAttributeList, [P], None)
        self.close_handle = self._bind(k.CloseHandle, [HANDLE], BOOL)
    @staticmethod
    def _bind(f, args, ret):
        f.argtypes, f.restype = args, ret
        return f
    @staticmethod
    def check(ok, reason):
        if not ok:
            raise BoundaryError(f'{reason}:WIN32:{C.get_last_error()}')
    def os_build(self):
        v = VersionInfo(); v.size = C.sizeof(v)
        if self.rtl(C.byref(v)) != 0 or v.major < 10:
            raise BoundaryError('PLATFORM_UNQUALIFIED')
        return v.build
    def create_job(self):
        h = self.create(None, None)
        self.check(h, 'JOB_CREATE')
        return h
    def set_limits(self, job, flags, count):
        value = ExtendedLimits(); value.basic.flags = flags; value.basic.active_limit = count
        self.check(self.set_info(job, 9, C.byref(value), C.sizeof(value)), 'JOB_SET_LIMITS')
    def read_limits(self, job):
        value = ExtendedLimits(); returned = DWORD()
        self.check(self.query(job, 9, C.byref(value), C.sizeof(value), C.byref(returned)), 'JOB_QUERY_LIMITS')
        if returned.value != C.sizeof(value):
            raise BoundaryError('JOB_QUERY_SIZE')
        return value.basic.flags, value.basic.active_limit
    def inheritable(self, handle):
        flags = DWORD()
        self.check(self.handle_info(handle, C.byref(flags)), 'HANDLE_QUERY')
        return bool(flags.value & 1)
    def allocate_attributes(self, count):
        size = SIZE_T()
        C.set_last_error(0)
        result = self.init(None, count, 0, C.byref(size))
        if result or C.get_last_error() != ERROR_INSUFFICIENT_BUFFER or not 0 < size.value <= 1024 * 1024:
            raise BoundaryError('ATTRIBUTE_SIZE')
        # Pointer-aligned backing allocation; retain it for the entire list lifetime.
        backing = (SIZE_T * ((size.value + C.sizeof(SIZE_T) - 1) // C.sizeof(SIZE_T)))()
        self.check(self.init(C.cast(backing, P), count, 0, C.byref(size)), 'ATTRIBUTE_INIT')
        return backing
    def add_attribute(self, backing, key, values):
        self.check(self.update(C.cast(backing, P), 0, key, C.cast(values, P), C.sizeof(values), None, None), 'ATTRIBUTE_UPDATE')
    def delete_attributes(self, backing):
        self.delete(C.cast(backing, P))
    def close_job(self, handle):
        self.check(self.close_handle(handle), 'JOB_CLOSE')

class JobBoundary:
    """Single-use owner of a job and a pinned two-attribute STARTUPINFOEX.
    No start/resume methods. A future authorized launcher must consume these
    attributes with the independently verified token, pipe and image policies.
    """
    def __init__(self, api, min_build, active_limit):
        if type(min_build) is not int or min_build < 10240 or type(active_limit) is not int or not 1 <= active_limit <= 256:
            raise BoundaryError('JOB_POLICY_INPUT')
        self._api = api; self._job = None; self._backing = None
        self._arrays = []; self._startup = None; self._used = False
        if api.os_build() < min_build:
            raise BoundaryError('PLATFORM_UNQUALIFIED')
        self._job = api.create_job()
        try:
            api.set_limits(self._job, JOB_FLAGS, active_limit)
            if api.read_limits(self._job) != (JOB_FLAGS, active_limit) or api.inheritable(self._job):
                raise BoundaryError('JOB_POLICY')
            # Exercise support before reservation, not a guarantee of launch behavior.
            probe = api.allocate_attributes(1)
            try:
                handles = (HANDLE * 1)(self._job)
                api.add_attribute(probe, JOB_LIST, handles)
            finally:
                api.delete_attributes(probe)
        except BaseException:
            self.close()
            raise
    def build_startup(self, stdin, stdout, stderr):
        if self._used or self._job is None:
            raise BoundaryError('BOUNDARY_SINGLE_USE')
        self._used = True
        try:
            handles = (stdin, stdout, stderr)
            if any(type(h) is not int or not 0 < h < (1 << 63) for h in handles) or len(set(handles)) != 3 or self._job in handles:
                raise BoundaryError('STDIO_HANDLE_LIST')
            if not all(self._api.inheritable(h) for h in handles) or self._api.inheritable(self._job):
                raise BoundaryError('HANDLE_INHERITANCE')
            self._backing = self._api.allocate_attributes(2)
            self._arrays = [(HANDLE * 1)(self._job), (HANDLE * 3)(*handles)]
            self._api.add_attribute(self._backing, JOB_LIST, self._arrays[0])
            self._api.add_attribute(self._backing, HANDLE_LIST, self._arrays[1])
            si = StartupInfoEx()
            si.startup.cb = C.sizeof(si)
            si.startup.desktop = 'winsta0\\default'
            si.startup.flags = STARTF_USESTDHANDLES
            si.startup.stdin, si.startup.stdout, si.startup.stderr = handles
            si.attributes = C.cast(self._backing, P)
            self._startup = si
            return si
        except BaseException:
            self.close()
            raise
    def close(self):
        # Always attempt job close even if deleting the attribute list fails.
        errors = []
        if self._backing is not None:
            try:
                self._api.delete_attributes(self._backing)
            except BaseException as e:
                errors.append(e)
            else:
                self._backing = None; self._arrays = []; self._startup = None
        if self._job is not None:
            try:
                self._api.close_job(self._job)
            except BaseException as e:
                errors.append(e)
            else:
                self._job = None
        if errors:
            raise BoundaryError('BOUNDARY_CLEANUP_UNCONFIRMED') from errors[0]
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        self.close()
