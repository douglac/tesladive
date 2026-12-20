import CoreImage.CIFilterBuiltins
import PDFKit
// SPDX-License-Identifier: GPL-3.0-only
import SwiftUI

@MainActor final class CarsWindow: NSObject, NSWindowDelegate {
    private var window: NSWindow?
    private var model: CarsModel?
    func show() {
        if window == nil {
            let model = CarsModel()
            let window = NSWindow(
                contentViewController: NSHostingController(rootView: CarsView(model: model)))
            window.title = "My Cars"
            window.isReleasedWhenClosed = false
            window.sharingType = .none
            window.setContentSize(NSSize(width: 940, height: 680))
            window.center()
            window.delegate = self
            model.api.window = window
            self.model = model
            self.window = window
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        model?.restore()
    }
    func close() {
        if let sheet = window?.attachedSheet { window?.endSheet(sheet) }
        window?.close()
    }
    func windowWillClose(_ notification: Notification) {
        model?.api.stop()
        model = nil
        window = nil
    }
}

struct Car: Identifiable {
    let id: String, name: String, state: String
    var label: String { name + " · " + id.suffix(6) }
}

@MainActor final class CarsModel: ObservableObject {
    let api = FleetAPI()
    @Published var connected = false
    @Published var demo = false
    @Published var vehicles = [Car]()
    @Published var selected: Car?
    @Published var busy = false
    @Published var status = ""
    @Published var data = [String: Any]()
    @Published var source = ""
    @Published var location = ""
    @Published var invoice: PDFDocument?
    @Published var report = ""
    @Published var reportTitle = ""
    private var restored = false

    func run(_ block: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        status = ""
        Task {
            defer { busy = false }
            do { try await block() } catch {
                if api.key == nil && !demo { clear() }
                status = error.localizedDescription
            }
        }
    }
    func restore() {
        guard !restored else { return }
        restored = true
        unlock()
    }
    func unlock() {
        if api.key != nil {
            run { [self] in
                try await api.authorize("View your Tesla vehicles")
                try await list()
            }
        }
    }
    func preview() {
        clear()
        demo = true
        vehicles = [
            Car(id: "DEMO000001", name: "Model Y", state: "online"),
            Car(id: "DEMO000002", name: "Model 3", state: "asleep"),
        ]
        select(vehicles.first)
    }
    func clear() {
        connected = false
        demo = false
        vehicles = []
        select(nil)
        status = ""
    }
    func select(_ car: Car?) {
        selected = car
        location = ""
        status = ""
        report = ""
        invoice = nil
        source = ""
        data = [:]
        if demo {
            data = [
                "charge_state": ["battery_level": car?.state == "online" ? 82 : 61, "battery_range": 205.0]
                    as [String: Any],
                "vehicle_state": ["locked": true], "climate_state": ["inside_temp": 22.0],
            ]
            source = "Sample data"
        }
    }
    func list() async throws {
        let result = try await api.post("api", ["action": "list"])
        connected = true
        let previous = selected?.id
        vehicles = (result["response"] as? [[String: Any]] ?? []).compactMap { entry in
            guard let vin = entry["vin"] as? String else { return nil }
            return Car(
                id: vin, name: entry["display_name"] as? String ?? "Tesla",
                state: entry["state"] as? String ?? "unknown")
        }
        select(vehicles.first { $0.id == previous } ?? vehicles.first)
    }
    func request(_ id: String, title: String, params: [String: Any] = [:], confirm: Bool = false) {
        guard let car = selected, !demo else { return }
        run { [self] in
            if confirm { try await api.authorize(title + " · " + car.label) }
            if id == "location" { location = "" }
            let json = try await api.post("api", ["action": id, "vin": car.id, "params": params])
            let response = json["response"] as? [String: Any] ?? [:]
            switch id {
            case "cached", "live":
                data = response
                source =
                    id == "cached"
                    ? "Cached · may be hours old"
                    : "Live snapshot · " + Date().formatted(date: .omitted, time: .shortened)
            case "charging_invoice":
                guard let base64 = json["pdf"] as? String, let data = Data(base64Encoded: base64),
                    let pdf = PDFDocument(data: data)
                else { throw FleetError("Could not read invoice.") }
                invoice = pdf
                reportTitle = title
                report = "Invoice"
            case "location":
                let drive = response["drive_state"] as? [String: Any] ?? [:]
                guard let lat = drive["latitude"] as? Double, let lon = drive["longitude"] as? Double,
                    abs(lat) <= 90, abs(lon) <= 180
                else { throw FleetError("Location unavailable. Check Tesla access.") }
                location = "\(lat),\(lon)"
            default:
                if ["create_invite", "revoke_invite", "remove_driver"].contains(id) {
                    showReport(title, json["response"] ?? json)
                } else if confirm {
                    status = title + " · Tesla accepted the request. Refresh to verify."
                } else {
                    showReport(title, json["response"] ?? json)
                }
            }
        }
    }
    func showReport(_ title: String, _ value: Any) {
        reportTitle = title
        if let bytes = try? JSONSerialization.data(
            withJSONObject: value, options: [.prettyPrinted, .sortedKeys, .fragmentsAllowed])
        {
            report = String(decoding: bytes, as: UTF8.self)
        }
    }
}

private struct InvoiceView: NSViewRepresentable {
    let document: PDFDocument
    func makeNSView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        return view
    }
    func updateNSView(_ view: PDFView, context: Context) { view.document = document }
}

