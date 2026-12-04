package atlas.mobile

import atlas.shared.Value
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class DeviceModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName(): String = "Device"

    @ReactMethod
    fun ping(value: String) {
        println(Value.label + value)
    }
}
