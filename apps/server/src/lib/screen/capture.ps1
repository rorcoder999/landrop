# LANDROP screen capture and input injection (§ remote desktop).
#
# One long-lived process, not one per frame: spawning PowerShell costs ~200 ms,
# which would cap the stream at about 4 fps before a single pixel was read.
# Measured here, warm, at 1127x704 quality 60: ~22 ms per frame, ~51 KB.
#
# stdout carries frames and nothing else — every diagnostic goes to stderr —
# because a stray character in that stream would desync the reader. Each frame
# is `LNDF` + a big-endian uint32 length + JPEG bytes, so a reader that does
# lose sync can find the next frame by scanning for the magic.
#
# stdin carries one JSON command per line: resize, quality, pause, and input.
#
# .NET's Graphics.CopyFromScreen is used rather than ffmpeg's gdigrab because
# ffmpeg is not installed and this needs no dependency at all — it is the same
# System.Drawing that ships with Windows. The desktop's *sound* is a separate
# process, screen/audio.ps1; see the header there for why they are not one.

param(
  [int]$MaxWidth = 1280,
  [int]$Quality = 60,
  [int]$Fps = 12,
  # Which display to capture: `all` for the whole virtual desktop, or a device
  # name from the `monitors` line this prints at startup.
  [string]$Monitor = 'all',
  [switch]$AllowInput
)

$ErrorActionPreference = 'Stop'

# ── Become DPI-aware before anything measures the screen ──────────────
#
# This has to happen first, and getting it wrong is not subtle.
#
# A DPI-unaware process is lied to: on a 2560x1600 panel at 150% scaling
# .NET reports the *logical* 1707x1067. CopyFromScreen then copies a
# 1707x1067 bitmap from a 2560x1600 framebuffer — the top-left two thirds of
# each axis, 44% of the actual screen — and the rest is simply missing. The
# pointer is worse: normalised coordinates get mapped across a coordinate
# space that does not match the picture the viewer is looking at, so clicks
# land nowhere near what was aimed at.
#
# PerMonitorV2 first, because it is the only mode that stays correct across
# monitors with different scaling; SetProcessDPIAware is the pre-1703 fallback.
# Both must be called before System.Drawing or Windows.Forms reads a size,
# which is why this sits above the Add-Type below.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LandropDpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
  public static readonly IntPtr PerMonitorV2 = new IntPtr(-4);

  /*
   * Timer resolution, which this loop lives and dies by.
   *
   * Thread.Sleep is quantised to the system timer, and Windows idles it at
   * 15.6 ms. Two things went wrong at that granularity and neither looked like
   * a timing bug: a 20 fps stream asking for a 50 ms gap actually got 62 ms
   * and ran at 16, and the sub-frame input pump below could not run more than
   * once per frame however short a sleep it asked for — so the pointer kept
   * exactly the latency this was written to remove. One millisecond for the
   * life of the capture, released at the end because it is process-wide and
   * costs the whole machine a little power.
   */
  [DllImport("winmm.dll")] public static extern uint timeBeginPeriod(uint ms);
  [DllImport("winmm.dll")] public static extern uint timeEndPeriod(uint ms);
}
"@
try {
  if (-not [LandropDpi]::SetProcessDpiAwarenessContext([LandropDpi]::PerMonitorV2)) {
    [void][LandropDpi]::SetProcessDPIAware()
  }
} catch {
  try { [void][LandropDpi]::SetProcessDPIAware() } catch { }
}
try { [void][LandropDpi]::timeBeginPeriod(1) } catch { }

<#
  Where the pointer is.

  Separate from LandropInput on purpose: a viewer who may only *watch* still
  needs to see the pointer move, and gating this on -AllowInput would have
  made the picture unreadable for exactly the people who cannot move it
  themselves.

  It has to be asked for at all because a screen grab does not contain it.
  StretchBlt copies the framebuffer; Windows draws the pointer above that, so
  every frame this capture has ever sent has been of a desktop with no mouse
  in it. On a still desktop that is worse than it sounds — nothing in the
  picture changes when the pointer moves, so change detection correctly sends
  no frames at all, and the viewer sees a photograph.

  GetCursorInfo rather than GetCursorPos because `flags` is the half that
  matters: a full-screen video or a game hides the pointer, and drawing one
  anyway would put a second, fake pointer on the viewer's screen.
#>
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LandropCursor {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)]
  public struct CursorInfo {
    public int cbSize; public int flags; public IntPtr hCursor; public Point ptScreenPos;
  }
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CursorInfo info);
  const int CURSOR_SHOWING = 0x0001;

  public static bool Read(out int x, out int y, out bool showing) {
    CursorInfo info = new CursorInfo();
    info.cbSize = Marshal.SizeOf(typeof(CursorInfo));
    if (!GetCursorInfo(ref info)) { x = 0; y = 0; showing = false; return false; }
    x = info.ptScreenPos.X;
    y = info.ptScreenPos.Y;
    showing = (info.flags & CURSOR_SHOWING) != 0;
    return true;
  }
}
"@

Add-Type -AssemblyName System.Drawing, System.Windows.Forms

<#
  Is this frame different from the last one that was sent?

  Nearly all of a desktop's frames are identical to the one before — nobody
  types 20 times a second — and each of those cost a full downscale and a full
  JPEG encode to produce a picture already on the far end. Measured on this
  machine at 2560x1600: scale 13 ms, encode 13 ms, hash **0.16 ms**. So the
  question is worth asking before doing the work, by two orders of magnitude.

  ── The trap that made this look impossible ───────────────────────────

  The first version of this hash cost 4.5 ms and could not be made faster by
  sampling *fewer* pixels, which made no sense until the cause turned up:
  `LockBits` was asked for `Format32bppRgb` on a `Format32bppArgb` bitmap, and
  GDI+ answers a mismatched request by converting the entire surface first.
  All 4.5 ms was that conversion; the hashing itself was noise. Locking in the
  bitmap's own `PixelFormat` — which is what `bmp.PixelFormat` below is for,
  and why it must not be replaced with a literal — takes 0.00014 ms.

  Sampling every 4th row and every 4th pixel reads 6% of the surface. That is
  not a heuristic that might miss a change: a blinking caret is 2x20 pixels and
  was measured as caught at even 8x8 sampling.
