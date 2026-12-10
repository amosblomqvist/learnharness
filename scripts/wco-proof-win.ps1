# Persistent Windows desktop evidence helper. Compile the native APIs once,
# then accept one JSON request per line over the owned child's stdin only.
# HWND is the owned Electron window, never a title search.
$ErrorActionPreference = 'Stop'
# Redirected pipes need no attached console or console codepage changes.
$utf8 = [System.Text.UTF8Encoding]::new($false)
$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8)
$writer = [System.IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8)
$writer.AutoFlush = $true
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
Add-Type -AssemblyName System.Drawing
$writer.WriteLine('{"ready":true}')
while ($null -ne ($line = $reader.ReadLine())) {
  try {
    $request = ConvertFrom-Json -InputObject $line
    $w = [IntPtr]::new([long]$request.handle)
    $mode = [string]$request.mode
    [void][Native]::SetThreadDpiAwarenessContext([IntPtr](-4)) # per-monitor v2: native screen pixels
    $r = New-Object Native+RECT
    $p = New-Object Native+POINT
    if (![Native]::GetWindowRect($w, [ref]$r) -or ![Native]::ClientToScreen($w, [ref]$p)) { throw 'Cannot read owned native window geometry' }
    if ($mode -eq 'inspect') {
      $value = @{ source='Win32 GetWindowRect / ClientToScreen'; x=$r.L; y=$r.T; width=($r.R-$r.L); height=($r.B-$r.T); clientX=$p.X; clientY=$p.Y }
    } elseif ($mode -eq 'click' -or $mode -eq 'drag') {
      $x = [int]$request.x; $y = [int]$request.y
      $foregroundAccepted = [Native]::SetForegroundWindow($w)
      Start-Sleep -Milliseconds 100
      if ([Native]::GetForegroundWindow() -ne $w) { throw "Owned window is not foreground (possible foreground lock; SetForegroundWindow returned $foregroundAccepted); no native input attempted" }
      if (![Native]::SetCursorPos($x,$y) -or ![Native]::GetCursorPos([ref]$p) -or $p.X -ne $x -or $p.Y -ne $y) { throw 'Cursor unavailable; no native input attempted' }
      if ([Native]::GetAncestor([Native]::WindowFromPoint($p),2) -ne $w) { throw 'Screen point is not on owned window; no native input attempted' }
      [Native]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
      try {
        if ($mode -eq 'drag') {
          for ($i = 1; $i -le 5; $i++) {
            Start-Sleep -Milliseconds 60
            [void][Native]::SetCursorPos([int]($x + ($request.endX-$x)*$i/5),[int]($y + ($request.endY-$y)*$i/5))
          }
        }
      } finally { [Native]::mouse_event(4,0,0,0,[UIntPtr]::Zero) }
      $value = @{ method="Win32 SetCursorPos + mouse_event ($mode)"; x=$x; y=$y; foreground=$true; targetVerified=$true }
      if ($mode -eq 'drag') {
        $value.endX = [int]$request.endX; $value.endY = [int]$request.endY
        if (![Native]::GetCursorPos([ref]$p)) { throw 'Cannot read cursor after drag' }
        $value.actualEndX = $p.X; $value.actualEndY = $p.Y
      }
    } elseif ($mode -eq 'capture') {
      if ([Native]::GetForegroundWindow() -ne $w) { throw 'Owned window is not foreground; no screen capture attempted' }
      $bmp = [System.Drawing.Bitmap]::new([int]($r.R-$r.L),[int]($r.B-$r.T))
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.CopyFromScreen($r.L,$r.T,0,0,$bmp.Size)
        $bmp.Save([string]$request.output,[System.Drawing.Imaging.ImageFormat]::Png)
      } finally { $g.Dispose(); $bmp.Dispose() }
      $value = @{ source='Win32 CopyFromScreen' }
    } else { throw 'Unknown operation' }
    $reply = @{ ok=$true; value=$value }
  } catch {
    $reply = @{ ok=$false; error=$_.Exception.Message }
  }
  $writer.WriteLine(($reply | ConvertTo-Json -Compress -Depth 4))
}
