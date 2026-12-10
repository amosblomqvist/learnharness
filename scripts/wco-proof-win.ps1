# Windows desktop evidence. HWND is the owned Electron window, never a title search.
param([string]$Mode, [long]$Handle, [int]$X = 0, [int]$Y = 0, [string]$Output = '')
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Native {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X,Y; }
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr w, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr w, uint flags);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
}
'@
[void][Native]::SetThreadDpiAwarenessContext([IntPtr](-4)) # per-monitor v2: native screen pixels
$w = [IntPtr]$Handle
$r = New-Object Native+RECT
$p = New-Object Native+POINT
if (![Native]::GetWindowRect($w, [ref]$r) -or ![Native]::ClientToScreen($w, [ref]$p)) { throw 'Cannot read owned native window geometry' }
if ($Mode -eq 'inspect') {
  @{ source='Win32 GetWindowRect / ClientToScreen'; x=$r.L; y=$r.T; width=($r.R-$r.L); height=($r.B-$r.T); clientX=$p.X; clientY=$p.Y } | ConvertTo-Json -Compress
} elseif ($Mode -eq 'click') {
  $foregroundAccepted = [Native]::SetForegroundWindow($w)
  Start-Sleep -Milliseconds 100
  if ([Native]::GetForegroundWindow() -ne $w) { throw "Owned window is not foreground (possible foreground lock; SetForegroundWindow returned $foregroundAccepted); no native click attempted" }
  if (![Native]::SetCursorPos($X,$Y) -or ![Native]::GetCursorPos([ref]$p) -or $p.X -ne $X -or $p.Y -ne $Y) { throw 'Cursor unavailable; no native click attempted' }
  if ([Native]::GetAncestor([Native]::WindowFromPoint($p),2) -ne $w) { throw 'Screen point is not on owned window; no native click attempted' }
  [Native]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  [Native]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  @{ method='Win32 SetCursorPos + mouse_event'; x=$X; y=$Y; foreground=$true; targetVerified=$true } | ConvertTo-Json -Compress
} elseif ($Mode -eq 'capture') {
  if ([Native]::GetForegroundWindow() -ne $w) { throw 'Owned window is not foreground; no screen capture attempted' }
  Add-Type -AssemblyName System.Drawing
  $bmp = New-Object System.Drawing.Bitmap ($r.R-$r.L),($r.B-$r.T)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($r.L,$r.T,0,0,$bmp.Size)
    $bmp.Save($Output,[System.Drawing.Imaging.ImageFormat]::Png)
  } finally { $g.Dispose(); $bmp.Dispose() }
} else { throw 'Unknown operation' }