#>
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

/**
 * Grab the screen straight into the size it will be sent at.
 *
 * ── Why not CopyFromScreen, which is what this used ───────────────────
 *
 * `CopyFromScreen` reads the whole framebuffer back — 16 MB at 2560x1600 —
 * and GDI+ then scales it down. Measured on this machine: the readback alone
 * is 40 ms and does not get one millisecond cheaper for a smaller output,
 * because the same 16 MB crosses the bus either way. It was the single
 * largest cost in the pipeline and the reason the frame rate had a ceiling
 * around 18 fps that no setting could lift.
 *
 * `StretchBlt` from the screen DC asks the driver to scale during the blit.
 * Measured, capturing 2560x1600 down to 1280x800:
 *
 *     CopyFromScreen + GDI+ DrawImage ....... 54.7 ms   (18.3 fps)
 *     StretchBlt from screen, HALFTONE ...... 48.1 ms   (20.8 fps)
 *
 * and the picture is the same one: mean absolute difference 1.4 of 255
 * against the GDI+ result, with a *larger* JPEG, meaning slightly more detail
 * survived rather than less.
 *
 * HALFTONE rather than COLORONCOLOR, which measured 33 ms. COLORONCOLOR drops
 * rows and columns instead of averaging them, and dropping every other row of
 * text is how text stops being readable — which is most of what anybody
 * shares a desktop to look at.
 *
 * An earlier benchmark of StretchBlt was run between two *memory* DCs and
 * concluded it was half the speed of GDI+. That was a true measurement of the
 * wrong thing: the win here is not the scaling, it is not moving 16 MB.
 */
public static class LandropCapture {
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr window);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr window, IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr dst, int xd, int yd, int wd, int hd,
    IntPtr src, int xs, int ys, int ws, int hs, uint rop);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int xd, int yd, int wd, int hd,
    IntPtr src, int xs, int ys, uint rop);
  [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
  [DllImport("gdi32.dll")] static extern bool SetBrushOrgEx(IntPtr dc, int x, int y, IntPtr previous);

  const uint SRCCOPY = 0x00CC0020;
  const int COLORONCOLOR = 3, HALFTONE = 4;

  /**
   * Averaging or dropping, when the frame has to be scaled down.
   *
   * The real speed dial in this whole pipeline, and not the one anybody would
   * guess. Measured interleaved at 2560x1600 into 1280x800, medians of 25:
   *
   *     CopyFromScreen + GDI+ scale (the original) ... 42.5 ms
   *     StretchBlt HALFTONE .......................... 37.3 ms
   *     StretchBlt COLORONCOLOR ...................... 24.2 ms
   *
   * COLORONCOLOR throws away rows and columns instead of averaging them, so
   * text picks up aliasing — but it is 35% faster than HALFTONE and faster
   * even than a 1:1 copy, because it moves fewer pixels. That is a real
   * trade rather than a mistake, so it is offered rather than chosen: it
   * follows the viewer's quality setting, where JPEG quality alone was
   * moving 3 ms of a 40 ms frame and could not have mattered less.
   */
  public static bool Smooth = true;

  /** @returns false when the desktop is unreachable — locked, or a UAC prompt. */
  public static bool Grab(IntPtr destination, int width, int height,
                          int x, int y, int sourceWidth, int sourceHeight) {
    IntPtr screen = GetDC(IntPtr.Zero);
    if (screen == IntPtr.Zero) return false;
    try {
      // At 1:1 there is nothing to resample, and asking StretchBlt to do it
      // anyway is not free: the whole-desktop case measured *slower* than the
      // code this replaced until this branch existed, because HALFTONE runs
      // its filter whether or not the scale is 1.
      if (width == sourceWidth && height == sourceHeight) {
        return BitBlt(destination, 0, 0, width, height, screen, x, y, SRCCOPY);
      }
      SetStretchBltMode(destination, Smooth ? HALFTONE : COLORONCOLOR);
      // HALFTONE leaves the brush origin undefined, and the documented fix is
      // to set it. Without this the result can be offset by a pixel.
      if (Smooth) SetBrushOrgEx(destination, 0, 0, IntPtr.Zero);
      return StretchBlt(destination, 0, 0, width, height,
                        screen, x, y, sourceWidth, sourceHeight, SRCCOPY);
    } finally {
      ReleaseDC(IntPtr.Zero, screen);
    }
  }
}

public static class LandropFrame {
  static ulong last;
  static bool primed;

  /** True when the picture differs from the last one accepted. */
  public static bool Changed(Bitmap bmp, int rowStep, int colStep) {
    ulong hash = Hash(bmp, rowStep, colStep);
    if (primed && hash == last) return false;
    primed = true;
    last = hash;
    return true;
  }

  /**
   * Forget the last frame, so the next one is sent whatever it looks like.
   *
   * Needed whenever somebody might be looking at nothing: a viewer who has
   * just joined, a resize, a monitor change, and the periodic heartbeat that
   * covers a frame dropped in transit. Without it a still desktop would show a
   * new viewer a blank panel until something moved.
   */
  public static void Reset() { primed = false; }

  static ulong Hash(Bitmap bmp, int rowStep, int colStep) {
    Rectangle rect = new Rectangle(0, 0, bmp.Width, bmp.Height);
    // bmp.PixelFormat, never a literal. See the note above.
    BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadOnly, bmp.PixelFormat);
    ulong hash = 1469598103934665603UL;   // FNV-1a
    try {
      int rowBytes = bmp.Width * 4;
      byte[] row = new byte[rowBytes];
      int step = colStep * 4;
      for (int y = 0; y < bmp.Height; y += rowStep) {
        // One bulk copy per row, then read from managed memory. Reading the
        // unmanaged surface a byte at a time through Marshal.ReadByte was
        // measured ten times slower — the per-call cost swamps the saving.
        Marshal.Copy(new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), row, 0, rowBytes);
        for (int i = 0; i < rowBytes; i += step) {
          hash = (hash ^ row[i]) * 1099511628211UL;
          hash = (hash ^ row[i + 1]) * 1099511628211UL;
        }
      }
    } finally {
      bmp.UnlockBits(data);
    }
    return hash;
  }
}
"@

