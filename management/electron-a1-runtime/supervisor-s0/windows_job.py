"""Windows-only, fixture-only Job Object adapter. Source not qualified on Windows.
No arbitrary executable/arguments; no runtime launch interface. Current account only.
No inheritance of supervisor handles, no breakaway flags. No module mapping or ACL claim.
"""
import os, sys, ctypes as C, subprocess
from pathlib import Path
from lifecycle import Observation

MODES=frozenset(('ok','nonzero','slow','child'))

class WindowsJob:
    def __init__(self, mode):
        if os.name!='nt': raise OSError('WINDOWS_REQUIRED')
        if mode not in MODES: raise ValueError('FIXTURE_MODE')
        from ctypes import wintypes as W
        self.W=W; self.k=C.WinDLL('kernel32',use_last_error=True)
        self.job=None; self.process=None; self.thread=None; self.assigned=False; self.mode=mode
        # The launcher runs only the fixed local Python fixture, with isolated imports.
        self.exe=str(Path(sys.executable).resolve(strict=True))
        self.fixture=str(Path(__file__).with_name('fixture.py').resolve(strict=True))
        self._bind()
    def _bind(self):
        W=self.W; k=self.k; P=C.c_void_p; H=W.HANDLE; D=W.DWORD; B=W.BOOL; S=C.c_size_t
        class BASIC_LIMIT(C.Structure):
            _fields_=[('PerProcessUserTimeLimit',C.c_longlong),('PerJobUserTimeLimit',C.c_longlong),('LimitFlags',D),('MinimumWorkingSetSize',S),('MaximumWorkingSetSize',S),('ActiveProcessLimit',D),('Affinity',S),('PriorityClass',D),('SchedulingClass',D)]
        class IO(C.Structure):
            _fields_=[(n,C.c_ulonglong) for n in ('ReadOperationCount','WriteOperationCount','OtherOperationCount','ReadTransferCount','WriteTransferCount','OtherTransferCount')]
        class LIMIT(C.Structure):
            _fields_=[('BasicLimitInformation',BASIC_LIMIT),('IoInfo',IO),('ProcessMemoryLimit',S),('JobMemoryLimit',S),('PeakProcessMemoryUsed',S),('PeakJobMemoryUsed',S)]
        class ACCOUNTING(C.Structure):
            _fields_=[(n,C.c_longlong) for n in ('TotalUserTime','TotalKernelTime','ThisPeriodTotalUserTime','ThisPeriodTotalKernelTime')]+[(n,D) for n in ('TotalPageFaultCount','TotalProcesses','ActiveProcesses','TotalTerminatedProcesses')]
        class STARTUP(C.Structure):
            _fields_=[('cb',D),('lpReserved',W.LPWSTR),('lpDesktop',W.LPWSTR),('lpTitle',W.LPWSTR)]+[(n,D) for n in ('dwX','dwY','dwXSize','dwYSize','dwXCountChars','dwYCountChars','dwFillAttribute','dwFlags')]+[('wShowWindow',W.WORD),('cbReserved2',W.WORD),('lpReserved2',P),('hStdInput',H),('hStdOutput',H),('hStdError',H)]
        class PROCESS(C.Structure):
            _fields_=[('hProcess',H),('hThread',H),('dwProcessId',D),('dwThreadId',D)]
        self.LIMIT=LIMIT; self.ACCOUNTING=ACCOUNTING; self.STARTUP=STARTUP; self.PROCESS=PROCESS
        def bind(name,args,ret):
            f=getattr(k,name); f.argtypes=args; f.restype=ret
        bind('CreateJobObjectW',[P,W.LPCWSTR],H)
        bind('SetInformationJobObject',[H,C.c_int,P,D],B)
        bind('QueryInformationJobObject',[H,C.c_int,P,D,P],B)
        bind('CreateProcessW',[W.LPCWSTR,W.LPWSTR,P,P,B,D,P,W.LPCWSTR,C.POINTER(STARTUP),C.POINTER(PROCESS)],B)
        bind('AssignProcessToJobObject',[H,H],B)
        bind('IsProcessInJob',[H,H,C.POINTER(B)],B)
        bind('ResumeThread',[H],D)
        bind('WaitForSingleObject',[H,D],D)
        bind('GetExitCodeProcess',[H,C.POINTER(D)],B)
        bind('GetProcessTimes',[H,C.POINTER(W.FILETIME),C.POINTER(W.FILETIME),C.POINTER(W.FILETIME),C.POINTER(W.FILETIME)],B)
        bind('TerminateJobObject',[H,W.UINT],B)
        bind('TerminateProcess',[H,W.UINT],B)
        bind('CloseHandle',[H],B)
    @staticmethod
    def _ok(value):
        if not value: raise C.WinError(C.get_last_error())
    def open_job(self):
        self.job=self.k.CreateJobObjectW(None,None); self._ok(self.job)
        l=self.LIMIT(); l.BasicLimitInformation.LimitFlags=0x2000|0x8 # KILL_ON_JOB_CLOSE | ACTIVE_PROCESS
        l.BasicLimitInformation.ActiveProcessLimit=4
        self._ok(self.k.SetInformationJobObject(self.job,9,C.byref(l),C.sizeof(l)))
        observed=self.LIMIT(); self._ok(self.k.QueryInformationJobObject(self.job,9,C.byref(observed),C.sizeof(observed),None))
        if observed.BasicLimitInformation.LimitFlags!=l.BasicLimitInformation.LimitFlags or observed.BasicLimitInformation.ActiveProcessLimit!=4: raise RuntimeError('JOB_POLICY')
    def create_suspended(self):
        si=self.STARTUP(); si.cb=C.sizeof(si); pi=self.PROCESS()
        cmd=C.create_unicode_buffer(subprocess.list2cmdline([self.exe,'-I',self.fixture,self.mode]))
        # CREATE_SUSPENDED | CREATE_NO_WINDOW; no inherited supervisor handles.
        self._ok(self.k.CreateProcessW(self.exe,cmd,None,None,False,0x4|0x08000000,None,str(Path(self.fixture).parent),C.byref(si),C.byref(pi)))
        self.process=pi.hProcess; self.thread=pi.hThread
        W=self.W; created,exited,kernel,user=(W.FILETIME() for _ in range(4))
        self._ok(self.k.GetProcessTimes(self.process,C.byref(created),C.byref(exited),C.byref(kernel),C.byref(user)))
        return {'pid':int(pi.dwProcessId),'created_filetime':(created.dwHighDateTime<<32)|created.dwLowDateTime}
    def assign(self):
        self._ok(self.k.AssignProcessToJobObject(self.job,self.process)); self.assigned=True
        member=self.W.BOOL(); self._ok(self.k.IsProcessInJob(self.process,self.job,C.byref(member)))
        if not member.value: raise RuntimeError('JOB_MEMBERSHIP')
    def resume(self):
        if not self.assigned: raise RuntimeError('NOT_ASSIGNED')
        if self.k.ResumeThread(self.thread)!=1: raise RuntimeError('RESUME_COUNT')
    def observe(self):
        if not self.job or not self.process: raise RuntimeError('NO_OWNED_PROCESS')
        wait=self.k.WaitForSingleObject(self.process,0)
        a=self.ACCOUNTING(); self._ok(self.k.QueryInformationJobObject(self.job,1,C.byref(a),C.sizeof(a),None))
        if wait==258 and self.assigned and a.ActiveProcesses==0:
            wait=self.k.WaitForSingleObject(self.process,0)
        if wait not in (0,258): raise RuntimeError('WAIT_FAILED')
        if wait==0:
            code=self.W.DWORD(); self._ok(self.k.GetExitCodeProcess(self.process,C.byref(code)))
            return Observation(True,int(code.value),int(a.ActiveProcesses))
        # A suspended unassigned root is not covered by job accounting.
        return Observation(False,None,int(a.ActiveProcesses) if self.assigned else 1)
    def terminate_owned(self):
        if self.process and not self.assigned:
            # Explicitly terminate only the still-owned suspended process handle.
            if self.k.WaitForSingleObject(self.process,0)!=0: self._ok(self.k.TerminateProcess(self.process,125))
        if self.job: self._ok(self.k.TerminateJobObject(self.job,125))
    def close(self):
        errors=[]
        for name in ('job','thread','process'):
            h=getattr(self,name)
            if h:
                if not self.k.CloseHandle(h): errors.append(name)
                else: setattr(self,name,None)
        if errors: raise RuntimeError('CLOSE_FAILED:'+','.join(errors))
