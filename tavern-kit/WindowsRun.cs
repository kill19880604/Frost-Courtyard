using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Diagnostics;
using Microsoft.Win32.SafeHandles;

// The supervisor is outside the job. Only the suspended services launcher joins it.
public sealed class TavernRun : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    struct Basic {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr Min, Max;
        public uint Limit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public Basic Basic;
        public ulong Read, Write, Other, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Startup {
        public int Size;
        public string Reserved, Desktop, Title;
        public int X,Y,CX,CY,Cols,Rows,Fill,Flags;
        public short Show, Padding;
        public IntPtr Extra, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Info { public IntPtr Process, Thread; public int Pid, Tid; }
    [DllImport("kernel32",SetLastError=true)] static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32",SetLastError=true)] static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref Limits data, int size);
    [DllImport("kernel32",SetLastError=true)] static extern bool QueryInformationJobObject(SafeFileHandle job, int kind, IntPtr data, int size, IntPtr returned);
    [DllImport("kernel32",SetLastError=true)] static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
    [DllImport("kernel32",SetLastError=true)] static extern bool TerminateJobObject(SafeFileHandle job, uint code);
    [DllImport("kernel32",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcess(string exe, StringBuilder line, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref Startup si, out Info pi);
    [DllImport("kernel32",SetLastError=true)] static extern uint ResumeThread(IntPtr handle);
    [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr handle, uint code);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
    delegate bool Visitor(IntPtr w, IntPtr arg);
    [DllImport("user32")] static extern bool EnumWindows(Visitor visitor, IntPtr arg);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder title, int size);
    [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder name, int size);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("user32")] static extern bool ShowWindowAsync(IntPtr w, int show);
    [DllImport("user32")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32")] static extern bool SetForegroundWindow(IntPtr w);
    readonly SafeFileHandle job;
    static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    public TavernRun() {
        job = CreateJobObject(IntPtr.Zero, null);
        Check(!job.IsInvalid);
        var limits = new Limits();
        limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        Check(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(limits)));
    }
    public int Launch(string exe, string args, string cwd) {
        var start = new Startup();
        start.Size = Marshal.SizeOf(start);
        Info info;
        Check(CreateProcess(exe,new StringBuilder("\""+exe+"\" "+args),IntPtr.Zero,IntPtr.Zero,false,0x08000004,IntPtr.Zero,cwd,ref start,out info));
        try {
            Check(AssignProcessToJobObject(job,info.Process));
            Check(ResumeThread(info.Thread)!=uint.MaxValue);
            return info.Pid;
        } catch { TerminateProcess(info.Process,1); throw; }
        finally { CloseHandle(info.Process); CloseHandle(info.Thread); }
    }
    public int[] Members() {
        const int size = 65536;
        IntPtr buf = Marshal.AllocHGlobal(size);
        try {
            Check(QueryInformationJobObject(job,3,buf,size,IntPtr.Zero));
            int[] list = new int[Marshal.ReadInt32(buf,4)];
            for (int i=0;i<list.Length;i++) list[i]=Marshal.ReadIntPtr(buf,8+i*IntPtr.Size).ToInt32();
            return list;
        } finally { Marshal.FreeHGlobal(buf); }
    }
    public void Stop() { Check(TerminateJobObject(job,0)); }
    public void Dispose() { job.Dispose(); }
    public static IntPtr Find(string marker) {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate(IntPtr w,IntPtr unused) {
            var text = new StringBuilder(512);
            GetWindowText(w,text,512);
            if (!text.ToString().Contains(marker)) return true;
            GetClassName(w,text,512);
            if (!text.ToString().StartsWith("Chrome_WidgetWin")) return true;
            try { if (Process.GetProcessById(Owner(w)).ProcessName != "chrome") return true; }
            catch { return true; }
            found = w;
            return false;
        }, IntPtr.Zero);
        return found;
    }
    public static int Owner(IntPtr w) { uint pid; GetWindowThreadProcessId(w,out pid); return (int)pid; }
    public static void Focus(IntPtr w) {
        if (IsIconic(w)) ShowWindowAsync(w,9);
        SetForegroundWindow(w);
    }
}
