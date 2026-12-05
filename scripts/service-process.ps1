param([ValidateSet('inspect','stop')][string]$Action, [int]$TargetProcessId, [string]$ExpectedExecutable, [string]$RuntimePath, [string]$Marker, [string]$Created)
$ErrorActionPreference = 'Stop'
$process = Get-CimInstance Win32_Process -Filter "ProcessId = $TargetProcessId"
if (!$process) { Write-Output '{"exists":false}'; exit 0 }
$birth = $process.CreationDate.ToUniversalTime().ToString('o')
$matches = $process.ExecutablePath -eq $ExpectedExecutable -and $process.CommandLine.Contains($RuntimePath) -and $process.CommandLine.Contains($Marker)
if ($Created -and $birth -ne $Created) { $matches = $false }
if ($Action -eq 'stop') {
    if (!$matches) { throw 'Process identity mismatch. No process was stopped.' }
    # Terminate the CIM instance rather than a process tree or all Node processes.
    $result = Invoke-CimMethod -InputObject $process -MethodName Terminate
    if ($result.ReturnValue -ne 0) { throw "Termination failed: $($result.ReturnValue)" }
}
@{exists=$true;matches=[bool]$matches;created=$birth} | ConvertTo-Json -Compress
