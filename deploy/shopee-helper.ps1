# Helper Shopee untuk PC live (Windows).
# Mencari Session ID live yang sedang jalan di Shopee Live Studio lalu mengirimnya ke dashboard,
# jadi kartu Shopee tersambung sendiri tanpa tempel link.
#
# Juga: kirim cuplikan jendela Shopee Live Studio tiap ~1,5 detik sebagai preview video
# di dashboard (API Shopee tidak memberi video live). Matikan dengan -NoPreview.
#
# Sumber yang dicek tiap 10 detik:
#   1. File log/cache Shopee Live Studio yang baru berubah (folder AppData yang namanya mengandung "shopee")
#   2. Clipboard PC: kalau ada link live Shopee yang di-copy
#
# Pakai:
#   Cek dulu (tidak mengirim apa pun):  powershell -ExecutionPolicy Bypass -File shopee-helper.ps1 -Scan
#   Jalan terus:                         powershell -ExecutionPolicy Bypass -File shopee-helper.ps1
#   Pasang sekali, jalan sendiri tiap PC nyala:
#       powershell -ExecutionPolicy Bypass -File shopee-helper.ps1 -Install -Dashboard https://... -Key KUNCI
#   Copot:                               powershell -ExecutionPolicy Bypass -File shopee-helper.ps1 -Uninstall

param(
	[switch]$Scan,
	[switch]$Install,          # pasang sekali: jalan sendiri tiap Windows login (tanpa admin)
	[switch]$Uninstall,
	[string]$Dashboard = "https://live.moncerindonesiajaya.com",
	[string]$Key = "",         # isi sama dengan INGEST_KEY di .env server
	[switch]$NoPreview         # jangan kirim cuplikan layar Live Studio
)

$ErrorActionPreference = "SilentlyContinue"
$SessionRe = '(?i)(?:session(?:_id|id)?|sessionid)["'' ]?[=:/]\s*"?(\d{8,12})'
$LinkRe = '(?i)https?://\S*(?:shopee\.co\.id|shp\.ee|shope\.ee)\S*'
$Roots = @($env:APPDATA, $env:LOCALAPPDATA, $env:ProgramData, (Join-Path $env:USERPROFILE "Documents")) | Where-Object { $_ -and (Test-Path $_) }

function Get-ShopeeFolders {
	foreach ($r in $Roots) {
		Get-ChildItem -Path $r -Directory -Depth 1 -ErrorAction SilentlyContinue |
			Where-Object { $_.FullName -match '(?i)shopee' }
	}
}