private struct CarsView: View {
    @ObservedObject var model: CarsModel
    @State private var region = "na"
    @State private var search = ""
    @State private var group = "Access"
    @State private var operation: FleetOperation?
    @State private var pairing = false
    @State private var disconnect = false
    @State private var address = ""
    private let groups = [
        "Access", "Climate", "Charging", "Schedules", "Navigation", "Media", "Safety", "System", "Drivers",
        "Reports",
    ]
    var body: some View {
        VStack(spacing: 0) {
            if model.connected || model.demo {
                HStack(spacing: 0) {
                    sidebar.frame(width: 208).background(.bar)
                    Divider()
                    if let car = model.selected {
                        ScrollView { dashboard(car).padding(24) }.id(car.id)
                    } else {
                        ContentUnavailableView(
                            "No vehicles shared", systemImage: "car",
                            description: Text("Check which cars you authorized in Tesla."))
                    }
                }
            } else {
                signIn
            }
            Divider()
            HStack {
                if model.busy { ProgressView().controlSize(.small) }
                Text(
                    model.busy
                        ? "Working…"
                        : model.status.isEmpty ? "Tesla Fleet API  ·  Mac controls" : model.status
                )
                .font(.callout).textSelection(.enabled)
                Spacer()
                if model.demo { Text("PREVIEW · READ ONLY").font(.caption.bold()).foregroundStyle(.orange) }
            }.padding(12)
        }
        .frame(minWidth: 860, minHeight: 610)
        .disabled(model.busy)
        .onChange(of: model.selected?.id) { _, _ in address = "" }
        .sheet(item: $operation) { item in
            CommandForm(item: item, car: model.selected?.label ?? "", address: address, demo: model.demo) {
                values in
                operation = nil
                model.request(item.id, title: item.title, params: values, confirm: !item.readOnly)
            }
        }
        .sheet(isPresented: $pairing) { pairView }
        .sheet(
            isPresented: Binding(
                get: { !model.report.isEmpty },
                set: {
                    if !$0 {
                        model.invoice = nil
                        model.report = ""
                    }
                })
        ) {
            VStack(alignment: .leading) {
                Text(model.reportTitle).font(.title2.bold())
                if let pdf = model.invoice {
                    InvoiceView(document: pdf)
                } else {
                    ScrollView {
                        Text(model.report).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                    }
                }
                Button("Done") {
                    model.invoice = nil
                    model.report = ""
                }.keyboardShortcut(.defaultAction)
            }.padding(24).frame(width: 640, height: 500)
        }
        .alert("Disconnect Tesla?", isPresented: $disconnect) {
            Button("Cancel", role: .cancel) {}
            Button("Disconnect", role: .destructive) {
                model.run {
                    try await model.api.disconnect()
                    model.clear()
                }
            }
        } message: {
            Text(
                "This ends this Mac’s session. Revoke app access and remove the virtual key separately in Tesla."
            )
        }
    }
    private var signIn: some View {
        VStack(spacing: 18) {
            Image(systemName: "car.side.fill").font(.system(size: 62)).foregroundStyle(.blue.gradient)
            Text("My Cars").font(.system(size: 36, weight: .bold))
            Text("Check your battery, send a destination and control your Tesla from this Mac.")
                .frame(width: 370).multilineTextAlignment(.center).foregroundStyle(.secondary)
            if model.api.key != nil {
                Button("Unlock My Cars") { model.unlock() }.buttonStyle(.borderedProminent).controlSize(
                    .large)
                Button("Disconnect saved account") { disconnect = true }
            } else {
                Picker("Fleet region", selection: $region) {
                    Text("North America / Asia Pacific").tag("na")
                    Text("Europe / Middle East / Africa").tag("eu")
                }.frame(width: 340)
                Button("Connect with Tesla") {
                    model.run {
                        try await model.api.connect(region)
                        try await model.list()
                    }
                }
                .buttonStyle(.borderedProminent).controlSize(.large)
            }
            Button("Preview with sample cars") { model.preview() }.buttonStyle(.link)
            Text(
                "Tesla Dive processes vehicle data and commands on its Fleet server.\nLocation is requested on demand. Commands may require a virtual key."
            )
            .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("My Cars").font(.title.bold())
            ScrollView {
                ForEach(model.vehicles) { car in
                    Button {
                        model.select(car)
                    } label: {
                        HStack {
                            Image(systemName: "car.fill")
                            VStack(alignment: .leading) {
                                Text(car.name).bold().lineLimit(1)
                                Text(car.state.capitalized + " · " + car.id.suffix(6)).font(.caption)
                            }
                            Spacer()
                        }.padding(10).background(
                            model.selected?.id == car.id ? Color.accentColor.opacity(0.19) : .clear,
                            in: RoundedRectangle(cornerRadius: 10))
                    }.buttonStyle(.plain)
                }
            }
            if model.demo {
                Button("Exit preview") { model.clear() }
            } else {
                Button("Refresh vehicles", systemImage: "arrow.clockwise") {
                    model.run { try await model.list() }
                }
                Button("Pair virtual key", systemImage: "key") { pairing = true }.disabled(
                    model.selected == nil)
                Button("Disconnect", systemImage: "rectangle.portrait.and.arrow.right") { disconnect = true }
            }
        }.padding(16).buttonStyle(.plain)
    }
    private func metric(_ label: String, _ value: String, _ icon: String) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Label(label, systemImage: icon).foregroundStyle(.secondary)
            Text(value).font(.title2.bold()).monospacedDigit()
        }.frame(maxWidth: .infinity, alignment: .leading).padding(14).background(
            .quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
    }
    private func dashboard(_ car: Car) -> some View {
        let charge = model.data["charge_state"] as? [String: Any]
        let climate = model.data["climate_state"] as? [String: Any]
        let state = model.data["vehicle_state"] as? [String: Any]
        return VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(car.name).font(.largeTitle.bold())
                Spacer()
                Button("Last known") { model.request("cached", title: "Last known") }
                Button("Refresh live") { model.request("live", title: "Live") }.buttonStyle(
                    .borderedProminent)
            }.disabled(model.demo)
            HStack {
                metric(
                    "Battery", (charge?["battery_level"] as? Int).map { "\($0)%" } ?? "—", "battery.75percent"
                )
                metric(
                    "Range", (charge?["battery_range"] as? Double).map { "\(Int($0 * 1.609344)) km" } ?? "—",
                    "road.lanes")
                metric(
                    "Cabin", (climate?["inside_temp"] as? Double).map { "\($0) °C" } ?? "—",
                    "thermometer.medium")
                metric("Doors", (state?["locked"] as? Bool).map { $0 ? "Locked" : "Unlocked" } ?? "—", "lock")
            }
            HStack {
                Text(
                    model.source.isEmpty
                        ? "Choose Last known or Refresh live for vehicle data." : model.source
                ).foregroundStyle(.secondary)
                Spacer()
                if !model.data.isEmpty {
                    Button("All data") { model.showReport(model.source, model.data) }.buttonStyle(.link)
                }
            }
            Divider()
            HStack {
                Button("Locate", systemImage: "location") { model.request("location", title: "Location") }
                    .disabled(model.demo)
                TextField("Street address, city or place", text: $address).textFieldStyle(.roundedBorder)
                Button("Send to car") {
                    operation = FleetOperation.all.first { $0.id == "navigation_request" }
                }.disabled(address.isEmpty)
            }
            if let url = URL(string: "https://maps.apple.com/?ll=" + model.location), !model.location.isEmpty
            {
                Link("Open in Maps · " + model.location, destination: url)
            }
            Divider()
            HStack {
                Text("Controls").font(.title2.bold())
                Spacer()
                TextField("Search all controls", text: $search).textFieldStyle(.roundedBorder).frame(
                    width: 190)
                Picker("", selection: $group) { ForEach(groups, id: \.self) { Text($0) } }.labelsHidden()
                    .frame(width: 126).disabled(!search.isEmpty)
            }
            let items = FleetOperation.all.filter {
                search.isEmpty
                    ? $0.group == group : ($0.title + " " + $0.id).localizedCaseInsensitiveContains(search)
            }
            if items.isEmpty { Text("No matching controls").foregroundStyle(.secondary) }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 245))], spacing: 8) {
                ForEach(items) { item in
                    Button {
                        operation = item
                    } label: {
                        HStack {
                            Image(systemName: item.readOnly ? "doc.text" : "car.circle").foregroundStyle(
                                Color.accentColor)
                            Text(item.title)
                            Spacer()
                            Image(systemName: "chevron.right").foregroundStyle(.secondary)
                        }.padding(8).contentShape(Rectangle())
                    }.buttonStyle(.bordered)
                }
            }
            Text(
                "Availability depends on your car, software, permissions and virtual key. Live requests can incur Fleet API costs."
            ).font(.caption).foregroundStyle(.secondary)
        }
    }
    private var pairView: some View {
        VStack(spacing: 18) {
            Text("Pair a virtual key").font(.title.bold())
            Text(model.selected?.label ?? "")
            Text(
                "Scan with the phone that has the Tesla app. Verify the domain and car before accepting the key."
            ).multilineTextAlignment(.center)
            let qr = CIFilter.qrCodeGenerator()
            let link = "https://tesla.com/_ak/fleet.tesladive.ai?vin=" + (model.selected?.id ?? "")
            let image = qrImage(qr, link)
            if let image {
                Image(nsImage: image).interpolation(.none).resizable().frame(width: 210, height: 210).padding(
                    20
                ).background(.white)
            }
            Text(link).font(.caption).textSelection(.enabled)
            Button("Check virtual key status") {
                pairing = false
                model.request("fleet_status", title: "Virtual key status")
            }
            Button("Done") { pairing = false }
        }.padding(28).frame(width: 420)
    }
    private func qrImage(_ qr: CIFilter & CIQRCodeGenerator, _ text: String) -> NSImage? {
        qr.message = Data(text.utf8)
        guard let output = qr.outputImage, let cg = CIContext().createCGImage(output, from: output.extent)
        else { return nil }
        return NSImage(cgImage: cg, size: output.extent.size)
    }
}

