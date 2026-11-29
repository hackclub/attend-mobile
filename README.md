# Attend for iOS & Android

The mobile companion app for [Attend](https://attend.hackclub.com), Hack Club's event attendance platform. Organizers use it to check participants in at the door; participants use it to carry their tickets.

Built with Expo / React Native, with native modules for Live Activities / Android Live Updates (Swift and Kotlin), Apple Wallet and home screen shortcuts.

## What it does

**For organizers:**

- **QR check-in** — scan participant QR codes (`attend:P:{uuid}`) for instant check-in
- **NFC badges** — write and scan NFC badges for tap-to-check-in, on iOS and Android (Android reads badges automatically while the scanner is open)
- **Offline scan queue** — when Attend can't be reached, a scan is saved on the device and shown as "Saved offline" (never as checked in); it syncs automatically when the connection returns or the app reopens, and the Overview shows how many scans are pending
- **Participant search & filtering** — Airtable-style filtering across the participant list, with medical alerts (anaphylaxis risk, high support needs) surfaced prominently
- **Emergency contacts** — tap-to-call from a participant's detail view
- **Travel** — arrivals and departures by plane, train, bus or car, with unaccompanied-minor pickup tracking
- **Kiosk mode** — self-serve check-in station on a spare device at the door, unlocked by staff with biometrics or a PIN
- **Biometric lock** — full participant details, wherever they appear (including the iPad split view and ID checks), need the device's biometrics or passcode; an unlock lasts five minutes and ends when the app goes to the background or you sign out. The app is covered in the app switcher, and on Android screenshots are blocked while details are on screen
- **Incident log** — log, edit, comment on and escalate event incidents to Hack Club HQ, with the same role-based visibility as the web
- **Messages** — compose, preview, schedule and send email / SMS / Slack / push broadcasts, and follow each delivery
- **Live Activities / Live Updates** — the event's check-in count on the Lock Screen and Dynamic Island (iOS), or as a promoted live notification (Android 16+, ongoing notification on older Android)

**For participants:**

- **Passes** — each event's ticket with its QR code, picked from the event switcher
- **Apple Wallet & Google Wallet** — add tickets as wallet passes
- **Live Activities / Live Updates** — event-day ticket status on the Lock Screen and Dynamic Island (iOS) or as a live notification (Android)
- **Push notifications** — event updates from organizers
- **Inbox** — every organizer message, searchable by event, opened straight from its push notification
- **Incident reports** — the confidential report to Hack Club HQ, with photo and file attachments

## Getting started

### Prerequisites

- Node.js 22.13+ or 24.3+ (what Expo SDK 58 and React Native 0.88 require)
- Xcode (for iOS) or Android Studio (for Android)
- Ruby with Bundler, for iOS — CocoaPods and its dependencies are pinned in the [Gemfile](Gemfile)
- An [Attend](https://attend.hackclub.com) account

> [!NOTE]
> The app uses native modules (NFC, Live Activities, Wallet), so it will not run in Expo Go — you need a development build.

### Setup

```bash
npm install
bundle install   # iOS only — pinned CocoaPods
```

Create a `.env.local` with your backend and OAuth config:

```bash
EXPO_PUBLIC_API_URL=http://localhost:3000
EXPO_PUBLIC_OAUTH_CLIENT_ID=your-oauth-client-id
```

Then build and run a development client:

```bash
# iOS
npx expo run:ios

# Android
npx expo run:android
```

Both prebuild, install pods and launch on a simulator; pass `--device` to pick
one. Why the `Gemfile` is there, and what the iOS 27 scene lifecycle changed,
are in [docs/ios-toolchain.md](docs/ios-toolchain.md).

### Scripts

```bash
npm test           # jest
npm run lint       # eslint
npm run typecheck  # tsc --noEmit
```

## Project structure

```
src/
  screens/     one file per screen (scanner, kiosk, travel, tickets, ...)
  services/    api client, auth, participant and scan sync, biometric lock, NFC, notifications, storage
  hooks/       useScanner, useParticipants, useNFC, useAuth, ...
  components/  shared UI
modules/
  activity-controller/  native module for Live Activities (Swift) and Live Updates (Kotlin)
  app-shortcuts/        iOS home screen quick actions (Android shortcuts come from plugins/withAppShortcuts.js)
  wallet/               native Swift module for adding Apple Wallet passes
  mrtd-reader/          native Swift module that reads passport and ID card chips for ID checks
targets/
  widget/      WidgetKit extension rendering the Live Activity
```

The backend is a Rails app that serves the API this app talks to, handles OAuth, and issues Wallet passes.

## Releases

Builds and submissions go through [EAS](https://expo.dev/eas) — see [eas.json](eas.json) for the profiles. JS-only changes ship over the air:

```bash
bin/ota "what changed"
```

The `bin/ota` script temporarily stashes local `.env` files so development values never leak into a production bundle.

Before a native build, refresh the CSCA trust list the ID check verifies documents against, and commit the result:

```bash
CSCA_SIGNER_CA=csca-germany.pem bin/update-csca    # writes modules/mrtd-reader/ios/Resources/masterList.pem
```

`csca-germany.pem` is the German CSCA root from BSI; check its SHA-256 fingerprint against the one BSI publishes (see the comment at the top of `bin/update-csca`).

Without it every document's issuer is unknown and ID checks can't go green.

## Contributing

Contributions are welcome! If you've found a bug or have an idea:

1. Open an issue first for anything non-trivial so we can talk it through
2. Fork the repo and create a branch for your change
3. Make sure `npm test`, `npm run lint`, and `npm run typecheck` pass
4. Open a pull request with a clear description of what changed and why

If you're at a Hack Club event and something in the app breaks, an issue with steps to reproduce is hugely appreciated — even if you don't have time to fix it yourself.

## License

[GPL-3.0](LICENSE)
