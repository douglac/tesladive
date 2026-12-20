// SPDX-License-Identifier: GPL-3.0-only
import Foundation

@main struct FleetTests {
    @MainActor static func main() throws {
        let model = CarsModel()
        model.preview()
        precondition(model.demo && model.vehicles.count == 2)
        precondition(model.selected?.name == "Model Y")
        model.select(model.vehicles[1])
        precondition(model.selected?.name == "Model 3")
        let charge = model.data["charge_state"] as? [String: Any]
        precondition(charge?["battery_level"] as? Int == 61)
        precondition(charge?["battery_range"] as? Double == 205)
        model.request("door_unlock", title: "Blocked", confirm: true)
        precondition(!model.busy)
        model.clear()
        precondition(model.selected == nil && model.data.isEmpty && !model.connected)

        let url = URL(fileURLWithPath: "artifacts/Tesla Dive.app/Contents/Resources/catalog.json")
        let data = try Data(contentsOf: url)
        let source = try Data(contentsOf: URL(fileURLWithPath: "fleet/catalog.json"))
        precondition(data == source)
        let catalog = try JSONDecoder().decode([FleetOperation].self, from: data)
        precondition(catalog.filter { !$0.readOnly && $0.group != "Drivers" }.count == 72)
        precondition(Set(catalog.map(\.id)).count == catalog.count)
        for item in catalog {
            var input = [String: String]()
            for field in item.fields where field.optional != true {
                switch field.type {
                case "int", "decimal": input[field.name] = String(field.min ?? 1)
                case "pin": input[field.name] = "0123"
                case "bool": input[field.name] = "false"
                default: input[field.name] = field.choices?.first ?? "Sample"
                }
            }
            let params = try item.parameters(input)
            precondition(JSONSerialization.isValidJSONObject(params))
        }
        let limit = catalog.first { $0.id == "set_charge_limit" }!
        precondition((try? limit.parameters(["percent": "49"])) == nil)
        precondition((try? limit.parameters(["percent": "70.3"])) == nil)
        let temp = catalog.first { $0.id == "set_temps" }!
        let result = try temp.parameters(["driver_temp": "21,5", "passenger_temp": "22"])
        precondition(result["driver_temp"] as? Double == 21.5)
        let pin = catalog.first { $0.id == "speed_limit_activate" }!
        let params = try pin.parameters(["pin": "0123"])
        precondition(params["pin"] as? String == "0123")
        print("Verified \(catalog.count) bundled controls and reports.")
    }
}