private struct CommandForm: View {
    @Environment(\.dismiss) private var dismiss
    let item: FleetOperation
    let car: String
    let address: String
    let demo: Bool
    let submit: ([String: Any]) -> Void
    @State private var fields = [String: String]()
    @State private var erase = ""
    @State private var error = ""
    private func field(_ f: FleetOperation.Field) -> some View {
        let value = Binding(get: { fields[f.name] ?? "" }, set: { fields[f.name] = $0 })
        return LabeledContent(f.label) {
            if f.type == "bool" {
                Picker("", selection: value) {
                    Text("Choose").tag("")
                    Text("On").tag("true")
                    Text("Off").tag("false")
                }.labelsHidden()
            } else if let choices = f.choices {
                Picker("", selection: value) {
                    Text("Choose").tag("")
                    ForEach(choices, id: \.self) { Text($0) }
                }.labelsHidden()
            } else if f.type == "pin" || f.type == "secret" {
                SecureField(f.type == "pin" ? "4 digits" : "Token", text: value)
            } else {
                TextField(hint(f), text: value)
            }
        }
    }
    private func hint(_ f: FleetOperation.Field) -> String {
        if f.max == 1439 { return "Minutes after midnight" }
        if let a = f.min, let b = f.max, b < 10000 { return "\(Int(a)) … \(Int(b))" }
        return f.type == "int" ? "Number" : "Enter value"
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(item.title).font(.title2.bold())
            Text(car).foregroundStyle(.secondary)
            if !item.fields.isEmpty {
                Form { ForEach(item.fields, id: \.name) { field($0) } }.textFieldStyle(.roundedBorder)
            }
            if item.id == "create_invite" {
                Text(
                    "Anyone who redeems this link can locate and control the car. Share only with a trusted driver."
                ).foregroundStyle(.orange)
            }
            if item.id == "erase_user_data" {
                TextField("Type ERASE to permanently delete vehicle user data", text: $erase)
            }
            Text(
                demo
                    ? "Preview only. No requests will be sent."
                    : item.readOnly
                        ? "Request this report from Tesla."
                        : "Check that it’s safe to proceed. Authenticate on this Mac to send this command."
            ).foregroundStyle(.secondary)
            if !error.isEmpty { Text(error).foregroundStyle(.red) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(item.readOnly ? "View report" : "Confirm and send") {
                    do { submit(try item.parameters(fields)) } catch {
                        self.error = error.localizedDescription
                    }
                }.buttonStyle(.borderedProminent).disabled(
                    demo || (item.id == "erase_user_data" && erase != "ERASE"))
            }
        }.padding(24).frame(width: 490).onAppear {
            if item.id == "navigation_request" { fields["address"] = address }
        }
    }
}
