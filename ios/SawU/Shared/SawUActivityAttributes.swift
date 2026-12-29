import ActivityKit
import Foundation

struct SawUActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var status: String
        var isCompanion: Bool
        var elapsedAnchor: Date
        var command: String? = nil
    }

    var partnerName: String
    var startedAt: Date
}
