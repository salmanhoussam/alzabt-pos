// EXPERIMENTAL LIFECYCLE COMPONENT ONLY. This is not a worker sandbox or admission.
// In particular it does not restrict identity, filesystem, network, or the host.
// The caller must supply a trusted executable, command line and minimal environment.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Alzabt.StageB {
  public static class JobContainment {
    const uint CREATE_SUSPENDED = 0x4, CREATE_UNICODE_ENVIRONMENT = 0x400;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const uint WAIT_OBJECT_0 = 0, WAIT_TIMEOUT = 258;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO { public int cb; public string reserved, desktop, title; public int x, y, xsize, ysize, xchars, ychars, fill, flags; public short show, reserved2; public IntPtr reservedPtr, stdin, stdout, stderr; }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr process, thread; public uint processId, threadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct BASIC_LIMIT { public long perProcessTime, perJobTime; public uint flags; public UIntPtr minWorking, maxWorking; public uint activeLimit; public UIntPtr affinity; public uint priority, scheduling; }
    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS { public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes; }
    [StructLayout(LayoutKind.Sequential)]
    struct EXTENDED_LIMIT { public BASIC_LIMIT basic; public IO_COUNTERS io; public UIntPtr processMemory, jobMemory, peakProcess, peakJob; }
    [StructLayout(LayoutKind.Sequential)]
    struct BASIC_ACCOUNTING { public long userTime, kernelTime, periodUserTime, periodKernelTime; public uint pageFaults, totalProcesses, activeProcesses, terminatedProcesses; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref EXTENDED_LIMIT info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, out BASIC_ACCOUNTING info, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string application, StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory, ref STARTUPINFO startup, out PROCESS_INFORMATION process);

    static Exception LastError(string operation) {
      int code = Marshal.GetLastWin32Error();
      return new Win32Exception(code, operation + " (Win32 " + code + "): " + new Win32Exception(code).Message);
    }
    static void Close(IntPtr handle) { if (handle != IntPtr.Zero) CloseHandle(handle); }

    // Current-identity fixture only. DO NOT use to run an untrusted worker or a generator.
    // Job assignment occurs before any instruction in the child; handles are not inherited.
    public static uint RunSyntheticFixture(string executable, string arguments, string directory, IDictionary<string, string> environment, uint timeoutMs) {
      if (!System.IO.Path.IsPathRooted(executable) || !System.IO.Path.IsPathRooted(directory) || timeoutMs == 0 || timeoutMs > 60000)
        throw new ArgumentException("Absolute paths and a bounded nonzero timeout are required");
      if (environment == null || arguments == null || executable.IndexOf('"') >= 0 || arguments.IndexOf('\0') >= 0)
        throw new ArgumentException("Invalid parameters");
      var keys = new List<string>(environment.Keys); keys.Sort(StringComparer.OrdinalIgnoreCase);
      var block = new StringBuilder(); string previous = null;
      foreach (var key in keys) {
        if (String.IsNullOrEmpty(key) || key.IndexOf('=') >= 0 || key.IndexOf('\0') >= 0 || environment[key] == null || environment[key].IndexOf('\0') >= 0 || (previous != null && String.Equals(previous, key, StringComparison.OrdinalIgnoreCase)))
          throw new ArgumentException("Invalid environment");
        block.Append(key).Append('=').Append(environment[key]).Append('\0'); previous = key;
      }
      block.Append('\0'); if (keys.Count == 0) block.Append('\0');
      IntPtr env = IntPtr.Zero, job = IntPtr.Zero;
      PROCESS_INFORMATION pi = new PROCESS_INFORMATION(); bool assigned = false;
      try {
        env = Marshal.StringToHGlobalUni(block.ToString());
        job = CreateJobObject(IntPtr.Zero, null); if (job == IntPtr.Zero) throw LastError("CreateJobObject");
        var limits = new EXTENDED_LIMIT(); limits.basic.flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(EXTENDED_LIMIT)))) throw LastError("SetInformationJobObject");
        var startup = new STARTUPINFO(); startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        var command = new StringBuilder("\"" + executable + "\" " + arguments);
        if (!CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, false, CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, env, directory, ref startup, out pi)) throw LastError("CreateProcess");
        if (!AssignProcessToJobObject(job, pi.process)) throw LastError("AssignProcessToJobObject");
        assigned = true;
        if (ResumeThread(pi.thread) == 0xffffffff) throw LastError("ResumeThread");
        uint wait = WaitForSingleObject(pi.process, timeoutMs);
        if (wait != WAIT_OBJECT_0 && wait != WAIT_TIMEOUT) throw LastError("WaitForSingleObject");
        uint exitCode = 0;
        if (wait == WAIT_OBJECT_0 && !GetExitCodeProcess(pi.process, out exitCode)) throw LastError("GetExitCodeProcess");
        // Parent exit is not enough: forcibly terminate and observe every descendant.
        if (!TerminateJobObject(job, 125)) throw LastError("TerminateJobObject");
        bool empty = false;
        for (int i = 0; i < 500; ++i) {
          BASIC_ACCOUNTING accounting;
          if (!QueryInformationJobObject(job, 1, out accounting, (uint)Marshal.SizeOf(typeof(BASIC_ACCOUNTING)), IntPtr.Zero)) throw LastError("QueryInformationJobObject");
          if (accounting.activeProcesses == 0) { empty = true; break; }
          Thread.Sleep(10);
        }
        if (!empty) throw new InvalidOperationException("Job did not drain");
        if (wait == WAIT_TIMEOUT) throw new TimeoutException("Fixture exceeded its deadline; job terminated");
        return exitCode;
      } finally {
        Exception unassignedCleanupFailure = null;
        if (pi.process != IntPtr.Zero && !assigned) {
          if (!TerminateProcess(pi.process, 125) && WaitForSingleObject(pi.process, 0) != WAIT_OBJECT_0)
            unassignedCleanupFailure = LastError("TerminateProcess for unassigned suspended child");
          if (WaitForSingleObject(pi.process, 5000) != WAIT_OBJECT_0)
            unassignedCleanupFailure = new InvalidOperationException("Unassigned suspended child did not terminate");
        }
        // Closing the non-inheritable job is a second termination path, including on errors.
        // Error paths after assignment are not verified drained: caller must treat them as a failure.
        Close(job); Close(pi.thread); Close(pi.process);
        if (env != IntPtr.Zero) Marshal.FreeHGlobal(env);
        if (unassignedCleanupFailure != null) throw unassignedCleanupFailure;
      }
    }
  }
}
