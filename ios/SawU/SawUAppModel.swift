import ActivityKit
import CallKit
import WebKit
import Foundation
import SwiftUI

@MainActor
final class SawUAppModel: ObservableObject {
    @Published var webViewReloadID = UUID()
    private var activity: Activity<SawUActivityAttributes>?
    private var activityObserver: Task<Void, Never>?
    private var lastActivityStatus = ""
    let callAudio = SawUCallAudioManager()
    var onNativePCM: ((Data, Double) -> Void)?

    init() {
        callAudio.onPCM = { [weak self] data, rate in
            DispatchQueue.main.async { self?.onNativePCM?(data, rate) }
        }
        callAudio.onState = { [weak self] state in
            DispatchQueue.main.async { self?.onNativeCallState?(state) }
        }
        Task { @MainActor in
            if let existing = Activity<SawUActivityAttributes>.activities.first {
                activity = existing
                observeActivityCommands(existing)
            }
        }
    }

    var onNativeCallState: ((String) -> Void)?

    func handleBridge(_ body: Any) {
        guard let message = body as? [String: Any], let action = message["action"] as? String else { return }
        switch action {
        case "callStarted":
            callAudio.startUserInitiatedCall(handle: message["partner"] as? String ?? "SawU")
            startActivity(partner: message["partner"] as? String ?? "SawU", companion: message["companion"] as? Bool ?? false)
        case "callStatus":
            updateActivity(status: message["status"] as? String ?? "正在聆听", companion: message["companion"] as? Bool ?? false)
        case "micState":
            callAudio.setMuted((message["status"] as? String) == "muted")
        case "callEnded":
            endActivity()
            callAudio.endUserCall()
        default:
            break
        }
    }

    private func startActivity(partner: String, companion: Bool) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        endActivity()
        let attrs = SawUActivityAttributes(partnerName: partner, startedAt: Date())
        let initialStatus = companion ? "挂机陪伴" : "正在聆听"
        lastActivityStatus = initialStatus
        let state = SawUActivityAttributes.ContentState(status: initialStatus, isCompanion: companion, elapsedAnchor: Date())
        do {
            activity = try Activity.request(attributes: attrs, content: ActivityContent(state: state, staleDate: nil), pushType: nil)
            if let activity { observeActivityCommands(activity) }
        } catch { NSLog("SawU Live Activity start failed: %@", error.localizedDescription) }
    }

    private func updateActivity(status: String, companion: Bool) {
        guard let activity, status != lastActivityStatus else { return }
        lastActivityStatus = status
        let state = SawUActivityAttributes.ContentState(status: status, isCompanion: companion, elapsedAnchor: activity.attributes.startedAt, command: nil)
        Task { await activity.update(ActivityContent(state: state, staleDate: nil)) }
    }

    private func endActivity() {
        guard let activity else { return }
        self.activity = nil
        lastActivityStatus = ""
        activityObserver?.cancel(); activityObserver = nil
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    private func observeActivityCommands(_ activity: Activity<SawUActivityAttributes>) {
        activityObserver?.cancel()
        activityObserver = Task { @MainActor in
            for await content in activity.contentUpdates {
                guard let command = content.state.command else { continue }
                NotificationCenter.default.post(name: .sawuWidgetAction, object: command)
                let cleared = SawUActivityAttributes.ContentState(status: content.state.status, isCompanion: content.state.isCompanion, elapsedAnchor: content.state.elapsedAnchor, command: nil)
                await activity.update(ActivityContent(state: cleared, staleDate: nil))
            }
        }
    }

    func handle(url: URL) {
        guard url.scheme == "sawu" else { return }
        if url.host == "call", url.path == "/end" {
            NotificationCenter.default.post(name: .sawuWidgetAction, object: "end")
        } else if url.host == "call", url.path == "/toggleMic" {
            NotificationCenter.default.post(name: .sawuWidgetAction, object: "toggleMic")
        }
    }
}

extension Notification.Name {
    static let sawuWidgetAction = Notification.Name("SawUWidgetAction")
}
