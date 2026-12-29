# SawU GitHub Actions IPA signing

## Workflow modes

Run **Actions → SawU iOS IPA → Run workflow**:

- `unsigned`: builds an unsigned IPA containing `SawU.app` and the embedded `SawULiveActivity.appex`. Use Sideloadly or AltStore to sign it with your own Apple ID.
- `adhoc`: requires a paid Apple Developer Program team, an Apple Distribution `.p12`, and Ad Hoc provisioning profiles for both bundle IDs. The workflow exports a signed Ad Hoc IPA.

A normal push to the configured paths runs the `unsigned` build automatically.

## Bundle IDs and minimum OS

- App: `com.example.sawu`
- Live Activity extension: `com.example.sawu.LiveActivity`
- Deployment target: iOS 17.0

## GitHub Secrets for paid Ad Hoc signing

| Secret | Exact value |
|---|---|
| `APPLE_TEAM_ID` | 10-character Apple Developer Team ID, e.g. `ABCDE12345` |
| `IOS_DISTRIBUTION_P12_BASE64` | Base64 of Apple Distribution certificate exported as `.p12` |
| `IOS_DISTRIBUTION_P12_PASSWORD` | Password used when exporting that `.p12` |
| `IOS_APP_ADHOC_PROFILE_BASE64` | Base64 of Ad Hoc `.mobileprovision` for `com.example.sawu` |
| `IOS_WIDGET_ADHOC_PROFILE_BASE64` | Base64 of Ad Hoc `.mobileprovision` for `com.example.sawu.LiveActivity` |
| `IOS_APP_ADHOC_PROFILE_NAME` | Exact `Name` field inside the app `.mobileprovision` |
| `IOS_WIDGET_ADHOC_PROFILE_NAME` | Exact `Name` field inside the extension `.mobileprovision` |
| `IOS_CI_KEYCHAIN_PASSWORD` | Any strong random password used only for the temporary CI keychain |

Generate Base64 on macOS:

```bash
base64 -i AppleDistribution.p12 | tr -d '\n'
base64 -i SawU-App-AdHoc.mobileprovision | tr -d '\n'
base64 -i SawU-LiveActivity-AdHoc.mobileprovision | tr -d '\n'
```

Do not add line breaks or quotes to the Base64 values. The `.p12` password is a separate secret. Never commit certificates, private keys, provisioning profiles, Apple ID passwords, or API keys to the repository.

The App ID and extension App ID must both be registered under the same paid team. Register the target iPhone UDID and include it in **both** Ad Hoc profiles. The Apple Distribution certificate used to create the profiles must match the `.p12` uploaded to Actions. The profile names must match the two `*_PROFILE_NAME` secrets exactly.

## Free Apple ID route

A free Apple ID is **not a supported unattended GitHub Actions signing identity**. Use the `unsigned` workflow, download the `SawU-unsigned.ipa` artifact, and sign/install it on a Mac or Windows PC using Sideloadly (or AltStore Classic) with your Apple ID.

Free Personal Team provisioning is temporary: Apple documents 7-day App ID/profile expiry, up to 3 registered devices and up to 3 installed apps per device. Sideloadly documents the same 7-day app validity and 3-app limit. Re-sign/refresh before expiry, using the same Apple ID and bundle ID where possible. Sideloading may require the signing utility to register the app and embedded extension identifiers.

## Install on iPhone

### Sideloadly (straightforward for a first test)

1. Download the unsigned or Ad Hoc IPA artifact from the completed GitHub Actions run.
2. Install Sideloadly on a Mac or Windows PC and connect the iPhone by USB.
3. Unlock the iPhone and accept **Trust This Computer**.
4. Load the IPA into Sideloadly and select the connected iPhone.
5. For the unsigned IPA, enter the Apple ID used for free/paid sideload signing and start installation. For an Ad Hoc IPA, the iPhone UDID must already be in the embedded provisioning profiles; install with a compatible device installer such as Apple Configurator or Sideloadly.
6. On iPhone, if prompted, trust the developer under **Settings → General → VPN & Device Management**.
7. Launch SawU and grant microphone/camera permissions. Start a call while the app is foregrounded, confirm CallKit activation and audio, then lock the phone for the duplex test.

For free signing, plan to refresh/reinstall before the 7-day profile expires. A signed Ad Hoc IPA from the paid team can run on devices listed in the profile until the profile/certificate expires.

## What the CI checks

The workflow refuses to upload an IPA unless it contains:

- `Payload/SawU.app` with the expected app bundle ID and a non-empty executable.
- `Payload/SawU.app/PlugIns/SawULiveActivity.appex` with the expected extension bundle ID.
- The native app executable containing the `SawUCallAudioManager` symbol marker.
- For the paid Ad Hoc route, a valid deep code signature.

This proves the native target and extension are in the IPA; it does not prove lock-screen audio/network behavior. That still requires physical-device testing.
