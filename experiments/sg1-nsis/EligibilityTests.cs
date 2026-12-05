using System;
internal static class EligibilityTests {
  static bool Refused(bool known, bool present) {
    try { Eligibility.RequireAbsent(known, present); return false; } catch (InvalidOperationException) { return true; }
  }
  static int Main() {
    if (!Eligibility.Relevant("c:\\Program Files\\ALZABT POS\\app.exe") ||
        !Eligibility.Relevant("generic entry referencing alzabt") ||
        Eligibility.Relevant("unrelated account") || Eligibility.Relevant(null)) return 1;
    if (Refused(true, false) || !Refused(true, true) || !Refused(false, false) || !Refused(false, true)) return 1;
    Console.WriteLine("PASS relevant names and present/absent/unknown admission decisions");
    return 0;
  }
}
