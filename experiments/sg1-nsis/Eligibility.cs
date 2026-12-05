using System;
internal static class Eligibility {
  internal static bool Relevant(string text) {
    return text != null && text.IndexOf("alzabt", StringComparison.OrdinalIgnoreCase) >= 0;
  }
  internal static void RequireAbsent(bool observable, bool present) {
    if (!observable) throw new InvalidOperationException("eligibility observation unavailable");
    if (present) throw new InvalidOperationException("conflicting state present");
  }
}
