<#
  Carga .dev.vars en la sesión de PowerShell actual.

  USO (el punto al principio es obligatorio):
      . .\scripts\load-env.ps1

  Después puedes usar las claves en comandos de esta sesión sin
  exponerlas en el historial:
      wrangler deploy
      wrangler d1 execute indusflow-db --remote --file=./schema.sql
      gh repo view
      git push -u origin main

  Solo imprime los NOMBRES de las variables y su longitud,
  jamás el valor.
#>

$root = Split-Path -Parent $PSScriptRoot
$file = Join-Path $root '.dev.vars'

if (-not (Test-Path $file)) {
    Write-Warning "No existe .dev.vars (copia .dev.vars.example y rellena las claves)."
    return
}

$loaded = @()
Get-Content -Path $file | ForEach-Object {
    $line = $_.Trim()
    if ($line -eq '' -or $line.StartsWith('#')) { return }
    $idx = $line.IndexOf('=')
    if ($idx -lt 1) { return }
    $key = $line.Substring(0, $idx).Trim()
    $val = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
    if ($val -ne '') {
        Set-Item -Path "Env:$key" -Value $val
        $loaded += $key
    }
}

if ($loaded.Count -eq 0) {
    Write-Host '.dev.vars cargado: sin claves definidas todavía (todas vacías).' -ForegroundColor Yellow
} else {
    Write-Host ".dev.vars cargado en la sesión ($($loaded.Count) variable(s)):" -ForegroundColor Green
    foreach ($k in $loaded) {
        $len = (Get-Item "Env:$k").Value.Length
        Write-Host ("  · {0,-26} •••••• ({1} chars)" -f $k, $len)
    }
}
