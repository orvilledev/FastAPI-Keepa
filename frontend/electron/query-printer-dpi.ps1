# Asks a Windows-installed Zebra printer for its print-head DPI.
# Printer name is passed as ZPL_PRINTER. Writes one JSON object to stdout.
$ErrorActionPreference = 'Stop'

$printerName = $env:ZPL_PRINTER
if ([string]::IsNullOrWhiteSpace($printerName)) { throw 'Printer name is required.' }

$source = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class RawPrinterQuery {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }

  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool OpenPrinter(string src, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool StartDocPrinter(IntPtr hPrinter, int level, ref DOCINFO di);
  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true)]
  static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true)]
  static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true)]
  static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]
  static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);
  [DllImport("winspool.Drv", EntryPoint = "ReadPrinter", SetLastError = true)]
  static extern bool ReadPrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwRead);

  static void WriteBytes(IntPtr hPrinter, byte[] bytes) {
    IntPtr pBytes = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, pBytes, bytes.Length);
      int written;
      if (!WritePrinter(hPrinter, pBytes, bytes.Length, out written))
        throw new Exception("WritePrinter failed (error " + Marshal.GetLastWin32Error() + ").");
    } finally {
      Marshal.FreeHGlobal(pBytes);
    }
  }

  static string ReadResponse(IntPtr hPrinter) {
    byte[] buffer = new byte[1024];
    IntPtr pBuf = Marshal.AllocHGlobal(buffer.Length);
    try {
      var collected = new StringBuilder();
      for (int attempt = 0; attempt < 25; attempt++) {
        int read;
        if (ReadPrinter(hPrinter, pBuf, buffer.Length, out read) && read > 0) {
          Marshal.Copy(pBuf, buffer, 0, read);
          collected.Append(Encoding.ASCII.GetString(buffer, 0, read));
          if (collected.ToString().IndexOf('\n') >= 0 || collected.Length >= 8) break;
        } else {
          Thread.Sleep(40);
        }
      }
      return collected.ToString();
    } finally {
      Marshal.FreeHGlobal(pBuf);
    }
  }

  public static string Query(string printerName, string command) {
    IntPtr hPrinter;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero))
      throw new Exception("Could not open printer '" + printerName + "' (error " + Marshal.GetLastWin32Error() + ").");
    try {
      DOCINFO di = new DOCINFO();
      di.pDocName = "ZPL DPI Query";
      di.pDataType = "RAW";
      if (!StartDocPrinter(hPrinter, 1, ref di))
        throw new Exception("StartDocPrinter failed (error " + Marshal.GetLastWin32Error() + ").");
      try {
        if (!StartPagePrinter(hPrinter))
          throw new Exception("StartPagePrinter failed (error " + Marshal.GetLastWin32Error() + ").");
        try {
          WriteBytes(hPrinter, Encoding.ASCII.GetBytes(command));
          return ReadResponse(hPrinter);
        } finally {
          EndPagePrinter(hPrinter);
        }
      } finally {
        EndDocPrinter(hPrinter);
      }
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
'@

Add-Type -TypeDefinition $source -Language CSharp

function Write-Result($ok, $dpi, $sourceName, $raw, $message) {
  $payload = @{
    ok = [bool]$ok
    dpi = $dpi
    source = $sourceName
    raw = $raw
    message = $message
  }
  $payload | ConvertTo-Json -Compress
}

$raw = ''
try {
  $raw = [RawPrinterQuery]::Query($printerName, "! U1 getvar `"head.resolution.in_dpi`"`r`n")
  if ([string]::IsNullOrWhiteSpace($raw)) {
    $raw = [RawPrinterQuery]::Query($printerName, "~HI`r`n")
  }
} catch {
  $raw = ''
}

if (-not [string]::IsNullOrWhiteSpace($raw)) {
  Write-Result $true $null 'printer' $raw.Trim() 'Read the printer response.'
  exit 0
}

# Driver resolution is only trusted for Zebra / ZDesigner queues. Office printers
# often report 600 dpi and would make a 2.25 x 1.25 label print oversized.
if ($printerName -match 'zebra|zdesigner|\bzd\d|\bgk\d|\bgx\d|\bzt\d|\bgt\d') {
  try {
    Add-Type -AssemblyName System.Drawing
    $settings = New-Object System.Drawing.Printing.PrinterSettings
    $settings.PrinterName = $printerName
    if ($settings.IsValid) {
      $resolution = $settings.DefaultPageSettings.PrinterResolution
      $x = [int]$resolution.X
      if ($x -eq 203 -or $x -eq 300 -or $x -eq 600) {
        Write-Result $true $x 'driver' '' 'Read the Windows printer resolution.'
        exit 0
      }
    }
  } catch {
    # Fall through to the unknown result.
  }
}

Write-Result $false $null 'unknown' '' 'Could not read this printer''s resolution.'
