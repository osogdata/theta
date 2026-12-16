import XCTest
@testable import ThetaCallsCore

final class ApsEnvironmentTests: XCTestCase {
    func profile(_ env: String?) -> Data {
        let ent = env.map { "<key>aps-environment</key><string>\($0)</string>" } ?? ""
        let plist = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0"><dict><key>Name</key><string>x</string><key>Entitlements</key><dict>\(ent)</dict></dict></plist>
        """
        var d = Data([0x30, 0x82, 0x01, 0xff, 0x00, 0x80, 0xc3, 0x28])
        d.append(Data(plist.utf8))
        d.append(Data([0xde, 0xad, 0xbe, 0xef, 0x00]))
        return d
    }

    func testDevelopmentIsSandbox() { XCTAssertEqual(ApsEnvironment.parse(mobileprovision: profile("development")), "sandbox") }
    func testProductionIsProduction() { XCTAssertEqual(ApsEnvironment.parse(mobileprovision: profile("production")), "production") }
    func testNilIsProduction() { XCTAssertEqual(ApsEnvironment.parse(mobileprovision: nil), "production") }
    func testGarbageAndMissingKeyAreProduction() {
        XCTAssertEqual(ApsEnvironment.parse(mobileprovision: Data([1, 2, 3])), "production")
        XCTAssertEqual(ApsEnvironment.parse(mobileprovision: profile(nil)), "production")
    }
}
