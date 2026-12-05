using System;
using System.Diagnostics;

// Shared by the prototype and an executable test using synthetic child processes.
internal static class Completion {
  internal const int Failure = 2, Timeout = 124;
  internal static int WaitForWorker(ProcessStartInfo start, int milliseconds) {
    try {
      using (Process process = Process.Start(start)) {
        if (process == null) return Failure;
        if (!process.WaitForExit(milliseconds)) {
          try { process.Kill(); process.WaitForExit(); } catch { }
          return Timeout;
        }
        return process.ExitCode;
      }
    } catch { return Failure; }
  }
  internal static int Decide(int worker, bool targetRemoved, bool retained, bool temporaryRemoved) {
    if (worker != 0) return worker;
    return targetRemoved && retained && temporaryRemoved ? 0 : Failure;
  }
}
