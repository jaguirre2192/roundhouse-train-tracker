import Foundation
import TrainTrackerCore
import XCTest
@testable import TrainTracker

/// A stale-train report names the public service and what the app saw, and nothing personal.
final class StaleTrainReportTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_796_000_000)

    private func station(_ code: String, _ name: String) -> Station {
        Station(
            id: RailIdentifier(region: "us", source: "amtraker", nativeID: code),
            names: [LocalizedStationName(name)], codes: [.sourceNative: code],
            location: GeoCoordinate(latitude: 40, longitude: -75), countryCode: "US"
        )
    }

    private var trip: TrainTrip {
        TrainTrip(
            id: RailIdentifier(region: "us", source: "amtraker", nativeID: "171-2"), source: "amtraker", serviceDate: base,
            operatorName: "Amtrak", product: "Northeast Regional 171", headsign: "New York",
            stopTimes: [
                StopTime(station: station("WAS", "Washington Union"), sequence: 1, scheduledDeparture: base),
                StopTime(station: station("NYP", "New York Penn"), sequence: 2, scheduledArrival: base.addingTimeInterval(3 * 3_600)),
            ],
            routeGeometry: nil,
            positions: [VehiclePosition(coordinate: GeoCoordinate(latitude: 39.7, longitude: -75.5), source: .real,
                                        confidence: 0.9, asOf: base.addingTimeInterval(1_800))],
            capabilities: RealtimeCapabilities(hasPositions: true, hasPlatforms: true, hasRealtimeDelays: true, hasAlerts: true, granularity: .perStop)
        )
    }

    func testReportCarriesTheServiceAndWhatTheAppSaw() throws {
        let body = StaleTrainReportClient.body(
            trip: trip, reason: .notMoving, trust: .live, lastCheckedAt: base.addingTimeInterval(3_600),
            refreshFailed: true, note: "  Stuck near Wilmington  "
        )
        XCTAssertEqual(body.trip.service, "Northeast Regional 171")
        XCTAssertEqual(body.trip.operatorName, "Amtrak")
        XCTAssertEqual(body.trip.countryCode, "US")
        XCTAssertEqual(body.trip.origin, "Washington Union")
        XCTAssertEqual(body.trip.destination, "New York Penn")
        XCTAssertEqual(body.reason, "not_moving")
        XCTAssertEqual(body.observed.trust, "live")
        XCTAssertTrue(body.observed.refreshFailed)
        XCTAssertNotNil(body.observed.lastPositionAt)
        XCTAssertEqual(body.note, "Stuck near Wilmington")

        let json = try XCTUnwrap(String(data: JSONEncoder().encode(body), encoding: .utf8))
        XCTAssertTrue(json.contains("\"operator\":\"Amtrak\""))
        for forbidden in ["latitude", "longitude", "booking", "passenger", "seat", "coach", "barcode"] {
            XCTAssertFalse(json.lowercased().contains(forbidden), forbidden)
        }
    }

    func testEmptyNoteIsOmittedAndLongNotesAreCut() {
        let empty = StaleTrainReportClient.body(trip: trip, reason: .notUpdating, trust: .saved, lastCheckedAt: nil, refreshFailed: false, note: "   ")
        XCTAssertNil(empty.note)
        XCTAssertNil(empty.observed.lastCheckedAt)
        let long = StaleTrainReportClient.body(trip: trip, reason: .notUpdating, trust: .saved, lastCheckedAt: nil, refreshFailed: false,
                                               note: String(repeating: "a", count: 400))
        XCTAssertEqual(long.note?.count, StaleTrainReportClient.noteLimit)
    }

    func testOfferedAroundTheJourneyOnly() {
        XCTAssertFalse(ReportTrainAction.isOffered(for: trip, at: base.addingTimeInterval(-30 * 3_600)))
        XCTAssertTrue(ReportTrainAction.isOffered(for: trip, at: base.addingTimeInterval(3_600)))
        XCTAssertTrue(ReportTrainAction.isOffered(for: trip, at: base.addingTimeInterval(8 * 3_600)))
        XCTAssertFalse(ReportTrainAction.isOffered(for: trip, at: base.addingTimeInterval(10 * 3_600)))
    }
}
