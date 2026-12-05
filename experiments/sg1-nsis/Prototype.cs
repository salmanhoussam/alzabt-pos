// SYNTHETIC LAB PROTOTYPE ONLY. It does not contain or launch Alzabt POS.
// This source is not independently reviewed and must not be distributed.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

internal static class Prototype {
  const string Product = "Alzabt-SG1-Architecture-Prototype";
  const string Data = "Synthetic SG1 installer architecture payload. No merchant data.\r\n";
  const uint ReadAttributes = 0x80, GenericRead = 0x80000000, Delete = 0x10000, ShareRead = 1, ShareWrite = 2;
  const uint OpenExisting = 3, BackupSemantics = 0x02000000, OpenReparse = 0x00200000;
  const uint Reparse = 0x400, DirectoryAttribute = 0x10;
  static readonly List<SafeFileHandle> held = new List<SafeFileHandle>();
  [StructLayout(LayoutKind.Sequential)] struct FileInfo {
    public uint attributes, creationLow, creationHigh, accessLow, accessHigh, writeLow, writeHigh;
    public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFile(string p, uint a, uint s, IntPtr sec, uint mode, uint flags, IntPtr template);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h, StringBuilder p, uint n, uint flags);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h, out FileInfo i);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateDirectory(string p, IntPtr sec);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetFileAttributes(string p);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle h, int info, ref int disposition, uint size);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetTokenInformation(IntPtr token, int cls, out int data, int len, out int used);

  static void Refuse(string reason) { throw new InvalidOperationException(reason); }
  static string Normalize(string p) {
    string full = Path.GetFullPath(p), root = Path.GetPathRoot(full);
    return full.Length == root.Length ? full : full.TrimEnd('\\');
  }
  static bool Same(string a, string b) { return String.Equals(Normalize(a), Normalize(b), StringComparison.OrdinalIgnoreCase); }
  static string CurrentExe { get { return System.Reflection.Assembly.GetExecutingAssembly().Location; } }
  static bool Absent(string p) {
    uint x = GetFileAttributes(p);
    if (x != 0xffffffff) return false;
    int e = Marshal.GetLastWin32Error();
    if (e == 2 || e == 3) return true;
    throw new Win32Exception(e, "Path is not observable: " + p);
  }
  static SafeFileHandle CheckedHandle(string p, bool directory, bool delete) {
    var h = CreateFile(p, ReadAttributes | (directory ? 0 : GenericRead) | (delete ? Delete : 0), ShareRead | ShareWrite, IntPtr.Zero,
      OpenExisting, OpenReparse | (directory ? BackupSemantics : 0), IntPtr.Zero);
    if (h.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot open " + p);
    try {
      FileInfo info;
      if (!GetFileInformationByHandle(h, out info)) throw new Win32Exception(Marshal.GetLastWin32Error());
      if ((info.attributes & Reparse) != 0 || ((info.attributes & DirectoryAttribute) != 0) != directory || (!directory && info.links != 1)) Refuse("reparse, object type or hard-link ambiguity: " + p);
      var final = new StringBuilder(32768);
      uint n = GetFinalPathNameByHandle(h, final, (uint)final.Capacity, 0);
      if (n == 0 || n >= final.Capacity) Refuse("unresolvable final path: " + p);
      string name = final.ToString();
      if (!name.StartsWith(@"\\?\", StringComparison.Ordinal) || name.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase) || !Same(name.Substring(4), p)) Refuse("redirected or aliased path: " + p);
      return h;
    } catch { h.Dispose(); throw; }
  }
  static void PinParents(string path) {
    string root = Path.GetPathRoot(path);
    if (root.Length != 3 || root[1] != ':' || new DriveInfo(root).DriveType != DriveType.Fixed) Refuse("non-local fixed drive");
    var drive = new DriveInfo(root);
    if (!String.Equals(drive.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase)) Refuse("NTFS required");
    string part = root;
    held.Add(CheckedHandle(part, true, false));
    foreach (string piece in path.Substring(root.Length).Split('\\')) {
      if (piece.Length == 0) continue;
      part = Path.Combine(part, piece);
      held.Add(CheckedHandle(part, true, false));
    }
  }
  static void Principal() {
    using (WindowsIdentity id = WindowsIdentity.GetCurrent()) {
      if (id.User == null || id.IsAnonymous || !id.IsAuthenticated || id.User.IsWellKnown(WellKnownSidType.LocalSystemSid)) Refuse("unsupported principal");
      int elevated, used;
      if (!GetTokenInformation(id.Token, 20, out elevated, 4, out used) || elevated != 0) Refuse("elevated or unknown token");
      Console.WriteLine("principal SID: " + id.User.Value);
    }
  }
  static string Target() {
    string profile = Normalize(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
    string local = Normalize(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
    if (!Same(local, Path.Combine(profile, "AppData", "Local"))) Refuse("redirected local app data");
    PinParents(local);
    return Path.Combine(local, Product);
  }
  static void Conflicts() {
    string roaming = Normalize(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData));
    string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    string profile = Normalize(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
    if (!Same(roaming, Path.Combine(profile, "AppData", "Roaming"))) Refuse("redirected roaming app data");
    PinParents(roaming);
    string programs = Path.Combine(local, "Programs");
    if (!Absent(programs)) held.Add(CheckedHandle(programs, true, false));
    foreach (string p in new [] { Path.Combine(roaming,"Alzabt POS"), Path.Combine(roaming,"alzabt-pos"), Path.Combine(roaming,"Alzabt POS SG1"), Path.Combine(local,"Programs", "alzabt-pos"), Path.Combine(local,"Programs", "Alzabt POS SG1") })
      if (!Absent(p)) Refuse("conflicting profile or installation: " + p);
    foreach (var hive in new [] { RegistryHive.CurrentUser, RegistryHive.LocalMachine }) foreach (var view in new [] { RegistryView.Registry32, RegistryView.Registry64 })
      using (var root = RegistryKey.OpenBaseKey(hive, view)) using (var k = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall")) {
        if (k == null) continue;
        foreach (string sub in k.GetSubKeyNames()) using (var entry = k.OpenSubKey(sub)) {
          if (entry == null) Refuse("unreadable uninstall entry");
          string display = entry.GetValue("DisplayName") as string;
          if (display != null && display.IndexOf("alzabt", StringComparison.OrdinalIgnoreCase) >= 0) Refuse("conflicting uninstall registration");
        }
      }
  }
  static void WriteNew(string p, byte[] data) {
    using (var f = new FileStream(p, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { f.Write(data, 0, data.Length); f.Flush(true); }
  }
  static byte[] Hash(byte[] bytes) { using (var s = SHA256.Create()) return s.ComputeHash(bytes); }
  static void Install() {
    Principal(); string target = Target(); Conflicts();
    if (!Absent(target)) Refuse("prototype destination already exists");
    if (!CreateDirectory(target, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error(), "exclusive destination creation failed");
    held.Add(CheckedHandle(target, true, false));
    WriteNew(Path.Combine(target,"payload.txt"), Encoding.UTF8.GetBytes(Data));
    WriteNew(Path.Combine(target,"Uninstall.exe"), File.ReadAllBytes(CurrentExe));
    Console.WriteLine("installed synthetic payload: " + target);
  }
  static void MarkDelete(SafeFileHandle h) { int yes = 1; if (!SetFileInformationByHandle(h, 4, ref yes, 4)) throw new Win32Exception(Marshal.GetLastWin32Error(), "delete by handle failed"); }
  static void Uninstall() {
    Principal(); string target = Target();
    if (Absent(target)) Refuse("prototype destination missing");
    using (var dir = CheckedHandle(target, true, true)) {
      string[] names = Directory.GetFileSystemEntries(target).Select(Path.GetFileName).OrderBy(x => x, StringComparer.Ordinal).ToArray();
      if (!names.SequenceEqual(new [] { "Uninstall.exe", "payload.txt" })) Refuse("unexpected installation contents");
      string payload = Path.Combine(target, "payload.txt"), exe = Path.Combine(target, "Uninstall.exe");
      using (var p = CheckedHandle(payload, false, true)) using (var u = CheckedHandle(exe, false, true)) {
        using (var ps = new FileStream(p, FileAccess.Read)) using (var us = new FileStream(u, FileAccess.Read)) using (var digest = SHA256.Create()) {
          if (!digest.ComputeHash(ps).SequenceEqual(Hash(Encoding.UTF8.GetBytes(Data))) || !digest.ComputeHash(us).SequenceEqual(Hash(File.ReadAllBytes(CurrentExe)))) Refuse("artifact contents differ");
          MarkDelete(p); MarkDelete(u);
        }
      }
      MarkDelete(dir);
    }
    Console.WriteLine("removed verified synthetic installation; user data untouched");
  }
  static int Main(string[] args) {
    try {
      if (args.Any(x => x.Equals("--delete-app-data", StringComparison.OrdinalIgnoreCase))) Refuse("--delete-app-data unsupported");
      if (args.Length == 1 && args[0] == "install") { Install(); return 0; }
      // A separate worker runs from TEMP after the installed uninstaller exits, so it can delete the image.
      if (args.Length == 0 && Path.GetFileName(CurrentExe).Equals("Uninstall.exe", StringComparison.OrdinalIgnoreCase)) {
        Principal(); string target = Target();
        if (!Same(CurrentExe, Path.Combine(target, "Uninstall.exe"))) Refuse("unexpected uninstaller location");
        using (var check = CheckedHandle(target, true, false)) using (var executable = CheckedHandle(CurrentExe, false, false)) {
          string copy = Path.Combine(Path.GetTempPath(), "sg1-prototype-" + Guid.NewGuid().ToString("N") + ".exe");
          WriteNew(copy, File.ReadAllBytes(CurrentExe));
          Process.Start(new ProcessStartInfo(copy, "worker " + Process.GetCurrentProcess().Id) { UseShellExecute = false, CreateNoWindow = true });
        }
        return 0;
      }
      if (args.Length == 2 && args[0] == "worker") {
        int pid; if (!Int32.TryParse(args[1], out pid)) Refuse("bad worker parent");
        try { if (!Process.GetProcessById(pid).WaitForExit(30000)) Refuse("uninstaller parent did not exit"); } catch (ArgumentException) { }
        Uninstall(); return 0;
      }
      Refuse("unsupported command"); return 2;
    } catch (Exception e) { Console.Error.WriteLine("SG1 prototype refused: " + e.Message); return 2; }
    finally { foreach (var h in held) h.Dispose(); }
  }
}