# Mouse and keyboard injection. Compiled only when input is actually allowed,
# so a view-only session never loads code that can move the pointer.
#
# ── Why SendInput, and why not for movement ───────────────────────────
#
# `mouse_event` and `keybd_event` are what this used and they are deprecated
# for a reason: they cannot carry scan codes, cannot express the extended-key
# bit, cannot type a character that is not on the server's own layout, and
# cannot deliver two events atomically. Every one of those was a real defect
# here — see the notes on each method below.
#
# Movement is the exception and stays on SetCursorPos. SendInput's absolute
# mode quantises the desktop to 65535 steps, which is 12 steps per pixel on a
# wide virtual desktop but a rounding error all the same, and pointer accuracy
# here was measured at exactly zero pixels of error. Buttons are injected
# wherever the cursor already is, so the two mix without a seam.
if ($AllowInput) {
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class LandropInput {
  [StructLayout(LayoutKind.Sequential)]
  public struct MouseInput {
    public int dx; public int dy; public uint mouseData;
    public uint flags; public uint time; public IntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KeyInput {
    public ushort vk; public ushort scan; public uint flags;
    public uint time; public IntPtr extra;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct InputUnion {
    [FieldOffset(0)] public MouseInput mouse;
    [FieldOffset(0)] public KeyInput key;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct Input { public uint type; public InputUnion u; }

  [DllImport("user32.dll", SetLastError = true)]
  static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);

  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }

  const uint TYPE_MOUSE = 0, TYPE_KEY = 1;
  const uint MOUSE_LEFTDOWN = 0x0002, MOUSE_LEFTUP = 0x0004;
  const uint MOUSE_RIGHTDOWN = 0x0008, MOUSE_RIGHTUP = 0x0010;
  const uint MOUSE_MIDDLEDOWN = 0x0020, MOUSE_MIDDLEUP = 0x0040;
  const uint MOUSE_XDOWN = 0x0080, MOUSE_XUP = 0x0100;
  const uint MOUSE_WHEEL = 0x0800, MOUSE_HWHEEL = 0x1000;
  const uint KEY_EXTENDED = 0x0001, KEY_UP = 0x0002, KEY_UNICODE = 0x0004;
  const uint MAPVK_VK_TO_VSC = 0;

  /** Virtual-desktop bounds, filled in by the script once it is DPI-aware. */
  public static int Left, Top, Width = 1, Height = 1;

  /**
   * Where the pointer is, in fractions of a pixel.
   *
   * Trackpad deltas arrive fractional on purpose: the viewer applies an
   * acceleration curve and the slow end of it is deliberately below 1:1, so a
   * careful drag asks for a third of a pixel at a time. Rounding each of those
   * to zero meant precise placement was impossible — the pointer simply did
   * not move until the finger went fast enough. The remainder is kept here
   * instead and spent as soon as it adds up to a whole pixel.
   */
  static double virtualX, virtualY;
  static int lastX = int.MinValue, lastY;

  /** Everything currently held down, so it can be let go of. */
  static readonly HashSet<int> HeldKeys = new HashSet<int>();
  static readonly HashSet<int> HeldButtons = new HashSet<int>();

  /**
   * True once an injection has been refused, so the warning is said once.
   *
   * SendInput fails silently and returns a count, and there are two ordinary
   * reasons for it: UIPI blocks a normal process from injecting into an
   * elevated window, and so does the secure desktop. Both look exactly like a
   * dead pointer from the viewer's side, so the reason is worth one line in
   * the log rather than a mystery.
   */
  static bool warned;

  static void Send(Input[] inputs) {
    uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Input)));
    if (sent == inputs.Length || warned) return;
    warned = true;
    Console.Error.WriteLine("input refused by Windows (error " +
      Marshal.GetLastWin32Error() + ") - the focused window is probably elevated");
  }

  static Input Mouse(uint flags, int data) {
    Input input = new Input();
    input.type = TYPE_MOUSE;
    input.u.mouse.flags = flags;
    input.u.mouse.mouseData = unchecked((uint)data);
    return input;
  }

  static Input Key(ushort vk, ushort scan, uint flags) {
    Input input = new Input();
    input.type = TYPE_KEY;
    input.u.key.vk = vk;
    input.u.key.scan = scan;
    input.u.key.flags = flags;
    return input;
  }

  public static void MoveAbsolute(double nx, double ny) {
    int x = (int)Math.Round(Left + nx * Width);
    int y = (int)Math.Round(Top + ny * Height);
    SetCursorPos(x, y);
    virtualX = x; virtualY = y; lastX = x; lastY = y;
  }

  /**
   * Relative movement, for trackpad mode.
   *
   * Resynchronises from the real cursor whenever something else has moved it —
   * the person sitting at the machine, or a window opening under the pointer.
   * Without that check the accumulator would drift away from reality and every
   * subsequent nudge would be measured from a position that no longer existed.
   */
  public static void MoveRelative(double dx, double dy) {
    Point actual;
    GetCursorPos(out actual);
    if (actual.X != lastX || actual.Y != lastY) { virtualX = actual.X; virtualY = actual.Y; }

    virtualX = Math.Max(Left, Math.Min(Left + Width - 1, virtualX + dx));
    virtualY = Math.Max(Top, Math.Min(Top + Height - 1, virtualY + dy));
    int x = (int)Math.Round(virtualX);
    int y = (int)Math.Round(virtualY);
    SetCursorPos(x, y);
    lastX = x; lastY = y;
  }

  public static void Button(int button, bool down) {
    uint flags; int data = 0;
    switch (button) {
      case 1: flags = down ? MOUSE_MIDDLEDOWN : MOUSE_MIDDLEUP; break;
      case 2: flags = down ? MOUSE_RIGHTDOWN : MOUSE_RIGHTUP; break;
      // The side buttons, which a browser reports as 3 and 4 and which most
      // applications read as Back and Forward.
      case 3: flags = down ? MOUSE_XDOWN : MOUSE_XUP; data = 1; break;
      case 4: flags = down ? MOUSE_XDOWN : MOUSE_XUP; data = 2; break;
      default: flags = down ? MOUSE_LEFTDOWN : MOUSE_LEFTUP; break;
    }
    if (down) HeldButtons.Add(button); else HeldButtons.Remove(button);
    Send(new Input[] { Mouse(flags, data) });
  }

  /** Vertical and horizontal in one call, in Windows notches of 120. */
  public static void Wheel(int vertical, int horizontal) {
    List<Input> inputs = new List<Input>(2);
    if (vertical != 0) inputs.Add(Mouse(MOUSE_WHEEL, vertical));
    if (horizontal != 0) inputs.Add(Mouse(MOUSE_HWHEEL, horizontal));
    if (inputs.Count > 0) Send(inputs.ToArray());
  }

  static bool IsExtended(int vk) {
    switch (vk) {
      case 0x21: case 0x22: case 0x23: case 0x24:            // PgUp PgDn End Home
      case 0x25: case 0x26: case 0x27: case 0x28:            // arrows
      case 0x2C: case 0x2D: case 0x2E:                       // PrtSc Insert Delete
      case 0x5B: case 0x5C: case 0x5D:                       // LWin RWin Menu
      case 0x6F: case 0x90: case 0xA3: case 0xA5:            // NumpadDiv NumLock RCtrl RAlt
        return true;
      default: return false;
    }
  }

  /**
   * One virtual key, down or up.
   *
   * The scan code is filled in even though the virtual key is given, because
   * plenty of software reads the scan code and ignores the rest — games via
   * DirectInput most of all. The extended bit matters just as much: without
   * it the arrow keys are the *numpad* arrows, and what they do then depends
   * on whether NumLock happens to be on at the far end.
   */
  public static void Key(int vk, bool down) {
    uint flags = down ? 0 : KEY_UP;
    if (IsExtended(vk)) flags |= KEY_EXTENDED;
    if (down) HeldKeys.Add(vk); else HeldKeys.Remove(vk);
    Send(new Input[] { Key((ushort)vk, (ushort)MapVirtualKey((uint)vk, MAPVK_VK_TO_VSC), flags) });
  }

  /**
   * Type characters as themselves, rather than as keys that might produce them.
   *
   * This is the whole answer to a class of bugs the virtual-key path could not
   * be fixed out of. A browser reports what the *layout* produced: Shift+1 on
   * a UK keyboard is `!`, and mapping that character's code point to a virtual
   * key gave 33, which is PageUp. Every symbol was wrong in some way like that,
   * and none of it could be right in general, because the server's layout is
   * not the client's — a French keyboard driving a US desktop cannot type `é`
   * by pressing keys at all.
   *
   * KEYEVENTF_UNICODE sidesteps the layout completely: the character is
   * delivered as a character. Surrogate pairs work by falling out of the loop,
   * since each UTF-16 unit is sent in turn.
   */
  public static void TypeText(string text) {
    if (string.IsNullOrEmpty(text)) return;
    List<Input> inputs = new List<Input>(text.Length * 2);
    foreach (char c in text) {
      inputs.Add(Key(0, c, KEY_UNICODE));
      inputs.Add(Key(0, c, KEY_UNICODE | KEY_UP));
    }
    // One call, so nothing can interleave in the middle of a word.
    Send(inputs.ToArray());
  }

  /**
   * Make the desktop's modifiers match what the viewer says it is holding.
   *
   * Reconciled rather than replayed, because the event most likely to go
   * missing is precisely a modifier's keyup: Alt+Tab takes focus out of the
   * page and the `up` for Alt is delivered to something else entirely. Replay
   * leaves Alt held down on somebody's desktop indefinitely, which turns every
   * later keystroke into a menu accelerator. Comparing against a known state
   * on every key event means at most one keystroke goes astray.
   *
   * @param mask 1 shift, 2 control, 4 alt, 8 meta
   */
  public static void SetModifiers(int mask) {
    Reconcile(0x10, (mask & 1) != 0);
    Reconcile(0x11, (mask & 2) != 0);
    Reconcile(0x12, (mask & 4) != 0);
    Reconcile(0x5B, (mask & 8) != 0);
  }

  static void Reconcile(int vk, bool wanted) {
    if (wanted == HeldKeys.Contains(vk)) return;
    Key(vk, wanted);
  }

  /**
   * Let go of everything.
   *
   * Sent when the viewer releases control, when the panel closes, and when the
   * browser tab loses focus. Anything held at that moment would otherwise stay
   * held with nobody left to release it.
   */
  public static void ReleaseAll() {
    foreach (int vk in new List<int>(HeldKeys)) Key(vk, false);
    foreach (int button in new List<int>(HeldButtons)) Button(button, false);
  }
}
"@
}

