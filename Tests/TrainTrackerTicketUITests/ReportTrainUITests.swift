import XCTest

/// A rider can report a train that isn't updating from the journey panel.
final class ReportTrainUITests: XCTestCase {
    override func setUp() {
        super.setUp()
        continueAfterFailure = false
    }

    @MainActor
    func testReportingATrainFromTheJourneyPanel() {
        let app = XCUIApplication()
        app.launchArguments = ["-AmtrakPositionQA"]
        app.launch()

        let report = app.descendants(matching: .any)["reportTrainProblem"]
        XCTAssertTrue(report.waitForExistence(timeout: 30), "The journey offers a report action")
        app.scrollJourneyContent(to: report)
        XCTAssertGreaterThanOrEqual(report.frame.height, 44, "The report action is a full-size touch target")
        keep(app.screenshot(), "Report action in the journey panel")
        if report.isHittable { report.tap() } else { report.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }

        XCTAssertTrue(app.navigationBars["Report Train"].waitForExistence(timeout: 10), "The report sheet opens")
        app.buttons["Train isn’t moving on the map"].firstMatch.tap()
        let note = app.descendants(matching: .any)["reportTrainNote"]
        note.tap()
        note.typeText("Marker stuck south of Wilmington")
        keep(app.screenshot(), "Report sheet filled in")

        app.buttons["sendTrainReport"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["reportTrainSent"].waitForExistence(timeout: 10), "The report confirms it was sent")
        keep(app.screenshot(), "Report sent")
        XCTAssertTrue(app.navigationBars["Report Train"].waitForNonExistence(timeout: 10), "The sheet closes after sending")
    }

    private func keep(_ screenshot: XCUIScreenshot, _ name: String) {
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
