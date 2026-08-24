# LANDROP desktop audio capture (§ remote desktop).
#
# A sibling of capture.ps1, not a part of it. Two processes rather than one
# because the two streams fail differently and should not take each other down:
# the picture stalls if a frame takes too long to encode, audio stalls if a
# 10 ms poll is missed, and a shared loop would hand each of those failures to
# the other. It also means sound can be switched on and off without restarting
# the capture, which is the thing a viewer actually does.
#
# stdout carries `LNDA` + a big-endian uint32 length + signed 16-bit
# little-endian interleaved PCM, and nothing else. Every diagnostic goes to
# stderr. The format line on stderr is read by the parent:
#
#   ready rate=48000 channels=2 source=float32
#
# stdin carries one JSON command per line, of which only `stop` is understood.
#
# ── Why WASAPI loopback, in hand-written interop ──────────────────────
#
# There is no ffmpeg on this machine and no C++ toolchain to build a native
# node module with — the same constraint that decided the video capture and the
# SQLite driver. What is left is what ships with Windows: the WASAPI COM
# interfaces, declared here in the C# that Add-Type compiles in memory. It is
# more code than a dependency would have been and it adds nothing to install.
#
# Loopback capture (AUDCLNT_STREAMFLAGS_LOOPBACK) reads what the *render*
# endpoint is playing, which is the whole point: it is the desktop's sound, not
# a microphone. Nothing on the machine is recorded that is not already coming
# out of the speakers.

param(
  # A cap, not a target. The endpoint mixes at whatever it mixes at and shared
  # mode will not resample for us; anything above this is refused rather than
  # streamed, because 192 kHz of PCM over a phone link helps nobody.
  [int]$MaxRate = 96000
)

$ErrorActionPreference = 'Stop'