$stdout = [Console]::OpenStandardOutput()
$magic = [byte[]]@(0x4C, 0x4E, 0x44, 0x46)   # "LNDF"

function Write-Log($message) { [Console]::Error.WriteLine($message) }

$jpeg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
  Where-Object { $_.MimeType -eq 'image/jpeg' }

<#
  The displays this machine has, and the region each one covers.

  Read after the DPI declaration above, so these are real pixels rather than
  the logical ones Windows tells an unaware process about.
#>
function Get-Monitors {
  $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $list = @(
    [pscustomobject]@{
      id = 'all'; label = 'All displays'; primary = $false
      x = $virtual.X; y = $virtual.Y; width = $virtual.Width; height = $virtual.Height
    }
  )
  $index = 1
  foreach ($s in [System.Windows.Forms.Screen]::AllScreens) {
    $list += [pscustomobject]@{
      id = $s.DeviceName
      label = "Display $index" + $(if ($s.Primary) { ' (main)' } else { '' })
      primary = $s.Primary
      x = $s.Bounds.X; y = $s.Bounds.Y; width = $s.Bounds.Width; height = $s.Bounds.Height
    }
    $index++
  }
  return $list
}

$monitors = Get-Monitors
# A single-display machine has nothing to choose between, and `all` is exactly
# that display — so the list is reported as-is and the client hides the picker.
Write-Log ("monitors " + ($monitors | ConvertTo-Json -Compress -Depth 3))

