import WidgetKit
import SwiftUI

// The participant widget: the signed-in person's next event, its date and
// venue and, where there is room to say when that was last known, whether
// they are checked in. Tapping it opens their tickets, or just Attend when
// there is no ticket to show.
//
// It never shows a QR code, a ticket code, or anyone's name: none of those are
// in the stored document (see src/services/widgets.ts).

struct TicketEntry: TimelineEntry {
    let date: Date
    let document: AttendWidgetDocument?
}

struct TicketProvider: TimelineProvider {
    func placeholder(in context: Context) -> TicketEntry {
        let now = Date()
        return TicketEntry(date: now, document: AttendWidgetDocument.sample(now: now))
    }

    func getSnapshot(in context: Context, completion: @escaping (TicketEntry) -> Void) {
        let now = Date()
        // The widget gallery shows a stand-in ticket, never a real one.
        let document = context.isPreview ? AttendWidgetDocument.sample(now: now) : AttendWidgetStore.load()
        completion(TicketEntry(date: now, document: document))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TicketEntry>) -> Void) {
        let now = Date()
        let document = AttendWidgetStore.load()

        // The widget never fetches anything: it redraws when the app stores a
        // new list. The later entries carry the same list, so that the date
        // appears beside the time once the day has turned, and a ticket gives
        // way to the next one when its event ends. After the last of them
        // nothing changes until the app writes again, so the system is not
        // asked to come back.
        var dates: [Date] = [now, AttendWidgetText.startOfTomorrow(after: now)]
        for ticket in document?.tickets?.items ?? [] {
            if let expiresAt = ticket.expiresAt, expiresAt > 0 {
                let end = Date(timeIntervalSince1970: expiresAt / 1000)
                if end > now {
                    dates.append(end)
                }
            }
        }
        dates.sort()

        var entries: [TicketEntry] = []
        for date in dates {
            entries.append(TicketEntry(date: date, document: document))
        }
        completion(Timeline(entries: entries, policy: .never))
    }
}

// What the widget says for a stored document, worked out once for every size.
struct TicketSummary {
    struct Shown {
        let eventName: String
        let dateLabel: String?
        let venue: String?
        // "Sat 14 Mar · Venue", from whichever of the two there is.
        let details: String?
        // "Checked in", "Not checked in yet", and so on. Written by the app.
        // Nil unless `asOf` is there to date it.
        let status: String?
        let checkedIn: Bool
        // When the list last came from Attend.
        let asOf: String?
    }

    let ticket: Shown?
    // What to say when there is no ticket to show.
    let message: String

    init(document: AttendWidgetDocument?, now: Date) {
        let tickets = document?.tickets
        let nowMilliseconds = now.timeIntervalSince1970 * 1000

        // The first ticket whose event has not ended. The app sends them
        // soonest first.
        var current: AttendWidgetDocument.Ticket? = nil
        var currentName: String? = nil
        for item in tickets?.items ?? [] {
            guard let name = AttendWidgetText.clean(item.eventName) else { continue }
            if let expiresAt = item.expiresAt, expiresAt > 0, expiresAt <= nowMilliseconds {
                continue
            }
            current = item
            currentName = name
            break
        }

        if let current = current, let name = currentName {
            let dateLabel = AttendWidgetText.clean(current.dateLabel)
            let venue = AttendWidgetText.clean(current.venue)
            var parts: [String] = []
            if let dateLabel = dateLabel { parts.append(dateLabel) }
            if let venue = venue { parts.append(venue) }

            // Whether someone is checked in is a snapshot too. Without the
            // time it was taken it is not shown at all.
            var asOf: String? = nil
            var status: String? = nil
            var checkedIn = false
            if let stamp = tickets?.asOf, stamp > 0 {
                asOf = AttendWidgetText.asOf(stamp, now: now)
                status = AttendWidgetText.clean(current.status)
                checkedIn = current.checkedIn ?? false
            }

            ticket = Shown(
                eventName: name,
                dateLabel: dateLabel,
                venue: venue,
                details: parts.isEmpty ? nil : parts.joined(separator: " · "),
                status: status,
                checkedIn: checkedIn,
                asOf: asOf
            )
        } else {
            ticket = nil
        }

        if tickets == nil {
            // No ticket list stored: signed out, or tickets not opened yet.
            message = "Open Attend to see your ticket"
        } else {
            message = AttendWidgetText.clean(tickets?.message) ?? "No upcoming tickets"
        }
    }
}

