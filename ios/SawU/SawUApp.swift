import SwiftUI

@main
struct SawUApp: App {
    @StateObject private var model = SawUAppModel()

    var body: some Scene {
        WindowGroup {
            SawUWebViewContainer(model: model)
                .ignoresSafeArea()
                .onOpenURL { url in model.handle(url: url) }
        }
    }
}
