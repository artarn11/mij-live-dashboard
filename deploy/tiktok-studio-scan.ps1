# Cek sekali: apakah tombol produk/Pin di TikTok LIVE Studio bisa dibaca otomasi Windows (UI Automation).
# Tidak mengklik apa pun dan tidak mengubah apa pun. Hanya membaca daftar tombol/teks di jendela LIVE Studio.
#
# Pakai SAAT SEDANG LIVE dengan panel produk LIVE Studio terbuka:
#   powershell -ExecutionPolicy Bypass -File tiktok-studio-scan.ps1
# Hasil lengkap disimpan di Desktop: tiktok-studio-scan.txt (kirim file itu).

$ErrorActionPreference = "SilentlyContinue"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$True_ = [System.Windows.Automation.Condition]::TrueCondition
$Out = Join-Path ([Environment]::GetFolderPath("Desktop")) "tiktok-studio-scan.txt"

$procs = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match '(?i)tiktok|live ?studio' -or $_.MainWindowTitle -match '(?i)live studio|tiktok') }
if (-not $procs) {
	Write-Host "Jendela TikTok LIVE Studio tidak ditemukan. Buka LIVE Studio dulu (sedang live, panel produk terbuka), lalu jalankan lagi." -ForegroundColor Yellow
	exit
}

$lines = New-Object System.Collections.Generic.List[string]
$lines.Add("Waktu: " + (Get-Date))
$total = 0; $buttons = 0; $pinHits = @()

foreach ($p in $procs) {
	$lines.Add("")
	$lines.Add("=== Proses: $($p.ProcessName) | Jendela: $($p.MainWindowTitle) | Path: $($p.Path)")
	$win = $AE::FromHandle($p.MainWindowHandle)
	if (-not $win) { $lines.Add("  (jendela tidak bisa dibaca)"); continue }
	# Chromium/Electron/CEF apps build their accessibility tree on the first request: ask twice.
	$null = $win.FindAll($TS::Descendants, $True_)
	Start-Sleep -Seconds 3
	$all = $win.FindAll($TS::Descendants, $True_)
	$lines.Add("  Jumlah elemen terbaca: $($all.Count)")
	$i = 0
	foreach ($e in $all) {
		$i++; if ($i -gt 6000) { break }
		$c = $e.Current
		$type = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
		$name = ($c.Name -replace '\s+', ' ')
		if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
		$r = $c.BoundingRectangle
		$invoke = $false
		try { $invoke = [bool]$e.GetCurrentPropertyValue($AE::IsInvokePatternAvailableProperty) } catch {}
		$total++
		if ($type -eq "Button") { $buttons++ }
		$line = "  [{0}] name='{1}' id='{2}' class='{3}' klik={4} pos={5},{6} {7}x{8}" -f $type, $name, $c.AutomationId, $c.ClassName, $invoke, [int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height
		$lines.Add($line)
		if ($name -match '(?i)\bpin\b|sematkan|semat|unpin|lepas') { $pinHits += $line }
	}
}

$lines | Set-Content -Path $Out -Encoding UTF8
Write-Host ""
Write-Host "Elemen terbaca : $total (tombol: $buttons)"
Write-Host "Tombol Pin     : $($pinHits.Count) ditemukan"
$pinHits | Select-Object -First 8 | ForEach-Object { Write-Host $_ -ForegroundColor Green }
Write-Host ""
if ($pinHits.Count -gt 0) {
	Write-Host "Hasil: BISA. Tombol Pin terbaca otomasi Windows." -ForegroundColor Green
} elseif ($total -gt 30) {
	Write-Host "Hasil: jendela terbaca, tapi tombol Pin belum ketemu. Pastikan panel produk terbuka saat live, lalu jalankan lagi." -ForegroundColor Yellow
} else {
	Write-Host "Hasil: isi jendela LIVE Studio tidak terbaca otomasi Windows (hanya $total elemen)." -ForegroundColor Yellow
}
Write-Host "File lengkap: $Out  (kirim file ini)"
