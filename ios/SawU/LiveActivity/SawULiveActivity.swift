import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

struct SawUEndCallIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "结束 SawU 通话"
    static var openAppWhenRun: Bool = true
    func perform() async throws -> some IntentResult {
        guard let activity = Activity<SawUActivityAttributes>.activities.first else { return .result() }
        let old = activity.content.state
        let next = SawUActivityAttributes.ContentState(status: old.status, isCompanion: old.isCompanion, elapsedAnchor: old.elapsedAnchor, command: "end")
        await activity.update(ActivityContent(state: next, staleDate: nil))
        return .result()
    }
}

struct SawUMuteIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "切换 SawU 麦克风"
    static var openAppWhenRun: Bool = true
    func perform() async throws -> some IntentResult {
        guard let activity = Activity<SawUActivityAttributes>.activities.first else { return .result() }
        let old = activity.content.state
        let next = SawUActivityAttributes.ContentState(status: old.status, isCompanion: old.isCompanion, elapsedAnchor: old.elapsedAnchor, command: "toggleMic")
        await activity.update(ActivityContent(state: next, staleDate: nil))
        return .result()
    }
}

struct SawULiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: SawUActivityAttributes.self) { context in
            HStack(spacing: 12) {
                Image(systemName: "waveform.circle.fill").font(.title2)
                VStack(alignment: .leading, spacing: 3) {
                    Text(context.attributes.partnerName).font(.headline)
                    Text(context.state.status).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Text(context.attributes.startedAt, style: .timer).monospacedDigit().font(.caption)
            }.padding()
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Image(systemName: "waveform.circle.fill") }
                DynamicIslandExpandedRegion(.trailing) { Text(context.attributes.startedAt, style: .timer).monospacedDigit() }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack {
                        Text(context.attributes.partnerName + " · " + context.state.status)
                        Spacer()
                        Button(intent: SawUMuteIntent()) { Image(systemName: "mic.slash") }
                        Button(intent: SawUEndCallIntent()) { Image(systemName: "phone.down.fill") }
                    }
                }
            } compactLeading: {
                Image(systemName: "waveform")
            } compactTrailing: {
                Text(context.attributes.startedAt, style: .timer).monospacedDigit()
            } minimal: {
                Image(systemName: "waveform")
            }
        }
    }
}

@main
struct SawUWidgetBundle: WidgetBundle {
    var body: some Widget { SawULiveActivity() }
}
