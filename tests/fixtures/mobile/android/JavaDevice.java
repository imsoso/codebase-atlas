package atlas.mobile;

import atlas.shared.Value;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;

public class JavaDevice extends ReactContextBaseJavaModule {
    @Override public String getName() { return "JavaDevice"; }
    @ReactMethod public void ping(String text) { System.out.println(Value.label + text); }
}