$screen = $null
$small = $null
$smallG = $null
# The last width a viewer asked for, so a monitor change keeps their choice.
$wantedWidth = 0

<#
  Point the capture at a region and size every buffer to match.

  Called once at startup and again whenever the viewer picks a different
  display. Everything downstream of the bounds is rebuilt here — the two
  bitmaps, the scale, and the coordinate space the pointer is mapped through —
  because leaving any one of them behind is the DPI bug again in a new costume:
  a picture of one display with clicks landing on another.
#>
function Set-Monitor([string]$id) {
  $target = $script:monitors | Where-Object { $_.id -eq $id } | Select-Object -First 1
  if (-not $target) { $target = $script:monitors[0] }

  $bounds = New-Object System.Drawing.Rectangle $target.x, $target.y, $target.width, $target.height
  if ($script:screen -and $script:screen.Equals($bounds)) { return }
  $script:screen = $bounds
  $script:monitorId = $target.id

  if ($AllowInput) {
    # The injector needs the same bounds the capture uses, and it cannot read
    # them itself without repeating the DPI dance above. Normalised pointer
    # coordinates are relative to whatever is on screen, so sharing one display
    # confines the pointer to that display, which is what was asked for.
    [LandropInput]::Left = $bounds.X
    [LandropInput]::Top = $bounds.Y
    [LandropInput]::Width = $bounds.Width
    [LandropInput]::Height = $bounds.Height
  }

  # Scale is chosen from MaxWidth: a phone over Tailscale cannot use 1707px of
  # width, and halving it quarters the bytes. A viewer's own request survives a
  # monitor change — they are still holding the same phone.
  $wanted = if ($script:wantedWidth -gt 0) { [math]::Min($script:wantedWidth, $MaxWidth) } else { $MaxWidth }
  $script:outW = [int]([math]::Min($bounds.Width, [math]::Max(320, $wanted)))
  $script:outH = [int][math]::Round($bounds.Height * ($script:outW / $bounds.Width))
  Set-Target
  [LandropFrame]::Reset()
  Write-Log "capturing $($target.id) $($bounds.Width)x$($bounds.Height) -> $($script:outW)x$($script:outH)"
}

<# Rebuild the scaled bitmap the encoder reads from. #>
function Set-Target {
  if ($script:smallG) { $script:smallG.Dispose(); $script:small.Dispose() }
  $script:small = New-Object System.Drawing.Bitmap $script:outW, $script:outH
  $script:smallG = [System.Drawing.Graphics]::FromImage($script:small)
  $script:smallG.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
  $script:smallG.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighSpeed
}

Set-Monitor $Monitor
$outW = $script:outW
$outH = $script:outH

Write-Log "ready $($screen.Width)x$($screen.Height) -> ${outW}x${outH} q$Quality ${Fps}fps input=$AllowInput"

$encoder = New-Object System.Drawing.Imaging.EncoderParameters 1

<#
  Quality moves two things, and the second one is the one that matters.

  JPEG quality was 3 ms of a 40 ms frame — a dial that traded away detail and
  bought almost no frames. The scaler is where the time is: averaging costs
  37.3 ms and dropping costs 24.2. So below the midpoint this asks for the fast
  scaler too, which makes "Low" mean roughly a third more frames rather than
  slightly smaller ones.
#>
function Set-Quality([int]$q) {
  $script:encoder.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter (
    [System.Drawing.Imaging.Encoder]::Quality), ([long]$q)
  [LandropCapture]::Smooth = $q -ge 55
}
Set-Quality $Quality

<#
  Carry out one command.

  Nothing here decides anything about keys. Which virtual key, or whether to
  type a character instead, is worked out in lib/screen/keys.js and arrives
  already resolved — because that decision is the part with the bugs in it and
  it cannot be tested from here: injecting input needs an interactive desktop,
  which no test runner has.
#>
function Invoke-Input($cmd) {
  if (-not $AllowInput) { return }

  # Somebody is doing something, so something is about to change. Coming out
  # of the idle backoff here rather than waiting to notice means the first
  # click after a quiet spell is answered at the full frame rate.
  $script:idle = 0

  # Every command may carry the modifier state the viewer believes is held.
  # Applying it here, on all of them, means a modifier cannot survive a lost
  # keyup into the next click.
  if ($null -ne $cmd.mods) { [LandropInput]::SetModifiers([int]$cmd.mods) }

  switch ($cmd.do) {
    'move' {
      # Coordinates arrive normalised 0..1 so the client never needs to know
      # the real resolution, and a resize cannot desync the pointer.
      [LandropInput]::MoveAbsolute([double]$cmd.x, [double]$cmd.y)
    }

    'nudge' {
      # Relative movement, for the trackpad mode a phone needs.
      #
      # Absolute mapping is exact but only as precise as the surface it is
      # drawn from: on a 375px-wide phone one finger pixel is 4.5 desktop
      # pixels, so small targets are unhittable however good the arithmetic
      # is. Moving *by* a delta lets a slow drag place the pointer exactly.
      [LandropInput]::MoveRelative([double]$cmd.dx, [double]$cmd.dy)
    }

    'down' { [LandropInput]::Button([int]$cmd.button, $true) }
    'up'   { [LandropInput]::Button([int]$cmd.button, $false) }

    'wheel' {
      $v = 0; $h = 0
      if ($null -ne $cmd.delta)  { $v = [int]$cmd.delta }
      if ($null -ne $cmd.hdelta) { $h = [int]$cmd.hdelta }
      [LandropInput]::Wheel($v, $h)
    }

    'vk'   { [LandropInput]::Key([int]$cmd.vk, ($cmd.state -ne 'up')) }
    'text' { [LandropInput]::TypeText([string]$cmd.text) }

    # Modifiers only — already applied above. A key the mapper could not place
    # arrives as this, so the state stays right even when the key is dropped.
    'mods' { }

    'release' { [LandropInput]::ReleaseAll() }
  }
}

