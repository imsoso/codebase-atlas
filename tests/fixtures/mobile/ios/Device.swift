import Shared
import Foundation

@objc(Device)
class DeviceModule: NSObject {
  // fun pretend() {}
  @objc
  func ping(_ value: String) {
    print(value)
  }

  @objc func unregistered() {}
}
