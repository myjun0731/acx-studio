[CmdletBinding(SupportsShouldProcess,ConfirmImpact='High')]
param([ValidateSet('install','remove','status')][string]$Action='status',
 [ValidateRange(1,4)][int]$Level=2)
$ErrorActionPreference='Stop'
$root=(Get-Location).ProviderPath
$node=(Get-Command node.exe -CommandType Application).Source
$watch=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'watch.mjs')).ProviderPath
if ($root.StartsWith('\\') -or $watch.StartsWith('\\') -or ($root+$watch+$node).Contains('%')) { throw 'Local paths required' }
$hash=[System.Security.Cryptography.SHA256]::Create()
$key=[BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($root.ToLowerInvariant()))).Replace('-','').Substring(0,20)
$file=Join-Path ([Environment]::GetFolderPath('Startup')) "ACX-Studio-7-$key.lnk"
$exists=Test-Path -LiteralPath $file
if ($Action -eq 'status') { Write-Output "$file installed=$exists"; return }
if ($Action -eq 'install' -and $exists) { throw 'Already registered' }
if (!$PSCmdlet.ShouldProcess("$root $file S$Level",$Action)) { return }
$shell=New-Object -ComObject WScript.Shell
$link=$shell.CreateShortcut($file)
if ($Action -eq 'install') {
 $link.TargetPath=$node
 $link.Arguments='"'+$watch+'" watch '+$Level
 $link.WorkingDirectory=$root
 $link.WindowStyle=7
 $link.Description='ACX Studio 7 local observation'
 $link.Save()
} elseif ($exists) {
 if ($link.Description -ne 'ACX Studio 7 local observation' -or $link.WorkingDirectory -ne $root -or $link.TargetPath -ne $node -or $link.Arguments -notin (1..4 | ForEach-Object { '"'+$watch+'" watch '+$_ })) { throw 'Unexpected shortcut' }
 & $node $watch stop
 if ($LASTEXITCODE) { throw 'Stop failed' }
 Remove-Item -LiteralPath $file
}
