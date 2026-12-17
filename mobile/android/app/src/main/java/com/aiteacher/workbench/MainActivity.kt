package com.aiteacher.workbench

import android.os.Bundle
import com.aiteacher.workbench.recorder.ClassroomNativeRecorderPlugin
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        // 必须在 super.onCreate 之前注册，确保 Capacitor 启动 Bridge 时注入 window.Capacitor.Plugins.ClassroomNativeRecorder
        registerPlugin(ClassroomNativeRecorderPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