# Last part of a file, readable even while Live Studio still writes to it.
function Read-Tail([string]$path, [int]$bytes = 262144) {
	try {
		$fs = [System.IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
		try {
			$len = $fs.Length
			$start = [Math]::Max(0, $len - $bytes)
			$fs.Seek($start, 'Begin') | Out-Null
			$buf = New-Object byte[] ($len - $start)
			$n = $fs.Read($buf, 0, $buf.Length)
			return [System.Text.Encoding]::UTF8.GetString($buf, 0, $n)
		} finally { $fs.Close() }
	} catch { return "" }
}

function Find-SessionInFiles([int]$minutes = 20) {
	$since = (Get-Date).AddMinutes(-$minutes)
	$files = foreach ($d in Get-ShopeeFolders) {
		Get-ChildItem -Path $d.FullName -File -Recurse -ErrorAction SilentlyContinue |
			Where-Object { $_.LastWriteTime -gt $since -and $_.Length -lt 200MB -and $_.Extension -match '^\.(log|txt|json|ldb|xml|ini|cfg)$|^$' }
	}
	foreach ($f in ($files | Sort-Object LastWriteTime -Descending | Select-Object -First 25)) {
		$found = [regex]::Matches((Read-Tail $f.FullName), $SessionRe)
		if ($found.Count -gt 0) { return @{ session = $found[$found.Count - 1].Groups[1].Value; file = $f.FullName } }
	}
	return $null
}

# Every session number seen in Shopee Live Studio files changed lately, newest first.
# The dashboard asks Shopee which one is this shop's running live, so old ones don't matter.
function Find-SessionCandidates([int]$minutes = 30) {
	$since = (Get-Date).AddMinutes(-$minutes)
	$files = foreach ($d in Get-ShopeeFolders) {
		Get-ChildItem -Path $d.FullName -File -Recurse -ErrorAction SilentlyContinue |
			Where-Object { $_.LastWriteTime -gt $since -and $_.Length -lt 200MB -and $_.Extension -match '^\.(log|txt|json|ldb|xml|ini|cfg)$|^$' }
	}
	$seen = New-Object System.Collections.Generic.List[string]
	foreach ($f in ($files | Sort-Object LastWriteTime -Descending | Select-Object -First 25)) {
		$found = [regex]::Matches((Read-Tail $f.FullName), $SessionRe)
		for ($i = $found.Count - 1; $i -ge 0; $i--) {
			$v = $found[$i].Groups[1].Value
			if (-not $seen.Contains($v)) { $seen.Add($v) }
			if ($seen.Count -ge 15) { return $seen.ToArray() }
		}
	}
	return $seen.ToArray()
}

function Find-SessionInClipboard {
	$t = (Get-Clipboard -Raw) -as [string]
	if (-not $t) { return $null }
	$m = [regex]::Match($t, $LinkRe)
	if (-not $m.Success) { return $null }
	$s = [regex]::Match($m.Value, '(?i)session(?:_id)?[=/](\d+)')
	if ($s.Success) { return @{ session = $s.Groups[1].Value; file = "clipboard" } }
	if ($m.Value -match '(?i)shp\.ee|shope\.ee') { return @{ link = $m.Value; file = "clipboard" } }
	return $null
}


# ---------- preview: screenshot of the Shopee Live Studio window ----------
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System; using System.Drawing; using System.Drawing.Imaging; using System.IO; using System.Runtime.InteropServices;
public static class MijCap {
	[StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
	[DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
	[DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
	[DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
	// PrintWindow with PW_RENDERFULLCONTENT also works when the window is behind other windows (not when minimized).
	public static byte[] Grab(IntPtr h, int maxW, long quality) {
		if (h == IntPtr.Zero || IsIconic(h)) return null;
		RECT r; if (!GetWindowRect(h, out r)) return null;
		int w = r.R - r.L, hh = r.B - r.T; if (w < 200 || hh < 150) return null;
		using (var bmp = new Bitmap(w, hh)) {
			using (var g = Graphics.FromImage(bmp)) { var dc = g.GetHdc(); bool ok = PrintWindow(h, dc, 2); g.ReleaseHdc(dc); if (!ok) return null; }
			double s = Math.Min(1.0, (double)maxW / w);
			using (var small = new Bitmap(bmp, Math.Max(1, (int)(w * s)), Math.Max(1, (int)(hh * s))))
			using (var ms = new MemoryStream()) {
				var enc = Array.Find(ImageCodecInfo.GetImageEncoders(), e => e.MimeType == "image/jpeg");
				var p = new EncoderParameters(1); p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
				small.Save(ms, enc, p); return ms.ToArray();
			}
		}
	}
}
"@ -ErrorAction SilentlyContinue

# The Shopee Live Studio main window (biggest visible window of a process with "shopee" in its name or title).
function Get-LiveStudioWindow {
	Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match '(?i)shopee' -or $_.MainWindowTitle -match '(?i)shopee.*(live|studio)|live.*studio') } |
		Sort-Object WorkingSet64 -Descending | Select-Object -First 1
}

$Home2 = Join-Path $env:LOCALAPPDATA "MIJ"
$Installed = Join-Path $Home2 "shopee-helper.ps1"
$LogFile = Join-Path $Home2 "shopee-helper.log"
$Shortcut = Join-Path ([Environment]::GetFolderPath("Startup")) "MIJ Shopee Helper.lnk"

function Stop-Helper {
	Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
		Where-Object { $_.CommandLine -match 'MIJ\\shopee-helper\.ps1' -and $_.ProcessId -ne $PID } |
		ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
}

if ($Uninstall) {
	Stop-Helper
	Remove-Item $Shortcut -Force
	Write-Host "Helper Shopee dicopot. Tidak jalan lagi saat PC nyala." -ForegroundColor Green
	exit
}

if ($Install) {
	if (-not $Key) { Write-Host "Isi -Key dengan INGEST_KEY dari .env server." -ForegroundColor Red; exit 1 }
	New-Item -ItemType Directory -Force -Path $Home2 | Out-Null
	if ($PSCommandPath -ne $Installed) { Copy-Item $PSCommandPath $Installed -Force }
	$args2 = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Installed`" -Dashboard `"$Dashboard`" -Key `"$Key`"" + $(if ($NoPreview) { " -NoPreview" } else { "" })
	$ws = New-Object -ComObject WScript.Shell
	$lnk = $ws.CreateShortcut($Shortcut)
	$lnk.TargetPath = "powershell.exe"
	$lnk.Arguments = $args2
	$lnk.WindowStyle = 7
	$lnk.Save()
	Stop-Helper
	Start-Process powershell.exe -ArgumentList $args2 -WindowStyle Hidden
	Write-Host "Terpasang. Helper Shopee sudah jalan di belakang dan akan jalan sendiri setiap PC nyala." -ForegroundColor Green
	Write-Host "Catatan kerjanya: $LogFile"
	exit
}

if ($Scan) {
	Write-Host "Folder Shopee yang ditemukan:" -ForegroundColor Cyan
	Get-ShopeeFolders | ForEach-Object { Write-Host "  $($_.FullName)" }
	Write-Host "`nFile yang berubah 3 jam terakhir:" -ForegroundColor Cyan
	$since = (Get-Date).AddHours(-3)
	foreach ($d in Get-ShopeeFolders) {
		Get-ChildItem -Path $d.FullName -File -Recurse -ErrorAction SilentlyContinue |
			Where-Object { $_.LastWriteTime -gt $since } | Sort-Object LastWriteTime -Descending | Select-Object -First 15 |
			ForEach-Object {
				$m = [regex]::Matches((Read-Tail $_.FullName), $SessionRe)
				$hit = if ($m.Count) { "  <-- session $($m[$m.Count-1].Groups[1].Value)" } else { "" }
				Write-Host ("  {0:HH:mm}  {1}{2}" -f $_.LastWriteTime, $_.FullName, $hit)
			}
	}
	$w = Get-LiveStudioWindow
	Write-Host "`nJendela Live Studio untuk preview: " -NoNewline -ForegroundColor Cyan
	if ($w) { $img = [MijCap]::Grab($w.MainWindowHandle, 720, 60); Write-Host ("{0} - `"{1}`" ({2})" -f $w.ProcessName, $w.MainWindowTitle, $(if ($img) { "cuplikan OK, $([int]($img.Length/1024)) KB" } else { "cuplikan GAGAL - jangan di-minimize" })) -ForegroundColor Green } else { Write-Host "tidak ketemu (buka Shopee Live Studio dulu)" -ForegroundColor Yellow }
	Write-Host "`nNomor sesi yang ditemukan (terbaru dulu): $((Find-SessionCandidates 180) -join ', ')" -ForegroundColor Cyan
	$r = Find-SessionInFiles 180
	Write-Host "`nHasil: " -NoNewline -ForegroundColor Cyan
	if ($r) { Write-Host "session $($r.session) dari $($r.file)" -ForegroundColor Green } else { Write-Host "belum ketemu. Jalankan ini lagi SAAT sedang live di Shopee Live Studio, lalu kirim hasilnya." -ForegroundColor Yellow }
	exit
}

if (-not $Key) { Write-Host "Isi -Key dengan INGEST_KEY dari .env server." -ForegroundColor Red; exit 1 }
$last = ""
New-Item -ItemType Directory -Force -Path $Home2 | Out-Null
function Log([string]$t) { Write-Host $t; Add-Content -Path $LogFile -Value $t }
Log ("{0:yyyy-MM-dd HH:mm:ss}  Helper Shopee jalan, mengirim ke {1}" -f (Get-Date), $Dashboard)
$lastSent = [datetime]::MinValue
$connected = ""
$nextCheck = [datetime]::MinValue
$frameFails = 0
while ($true) {
	if (-not $NoPreview) {
		$w = Get-LiveStudioWindow
		$img = if ($w) { [MijCap]::Grab($w.MainWindowHandle, 720, 60) } else { $null }
		if ($img) {
			try { Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$Dashboard/api/shopee/frame" -Headers @{ "X-Ingest-Key" = $Key } -ContentType "image/jpeg" -Body $img -TimeoutSec 10 | Out-Null; $frameFails = 0 }
			catch { $frameFails++; if ($frameFails -eq 5) { Log ("{0:yyyy-MM-dd HH:mm:ss}  preview gagal dikirim: {1}" -f (Get-Date), $_.Exception.Message) } }
		}
	}
	if ((Get-Date) -lt $nextCheck) { Start-Sleep -Milliseconds 1500; continue }
	$nextCheck = (Get-Date).AddSeconds(10)
	$r = Find-SessionInClipboard
	$body = $null; $sig = ""
	if ($r) {
		$body = if ($r.session) { @{ session = $r.session } } else { @{ link = $r.link } }
		$sig = "clip:" + $(if ($r.session) { $r.session } else { $r.link })
	} else {
		$c = @(Find-SessionCandidates)
		if ($c.Count) { $body = @{ sessions = $c }; $sig = "files:" + ($c -join ",") }
	}
	# Send when something new shows up, and keep asking every minute until the dashboard connects.
	if ($body -and ($sig -ne $last -or (-not $connected -and ((Get-Date) - $lastSent).TotalSeconds -ge 60))) {
		$lastSent = Get-Date
		try {
			$res = Invoke-RestMethod -Method Post -Uri "$Dashboard/api/shopee/session" -Headers @{ "X-Ingest-Key" = $Key } `
				-ContentType "application/json" -Body ($body | ConvertTo-Json -Compress) -TimeoutSec 30
			$last = $sig
			if ($res.session) { $connected = $res.session }
			Log ("{0:yyyy-MM-dd HH:mm:ss}  sesi {1} {2}" -f (Get-Date), $res.session, $(if ($res.switched) { "-> dashboard tersambung" } else { "sudah tersambung" }))
		} catch {
			$last = $sig; $connected = ""
			Log ("{0:yyyy-MM-dd HH:mm:ss}  belum ada sesi live yang cocok ({1})" -f (Get-Date), ($sig.Substring(0, [Math]::Min(80, $sig.Length))))
		}
	}
	Start-Sleep -Milliseconds 1500
}