# Re-scale on demand. A phone showing 400 device pixels of width gains nothing
# from a 1707px JPEG except the bytes, and a laptop wants every one of them —
# so the viewer asks for what it can use and this follows.
function Set-Size([int]$width) {
  # Remembered even when it changes nothing here, so that switching displays
  # later still honours what this viewer can actually show.
  $script:wantedWidth = $width
  $target = [math]::Max(320, [math]::Min($script:screen.Width, $width))
  if ($target -eq $script:outW) { return }
  $script:outW = $target
  $script:outH = [int][math]::Round($script:screen.Height * ($target / $script:screen.Width))
  Set-Target
  # A different size is a different picture, but say so rather than relying on
  # the hash to notice: the viewer has nothing to show until a frame arrives.
  [LandropFrame]::Reset()
  Write-Log "resized -> $($script:outW)x$($script:outH)"
}

$paused = $false
$running = $true
$interval = [math]::Max(1, [int](1000 / $Fps))
$sw = [System.Diagnostics.Stopwatch]::StartNew()
# Consecutive frames the desktop refused to give up. See the capture below.
$skipped = 0

<#
  How thoroughly the change detector samples: every 2nd row, every 2nd pixel.

  Finer than the 4 the first version used, because the picture it now reads is
  the *scaled* one — the grab produces it directly, so there is no full-size
  frame left to hash. A caret two pixels wide in a 2560px desktop is one pixel
  in a 1280px picture, and half of it again would be asking to miss things.
  A quarter of the surface at 1280x800 costs 0.5 ms against a 48 ms frame.
#>
$hashStep = 2

<#
  Send a frame at least this often even when nothing has changed.

  Two things need it. A frame is dropped rather than queued when a viewer's
  socket is behind, so a change can be missed by exactly the person watching
  it; and a viewer joining a still desktop would otherwise wait for someone to
  move the mouse. Two seconds is half a frame per second of floor traffic.
#>
$heartbeatMs = 2000
$lastSentAt = 0

<#
  Ask less often once the desktop has stopped changing.

  Skipping an unchanged frame saves the encode and the bytes, but not the grab
  — and the grab is 40 ms of the 48, so a still desktop still costs a core.
  There is no notification for "the screen changed"; the only way to know is to
  look. So after a couple of seconds of nothing, this looks ten times a second
  instead of thirty, and returns to full rate on the first frame that differs.

  The cost is bounded and paid once: up to 100 ms before the first movement
  after an idle spell is noticed. It is not paid again until the desktop has
  been still for another two seconds.
#>
$idle = 0
$idleAfterFrames = $Fps * 2
$idleIntervalMs = 100

# Stats, reported on stderr every couple of seconds and shown in the panel.
$statsAt = 0
$statSent = 0
$statSkipped = 0
$statBytes = 0
$statCapture = 0.0
$statScale = 0.0
$statEncode = 0.0
# Pushing the bytes down the pipe, and the whole iteration including whatever
# is not any of the named stages. The two exist because the named stages once
# added up to 53 ms on a loop that was taking 95.
$statWrite = 0.0
$statLoop = 0.0
$loopMark = 0.0
# Reused across frames: a fresh MemoryStream and a ToArray per frame is an
# allocation and a 150 KB copy for nothing.
$encodeBuffer = New-Object System.IO.MemoryStream 262144
# Monitors are chosen by id; this is the one being captured.
$monitorId = $script:monitorId

# Reading stdin without blocking the capture loop.
#
# The obvious `[Console]::In.Peek()` cannot be used: on a *piped* stdin — which
# is exactly what a spawned child gets — Peek blocks until a byte arrives. The
# loop then never reached the capture at all and the stream produced zero
# frames while looking perfectly healthy from outside.
#
# One outstanding ReadAsync instead, checked for completion each pass. Partial
# lines accumulate until a newline turns up.
$stdin = [Console]::OpenStandardInput()
$readBuffer = New-Object byte[] 8192
$pending = $stdin.ReadAsync($readBuffer, 0, $readBuffer.Length)
$inbox = New-Object System.Text.StringBuilder

function Read-Commands {
  $lines = @()
  while ($script:pending.IsCompleted) {
    $count = $script:pending.Result
    if ($count -le 0) { break }   # stdin closed: the parent is gone
    [void]$script:inbox.Append([System.Text.Encoding]::UTF8.GetString($script:readBuffer, 0, $count))
    $script:pending = $script:stdin.ReadAsync($script:readBuffer, 0, $script:readBuffer.Length)
  }

  $text = $script:inbox.ToString()
  $cut = $text.LastIndexOf("`n")
  if ($cut -lt 0) { return $lines }
  $lines = $text.Substring(0, $cut).Split("`n")
  [void]$script:inbox.Clear()
  [void]$script:inbox.Append($text.Substring($cut + 1))
  return $lines
}

<#
  Drain stdin and apply whatever is there.

  Consecutive movement is merged before it is applied. A burst of six nudges is
  one journey and injecting it as six SetCursorPos calls is six times the work
  for the same destination; a burst of moves has only one destination that
  matters at all. Merging stops at anything that is not movement, because where
  the pointer was when a button went down is the whole meaning of a click.
#>
<#
  Tell the viewer where the pointer is, at its own rate.

  Its own rate, and not the frame rate, is the whole point. The picture is
  15-20 fps and skips whatever has not changed; a pointer that only moved when
  a frame happened to be sent would stutter on a busy desktop and freeze
  completely on a still one. Two numbers every 33 ms is nothing beside a
  146 KB frame, and they draw a pointer that moves at the viewer's own 60 Hz.

  Only when it has actually moved: a still pointer costs one comparison.

  Normalised against the captured region, the same frame of reference input
  arrives in — so a pointer that has wandered onto a display this capture is
  not showing reads as `not visible` rather than as an off-picture coordinate.
#>
$script:cursorAt = 0
$script:cursorX = -1
$script:cursorY = -1
$script:cursorShown = $false
$CURSOR_INTERVAL_MS = 33

