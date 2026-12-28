import WidgetKit
import SwiftUI

// The staff widget: the selected event, how many people are checked in out of
// how many, and when those numbers were last updated. Tapping it opens the
// scanner when it is showing counts, and otherwise just opens Attend.
//
// It shows the event's name and totals only. Nothing about any one participant
// is ever sent to it (see src/services/widgets.ts).

struct CheckInEntry: TimelineEntry {
    let date: Date
    let document: AttendWidgetDocument?
}

struct CheckInProvider: TimelineProvider {
    func placeholder(in context: Context) -> CheckInEntry {
        let now = Date()
        return CheckInEntry(date: now, document: AttendWidgetDocument.sample(now: now))
    }

    func getSnapshot(in context: Context, completion: @escaping (CheckInEntry) -> Void) {
        let now = Date()
        // The widget gallery shows stand-in numbers, never a real event.
        let document = context.isPreview ? AttendWidgetDocument.sample(now: now) : AttendWidgetStore.load()
        completion(CheckInEntry(date: now, document: document))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<CheckInEntry>) -> Void) {
        let now = Date()
        let document = AttendWidgetStore.load()
        // The widget never fetches anything: it redraws when the app stores new
        // numbers. The second entry only lets "As of 14:32" gain its date once
        // the day has turned; after that nothing changes until the app writes
        // again, so the system is not asked to come back.
        let entries = [
            CheckInEntry(date: now, document: document),
            CheckInEntry(date: AttendWidgetText.startOfTomorrow(after: now), document: document)
        ]
        completion(Timeline(entries: entries, policy: .never))
    }
}

// What the widget says for a stored document, worked out once for every size.
struct CheckInSummary {
    struct Counts {
        let checkedIn: Int
        let total: Int
        // "42 of 150", and the same as a sentence.
        let short: String
        let sentence: String
        // "As of 14:32". Counts are never shown without it.
        let asOf: String
    }

    let eventName: String?
    let counts: Counts?
    // What to say when there are no counts.
    let message: String

    init(document: AttendWidgetDocument?, now: Date) {
        let checkIn = document?.checkIn
        let name = AttendWidgetText.clean(checkIn?.eventName)
        eventName = name

        if name != nil,
           let checkedIn = checkIn?.checkedIn,
           let total = checkIn?.total,
           let asOf = checkIn?.asOf,
           total > 0,
           checkedIn >= 0,
           checkedIn <= total,
           asOf > 0 {
            counts = Counts(
                checkedIn: checkedIn,
                total: total,
                short: "\(checkedIn) of \(total)",
                sentence: "\(checkedIn) of \(total) checked in",
                asOf: AttendWidgetText.asOf(asOf, now: now)
            )
        } else {
            counts = nil
        }

        if document == nil {
            // Nothing stored: signed out, or Attend has not been opened yet.
            message = "Sign in to Attend to see check-in"
        } else {
            message = AttendWidgetText.clean(checkIn?.message) ?? "Open Attend to pick an event"
        }
    }
}

struct CheckInWidgetView: View {
    @Environment(\.widgetFamily) var family
    @Environment(\.colorScheme) var colorScheme

    let entry: CheckInEntry

    var body: some View {
        let palette = AttendWidgetPalette.resolve(colorScheme)
        let summary = CheckInSummary(document: entry.document, now: entry.date)

        // The widget target's deployment target is iOS 18 (the default of
        // @bacons/apple-targets), so `containerBackground` needs no
        // availability check. Lowering it below iOS 17 would.
        //
        // The scanner is only somewhere to go for staff with an event picked,
        // which is when there are counts. Anyone else gets the app as it is.
        let link = summary.counts != nil ? "attend://scanner" : "attend://"
        return content(summary: summary, palette: palette)
            .widgetURL(URL(string: link))
            .containerBackground(for: .widget) {
                palette.surface
            }
    }

    @ViewBuilder
    private func content(summary: CheckInSummary, palette: AttendWidgetPalette) -> some View {
        switch family {
        case .accessoryCircular:
            circular(summary: summary)
        case .accessoryRectangular:
            rectangular(summary: summary)
        default:
            home(summary: summary, palette: palette)
        }
    }

    // Home screen, small and medium.
    private func home(summary: CheckInSummary, palette: AttendWidgetPalette) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            AttendWidgetHeader(title: "Check-in", systemImage: "qrcode.viewfinder", color: palette.accent)

            Spacer(minLength: 0)

            if let eventName = summary.eventName {
                Text(eventName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(palette.textPrimary)
                    .lineLimit(2)
            }

            if let counts = summary.counts {
                Text(family == .systemMedium ? counts.sentence : counts.short)
                    .font(.title3.weight(.bold))
                    .foregroundStyle(palette.textPrimary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .accessibilityLabel(counts.sentence)

                ProgressView(value: Double(counts.checkedIn), total: Double(counts.total))
                    .progressViewStyle(.linear)
                    .tint(palette.green)
                    .accessibilityHidden(true)

                Text(counts.asOf)
                    .font(.caption2)
                    .foregroundStyle(palette.textSecondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            } else {
                Text(summary.message)
                    .font(.footnote)
                    .foregroundStyle(palette.textSecondary)
                    .lineLimit(3)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    // Lock screen. The system draws it in its own colors.
    private func rectangular(summary: CheckInSummary) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(summary.eventName ?? "Check-in")
                .font(.headline)
                .lineLimit(1)
                .widgetAccentable()

            if let counts = summary.counts {
                Text(counts.sentence)
                    .font(.caption)
                    .lineLimit(1)
                Text(counts.asOf)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else {
                Text(summary.message)
                    .font(.caption)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // Lock screen, round: too small to date a count, so it shows none. It is a
    // one-tap way into the scanner, or into Attend when there is no scanner
    // to open.
    private func circular(summary: CheckInSummary) -> some View {
        ZStack {
            AccessoryWidgetBackground()
            Image(systemName: "qrcode.viewfinder")
                .font(.title2)
                .widgetAccentable()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(summary.counts != nil ? "Open the Attend scanner" : "Open Attend")
    }
}

struct CheckInWidget: Widget {
    let kind = "AttendCheckInWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: CheckInProvider()) { entry in
            CheckInWidgetView(entry: entry)
        }
        .configurationDisplayName("Check-in")
        .description("How many people are checked in to your event, as of the last update. Tap to open the scanner.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular])
    }
}