struct TicketWidgetView: View {
    @Environment(\.widgetFamily) var family
    @Environment(\.colorScheme) var colorScheme

    let entry: TicketEntry

    var body: some View {
        let palette = AttendWidgetPalette.resolve(colorScheme)
        let summary = TicketSummary(document: entry.document, now: entry.date)

        // See CheckInWidget.swift for why `containerBackground` is unguarded.
        // With no ticket to show there may be no tickets screen to open.
        let link = summary.ticket != nil ? "attend://my-tickets" : "attend://"
        return content(summary: summary, palette: palette)
            .widgetURL(URL(string: link))
            .containerBackground(for: .widget) {
                palette.surface
            }
    }

    @ViewBuilder
    private func content(summary: TicketSummary, palette: AttendWidgetPalette) -> some View {
        switch family {
        case .accessoryRectangular:
            rectangular(summary: summary)
        default:
            home(summary: summary, palette: palette)
        }
    }

    // The small size has room for the date; the venue joins it on the medium
    // one.
    private func detailLine(for ticket: TicketSummary.Shown) -> String? {
        if family == .systemMedium {
            return ticket.details
        }
        return ticket.dateLabel ?? ticket.venue
    }

    // Home screen, small and medium. Only the medium size has room for the
    // check-in state together with the time it was last known, and the one is
    // never shown without the other: the small size leaves both out.
    private func home(summary: TicketSummary, palette: AttendWidgetPalette) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            AttendWidgetHeader(title: "My ticket", systemImage: "ticket", color: palette.accent)

            Spacer(minLength: 0)

            if let ticket = summary.ticket {
                Text(ticket.eventName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(palette.textPrimary)
                    .lineLimit(2)

                if let details = detailLine(for: ticket) {
                    Text(details)
                        .font(.caption)
                        .foregroundStyle(palette.textSecondary)
                        .lineLimit(1)
                }

                if family == .systemMedium, let status = ticket.status, let asOf = ticket.asOf {
                    HStack(spacing: 4) {
                        // The tick sits beside the words and is never the only sign.
                        if ticket.checkedIn {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(palette.green)
                                .accessibilityHidden(true)
                        }
                        Text(status)
                            .foregroundStyle(palette.textPrimary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                    .font(.caption.weight(.semibold))

                    Text(asOf)
                        .font(.caption2)
                        .foregroundStyle(palette.textSecondary)
                        .lineLimit(1)
                }
            } else {
                Text(summary.message)
                    .font(.footnote)
                    .foregroundStyle(palette.textSecondary)
                    .lineLimit(3)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    // Lock screen. The system draws it in its own colors. There is no room
    // here to date the check-in state, so it is left out.
    private func rectangular(summary: TicketSummary) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let ticket = summary.ticket {
                Text(ticket.eventName)
                    .font(.headline)
                    .lineLimit(1)
                    .widgetAccentable()
                if let details = ticket.details {
                    Text(details)
                        .font(.caption)
                        .lineLimit(2)
                }
            } else {
                Text("My ticket")
                    .font(.headline)
                    .lineLimit(1)
                    .widgetAccentable()
                Text(summary.message)
                    .font(.caption)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct TicketWidget: Widget {
    let kind = "AttendTicketWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: TicketProvider()) { entry in
            TicketWidgetView(entry: entry)
        }
        .configurationDisplayName("My ticket")
        .description("Your next event, its date and venue. The medium size also shows whether you are checked in. Tap to open your tickets.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
    }
}
