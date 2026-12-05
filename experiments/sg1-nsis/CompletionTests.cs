using System;
using System.Diagnostics;
using System.Reflection;
using System.Threading;
internal static class CompletionTests {
  static int Main(string[] args) {
    if (args.Length == 1) {
      if (args[0] == "pass") return 0;
      if (args[0] == "fail") return 37;
      if (args[0] == "slow") { Thread.Sleep(20000); return 0; }
      return 99;
    }
    string self = Assembly.GetExecutingAssembly().Location;
    foreach (var item in new [] { new { Mode="pass", Expected=0 }, new { Mode="fail", Expected=37 }, new { Mode="slow", Expected=124 } }) {
      int actual = Completion.WaitForWorker(new ProcessStartInfo(self, item.Mode) { UseShellExecute=false, CreateNoWindow=true }, item.Mode == "slow" ? 1500 : 15000);
      if (actual != item.Expected) { Console.Error.WriteLine(item.Mode + ": " + actual); return 1; }
      Console.WriteLine("PASS worker " + item.Mode + " -> " + actual);
    }
    if (Completion.WaitForWorker(new ProcessStartInfo(self + ".missing", "") { UseShellExecute=false }, 1000) != Completion.Failure) return 1;
    Console.WriteLine("PASS worker launch failure is nonzero");
    if (Completion.Decide(0,true,true,true) != 0 || Completion.Decide(37,true,true,true) != 37 ||
        Completion.Decide(0,false,true,true) == 0 || Completion.Decide(0,true,false,true) == 0 ||
        Completion.Decide(0,true,true,false) == 0) return 1;
    Console.WriteLine("PASS completion requires worker, target, retention and temporary cleanup");
    return 0;
  }
}
