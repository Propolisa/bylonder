# A sampling profiler for a native process's main thread, without administrator rights (bench/frame-latency.mjs
# --profile, for Blender): every millisecond the thread is suspended, its stack walked with DbgHelp (symbols from the
# PDBs beside the modules, blender.pdb for Blender) and resumed. Each sample is a line: its QPC time in microseconds,
# a tab, and its frames leaf first as module!function, separated by ';'. Runs until the process exits.
# A PDB shipped under another name than the one its executable records (Blender's blender.pdb for blender_private.pdb)
# is linked under that name into -SymbolCache, which DbgHelp searches first.
# usage: powershell -File bench/native-sampler.ps1 -ProcessId <pid> -Out samples.txt [-SymbolCache dir]
param([int]$ProcessId, [string]$Out, [int]$Depth = 32, [string]$SymbolCache = "$env:TEMP
ative-sampler-symbols")
Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Diagnostics; using System.IO; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Sampler {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern IntPtr OpenThread(uint access, bool inherit, int tid);
  [DllImport("kernel32.dll")] static extern int SuspendThread(IntPtr t);
  [DllImport("kernel32.dll")] static extern int ResumeThread(IntPtr t);
  [DllImport("kernel32.dll")] static extern bool GetThreadContext(IntPtr t, IntPtr context);
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint p);
  [DllImport("dbghelp.dll", SetLastError = true)] static extern bool SymInitialize(IntPtr p, string path, bool invade);
  [DllImport("dbghelp.dll")] static extern uint SymSetOptions(uint o);
  [DllImport("dbghelp.dll")] static extern bool SymRefreshModuleList(IntPtr p);
  [DllImport("dbghelp.dll")] static extern bool SymFromAddr(IntPtr p, ulong addr, out ulong displacement, IntPtr symbol);
  [DllImport("dbghelp.dll")] static extern ulong SymGetModuleBase64(IntPtr p, ulong addr);
  [DllImport("dbghelp.dll")] static extern IntPtr SymFunctionTableAccess64(IntPtr p, ulong addr);
  delegate IntPtr TableAccess(IntPtr p, ulong addr);
  delegate ulong ModuleBase(IntPtr p, ulong addr);
  [DllImport("dbghelp.dll")] static extern bool StackWalk64(uint machine, IntPtr p, IntPtr t, IntPtr frame, IntPtr context, IntPtr read, TableAccess access, ModuleBase module, IntPtr translate);
  [DllImport("psapi.dll", CharSet = CharSet.Ansi)] static extern uint GetModuleBaseName(IntPtr p, IntPtr module, StringBuilder name, uint size);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool CreateHardLink(string link, string existing, IntPtr security);

  // The PDB the executable names (its RSDS debug record), linked into the cache from the one beside it when their names differ.
  static void LinkSymbols(string exe, string cache) {
    byte[] image = File.ReadAllBytes(exe);
    int at = -1;
    for (int i = 0; i + 4 < image.Length; i++) if (image[i] == 'R' && image[i + 1] == 'S' && image[i + 2] == 'D' && image[i + 3] == 'S') { at = i; break; }
    if (at < 0) return;
    int end = Array.IndexOf(image, (byte)0, at + 24);
    string named = Path.GetFileName(Encoding.UTF8.GetString(image, at + 24, end - at - 24)), beside = Path.ChangeExtension(exe, ".pdb"), link = Path.Combine(cache, named);
    if (!File.Exists(beside) || string.Equals(named, Path.GetFileName(beside), StringComparison.OrdinalIgnoreCase) || File.Exists(link)) return;
    Directory.CreateDirectory(cache);
    if (!CreateHardLink(link, beside, IntPtr.Zero)) File.Copy(beside, link);
  }

  static readonly Dictionary<ulong, string> names = new Dictionary<ulong, string>();
  static string Name(IntPtr process, ulong addr, IntPtr symbol) {
    string name;
    if (names.TryGetValue(addr, out name)) return name;
    ulong displacement, module = SymGetModuleBase64(process, addr);
    var file = new StringBuilder(260);
    if (module != 0) GetModuleBaseName(process, (IntPtr)(long)module, file, 260);
    Marshal.WriteInt32(symbol, 0, 88); Marshal.WriteInt32(symbol, 80, 500);
    string function = SymFromAddr(process, addr, out displacement, symbol) ? Marshal.PtrToStringAnsi(symbol + 84) : "0x" + addr.ToString("x");
    name = (file.Length > 0 ? file.ToString() : "?") + "!" + function;
    names[addr] = name;
    return name;
  }

  public static void Run(int pid, string outPath, int depth, string cache) {
    timeBeginPeriod(1);
    var target = Process.GetProcessById(pid);
    IntPtr process = OpenProcess(0x1F0FFF, false, pid);
    SymSetOptions(0x2 | 0x4 | 0x200);
    LinkSymbols(target.MainModule.FileName, cache);
    SymInitialize(process, cache + ";" + Path.GetDirectoryName(target.MainModule.FileName), true);
    int mainId = 0; DateTime first = DateTime.MaxValue;
    foreach (ProcessThread t in target.Threads) if (t.StartTime < first) { first = t.StartTime; mainId = t.Id; }
    IntPtr thread = OpenThread(0x0002 | 0x0008 | 0x0010 | 0x0040, false, mainId);
    IntPtr raw = Marshal.AllocHGlobal(1232 + 16), context = (IntPtr)(((long)raw + 15) & ~15L), frame = Marshal.AllocHGlobal(512), symbol = Marshal.AllocHGlobal(88 + 512);
    TableAccess access = SymFunctionTableAccess64; ModuleBase module = SymGetModuleBase64;
    var stack = new List<ulong>(depth);
    var refreshed = Stopwatch.StartNew();
    using (var output = new StreamWriter(outPath)) {
      while (!target.HasExited) {
        stack.Clear();
        for (int i = 0; i < 1232; i += 8) Marshal.WriteInt64(context, i, 0);
        for (int i = 0; i < 512; i += 8) Marshal.WriteInt64(frame, i, 0);
        Marshal.WriteInt32(context, 0x30, 0x10000B);
        double at = Stopwatch.GetTimestamp() * 1e6 / Stopwatch.Frequency;
        if (SuspendThread(thread) >= 0) {
          if (GetThreadContext(thread, context)) {
            Marshal.WriteInt64(frame, 0x00, Marshal.ReadInt64(context, 0xF8)); Marshal.WriteInt32(frame, 0x0C, 3);
            Marshal.WriteInt64(frame, 0x20, Marshal.ReadInt64(context, 0xA0)); Marshal.WriteInt32(frame, 0x2C, 3);
            Marshal.WriteInt64(frame, 0x30, Marshal.ReadInt64(context, 0x98)); Marshal.WriteInt32(frame, 0x3C, 3);
            while (stack.Count < depth && StackWalk64(0x8664, process, thread, frame, context, IntPtr.Zero, access, module, IntPtr.Zero)) {
              ulong pc = (ulong)Marshal.ReadInt64(frame, 0x00);
              if (pc == 0) break;
              stack.Add(pc);
            }
          }
          ResumeThread(thread);
        }
        if (stack.Count > 0) {
          output.Write(at.ToString("F0")); output.Write('\t');
          for (int i = 0; i < stack.Count; i++) { if (i > 0) output.Write(';'); output.Write(Name(process, stack[i], symbol)); }
          output.Write('\n');
        }
        if (refreshed.ElapsedMilliseconds > 2000) { SymRefreshModuleList(process); refreshed.Restart(); }
        Thread.Sleep(1);
      }
    }
  }
}
"@
[Sampler]::Run($ProcessId, $Out, $Depth, $SymbolCache)
