import Foundation
import XCTest
@testable import TrainTracker

/// The rating prompt asks only after a kept arrival, once per version, never under fixtures.
final class ArrivalRatingPromptTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suite: String!

    override func setUp() {
        super.setUp()
        suite = "ArrivalRatingPromptTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        super.tearDown()
    }

    private func ask(_ kept: Int, version: String = "1.8.5", fixtures: Bool = false) -> Bool {
        ArrivalRatingPrompt.shouldAsk(keptJourneys: kept, version: version, defaults: defaults, fixturesActive: fixtures)
    }

    func testWaitsForASecondKeptJourney() {
        XCTAssertFalse(ask(0))
        XCTAssertFalse(ask(1))
        XCTAssertTrue(ask(2))
    }

    func testAsksOncePerVersion() {
        XCTAssertTrue(ask(3))
        ArrivalRatingPrompt.recordAsked(version: "1.8.5", defaults: defaults)
        XCTAssertFalse(ask(4))
        XCTAssertTrue(ask(4, version: "1.8.6"))
    }

    func testNeverAsksInPreviewsOrTestsOrWithoutAVersion() {
        XCTAssertFalse(ask(5, fixtures: true))
        XCTAssertFalse(ask(5, version: ""))
    }
}
