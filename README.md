# Attend for iOS & Android

The mobile companion app for [Attend](https://attend.hackclub.com), Hack Club's event attendance platform. Organizers use it to check participants in at the door; participants use it to carry their tickets.

Built with Expo / React Native, with native Swift modules for Live Activities and Apple Wallet.

## What it does

**For organizers:**

- **QR check-in** — scan participant QR codes (`attend:P:{uuid}`) for instant check-in, with a light toggle in the scanner and kiosk for dim venues
- **NFC badges** — write NFC badges, and tap NFC once to scan a whole queue of them
- **Offline-first** — scans queue locally when offline and sync automatically when connectivity returns
- **Participant search & filtering** — Airtable-style filtering across the participant list, with medical alerts (anaphylaxis risk, high support needs) surfaced prominently
- **Emergency contacts** — tap-to-call from a participant's detail view
- **Airport mode** — live view of participants in transit: flight legs, arrival status, and unaccompanied-minor pickup tracking
- **Kiosk mode** — PIN-locked self-serve check-in station for a spare iPad at the door
- **Reader monitor** — live view of who just scanned at a PROXmobil3 check-in reader, for an iPad on a stand beside it: photo, name, first scan or repeat, safety flags, and a plain signal when the feed is offline or behind
- **Readers** — pair a PROXmobil3 reader to an event by the code or QR code on its screen, refuse a code from a reader that isn't in front of you, see which readers are online, paused or holding unsent scans, and rename, re-point, take over, move or unpair one
- **Reader setup** — shows the setup code a PROXmobil3 reader with its own token scans to choose its event and scan point
- **Biometric lock** — Face ID / Touch ID gate on sensitive participant information
- **Incident log** — log, edit, comment on and escalate event incidents to Hack Club HQ, with the same role-based visibility as the web
- **Messages** — compose, preview, schedule and send email / SMS / Slack / push broadcasts, and follow each delivery
- **Check-in widget** — a home-screen widget on iOS and Android with the selected event's checked-in count and when Attend last confirmed it; tapping it opens the scanner

**For participants:**

- **My tickets** — view event tickets with QR codes
- **Apple Wallet** — add tickets as Wallet passes
- **Live Activities** — event-day status on the Lock Screen and Dynamic Island
- **My ticket widget** — a home-screen widget on iOS and Android showing your next event; tapping it opens your ticket
- **Push notifications** — event updates from organizers
- **Inbox** — every organizer message, searchable by event, opened straight from its push notification
- **Incident reports** — the confidential report to Hack Club HQ, with photo and file attachments

## Getting started

### Prerequisites

- Node.js 24 (run `nvm use` to select the pinned version)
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

Pull requests and pushes to `main` run lint, type checking, tests, and iOS and Android bundle exports. Native changes also compile Android debug and the iOS simulator app and widget. Run both native checks manually from Actions → Native smoke builds.

## Project structure

```
src/
  screens/     one file per screen (scanner, kiosk, airport mode, tickets, ...)
  services/    api client, auth, offline sync, NFC, notifications, storage
  hooks/       useScanner, useParticipants, useNFC, useAuth, ...
  components/  shared UI
modules/
  activity-controller/  native Swift module for starting/updating Live Activities
  wallet/               native Swift module for adding Apple Wallet passes
  mrtd-reader/          native Swift module that reads passport and ID card chips for ID checks
  attend-widgets/       native module that hands widget data to WidgetKit (iOS) and the Android home-screen widgets
                        (a snapshot written while the app runs; the widgets never fetch)
targets/
  widget/      WidgetKit extension rendering the Live Activity and the iOS home-screen widgets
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
