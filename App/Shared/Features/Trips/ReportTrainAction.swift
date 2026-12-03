import SwiftUI
import TrainTrackerCore

/// A quiet way to tell Roundhouse a train has stopped updating. Reports reach the developer as
/// a daily digest; nothing on this device changes and no reply is promised.
struct ReportTrainAction: View {
    let trip: TrainTrip
    let trust: JourneyTrust
    let lastSuccessfulCheck: Date?
    let refreshFailed: Bool

    @State private var presentsReport = false

    /// Offered from the day before departure until six hours after the last scheduled arrival,
    /// while a report can still describe the live feed.
    static func isOffered(for trip: TrainTrip, at date: Date) -> Bool {
        let first = trip.stopTimes.first.flatMap { $0.scheduledDeparture ?? $0.scheduledArrival }
        let last = trip.stopTimes.last.flatMap { $0.scheduledArrival ?? $0.expectedArrival ?? $0.scheduledDeparture }
        guard let first, let last else { return true }
        return date >= first.addingTimeInterval(-24 * 3_600) && date <= last.addingTimeInterval(6 * 3_600)
    }

    var body: some View {
        Button {
            presentsReport = true
        } label: {
            Label("Report a Problem With This Train", systemImage: "exclamationmark.bubble")
                .font(.subheadline.weight(.semibold))
                .frame(minHeight: 44, alignment: .leading)
                .contentShape(.rect)
        }
        .buttonStyle(.borderless)
        .foregroundStyle(Color.ttActionTint)
        .accessibilityIdentifier("reportTrainProblem")
        .accessibilityHint("Tells Roundhouse this train isn’t updating")
        .sheet(isPresented: $presentsReport) {
            ReportTrainSheet(trip: trip, trust: trust, lastSuccessfulCheck: lastSuccessfulCheck, refreshFailed: refreshFailed)
        }
    }
}

struct ReportTrainSheet: View {
    let trip: TrainTrip
    let trust: JourneyTrust
    let lastSuccessfulCheck: Date?
    let refreshFailed: Bool
    var client = StaleTrainReportClient()

    @Environment(\.dismiss) private var dismiss
    @State private var reason: StaleTrainReportClient.Reason = .notUpdating
    @State private var note = ""
    @State private var phase = Phase.editing
    @State private var sent = 0
    @FocusState private var noteFocused: Bool

    enum Phase: Equatable {
        case editing, sending, sent
        case failed(StaleTrainReportClient.ReportError)
    }

    var body: some View {
        NavigationStack {
            Form {
                if phase == .sent {
                    Section {
                        Label("Thanks. We’ll look into this train’s data source.", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(Color.ttTextPrimary)
                            .accessibilityIdentifier("reportTrainSent")
                    }
                }

                Section {
                    VStack(alignment: .leading, spacing: TrainTrackerSpacing.space4) {
                        Text(LiveLineTicketPresentation.serviceName(for: trip))
                            .font(.headline)
                        Text(routeLine)
                            .font(.subheadline)
                            .foregroundStyle(Color.ttTextSecondary)
                    }
                    .accessibilityElement(children: .combine)
                }

                Section("What’s Wrong") {
                    Picker("What’s wrong", selection: $reason) {
                        ForEach(StaleTrainReportClient.Reason.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                }

                Section {
                    TextField("Anything that would help (optional)", text: $note, axis: .vertical)
                        .lineLimit(3...6)
                        .focused($noteFocused)
                        .onChange(of: note) { _, value in
                            if value.count > StaleTrainReportClient.noteLimit {
                                note = String(value.prefix(StaleTrainReportClient.noteLimit))
                            }
                        }
                        .accessibilityIdentifier("reportTrainNote")
                } footer: {
                    Text("Sends this train, its route and when Roundhouse last checked it. Your ticket, booking, name and location stay on this device. Please don’t include booking references.")
                }

                if case .failed(let error) = phase {
                    Section {
                        TrainTrackerNotice("Not sent", message: error.errorDescription) {
                            Button("Try Again") { Task { await send() } }.buttonStyle(.bordered)
                        }
                    }
                }

            }
            .navigationTitle("Report Train")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if phase == .sending {
                        ProgressView().accessibilityLabel("Sending report")
                    } else if phase != .sent {
                        Button("Send") { Task { await send() } }
                            .accessibilityIdentifier("sendTrainReport")
                    }
                }
            }
            .preferredSensoryFeedback(.success, trigger: sent)
        }
        .presentationDetents([.large])
    }

    private var routeLine: String {
        [trip.origin?.displayName, trip.destination?.displayName].compactMap { $0 }.joined(separator: " → ")
    }

    private func send() async {
        noteFocused = false
        phase = .sending
        let body = StaleTrainReportClient.body(
            trip: trip, reason: reason, trust: trust, lastCheckedAt: lastSuccessfulCheck,
            refreshFailed: refreshFailed, note: note
        )
        do {
            if !LaunchFixtures.isActive { try await client.send(body) }
            phase = .sent
            sent += 1
            try? await Task.sleep(for: .seconds(1.6))
            dismiss()
        } catch let error as StaleTrainReportClient.ReportError {
            phase = .failed(error)
        } catch {
            phase = .failed(.unavailable)
        }
    }
}
