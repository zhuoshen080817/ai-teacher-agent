package com.aiteacher.workbench.recorder

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Capacitor 原生课堂录音桥接插件：
 * 注入至远端页面 window.Capacitor.Plugins.ClassroomNativeRecorder，
 * 提供权限顺序申请、前台保活录音控制、防 OOM 分块读取与异常退出孤儿文件找回能力。
 */
@CapacitorPlugin(
    name = "ClassroomNativeRecorder",
    permissions = [
        Permission(
            alias = "microphone",
            strings = [Manifest.permission.RECORD_AUDIO],
        ),
        Permission(
            alias = "notifications",
            strings = [Manifest.permission.POST_NOTIFICATIONS],
        ),
    ],
)
class ClassroomNativeRecorderPlugin : Plugin() {

    private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    @Volatile
    private var notificationPermissionPrompted = false

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        val ret = JSObject().apply {
            put("available", true)
            put("platform", "android")
            put("apiLevel", Build.VERSION.SDK_INT)
            put("recordingActive", ClassroomRecordingService.isRecordingActive())
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun startRecording(call: PluginCall) {
        val hasMic = ClassroomRecordingService.hasRecordAudioPermission(context)
        val needNotifPrompt =
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                !notificationPermissionPrompted &&
                ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS,
                ) != PackageManager.PERMISSION_GRANTED

        if (!hasMic) {
            if (needNotifPrompt) {
                notificationPermissionPrompted = true
                requestPermissionForAliases(
                    arrayOf("microphone", "notifications"),
                    call,
                    "onStartPermissionsResult",
                )
            } else {
                requestPermissionForAlias("microphone", call, "onStartPermissionsResult")
            }
            return
        }

        if (needNotifPrompt) {
            // Android 13+ 首次友好申请通知权限；即便用户拒绝通知，只要麦克风已授权仍可正常前台录音
            notificationPermissionPrompted = true
            requestPermissionForAlias("notifications", call, "onStartPermissionsResult")
            return
        }

        beginStartRecording(call)
    }

    @PermissionCallback
    fun onStartPermissionsResult(call: PluginCall) {
        if (!ClassroomRecordingService.hasRecordAudioPermission(context)) {
            call.reject("未授予麦克风权限，无法启动后台保活录音", "PERMISSION_DENIED")
            return
        }
        beginStartRecording(call)
    }

    private fun beginStartRecording(call: PluginCall) {
        val requestedSessionId = call.getString("sessionId")
        val appContext = context.applicationContext
        ioExecutor.execute {
            val outcome = ClassroomRecordingService.startRecordingSync(appContext, requestedSessionId)
            if (outcome.success && outcome.sessionId != null) {
                val ret = JSObject().apply {
                    put("sessionId", outcome.sessionId)
                    put("fileName", outcome.fileName ?: "")
                    put("mimeType", outcome.mimeType)
                    put("createdAt", outcome.createdAt)
                    put("micRoute", outcome.micRoute)
                    put("micLabel", outcome.micLabel)
                }
                call.resolve(ret)
            } else {
                call.reject(
                    outcome.errorMessage ?: "原生录音启动失败",
                    outcome.errorCode ?: "RECORDER_START_FAILED",
                )
            }
        }
    }

    @PluginMethod
    fun pauseRecording(call: PluginCall) {
        try {
            val snap = ClassroomRecordingService.pauseRecording(context)
            call.resolve(statusToJs(snap))
        } catch (e: Exception) {
            call.reject(e.message ?: "暂停原生录音失败", "PAUSE_FAILED")
        }
    }

    @PluginMethod
    fun resumeRecording(call: PluginCall) {
        try {
            val snap = ClassroomRecordingService.resumeRecording(context)
            call.resolve(statusToJs(snap))
        } catch (e: Exception) {
            call.reject(e.message ?: "继续原生录音失败", "RESUME_FAILED")
        }
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val snap = ClassroomRecordingService.getStatus()
        call.resolve(statusToJs(snap))
    }