function Publish-Cursor {
  $now = [Environment]::TickCount
  if (($now - $script:cursorAt) -lt $CURSOR_INTERVAL_MS) { return }
  $script:cursorAt = $now

  <#
    Paused means paused, including this.

    Pause exists so somebody can say "stop showing my screen for a minute",
    and a pointer moving over a frozen picture is still a live account of what
    that person is doing. It is also the one channel that would have kept
    reporting, because it does not go through the frame loop at all — so it
    says "gone" once and then says nothing.
  #>
  if ($script:paused) {
    if ($script:cursorShown) {
      $script:cursorShown = $false; $script:cursorX = -1; $script:cursorY = -1
      Write-Log 'cursor - - 0'
    }
    return
  }

  $x = 0; $y = 0; $showing = $false
  if (-not [LandropCursor]::Read([ref]$x, [ref]$y, [ref]$showing)) { return }

  $region = $script:screen
  $inside = $x -ge $region.X -and $x -lt ($region.X + $region.Width) -and
            $y -ge $region.Y -and $y -lt ($region.Y + $region.Height)
  $visible = $showing -and $inside

  if ($x -eq $script:cursorX -and $y -eq $script:cursorY -and $visible -eq $script:cursorShown) { return }
  $script:cursorX = $x; $script:cursorY = $y; $script:cursorShown = $visible

  if (-not $visible) { Write-Log 'cursor - - 0'; return }
  $nx = ($x - $region.X) / $region.Width
  $ny = ($y - $region.Y) / $region.Height
  Write-Log ("cursor {0:F4} {1:F4} 1" -f $nx, $ny)
}

function Invoke-Pending {
  $nudgeX = 0.0; $nudgeY = 0.0; $hasNudge = $false
  $moveX = 0.0; $moveY = 0.0; $hasMove = $false
  $wheelV = 0; $wheelH = 0; $hasWheel = $false

  foreach ($line in (Read-Commands)) {
    if (-not $script:running) { break }
    if ($line.Trim() -eq '') { continue }
    try {
      $cmd = $line | ConvertFrom-Json
    } catch {
      Write-Log "bad command: $($_.Exception.Message)"
      continue
    }

    # Deliberately if/elseif rather than a switch. PowerShell's switch is a
    # loop of its own, so `continue` inside one skips to the next *case*
    # instead of the next line — which would silently merge nothing.
    $motion = $false
    if ($AllowInput -and $cmd.type -eq 'input') {
      if ($cmd.do -eq 'nudge') {
        $nudgeX += [double]$cmd.dx; $nudgeY += [double]$cmd.dy; $hasNudge = $true; $motion = $true
      } elseif ($cmd.do -eq 'move') {
        $moveX = [double]$cmd.x; $moveY = [double]$cmd.y; $hasMove = $true; $motion = $true
      } elseif ($cmd.do -eq 'wheel') {
        if ($null -ne $cmd.delta) { $wheelV += [int]$cmd.delta }
        if ($null -ne $cmd.hdelta) { $wheelH += [int]$cmd.hdelta }
        $hasWheel = $true; $motion = $true
      }
    }
    if ($motion) { continue }

    # Not movement: everything queued has to land first, in order, because
    # where the pointer was when the button went down is what a click means.
    if ($AllowInput) {
      if ($hasNudge) { [LandropInput]::MoveRelative($nudgeX, $nudgeY); $nudgeX = 0.0; $nudgeY = 0.0; $hasNudge = $false }
      if ($hasMove) { [LandropInput]::MoveAbsolute($moveX, $moveY); $hasMove = $false }
      if ($hasWheel) { [LandropInput]::Wheel($wheelV, $wheelH); $wheelV = 0; $wheelH = 0; $hasWheel = $false }
    }

    switch ($cmd.type) {
      'input'   { Invoke-Input $cmd }
      'quality' {
        Set-Quality ([int]$cmd.value)
        # Same picture, different bytes — the hash cannot tell, so say so.
        [LandropFrame]::Reset()
      }
      'size'    { Set-Size ([int]$cmd.width) }
      'monitor' { Set-Monitor ([string]$cmd.id) }
      # "Send the next frame whatever it looks like." A viewer who has just
      # joined is looking at nothing, and a still desktop would leave them
      # there until somebody moved the mouse.
      'refresh' { [LandropFrame]::Reset() }
      'pause'   { $script:paused = $true; Write-Log 'paused' }
      'resume'  { $script:paused = $false; [LandropFrame]::Reset(); Write-Log 'resumed' }
      # A flag rather than an exception: stopping is the normal way this
      # ends, and throwing wrote a PowerShell stack trace to the log every
      # time a viewer closed the panel.
      <#
        The clipboard on the far side.

        Gated on -AllowInput, and that is the honest gate rather than a
        cautious one: anybody who can drive the keyboard can already open a
        terminal there and read anything they like. What it must never be is
        available to a *watcher*, who agreed to be seen and not read.

        Base64 on one line because clipboard text is arbitrary — newlines in
        it would otherwise look like four more commands to the reader on the
        other end, and stderr is line-oriented.
      #>
      'clipboard' {
        if (-not $AllowInput) { break }
        try {
          if ($cmd.action -eq 'set') {
            Set-Clipboard -Value ([string]$cmd.text)
          } elseif ($cmd.action -eq 'get') {
            $text = Get-Clipboard -Raw
            if ($null -eq $text) { $text = '' }
            # A clipboard holding a 40 MB spreadsheet is not worth a 53 MB
            # base64 line through a pipe sized for JSON commands.
            if ($text.Length -gt 65536) { $text = $text.Substring(0, 65536) }
            Write-Log ("clipboard " +
              [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($text)))
          }
        } catch {
          Write-Log "clipboard failed: $($_.Exception.Message)"
        }
      }

      'stop'    { $script:running = $false }
    }
  }

  if ($AllowInput) {
    if ($hasNudge) { [LandropInput]::MoveRelative($nudgeX, $nudgeY) }
    if ($hasMove) { [LandropInput]::MoveAbsolute($moveX, $moveY) }
    if ($hasWheel) { [LandropInput]::Wheel($wheelV, $wheelH) }
  }
}

