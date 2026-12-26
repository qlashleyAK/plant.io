# plant.io TWA (Trusted Web Activity)

Android Trusted Web Activity wrapper for the plant.io PWA, powered by Google's
`androidbrowserhelper`. When verified via Digital Asset Links, it opens your
self-hosted plant.io dashboard fullscreen without a browser address bar.

## Prerequisites

- JDK 17
- Android SDK 35 (Android Studio or command-line SDK tools including `zipalign` and `apksigner`)
- A public HTTPS domain serving your plant.io web dashboard (e.g. `https://plantio.example.com`)

## Configuration

Set your deployment hostname (and optionally a custom Android package ID) in
`twa/gradle.properties`:

```properties
plantioHost=plantio.example.com
plantioApplicationId=net.plantio.twa
```

Or pass them on the command line at build time without modifying tracked files:

```bash
./gradlew assembleRelease -PplantioHost=grow.yourdomain.com -PplantioApplicationId=com.yourdomain.plantio
```

Both `AndroidManifest.xml` intent filters / `DEFAULT_URL` and the generated
`@string/asset_statements` resource automatically derive from `plantioHost`.

## Build & Sign Instructions

### 1. Generate a signing keystore

Keep `.keystore` / `.jks` files outside git (they are gitignored at the repo root):

```bash
keytool -genkeypair -v -keystore plantio.keystore \
  -alias plantio -keyalg RSA -keysize 2048 -validity 10000
```

### 2. Extract your SHA-256 certificate fingerprint

```bash
keytool -list -v -keystore plantio.keystore -alias plantio | grep SHA256
```

### 3. Configure Digital Asset Links (`assetlinks.json`)

Update `web/public/.well-known/assetlinks.json` with your `package_name`
(`plantioApplicationId`) and SHA-256 fingerprint from step 2:

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "net.plantio.twa",
      "sha256_cert_fingerprints": [
        "AA:BB:CC:...:ZZ"
      ]
    }
  }
]
```

Rebuild and deploy the `web` container so the file is reachable over HTTPS with
`Content-Type: application/json` at:

`https://<your-plantioHost>/.well-known/assetlinks.json`

### 4. Build the release APK

```bash
cd twa
./gradlew assembleRelease -PplantioHost=grow.yourdomain.com
```

The unsigned APK is written to:
`app/build/outputs/apk/release/app-release-unsigned.apk`

### 5. Align and sign the APK

Always run `zipalign` **before** `apksigner` (signing before alignment invalidates
the APK Signature Scheme v2/v3 signature):

```bash
zipalign -p -f -v 4 \
  app/build/outputs/apk/release/app-release-unsigned.apk \
  app/build/outputs/apk/release/app-release-aligned.apk

apksigner sign \
  --ks ../plantio.keystore \
  --ks-key-alias plantio \
  --out app/build/outputs/apk/release/plantio-release.apk \
  app/build/outputs/apk/release/app-release-aligned.apk

apksigner verify --verbose app/build/outputs/apk/release/plantio-release.apk
```

### 6. Install on Android

```bash
adb install app/build/outputs/apk/release/plantio-release.apk
```

### 7. (Optional) Google Play Bundle

Build an Android App Bundle (`.aab`) instead of an APK:

```bash
./gradlew bundleRelease -PplantioHost=grow.yourdomain.com
```

## Alternative: PWABuilder

1. Open https://pwabuilder.com
2. Enter your deployed HTTPS URL (`https://<your-plantioHost>`)
3. Choose **Package for stores -> Android** and follow the signing & `assetlinks.json` instructions
