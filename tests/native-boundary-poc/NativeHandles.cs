// Synthetic feasibility probe only. Not an application security boundary.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class NativeHandles {
    public const uint Read = 0x80000000, Write = 0x40000000, Delete = 0x10000;
    public const uint ShareRead = 1, ShareWrite = 2, ShareDelete = 4;
    public const uint OpenExisting = 3, CreateNew = 1;
    public const uint BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000;
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool ReadFile(SafeFileHandle h, byte[] buffer, int count, out int read, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool WriteFile(SafeFileHandle h, byte[] buffer, int count, out int written, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetFilePointerEx(SafeFileHandle h, long distance, out long position, uint method);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle h, int infoClass, IntPtr info, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool MoveFileEx(string oldName, string newName, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle h, int infoClass, out AttributeTag info, uint size);
    [StructLayout(LayoutKind.Sequential)] public struct AttributeTag { public uint Attributes; public uint Tag; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct RenameInfo {
        [MarshalAs(UnmanagedType.U1)] public bool Replace;
        public IntPtr Root;
        public uint NameLength;
        public char FirstChar;
    }
    public static SafeFileHandle Open(string path, uint access, uint share, uint creation, uint flags) {
        var h = CreateFile(path, access, share, IntPtr.Zero, creation, flags, IntPtr.Zero);
        if (h.IsInvalid) { int e = Marshal.GetLastWin32Error(); h.Dispose(); throw new Win32Exception(e); }
        return h;
    }
    public static string ReadText(SafeFileHandle h) {
        byte[] b = new byte[1024]; int n;
        if (!ReadFile(h, b, b.Length, out n, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return System.Text.Encoding.UTF8.GetString(b, 0, n);
    }
    public static void Rewind(SafeFileHandle h) {
        long position;
        if (!SetFilePointerEx(h, 0, out position, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    public static void WriteText(SafeFileHandle h, string text) {
        byte[] b = System.Text.Encoding.UTF8.GetBytes(text); int n;
        if (!WriteFile(h, b, b.Length, out n, IntPtr.Zero) || n != b.Length) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    public static AttributeTag Tag(SafeFileHandle h) {
        AttributeTag info;
        if (!GetFileInformationByHandleEx(h, 9, out info, (uint)Marshal.SizeOf(typeof(AttributeTag)))) throw new Win32Exception(Marshal.GetLastWin32Error());
        return info;
    }
    public static void MoveNoReplace(string oldName, string newName) {
        if (!MoveFileEx(oldName, newName, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    // Probe an already-open source with or without a destination directory handle.
    // Never request replacement. A successful probe alone is not admission.
    public static void RenameNoReplace(SafeFileHandle source, SafeFileHandle parent, string name) {
        if (String.IsNullOrEmpty(name) || name == "." || name == ".." || name.IndexOfAny(new char[]{'\\', '/', ':'}) >= 0) throw new ArgumentException("simple name required");
        if (parent == null) throw new ArgumentNullException("parent");
        RenameCore(source, parent, name);
    }
    // Separate path-based control, not a handle-bound publication primitive.
    public static void RenameAbsoluteNoReplace(SafeFileHandle source, string path) {
        if (!System.IO.Path.IsPathRooted(path)) throw new ArgumentException("absolute path required");
        RenameCore(source, null, path);
    }
    static void RenameCore(SafeFileHandle source, SafeFileHandle parent, string name) {
        byte[] bytes = System.Text.Encoding.Unicode.GetBytes(name);
        int rootOffset = (int)Marshal.OffsetOf(typeof(RenameInfo), "Root");
        int lengthOffset = (int)Marshal.OffsetOf(typeof(RenameInfo), "NameLength");
        int nameOffset = (int)Marshal.OffsetOf(typeof(RenameInfo), "FirstChar");
        // Keep a trailing UTF-16 NUL in the buffer as well as the counted name.
        int size = nameOffset + bytes.Length + 2;
        IntPtr p = Marshal.AllocHGlobal(size);
        bool added = false;
        try {
            if (parent != null) parent.DangerousAddRef(ref added);
            for (int i=0; i<size; i++) Marshal.WriteByte(p, i, 0);
            Marshal.WriteIntPtr(p, rootOffset, parent == null ? IntPtr.Zero : parent.DangerousGetHandle());
            Marshal.WriteInt32(p, lengthOffset, bytes.Length);
            Marshal.Copy(bytes, 0, IntPtr.Add(p, nameOffset), bytes.Length);
            if (!SetFileInformationByHandle(source, 3, p, (uint)size)) throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally { if (added) parent.DangerousRelease(); Marshal.FreeHGlobal(p); }
    }
}
