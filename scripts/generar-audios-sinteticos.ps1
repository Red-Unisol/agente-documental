# Audios inventados para los evals (carpeta ignorada por git), con la voz en español de Windows.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$carpeta = Join-Path $PSScriptRoot "..\evals\audios\generados"
New-Item -ItemType Directory -Force $carpeta | Out-Null
$carpeta = (Resolve-Path $carpeta).Path
$frases = @{
  "jubilada-anses" = "Hola, soy jubilada y me paga ANSES."
  "cuil" = "Mi CUIL es: dos, siete. uno, dos, tres, cuatro, cinco, seis, siete, ocho. cero."
}
$voz = New-Object System.Speech.Synthesis.SpeechSynthesizer
$espanol = $voz.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq "es" } | Select-Object -First 1
if (-not $espanol) { throw "Falta una voz en español en Windows" }
$voz.SelectVoice($espanol.VoiceInfo.Name)
foreach ($nombre in $frases.Keys) {
  $voz.SetOutputToWaveFile((Join-Path $carpeta "$nombre.wav"))
  $voz.Speak($frases[$nombre])
}
$voz.Dispose()
