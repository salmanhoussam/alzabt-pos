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
  static SafeFileHandle CheckedHandle(string p, bool directory, bool delete, bool denyWrites = false) {
    var h = CreateFile(p, ReadAttributes | (directory ? 0 : GenericRead) | (delete ? Delete : 0), ShareRead | (denyWrites ? 0 : ShareWrite), IntPtr.Zero,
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
    if (!Environment.Is64BitOperatingSystem) Refuse("64-bit Windows required");
    using (WindowsIdentity id = WindowsIdentity.GetCurrent()) {
      if (id.User == null || id.IsAnonymous || !id.IsAuthenticated || id.User.IsWellKnown(WellKnownSidType.LocalSystemSid)) Refuse("unsupported principal");
      if (!id.Groups.Contains(new SecurityIdentifier(WellKnownSidType.InteractiveSid, null))) Refuse("interactive principal required");
      int elevated, used;
      if (!GetTokenInformation(id.Token, 20, out elevated, 4, out used) || elevated != 0) Refuse("elevated or unknown token");
      string profile = Normalize(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
      var owner = (SecurityIdentifier)Directory.GetAccessControl(profile, System.Security.AccessControl.AccessControlSections.Owner).GetOwner(typeof(SecurityIdentifier));
      if (owner == null || !owner.Equals(id.User)) Refuse("profile owner does not match current SID");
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
    foreach (string p in new [] { Path.Combine(roaming,"Alzabt POS"), Path.Combine(roaming,"alzabt-pos"), Path.Combine(roaming,"Alzabt POS SG1"), Path.Combine(roaming,"Alzabt POS R5 PREVIEW"), Path.Combine(roaming,"Alzabt POS TRIAL TEST ONLY"), Path.Combine(roaming,Product + "-Data"), Path.Combine(local,"Programs", "alzabt-pos"), Path.Combine(local,"Programs", "Alzabt POS SG1") })
      if (!Absent(p)) Refuse("conflicting profile or installation: " + p);
    // Only the named machine paths and immediate shell entries are in scope; no
    // inference is made about unrelated profiles or about machine-wide absence.
    foreach (Environment.SpecialFolder folder in new [] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.CommonApplicationData }) {
      string basePath = Normalize(Environment.GetFolderPath(folder));
      PinParents(basePath);
      foreach (string name in new [] { "Alzabt POS", "alzabt-pos", "Alzabt POS SG1", Product })
        if (!Absent(Path.Combine(basePath, name))) Refuse("machine path conflict");
    }
    foreach (Environment.SpecialFolder folder in new [] { Environment.SpecialFolder.CommonPrograms, Environment.SpecialFolder.CommonDesktopDirectory, Environment.SpecialFolder.CommonStartup, Environment.SpecialFolder.Programs, Environment.SpecialFolder.DesktopDirectory, Environment.SpecialFolder.Startup }) {
      string basePath = Normalize(Environment.GetFolderPath(folder));
      PinParents(basePath);
      Eligibility.RequireAbsent(true, Directory.GetFileSystemEntries(basePath).Any(x => Eligibility.Relevant(Path.GetFileName(x))));
    }
    foreach (var hive in new [] { RegistryHive.CurrentUser, RegistryHive.LocalMachine }) foreach (var view in new [] { RegistryView.Registry32, RegistryView.Registry64 })
      using (var root = RegistryKey.OpenBaseKey(hive, view)) using (var k = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall")) {
        if (k == null) continue;
        foreach (string sub in k.GetSubKeyNames()) using (var entry = k.OpenSubKey(sub)) {
          if (entry == null) Refuse("unreadable uninstall entry");
          Eligibility.RequireAbsent(true, Eligibility.Relevant(sub));
          foreach (string value in new [] { "DisplayName", "InstallLocation", "UninstallString", "QuietUninstallString", "DisplayIcon" }) {
            object raw = entry.GetValue(value, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
            if (raw != null && !(raw is string)) Refuse("unrecognized registration value");
            string text = raw as string;
            Eligibility.RequireAbsent(true, Eligibility.Relevant(text));
          }
        }
      }
    foreach (var hive in new [] { RegistryHive.CurrentUser, RegistryHive.LocalMachine }) foreach (var view in new [] { RegistryView.Registry32, RegistryView.Registry64 })
      using (var root = RegistryKey.OpenBaseKey(hive, view)) foreach (string path in new [] { @"Software\Microsoft\Windows\CurrentVersion\Run", @"Software\Microsoft\Windows\CurrentVersion\RunOnce" }) using (var k = root.OpenSubKey(path)) {
        if (k != null) foreach (string name in k.GetValueNames()) {
          object raw = k.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
          if (!(raw is string)) Refuse("unrecognized autorun value");
          Eligibility.RequireAbsent(true, Eligibility.Relevant(name) || Eligibility.Relevant((string)raw));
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
  static string[] SnapshotData() {
    string roaming = Normalize(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData));
    string profile = Normalize(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
    if (!Same(roaming, Path.Combine(profile, "AppData", "Roaming"))) Refuse("redirected synthetic data parent");
    PinParents(roaming);
    string data = Path.Combine(roaming, Product + "-Data");
    if (Absent(data)) return new [] { "absent" };
    var result = new List<string>();
    var pending = new Stack<string>(); pending.Push(data);
    while (pending.Count != 0) {
      string d = pending.Pop(); held.Add(CheckedHandle(d, true, false));
      result.Add("D:" + d.Substring(data.Length));
      foreach (string p in Directory.GetFileSystemEntries(d)) {
        if (result.Count + pending.Count > 256) Refuse("synthetic data snapshot too large");
        var attrs = File.GetAttributes(p);
        if ((attrs & FileAttributes.ReparsePoint) != 0) Refuse("synthetic data reparse point");
        if ((attrs & FileAttributes.Directory) != 0) pending.Push(p);
        else {
          held.Add(CheckedHandle(p, false, false));
          if (new System.IO.FileInfo(p).Length > 32 * 1024 * 1024) Refuse("synthetic data file too large");
          result.Add("F:" + p.Substring(data.Length) + ":" + BitConverter.ToString(Hash(File.ReadAllBytes(p))));
        }
      }
    }
    return result.OrderBy(x => x, StringComparer.Ordinal).ToArray();
  }
  static void Uninstall() {
    Principal(); string target = Target();
    string[] beforeData = SnapshotData();
    if (Absent(target)) Refuse("prototype destination missing");
    using (var dir = CheckedHandle(target, true, true)) {
      string[] names = Directory.GetFileSystemEntries(target).Select(Path.GetFileName).OrderBy(x => x, StringComparer.Ordinal).ToArray();
      if (!names.SequenceEqual(new [] { "Uninstall.exe", "payload.txt" })) Refuse("unexpected installation contents");
      string payload = Path.Combine(target, "payload.txt"), exe = Path.Combine(target, "Uninstall.exe");
      using (var p = CheckedHandle(payload, false, true)) using (var u = CheckedHandle(exe, false, true)) {
        using (var ps = new FileStream(p, FileAccess.Read)) using (var us = new FileStream(u, FileAccess.Read)) using (var digest = SHA256.Create()) {
          if (!digest.ComputeHash(ps).SequenceEqual(Hash(Encoding.UTF8.GetBytes(Data))) || !digest.ComputeHash(us).SequenceEqual(Hash(File.ReadAllBytes(CurrentExe)))) Refuse("artifact contents differ");
          MarkDelete(u); MarkDelete(p);
        }
      }
      MarkDelete(dir);
    }
    if (!Absent(target)) Refuse("installation removal incomplete");
    if (!beforeData.SequenceEqual(SnapshotData())) Refuse("synthetic data or backup changed during uninstall");
    Console.WriteLine("removed verified synthetic installation; user data untouched");
  }
  static FileInfo Identity(SafeFileHandle h) {
    FileInfo x; if (!GetFileInformationByHandle(h, out x)) Refuse("temporary identity unavailable"); return x;
  }
  static bool IdenticalObject(FileInfo x, FileInfo y) {
    return x.volume == y.volume && x.indexHigh == y.indexHigh && x.indexLow == y.indexLow && x.creationHigh == y.creationHigh && x.creationLow == y.creationLow;
  }
  static int LaunchCleanupWorker(string target) {
    string[] beforeData = SnapshotData();
    string temp = Normalize(Path.GetTempPath());
    PinParents(temp);
    string dir = Path.Combine(temp, "sg1-prototype-" + Guid.NewGuid().ToString("N"));
    if (!CreateDirectory(dir, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error(), "temporary reservation failed");
    bool tempRemoved = false; int result = Completion.Failure;
    FileInfo dirIdentity;
    using (var tmpdir = CheckedHandle(dir, true, false)) {
      dirIdentity = Identity(tmpdir);
      string copy = Path.Combine(dir, "worker.exe");
      WriteNew(copy, File.ReadAllBytes(CurrentExe));
      FileInfo identity;
      using (var original = CheckedHandle(copy, false, false, true)) {
        identity = Identity(original);
        result = Completion.WaitForWorker(new ProcessStartInfo(copy, "cleanup-worker") { UseShellExecute = false, CreateNoWindow = true }, 30000);
      }
      using (var cleanup = CheckedHandle(copy, false, true, true)) {
        if (!IdenticalObject(identity, Identity(cleanup))) Refuse("temporary worker was substituted");
        using (var stream = new FileStream(cleanup, FileAccess.Read)) using (var digest = SHA256.Create()) {
          if (!digest.ComputeHash(stream).SequenceEqual(Hash(File.ReadAllBytes(CurrentExe)))) Refuse("temporary worker content changed");
          MarkDelete(cleanup);
        }
      }
    }
    using (var cleanupDir = CheckedHandle(dir, true, true)) {
      if (!IdenticalObject(dirIdentity, Identity(cleanupDir))) Refuse("temporary directory was substituted");
      MarkDelete(cleanupDir);
    }
    tempRemoved = Absent(dir);
    bool removed = false, retained = false;
    try { removed = Absent(target); retained = beforeData.SequenceEqual(SnapshotData()); } catch { }
    if (!tempRemoved) Console.Error.WriteLine("Temporary worker remains: " + dir);
    return Completion.Decide(result, removed, retained, tempRemoved);
  }
  static int Main(string[] args) {
    try {
      if (args.Any(x => x.Equals("--delete-app-data", StringComparison.OrdinalIgnoreCase))) Refuse("--delete-app-data unsupported");
      if (args.Length == 1 && args[0] == "install") { Install(); return 0; }
      // The installed executable cannot assume that Windows will let a worker
      // unlink a running image. Wait for its result and report residuals honestly.
      if (args.Length == 0 && Path.GetFileName(CurrentExe).Equals("Uninstall.exe", StringComparison.OrdinalIgnoreCase)) {
        Principal(); string target = Target();
        if (!Same(CurrentExe, Path.Combine(target, "Uninstall.exe"))) Refuse("unexpected uninstaller location");
        using (var check = CheckedHandle(target, true, false)) using (var executable = CheckedHandle(CurrentExe, false, false)) {
          // Validate before starting an external worker, then release these handles.
        }
        return LaunchCleanupWorker(target);
      }
      if (args.Length == 1 && (args[0] == "cleanup-worker" || args[0] == "--complete-uninstall")) {
        if (args[0] == "--complete-uninstall" && !Path.GetFileName(CurrentExe).Equals("Uninstall.exe", StringComparison.OrdinalIgnoreCase)) Refuse("unexpected completion executable");
        PinParents(Path.GetDirectoryName(CurrentExe));
        held.Add(CheckedHandle(CurrentExe, false, false));
        Uninstall(); return 0;
      }
      Refuse("unsupported command"); return 2;
    } catch (Exception e) { Console.Error.WriteLine("SG1 prototype refused: " + e.Message); return 2; }
    finally { foreach (var h in held) h.Dispose(); }
  }
}