# The conversion loop lives in C# rather than PowerShell for one measured
# reason: 48000 samples a second through a PowerShell pipeline is not a slow
# implementation of this, it is a non-working one. The whole capture is a
# single static call the script blocks in.
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
public class LandropMMDeviceEnumerator { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ILandropDeviceEnumerator {
  int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
  int GetDefaultAudioEndpoint(int dataFlow, int role, out ILandropDevice endpoint);
  int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out ILandropDevice device);
  int RegisterEndpointNotificationCallback(IntPtr client);
  int UnregisterEndpointNotificationCallback(IntPtr client);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ILandropDevice {
  int Activate(ref Guid iid, int clsCtx, IntPtr activationParams,
               [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  int OpenPropertyStore(int access, out IntPtr store);
  int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  int GetState(out int state);
}

[ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ILandropAudioClient {
  int Initialize(int shareMode, int streamFlags, long bufferDuration,
                 long periodicity, IntPtr format, IntPtr sessionGuid);
  int GetBufferSize(out uint frames);
  int GetStreamLatency(out long latency);
  int GetCurrentPadding(out uint padding);
  int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
  int GetMixFormat(out IntPtr format);
  int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
  int Start();
  int Stop();
  int Reset();
  int SetEventHandle(IntPtr handle);
  int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
}

[ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ILandropCaptureClient {
  int GetBuffer(out IntPtr data, out uint frames, out uint flags,
                out ulong devicePosition, out ulong qpcPosition);
  int ReleaseBuffer(uint frames);
  int GetNextPacketSize(out uint frames);
}

[StructLayout(LayoutKind.Sequential, Pack = 1)]
public struct LandropWaveFormat {
  public ushort FormatTag;
  public ushort Channels;
  public uint SamplesPerSec;
  public uint AvgBytesPerSec;
  public ushort BlockAlign;
  public ushort BitsPerSample;
  public ushort ExtraSize;
}

public static class LandropAudio {
  const int RENDER = 0, CONSOLE = 0;
  const int SHARED = 0;
  const int LOOPBACK = 0x00020000;
  const uint SILENT = 0x2;
  const int DEVICE_INVALIDATED = unchecked((int)0x88890004);

  // WAVE_FORMAT_EXTENSIBLE names the real sample type in a GUID rather than in
  // the format tag, and a modern endpoint always uses it.
  static readonly Guid SubtypeFloat = new Guid("00000003-0000-0010-8000-00aa00389b71");

  static volatile bool stopped;

  /** "LNDA" — the marker screen.js scans stdout for. */
  static readonly byte[] Magic = new byte[] { 0x4C, 0x4E, 0x44, 0x41 };

  static void Check(int hr, string what) {
    if (hr < 0) throw new Exception(what + " (0x" + hr.ToString("X8") + ")");
  }

  /**
   * Stops when the parent says so, or when it goes away.
   *
   * A blocking read on its own thread rather than the poll-and-continue shape
   * capture.ps1 needs: there is nothing else for this thread to do, and the
   * capture loop must not spend any of its 10 ms budget asking about stdin.
   */
  static void WatchStdin() {
    try {
      Stream input = Console.OpenStandardInput();
      byte[] buffer = new byte[256];
      while (true) {
        int read = input.Read(buffer, 0, buffer.Length);
        if (read <= 0) break;   // the parent closed it: we are done
        string text = System.Text.Encoding.UTF8.GetString(buffer, 0, read);
        if (text.IndexOf("stop", StringComparison.Ordinal) >= 0) break;
      }
    } catch { }
    stopped = true;
  }

  public static void Run(int maxRate) {
    Thread watcher = new Thread(WatchStdin);
    watcher.IsBackground = true;
    watcher.Start();

    ILandropDeviceEnumerator enumerator =
      (ILandropDeviceEnumerator)(new LandropMMDeviceEnumerator());
    ILandropDevice device;
    Check(enumerator.GetDefaultAudioEndpoint(RENDER, CONSOLE, out device),
          "no default playback device");

    Guid clientId = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    object clientObject;
    Check(device.Activate(ref clientId, 1, IntPtr.Zero, out clientObject),
          "could not open the playback endpoint");
    ILandropAudioClient client = (ILandropAudioClient)clientObject;

    IntPtr formatPtr;
    Check(client.GetMixFormat(out formatPtr), "could not read the mix format");
    LandropWaveFormat format = (LandropWaveFormat)
      Marshal.PtrToStructure(formatPtr, typeof(LandropWaveFormat));

    bool isFloat;
    if (format.FormatTag == 0xFFFE) {
      // WAVEFORMATEXTENSIBLE: the SubFormat GUID sits 24 bytes in, past the
      // 18-byte WAVEFORMATEX, the valid-bits union and the channel mask.
      byte[] subtype = new byte[16];
      Marshal.Copy(new IntPtr(formatPtr.ToInt64() + 24), subtype, 0, 16);
      isFloat = new Guid(subtype) == SubtypeFloat;
    } else {
      isFloat = format.FormatTag == 3;
    }

    int rate = (int)format.SamplesPerSec;
    int sourceChannels = format.Channels;
    int bytesPerSample = format.BitsPerSample / 8;
    if (rate > maxRate) throw new Exception("endpoint mixes at " + rate + " Hz, above the cap");
    if (!isFloat && format.BitsPerSample != 16 && format.BitsPerSample != 32)
      throw new Exception("unsupported sample size " + format.BitsPerSample);

    // Anything above stereo is folded down here rather than sent. A 7.1 mix is
    // four times the bytes to arrive at two speakers on a phone, and the
    // browser would fold it anyway — badly, and after paying for it.
    int outChannels = sourceChannels > 2 ? 2 : sourceChannels;

    // 200 ms of endpoint buffer. Only a ceiling on how far behind a missed
    // poll may fall before samples are lost; it is not added latency.
    Check(client.Initialize(SHARED, LOOPBACK, 2000000L, 0, formatPtr, IntPtr.Zero),
          "could not open the loopback stream");
    Marshal.FreeCoTaskMem(formatPtr);

    Guid captureId = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
    object captureObject;
    Check(client.GetService(ref captureId, out captureObject), "no capture service");
    ILandropCaptureClient capture = (ILandropCaptureClient)captureObject;

    Console.Error.WriteLine("ready rate=" + rate + " channels=" + outChannels +
      " source=" + (isFloat ? "float" : "pcm") + format.BitsPerSample +
      "x" + sourceChannels);

    // Packets are flushed in runs of about 20 ms. Smaller writes would mean a
    // WebSocket frame every 3 ms and per-message overhead larger than the
    // audio; larger ones are latency the viewer cannot get back.
    int flushBytes = rate * outChannels * 2 / 50;
    byte[] pending = new byte[flushBytes * 4];
    int pendingCount = 0;
    Stream stdout = Console.OpenStandardOutput();

    Check(client.Start(), "could not start the loopback stream");
    try {
      while (!stopped) {
        uint available;
        int hr = capture.GetNextPacketSize(out available);
        if (hr == DEVICE_INVALIDATED) {
          // The default endpoint changed under us — headphones in, a monitor
          // asleep. Exiting is right: the parent restarts against whatever the
          // new default is, which is the device the sound is now coming out of.
          Console.Error.WriteLine("endpoint changed");
          return;
        }
        Check(hr, "could not size the next packet");

        if (available == 0) {
          // 5 ms against a 200 ms buffer: forty missed polls before a sample
          // is at risk, and 5 ms of idle CPU is nothing.
          Thread.Sleep(5);
          if (pendingCount > 0) { Emit(stdout, pending, pendingCount); pendingCount = 0; }
          continue;
        }

        while (available != 0 && !stopped) {
          IntPtr data; uint frames, flags; ulong position, qpc;
          hr = capture.GetBuffer(out data, out frames, out flags, out position, out qpc);
          if (hr == DEVICE_INVALIDATED) { Console.Error.WriteLine("endpoint changed"); return; }
          Check(hr, "could not read the capture buffer");

          if (frames > 0) {
            int want = (int)frames * outChannels * 2;
            if (pendingCount + want > pending.Length) {
              Array.Resize(ref pending, pendingCount + want);
            }
            if ((flags & SILENT) != 0) {
              // The buffer's contents are undefined when this flag is set, so
              // the zeros are written rather than read. Silence is sent rather
              // than skipped: a gap in the stream makes the viewer resynchronise
              // its clock, and a stream that resynchronises between every two
              // words is a stream that clicks between every two words.
              Array.Clear(pending, pendingCount, want);
              pendingCount += want;
            } else {
              pendingCount += Convert(data, (int)frames, sourceChannels, outChannels,
                                      isFloat, bytesPerSample, pending, pendingCount);
            }
          }

          Check(capture.ReleaseBuffer(frames), "could not release the capture buffer");
          if (pendingCount >= flushBytes) { Emit(stdout, pending, pendingCount); pendingCount = 0; }
          Check(capture.GetNextPacketSize(out available), "could not size the next packet");
        }
      }
    } finally {
      if (pendingCount > 0) Emit(stdout, pending, pendingCount);
      try { client.Stop(); } catch { }
      Console.Error.WriteLine("stopped");
    }
  }

  /**
   * One endpoint packet to signed 16-bit little-endian, interleaved.
   *
   * @returns bytes written
   */
  static int Convert(IntPtr data, int frames, int sourceChannels, int outChannels,
                     bool isFloat, int bytesPerSample, byte[] into, int at) {
    int raw = frames * sourceChannels * bytesPerSample;
    byte[] source = new byte[raw];
    Marshal.Copy(data, source, 0, raw);

    int written = 0;
    for (int frame = 0; frame < frames; frame++) {
      for (int channel = 0; channel < outChannels; channel++) {
        int index = (frame * sourceChannels + channel) * bytesPerSample;
        float value;
        if (isFloat) {
          value = BitConverter.ToSingle(source, index);
        } else if (bytesPerSample == 2) {
          value = BitConverter.ToInt16(source, index) / 32768f;
        } else {
          value = BitConverter.ToInt32(source, index) / 2147483648f;
        }

        // Fold the centre channel into both fronts at the conventional -3 dB.
        // Without it, dialogue in a 5.1 mix — which is almost entirely in the
        // centre — disappears from a stereo fold-down completely.
        if (sourceChannels > 2) {
          int centre = (frame * sourceChannels + 2) * bytesPerSample;
          float middle = isFloat
            ? BitConverter.ToSingle(source, centre)
            : bytesPerSample == 2
              ? BitConverter.ToInt16(source, centre) / 32768f
              : BitConverter.ToInt32(source, centre) / 2147483648f;
          value += middle * 0.7071f;
        }

        // Clip rather than wrap. A wrapped sample is not a loud sample, it is
        // a click at full scale.
        if (value > 1f) value = 1f;
        if (value < -1f) value = -1f;
        short sample = (short)(value * 32767f);
        into[at + written] = (byte)(sample & 0xFF);
        into[at + written + 1] = (byte)((sample >> 8) & 0xFF);
        written += 2;
      }
    }
    return written;
  }

  static void Emit(Stream stdout, byte[] buffer, int count) {
    byte[] length = BitConverter.GetBytes((uint)count);
    if (BitConverter.IsLittleEndian) Array.Reverse(length);
    stdout.Write(Magic, 0, 4);
    stdout.Write(length, 0, 4);
    stdout.Write(buffer, 0, count);
    stdout.Flush();
  }
}
"@

try {
  [LandropAudio]::Run($MaxRate)
} catch {
  # One line, not a stack trace: the parent logs whatever appears here, and the
  # useful part is always the message — "no default playback device" on a box
  # with no sound card, which is an answer rather than a fault.
  [Console]::Error.WriteLine("audio capture failed: $($_.Exception.Message)")
  exit 1
}
