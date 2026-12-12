# Android Release Keystore Setup (1-Time, ~2 Minutes)

Signing Android release APKs with a consistent keystore lets Android install future in-app updates cleanly in-place without requiring an uninstall.

## 1. Generate a Release Keystore
Run this once on your machine (keep the `.jks` file backed up safely outside Git):

```bash
keytool -genkeypair -v \
  -keystore lapwork-release.jks \
  -alias lapwork \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000
```

## 2. Base64-Encode the Keystore
**Windows (PowerShell):**
```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("lapwork-release.jks")) | Set-Clipboard
```

**macOS / Linux:**
```bash
base64 -w 0 lapwork-release.jks
```

## 3. Add 4 GitHub Repository Secrets
Open your GitHub repository -> **Settings** -> **Secrets and variables** -> **Actions** -> **New repository secret**, and add:

- `ANDROID_KEYSTORE_BASE64`: The base64 string copied in step 2
- `ANDROID_KEYSTORE_PASSWORD`: The keystore store password you chose
- `ANDROID_KEY_ALIAS`: `lapwork` (or whichever alias you passed to `-alias`)
- `ANDROID_KEY_PASSWORD`: The key password (same as store password if pressed Enter)

## 4. Releasing Future Versions
Once these secrets exist, bump both platforms together and push to `main`:

```bash
bun run version:bump patch   # e.g. 3.0.0 -> 3.0.1 (updates package.json + build.gradle)
git add package.json android/app/build.gradle
git commit -m "chore: release v3.0.1"
git push origin main
```

GitHub Actions automatically builds Windows (`.exe` + `latest.yml`) and signed Android (`.apk` + `android-latest.json`) and attaches all assets to one GitHub Release.
