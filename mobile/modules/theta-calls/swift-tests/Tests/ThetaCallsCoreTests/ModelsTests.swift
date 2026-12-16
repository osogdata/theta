import XCTest
@testable import ThetaCallsCore

func fixture(_ name: String) throws -> Data {
    let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures")
    return try Data(contentsOf: dir.appendingPathComponent(name))
}

final class ModelsTests: XCTestCase {
    func testDecodesCallFixture() throws {
        let e = try Wire.decoder.decode(Envelope<Call>.self, from: fixture("call.json"))
        XCTAssertEqual(e.data.id, 482910537261904)
        XCTAssertEqual(e.data.state, .ringing)
        XCTAssertEqual(e.data.you.answeredHere, false)
        XCTAssertEqual(e.data.expiresAt.timeIntervalSince(e.data.createdAt), 60, accuracy: 0.001)
        XCTAssertEqual(e.meta.state, "s-3")
        XCTAssertNil(e.data.endReason)
    }

    func testDecodesCallJoinWithNullConnection() throws {
        let e = try Wire.decoder.decode(Envelope<CallJoin>.self, from: fixture("call-join-null.json"))
        XCTAssertNil(e.data.connection)
        XCTAssertEqual(e.data.call.endReason, .cancelled)
        XCTAssertNotNil(e.data.call.endedAt)
    }

    /// A server that learned a new end reason: the call still decodes, its reason unknown (nil), never a failed poll.
    func testAnUnknownEndReasonDecodesAsNil() throws {
        let json = String(decoding: try fixture("call-join-null.json"), as: UTF8.self)
            .replacingOccurrences(of: "\"endReason\":\"cancelled\"", with: "\"endReason\":\"somethingNew\"")
        let e = try Wire.decoder.decode(Envelope<CallJoin>.self, from: Data(json.utf8))
        XCTAssertNil(e.data.call.endReason)
        XCTAssertEqual(e.data.call.state, .ended)
        guard case let .ok(call, _) = CallApi.decode(200, Data(json.utf8)) as CallApi.Outcome<CallJoin> else {
            return XCTFail("not ok")
        }
        XCTAssertNil(call.call.endReason)
    }

    func testDecodesCallJoinWithConnection() throws {
        let e = try Wire.decoder.decode(Envelope<CallJoin>.self, from: fixture("call-join.json"))
        XCTAssertEqual(e.data.connection?.url, "wss://livekit.example.test")
        XCTAssertTrue(e.data.call.you.answeredHere)
    }

    func testDecodesProblemCallInProgressWithCallId() throws {
        let p = try Wire.decoder.decode(ProblemEnvelope.self, from: fixture("problem-call-in-progress.json")).error
        XCTAssertEqual(p.code, "callInProgress")
        XCTAssertEqual(p.callId, 482910537261904)
    }
}