try {
  while ($running) {
    $started = $sw.ElapsedMilliseconds
    $now = $sw.Elapsed.TotalMilliseconds
    if ($loopMark -gt 0) { $statLoop += $now - $loopMark }
    $loopMark = $now
    Invoke-Pending
    if (-not $running) { break }

    if (-not $paused) {
      <#
        A frame that cannot be read is skipped, not fatal.

        `CopyFromScreen` throws "The handle is invalid" whenever this process
        cannot reach the input desktop, and the two ordinary reasons for that
        are both temporary: the workstation is locked, and a UAC prompt has
        moved the user to the secure desktop. Letting the exception out ended
        the session for good — lock your laptop for ten seconds and the viewer
        had to reconnect, having been told nothing. Skipping instead freezes
        the picture, which is exactly what is true, and it resumes by itself
        when the desktop comes back.
      #>
      try {
        $t0 = $sw.Elapsed.TotalMilliseconds
        $ddc = $script:smallG.GetHdc()
        try {
          $grabbed = [LandropCapture]::Grab($ddc, $script:outW, $script:outH,
            $script:screen.X, $script:screen.Y, $script:screen.Width, $script:screen.Height)
        } finally {
          $script:smallG.ReleaseHdc($ddc)
        }
        if (-not $grabbed) { throw 'the desktop could not be read' }
        $t1 = $sw.Elapsed.TotalMilliseconds

        <#
          Nothing to send unless the desktop actually changed.

          Almost every frame of a desktop is identical to the one before, and
          each of those used to cost a full downscale and a full JPEG encode to
          deliver a picture the viewer already had. Asking first costs 0.93 ms
          and saves 26 ms — and the bytes, which is what a phone notices.

          The heartbeat is the other half: see the note where it is defined.
          Without it a dropped frame leaves somebody looking at a stale desktop
          until it happens to change again.
        #>
        $due = ($t1 - $script:lastSentAt) -ge $script:heartbeatMs
        if (-not [LandropFrame]::Changed($script:small, $script:hashStep, $script:hashStep) -and -not $due) {
          $script:statSkipped++
          $script:statCapture += $t1 - $t0
          $script:idle++
        } else {
          $script:idle = 0
          $t2 = $sw.Elapsed.TotalMilliseconds

          $script:encodeBuffer.SetLength(0)
          $script:encodeBuffer.Position = 0
          $script:small.Save($script:encodeBuffer, $jpeg, $encoder)
          $count = [int]$script:encodeBuffer.Length
          # GetBuffer hands back the stream's own array rather than a copy of
          # it, which is the whole reason the stream is reused — so the length
          # has to come from the stream, not from the array.
          $bytes = $script:encodeBuffer.GetBuffer()
          $t3 = $sw.Elapsed.TotalMilliseconds

          $length = [BitConverter]::GetBytes([uint32]$count)
          if ([BitConverter]::IsLittleEndian) { [Array]::Reverse($length) }
          $stdout.Write($magic, 0, 4)
          $stdout.Write($length, 0, 4)
          $stdout.Write($bytes, 0, $count)
          $stdout.Flush()
          $t4 = $sw.Elapsed.TotalMilliseconds
          $script:statWrite += $t4 - $t3

          $script:lastSentAt = $t1
          $script:statSent++
          $script:statBytes += $count
          $script:statCapture += $t1 - $t0
          # Scaling happens inside the grab now, so this is only the hash.
          $script:statScale += $t2 - $t1
          $script:statEncode += $t3 - $t2
        }

        if ($skipped -gt 0) { Write-Log "desktop is back after $skipped skipped frames"; $skipped = 0 }
      } catch {
        # Once at the start and then rarely: an unattended machine could be
        # locked for hours, and a line a frame would be a log the size of the
        # session.
        if ($skipped -eq 0) { Write-Log "desktop unreadable: $($_.Exception.Message)" }
        $skipped++
        if ($skipped % ($Fps * 30) -eq 0) { Write-Log "still unreadable after $skipped frames" }
      }
    }

    <#
      The wait between frames is where the input actually gets handled.

      This used to be one Start-Sleep, which meant commands were read once a
      frame — so at 15 fps a click waited up to 66 ms behind the picture it was
      aimed at, and the pointer moved in visible steps rather than a line. The
      capture's pace has nothing to do with how fast a pointer should respond,
      and pumping every 2 ms costs about 25 passes a frame of doing nothing.
    #>
    <#
      What the panel's readout is made of.

      Reported rather than guessed, because every number in this pipeline was
      wrong when it was reasoned about instead of measured. `capture` is the
      one that matters most and the one nothing else can see: it is a readback
      of the framebuffer, it does not get faster with a smaller output, and it
      is the floor under any frame rate this can reach.
    #>
    $now = $sw.ElapsedMilliseconds
    if (($now - $statsAt) -ge 2000) {
      $seconds = ($now - $statsAt) / 1000
      $handled = [math]::Max(1, $statSent + $statSkipped)
      Write-Log ("stats fps={0} sent={1} skipped={2} bytes={3} capture={4} scale={5} encode={6} write={7} loop={8} monitor={9}" -f `
        [math]::Round($statSent / $seconds, 1), $statSent, $statSkipped, $statBytes,
        [math]::Round($statCapture / $handled, 1),
        [math]::Round($statScale / [math]::Max(1, $statSent), 1),
        [math]::Round($statEncode / [math]::Max(1, $statSent), 1),
        [math]::Round($statWrite / [math]::Max(1, $statSent), 1),
        [math]::Round($statLoop / $handled, 1),
        $script:monitorId)
      $statsAt = $now
      $statSent = 0; $statSkipped = 0; $statBytes = 0
      $statCapture = 0.0; $statScale = 0.0; $statEncode = 0.0
      $statWrite = 0.0; $statLoop = 0.0
    }

    $wait = if ($idle -gt $idleAfterFrames) { [math]::Max($interval, $idleIntervalMs) } else { $interval }
    while ($running -and ($sw.ElapsedMilliseconds - $started) -lt $wait) {
      Invoke-Pending
      # Here rather than beside the encode: this loop runs whether or not a
      # frame was sent, which is exactly the case the pointer has to survive.
      Publish-Cursor
      [System.Threading.Thread]::Sleep(2)
    }
  }
} finally {
  # Nothing may be left held on somebody else's desktop.
  if ($AllowInput) { try { [LandropInput]::ReleaseAll() } catch { } }
  $smallG.Dispose(); $small.Dispose()
  try { [void][LandropDpi]::timeEndPeriod(1) } catch { }
  Write-Log 'stopped'
}