    @PluginMethod
    fun stopRecording(call: PluginCall) {
        val appContext = context.applicationContext
        ioExecutor.execute {
            try {
                val stopped = ClassroomRecordingService.stopRecording(appContext)
                val ret = JSObject().apply {
                    put("sessionId", stopped.sessionId)
                    put("fileName", stopped.fileName)
                    put("mimeType", stopped.mimeType)
                    put("sizeBytes", stopped.sizeBytes)
                    put("durationMs", stopped.durationMs)
                    put("createdAt", stopped.createdAt)
                }
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject(e.message ?: "停止原生录音失败", "STOP_FAILED")
            }
        }
    }

    @PluginMethod
    fun readRecordingChunk(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (sessionId.isNullOrBlank()) {
            call.reject("缺少 sessionId 参数", "INVALID_ARGUMENT")
            return
        }
        val offset = call.getLong("offset", 0L) ?: 0L
        val length = call.getInt("length", ClassroomRecordingService.DEFAULT_CHUNK_READ_BYTES)
            ?: ClassroomRecordingService.DEFAULT_CHUNK_READ_BYTES
        val appContext = context.applicationContext

        ioExecutor.execute {
            try {
                val chunk = ClassroomRecordingService.readRecordingChunk(
                    context = appContext,
                    sessionId = sessionId,
                    offset = offset,
                    length = length,
                )
                val ret = JSObject().apply {
                    put("sessionId", chunk.sessionId)
                    put("offset", chunk.offset)
                    put("bytesRead", chunk.bytesRead)
                    put("totalBytes", chunk.totalBytes)
                    put("eof", chunk.eof)
                    put("data", chunk.data)
                }
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject(e.message ?: "分块读取原生录音失败", "READ_CHUNK_FAILED")
            }
        }
    }

    @PluginMethod
    fun discardRecording(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (sessionId.isNullOrBlank()) {
            call.reject("缺少 sessionId 参数", "INVALID_ARGUMENT")
            return
        }
        val appContext = context.applicationContext
        ioExecutor.execute {
            try {
                val deleted = ClassroomRecordingService.discardRecording(appContext, sessionId)
                val ret = JSObject().apply {
                    put("deleted", deleted)
                }
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject(e.message ?: "清理原生录音失败", "DISCARD_FAILED")
            }
        }
    }

    @PluginMethod
    fun getPendingRecordings(call: PluginCall) {
        val appContext = context.applicationContext
        ioExecutor.execute {
            try {
                val list = ClassroomRecordingService.getPendingRecordings(appContext)
                val arr = JSArray()
                for (item in list) {
                    arr.put(
                        JSObject().apply {
                            put("sessionId", item.sessionId)
                            put("fileName", item.fileName)
                            put("mimeType", item.mimeType)
                            put("sizeBytes", item.sizeBytes)
                            put("durationMs", item.durationMs)
                            put("createdAt", item.createdAt)
                            put("updatedAt", item.updatedAt)
                        },
                    )
                }
                val ret = JSObject().apply {
                    put("recordings", arr)
                }
                call.resolve(ret)
            } catch (e: Exception) {
                call.reject(e.message ?: "读取待恢复原生录音失败", "PENDING_LIST_FAILED")
            }
        }
    }

    override fun handleOnDestroy() {
        ioExecutor.shutdownNow()
        super.handleOnDestroy()
    }

    private fun statusToJs(snap: ClassroomRecordingService.StatusSnapshot): JSObject {
        return JSObject().apply {
            put("state", snap.state.wireName)
            put("sessionId", snap.sessionId ?: JSONObject.NULL)
            put("elapsedMs", snap.elapsedMs)
            put("bytesWritten", snap.bytesWritten)
            put("level", snap.level)
            put("micRoute", snap.micRoute)
            put("micLabel", snap.micLabel)
            if (snap.errorCode != null) put("errorCode", snap.errorCode)
            if (snap.errorMessage != null) put("errorMessage", snap.errorMessage)
        }
    }
}
