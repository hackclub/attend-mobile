import Foundation
import SwiftUI
import WidgetKit

// What the two home-screen widgets read, and what they share.
//
// The app writes one JSON document through modules/attend-widgets; its shape
// is described once, in src/services/widgets.ts. Every field is optional here
// because the app that wrote it may be older or newer than this extension. A
// document that cannot be decoded, or whose version is not the one this
// extension reads, is treated the same as no document, which is also what
// signing out leaves behind.

struct AttendWidgetDocument: Decodable {
    // The schema version. Only version 1 is shown.
    var v: Int?
    var checkIn: CheckIn?
    var tickets: Tickets?

    struct CheckIn: Decodable {
        var eventName: String?
        var checkedIn: Int?
        var total: Int?
        // Milliseconds since 1970.
        var asOf: Double?
        var message: String?
    }

    struct Tickets: Decodable {
        var asOf: Double?
        var items: [Ticket]?
        var message: String?
    }

    struct Ticket: Decodable {
        var eventName: String?
        var dateLabel: String?
        var venue: String?
        var status: String?
        var checkedIn: Bool?
        // Milliseconds since 1970. Missing means the ticket never lapses.
        var expiresAt: Double?
    }
}

enum AttendWidgetStore {
    // Both values are repeated in
    // modules/attend-widgets/ios/AttendWidgetsModule.swift, which writes what
    // this reads.
    static let suiteName = "group.com.hackclub.attend"
    static let dataKey = "attend.widgets.v1"
    static let schemaVersion = 1

    static func load() -> AttendWidgetDocument? {
        guard
            let json = UserDefaults(suiteName: suiteName)?.string(forKey: dataKey),
            let data = json.data(using: .utf8),
            let document = try? JSONDecoder().decode(AttendWidgetDocument.self, from: data),
            // A newer app may have changed what the fields mean: show nothing
            // rather than misread them.
            document.v == schemaVersion
        else {
            return nil
        }
        return document
    }
}

extension AttendWidgetDocument {
    // Stand-in content for the widget gallery and the placeholder. It is never
    // shown on a placed widget.
    static func sample(now: Date) -> AttendWidgetDocument {
        let stamp = now.timeIntervalSince1970 * 1000
        return AttendWidgetDocument(
            v: AttendWidgetStore.schemaVersion,
            checkIn: CheckIn(
                eventName: "Your event",
                checkedIn: 42,
                total: 150,
                asOf: stamp,
                message: nil
            ),
            tickets: Tickets(
                asOf: stamp,
                items: [
                    Ticket(
                        eventName: "Your event",
                        dateLabel: "Sat 14 Mar",
                        venue: "Venue",
                        status: "Not checked in yet",
                        checkedIn: false,
                        expiresAt: nil
                    )
                ],
                message: nil
            )
        )
    }
}

enum AttendWidgetText {
    // "As of 14:32", or with the date once the snapshot is not from today.
    // The numbers on a widget are never live, so they always carry this.
    static func asOf(_ milliseconds: Double, now: Date) -> String {
        let date = Date(timeIntervalSince1970: milliseconds / 1000)
        let formatter = DateFormatter()
        if Calendar.current.isDate(date, inSameDayAs: now) {
            formatter.dateStyle = .none
            formatter.timeStyle = .short
        } else {
            // "14 Mar, 14:32", in the order and the clock the phone is set to.
            formatter.setLocalizedDateFormatFromTemplate("dMMMjmm")
        }
        return "As of " + formatter.string(from: date)
    }

    // A string worth showing, or nil.
    static func clean(_ value: String?) -> String? {
        guard let value = value else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    // The start of the day after `now`, when "As of 14:32" has to gain a date.
    static func startOfTomorrow(after now: Date) -> Date {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: now)
        return calendar.date(byAdding: .day, value: 1, to: today) ?? now.addingTimeInterval(24 * 60 * 60)
    }
}

// The tokens of src/theme/colors.ts that the widgets use, in both schemes.
struct AttendWidgetPalette {
    let surface: Color
    let textPrimary: Color
    let textSecondary: Color
    // Hack Club red as type or an icon (`text.accent`).
    let accent: Color
    let track: Color
    // Signal green as a fill: the same in both schemes.
    let green: Color

    static let light = AttendWidgetPalette(
        surface: Color(attendHex: 0xFFFFFF),
        textPrimary: Color(attendHex: 0x0F172A),
        textSecondary: Color(attendHex: 0x475569),
        accent: Color(attendHex: 0xEC3750),
        track: Color(attendHex: 0xE2E8F0),
        green: Color(attendHex: 0x33D6A6)
    )

    static let dark = AttendWidgetPalette(
        surface: Color(attendHex: 0x151E2E),
        textPrimary: Color(attendHex: 0xF2F6FB),
        textSecondary: Color(attendHex: 0xB4C1D4),
        accent: Color(attendHex: 0xFF667D),
        track: Color(attendHex: 0x27344A),
        green: Color(attendHex: 0x33D6A6)
    )

    static func resolve(_ scheme: ColorScheme) -> AttendWidgetPalette {
        return scheme == .dark ? dark : light
    }
}

extension Color {
    init(attendHex hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: 1
        )
    }
}

// The small label every size starts with: which widget this is, in brand red.
struct AttendWidgetHeader: View {
    let title: String
    let systemImage: String
    let color: Color

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: systemImage)
                .accessibilityHidden(true)
            Text(title)
        }
        .font(.caption.weight(.bold))
        .foregroundStyle(color)
        .lineLimit(1)
        .widgetAccentable()
    }
}
