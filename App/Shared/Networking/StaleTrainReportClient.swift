import Foundation
import TrainTrackerCore

/// Tells Roundhouse that a saved train is not updating. The report names the public service and
/// what this device last saw. It never carries the rider's ticket, booking, name or location.
actor StaleTrainReportClient {
    enum Reason: String, CaseIterable, Identifiable, Sendable {
        case notUpdating = "not_updating"
        case notMoving = "not_moving"
        case looksWrong = "looks_wrong"

        var id: String { rawValue }

        var title: String {
            switch self {
            case .notUpdating: "Times aren’t updating"
            case .notMoving: "Train isn’t moving on the map"
            case .looksWrong: "Something else looks wrong"
            }
        }
    }

    enum ReportError: LocalizedError, Equatable {
        case unavailable, busy, rejected
        var errorDescription: String? {
            switch self {
            case .unavailable: "The report couldn’t be sent. Check your connection and try again."
            case .busy: "You’ve sent a lot of reports today. Try again tomorrow."
            case .rejected: "This train couldn’t be reported. Try again after it refreshes."
            }
        }
    }

    struct Body: Encodable, Equatable {
        struct Trip: Encodable, Equatable {
            let id: String
            let source: String
            let nativeId: String
            let serviceDate: String
            let service: String?
            let operatorName: String?
            let countryCode: String?
            let origin: String?
            let destination: String?

            enum CodingKeys: String, CodingKey {
                case id, source, nativeId, serviceDate, service, countryCode, origin, destination
                case operatorName = "operator"
            }
        }
        struct Observed: Encodable, Equatable {
            let trust: String
            let lastCheckedAt: String?
            let lastPositionAt: String?
            let refreshFailed: Bool
        }
        struct App: Encodable, Equatable {
            let version: String
            let build: String
            let platform: String
        }

        let trip: Trip
        let reason: String
        let observed: Observed
        let note: String?
        let app: App
    }

    static let noteLimit = 280

    private let baseURL: URL?
    private let client: any HTTPClient

    init(baseURL: URL? = TrainTrackerBackendConfiguration.baseURL, client: any HTTPClient = URLSessionHTTPClient()) {
        self.baseURL = baseURL
        self.client = client
    }

    static func body(
        trip: TrainTrip, reason: Reason, trust: JourneyTrust, lastCheckedAt: Date?, refreshFailed: Bool,
        note: String, bundle: Bundle = .main
    ) -> Body {
        let reference = try? BackendRailReference(id: trip.id, sourceHint: trip.source)
        let trimmed = String(note.trimmingCharacters(in: .whitespacesAndNewlines).prefix(noteLimit))
        let service = [trip.product, trip.operatorName].first { !$0.isEmpty }
        return Body(
            trip: .init(
                id: reference?.id ?? trip.id.rawValue,
                source: reference?.source ?? trip.source,
                nativeId: reference?.nativeID ?? trip.id.nativeID ?? trip.id.rawValue,
                serviceDate: serviceDate(trip.serviceDate),
                service: service,
                operatorName: trip.operatorName.isEmpty ? nil : trip.operatorName,
                countryCode: (trip.origin?.countryCode).flatMap { $0.count == 2 ? $0.uppercased() : nil },
                origin: trip.origin?.displayName,
                destination: trip.destination?.displayName
            ),
            reason: reason.rawValue,
            observed: .init(
                trust: trust.rawValue,
                lastCheckedAt: lastCheckedAt.map { $0.formatted(.iso8601) },
                lastPositionAt: trip.positions.map(\.asOf).max().map { $0.formatted(.iso8601) },
                refreshFailed: refreshFailed
            ),
            note: trimmed.isEmpty ? nil : trimmed,
            app: .init(
                version: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
                build: bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown",
                platform: "iOS"
            )
        )
    }

    func send(_ body: Body) async throws {
        guard let baseURL else { throw ReportError.unavailable }
        var request = URLRequest(url: baseURL.appending(path: "v1/stale-reports"), timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = try JSONEncoder().encode(body)
        let response: HTTPResponse
        do { response = try await client.send(request) } catch { throw ReportError.unavailable }
        switch response.statusCode {
        case 202: return
        case 429: throw ReportError.busy
        case 400: throw ReportError.rejected
        default: throw ReportError.unavailable
        }
    }

    private static func serviceDate(_ date: Date) -> String {
        let components = Calendar(identifier: .gregorian).dateComponents(in: .gmt, from: date)
        return String(format: "%04d-%02d-%02d", components.year ?? 0, components.month ?? 0, components.day ?? 0)
    }
}
