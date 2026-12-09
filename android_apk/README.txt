SEPTER Phase 1 Android APK Output Folder
=========================================

Capacitor is configured (appId: com.septer.app, appName: SEPTER, androidScheme: https)
and the native Android project is generated in ../android with the built web bundle synced.

Because Java JDK and the Android SDK (Android Studio) are not installed on this Windows PC,
the binary .apk file could not be compiled locally yet.

How to generate SEPTER-debug.apk into this folder:

Option 1 — Local Windows PC (after installing Android Studio):
  1. Install Android Studio from https://developer.android.com/studio and open it once
     so it installs the Android SDK and JDK.
  2. From the project root in PowerShell, run:
       .\build-apk.ps1
  3. Your installable APK will be saved here as:
       android_apk\SEPTER-debug.apk

Option 2 — Cloud Build via GitHub Actions (no Android Studio needed locally):
  1. Push this repo to GitHub (the workflow .github/workflows/build-apk.yml is already included).
  2. Open GitHub -> Actions -> "Build SEPTER Android APK" -> Download "SEPTER-debug-apk".

Important for Phase 2 upgrades later:
  Do NOT uninstall the Phase 1 app from your phone when upgrading to Phase 2.
  Keep appId "com.septer.app", androidScheme "https", and the same signing keystore so
  your offline SepterDB IndexedDB data stays intact for Supabase sync.
