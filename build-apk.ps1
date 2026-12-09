$ErrorActionPreference = "Stop"

if (-not (Get-Command java -ErrorAction SilentlyContinue)) {
  Write-Error "Java JDK is not installed or not in PATH. Install Android Studio (or JDK 21 + Android SDK) first, then re-run .\build-apk.ps1."
  exit 1
}

if (-not $env:ANDROID_HOME -and -not $env:ANDROID_SDK_ROOT -and -not (Test-Path "$env:LOCALAPPDATA\Android\Sdk")) {
  Write-Error "Android SDK was not found. Open Android Studio once to install the Android SDK, then re-run .\build-apk.ps1."
  exit 1
}

npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

npx cap sync android
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Push-Location android
try {
  .\gradlew.bat assembleDebug
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}

New-Item -ItemType Directory -Force -Path "android_apk" | Out-Null
Copy-Item -Force "android\app\build\outputs\apk\debug\app-debug.apk" "android_apk\SEPTER-debug.apk"
Write-Host "APK created at android_apk\SEPTER-debug.apk"
