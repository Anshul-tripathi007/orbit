# Orbit Windows helper: a long-lived STA PowerShell host that answers line-based commands on stdin
# with one JSON line on stdout. It never executes anything it receives. The only commands are
# "ping" and "selection".
#
# "selection" returns the absolute paths selected in the foreground File Explorer window (or tab,
# on Windows 11) or on the desktop, read via the Shell COM automation model.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

public static class OrbitShell {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);

    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IServiceProvider {
        [PreserveSig] int QueryService(ref Guid service, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object obj);
    }

    // Only the first IOleWindow method (GetWindow) is used, so the interface is declared minimally.
    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellBrowser {
        [PreserveSig] int GetWindow(out IntPtr hwnd);
    }

    static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
    static object Get(object o, string name) { return o.GetType().InvokeMember(name, BindingFlags.GetProperty, null, o, null); }
    static object Call(object o, string name, params object[] args) { return o.GetType().InvokeMember(name, BindingFlags.InvokeMethod, null, o, args); }

    static IntPtr TabOf(object browser) {
        try {
            var sp = (IServiceProvider)browser;
            Guid sid = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837"); // SID_STopLevelBrowser
            Guid iid = typeof(IShellBrowser).GUID;
            object o;
            if (sp.QueryService(ref sid, ref iid, out o) != 0 || o == null) return IntPtr.Zero;
            IntPtr h;
            ((IShellBrowser)o).GetWindow(out h);
            return h;
        } catch { return IntPtr.Zero; }
    }

    static object FindDesktop() {
        Type t = Type.GetTypeFromCLSID(new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39")); // ShellWindows
        object sw = Activator.CreateInstance(t);
        object[] args = new object[] { 0, Type.Missing, 8 /* SWC_DESKTOP */, 0, 1 /* SWFO_NEEDDISPATCH */ };
        var pm = new ParameterModifier(5); pm[0] = true; pm[1] = true; pm[3] = true;
        return t.InvokeMember("FindWindowSW", BindingFlags.InvokeMethod, null, sw, args, new[] { pm }, null, null);
    }

    static void Collect(object document, List<string> list) {
        object items = Call(document, "SelectedItems");
        int n = Convert.ToInt32(Get(items, "Count"));
        for (int i = 0; i < n && i < 500; i++) {
            object item = Call(items, "Item", i);
            string p = Get(item, "Path") as string;
            if (!string.IsNullOrEmpty(p) && (p.Length > 2 && (p[1] == ':' || p.StartsWith("\\\\")))) list.Add(p);
        }
    }

    public static string[] Selection() {
        var list = new List<string>();
        IntPtr root = GetAncestor(GetForegroundWindow(), 2 /* GA_ROOT */);
        string cls = ClassOf(root);
        if (cls == "Progman" || cls == "WorkerW") {
            object desktop = FindDesktop();
            if (desktop != null) Collect(Get(desktop, "Document"), list);
            return list.ToArray();
        }
        if (cls != "CabinetWClass" && cls != "ExploreWClass") return list.ToArray();
        IntPtr activeTab = FindWindowEx(root, IntPtr.Zero, "ShellTabWindowClass", null);
        object shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
        object windows = Call(shell, "Windows");
        int count = Convert.ToInt32(Get(windows, "Count"));
        object fallback = null;
        for (int i = 0; i < count; i++) {
            object w = null;
            try { w = Call(windows, "Item", i); } catch { }
            if (w == null) continue;
            long h;
            try { h = Convert.ToInt64(Get(w, "HWND")); } catch { continue; }
            if (h != root.ToInt64()) continue;
            if (activeTab == IntPtr.Zero || TabOf(w) == activeTab) { Collect(Get(w, "Document"), list); return list.ToArray(); }
            if (fallback == null) fallback = w;
        }
        if (fallback != null) Collect(Get(fallback, "Document"), list);
        return list.ToArray();
    }
}
'@

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $line = $line.Trim()
    try {
        if ($line -eq 'selection') {
            $paths = [OrbitShell]::Selection()
            $json = ConvertTo-Json -InputObject @{ ok = $true; paths = @($paths) } -Compress -Depth 3
        } elseif ($line -eq 'ping') {
            $json = '{"ok":true,"paths":[]}'
        } else {
            $json = '{"ok":false,"error":"unknown command"}'
        }
    } catch {
        $json = ConvertTo-Json -InputObject @{ ok = $false; error = $_.Exception.Message } -Compress
    }
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}
