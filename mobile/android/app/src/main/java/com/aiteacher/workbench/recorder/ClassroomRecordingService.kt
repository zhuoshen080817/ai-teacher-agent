package com.aiteacher.workbench.recorder

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.MediaMetadataRetriever
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.aiteacher.workbench.MainActivity
import com.aiteacher.workbench.R
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.log10
import kotlin.math.min

/**
 * 课堂直录原生前台保活服务：
 * - Android 14/15 合规声明 foregroundServiceType="microphone"
 * - 创建低打扰常驻通知渠道（无铃声、无震动）展示后台录制状态
 * - 持有带 4 小时安全超时的 PARTIAL_WAKE_LOCK 防止锁屏 CPU 休眠
 * - 原生 MediaRecorder (MPEG_4 + AAC 单声道 44.1kHz 64kbps) 持续落盘至 filesDir/classroom_recordings/
 */
class ClassroomRecordingService : Service() {

    enum class RecordingState(val wireName: String) {
        IDLE("idle"),
        RECORDING("recording"),
        PAUSED("paused"),
        STOPPING("stopping"),
        STOPPED("stopped"),
        ERROR("error"),
    }

    data class StartOutcome(
        val success: Boolean,
        val sessionId: String? = null,
        val fileName: String? = null,
        val mimeType: String = MIME_TYPE,
        val createdAt: Long = 0L,
        val micRoute: String = MIC_ROUTE_DEFAULT,
        val micLabel: String = MIC_LABEL_DEFAULT,
        val errorCode: String? = null,
        val errorMessage: String? = null,
    )

    data class StatusSnapshot(
        val state: RecordingState,
        val sessionId: String?,
        val elapsedMs: Long,
        val bytesWritten: Long,
        val level: Double,
        val micRoute: String = MIC_ROUTE_DEFAULT,
        val micLabel: String = MIC_LABEL_DEFAULT,
        val errorCode: String? = null,
        val errorMessage: String? = null,
    )

    data class StopSnapshot(
        val sessionId: String,
        val fileName: String,
        val mimeType: String,
        val sizeBytes: Long,
        val durationMs: Long,
        val createdAt: Long,
    )

    data class ChunkSnapshot(
        val sessionId: String,
        val offset: Long,
        val bytesRead: Int,
        val totalBytes: Long,
        val eof: Boolean,
        val data: String,
    )

    data class PendingRecordingInfo(
        val sessionId: String,
        val fileName: String,
        val mimeType: String,
        val sizeBytes: Long,
        val durationMs: Long,
        val createdAt: Long,
        val updatedAt: Long,
    )

    private class PendingStartSignal {
        val latch = CountDownLatch(1)
        val outcome = AtomicReference<StartOutcome?>(null)

        fun complete(result: StartOutcome) {
            if (outcome.compareAndSet(null, result)) {
                latch.countDown()
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val requestedId = intent.getStringExtra(EXTRA_SESSION_ID)
                handleStartAction(requestedId)
            }
            ACTION_STOP -> {
                synchronized(stateLock) {
                    finalizeActiveRecorderLocked(deleteFiles = false)
                }
                stopForegroundAndSelf()
            }
            else -> {
                // 避免未知空 Intent 在后台拉起异常 FGS
                if (!isRecordingActive()) {
                    stopSelf()
                }
            }
        }
        // 严禁 START_STICKY：防止进程在后台被杀后由系统在无前台豁免时重启 microphone FGS 触发 SecurityException
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        synchronized(stateLock) {
            if (activeService === this) {
                if (state == RecordingState.RECORDING || state == RecordingState.PAUSED) {
                    finalizeActiveRecorderLocked(deleteFiles = false)
                }
                releaseWakeLockLocked()
                activeService = null
            }
        }
        super.onDestroy()
    }

    private fun handleStartAction(requestedSessionId: String?) {
        val signal = pendingStartSignal.getAndSet(null)

        if (!hasRecordAudioPermission(this)) {
            Log.e(TAG, "Missing RECORD_AUDIO permission when starting foreground service")
            signal?.complete(
                StartOutcome(
                    success = false,
                    errorCode = "PERMISSION_DENIED",
                    errorMessage = "未授予麦克风权限，无法启动后台保活录音",
                ),
            )
            stopSelf()
            return
        }

        ensureNotificationChannel(this)
        val notification = buildNotification(this, paused = false)

        try {
            val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            } else {
                0
            }
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType)
        } catch (se: SecurityException) {
            Log.e(TAG, "SecurityException starting microphone foreground service", se)
            signal?.complete(
                StartOutcome(
                    success = false,
                    errorCode = "FGS_START_FAILED",
                    errorMessage = "系统拒绝启动麦克风前台服务，请确认已授予麦克风权限且应用在前台",
                ),
            )
            stopSelf()
            return
        } catch (e: Exception) {
            Log.e(TAG, "Failed to enter foreground state", e)
            signal?.complete(
                StartOutcome(
                    success = false,
                    errorCode = "FGS_START_FAILED",
                    errorMessage = "无法启动前台保活通知服务",
                ),
            )
            stopSelf()
            return
        }

        val outcome = synchronized(stateLock) {
            activeService = this
            startRecorderLocked(this, requestedSessionId)
        }

        signal?.complete(outcome)

        if (!outcome.success) {
            stopForegroundAndSelf()
        }
    }

    private fun stopForegroundAndSelf() {
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (e: Exception) {
            Log.w(TAG, "stopForeground warning: ${e.message}")
        }
        stopSelf()
    }

    companion object {
        private const val TAG = "ClassroomRecordingSvc"
        private const val RECORDINGS_DIR = "classroom_recordings"
        private const val CHANNEL_ID = "classroom_recording_channel"
        private const val NOTIFICATION_ID = 41021

        private const val ACTION_START = "com.aiteacher.workbench.recorder.ACTION_START"
        private const val ACTION_STOP = "com.aiteacher.workbench.recorder.ACTION_STOP"
        private const val EXTRA_SESSION_ID = "extra_session_id"

        private const val AUDIO_SAMPLE_RATE = 44100
        private const val AUDIO_BIT_RATE = 64000
        private const val AUDIO_CHANNELS = 1
        const val MIME_TYPE = "audio/mp4"
        const val MIC_ROUTE_BUILTIN = "builtin_mic"
        const val MIC_ROUTE_DEFAULT = "default"
        const val MIC_LABEL_BUILTIN = "手机机身麦克风"
        const val MIC_LABEL_DEFAULT = "系统默认麦克风"

        private const val MAX_WAKE_LOCK_MS = 4L * 60L * 60L * 1000L
        const val DEFAULT_CHUNK_READ_BYTES = 512 * 1024
        const val MAX_CHUNK_READ_BYTES = 1024 * 1024
        private const val STALE_EMPTY_AGE_MS = 10_000L
        private val SESSION_ID_REGEX = Regex("^[a-zA-Z0-9_-]{1,80}$")

        private val stateLock = Any()
        private val pendingStartSignal = AtomicReference<PendingStartSignal?>(null)

        @Volatile
        private var activeService: ClassroomRecordingService? = null

        private var state: RecordingState = RecordingState.IDLE
        private var mediaRecorder: MediaRecorder? = null
        private var wakeLock: PowerManager.WakeLock? = null
        private var audioDeviceCallback: AudioDeviceCallback? = null
        private var audioCallbackManager: AudioManager? = null

        private var activeSessionId: String? = null
        private var activeFileName: String? = null
        private var activeOutputFile: File? = null
        private var activeCreatedAt: Long = 0L
        private var accumulatedMs: Long = 0L
        private var segmentStartRealtimeMs: Long = 0L
        private var activeMicRoute: String = MIC_ROUTE_DEFAULT
        private var activeMicLabel: String = MIC_LABEL_DEFAULT
        private var lastErrorCode: String? = null
        private var lastErrorMessage: String? = null

        /**
         * 探测手机机身内置麦克风（API 28+）：
         * - 仅筛选 AudioDeviceInfo.TYPE_BUILTIN_MIC 输入源，绝不路由至蓝牙/有线耳机麦
         * - 多麦机型优先选择底部主麦（address == "bottom"），否则取首个可用机身内置麦
         * - 严禁切 MODE_IN_COMMUNICATION 或调用 startBluetoothSco()，保障蓝牙耳机维持 A2DP 高清听音
         */
        @RequiresApi(Build.VERSION_CODES.P)
        fun findBuiltInMicDevice(audioManager: AudioManager): AudioDeviceInfo? {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
            val inputDevices = try {
                audioManager.getDevices(AudioManager.GET_DEVICES_INPUTS)
            } catch (e: Exception) {
                Log.w(TAG, "Failed to query audio input devices: ${e.message}")
                return null
            }
            val builtInMics = inputDevices.filter { device ->
                device.type == AudioDeviceInfo.TYPE_BUILTIN_MIC && device.isSource
            }
            if (builtInMics.isEmpty()) return null
            return builtInMics.firstOrNull { device ->
                try {
                    device.address.equals("bottom", ignoreCase = true)
                } catch (ignored: Exception) {
                    false
                }
            } ?: builtInMics.first()
        }

        fun hasRecordAudioPermission(context: Context): Boolean {
            return ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO,
            ) == PackageManager.PERMISSION_GRANTED
        }

        fun isRecordingActive(): Boolean = synchronized(stateLock) {
            state == RecordingState.RECORDING || state == RecordingState.PAUSED
        }

        fun startRecordingSync(context: Context, requestedSessionId: String? = null): StartOutcome {
            if (!hasRecordAudioPermission(context)) {
                return StartOutcome(
                    success = false,
                    errorCode = "PERMISSION_DENIED",
                    errorMessage = "未授予麦克风权限，无法启动后台保活录音",
                )
            }

            synchronized(stateLock) {
                if (state == RecordingState.RECORDING || state == RecordingState.PAUSED) {
                    val existingId = activeSessionId
                    if (existingId != null) {
                        return StartOutcome(
                            success = true,
                            sessionId = existingId,
                            fileName = activeFileName ?: buildDefaultFileName(activeCreatedAt),
                            mimeType = MIME_TYPE,
                            createdAt = activeCreatedAt,
                            micRoute = activeMicRoute,
                            micLabel = activeMicLabel,
                        )
                    }
                }
            }

            val signal = PendingStartSignal()
            pendingStartSignal.set(signal)

            val appContext = context.applicationContext
            val intent = Intent(appContext, ClassroomRecordingService::class.java).apply {
                action = ACTION_START
                if (!requestedSessionId.isNullOrBlank()) {
                    putExtra(EXTRA_SESSION_ID, requestedSessionId)
                }
            }

            try {
                ContextCompat.startForegroundService(appContext, intent)
            } catch (e: Exception) {
                pendingStartSignal.compareAndSet(signal, null)
                Log.e(TAG, "startForegroundService failed", e)
                val code = if (e is SecurityException) "PERMISSION_DENIED" else "FGS_START_FAILED"
                return StartOutcome(
                    success = false,
                    errorCode = code,
                    errorMessage = "无法启动前台保活录音服务，请保持应用在前台后重试",
                )
            }

            val completed = try {
                signal.latch.await(8, TimeUnit.SECONDS)
            } catch (ignored: InterruptedException) {
                Thread.currentThread().interrupt()
                false
            }

            return if (completed) {
                signal.outcome.get() ?: StartOutcome(
                    success = false,
                    errorCode = "RECORDER_START_FAILED",
                    errorMessage = "原生录音启动状态异常",
                )
            } else {
                pendingStartSignal.compareAndSet(signal, null)
                StartOutcome(
                    success = false,
                    errorCode = "RECORDER_START_TIMEOUT",
                    errorMessage = "原生录音服务启动超时，请重试",
                )
            }
        }

        fun pauseRecording(context: Context): StatusSnapshot = synchronized(stateLock) {
            if (state != RecordingState.RECORDING || mediaRecorder == null) {
                throw IllegalStateException("当前未处于录制状态，无法暂停")
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
                throw UnsupportedOperationException("当前安卓版本低于 7.0，不支持暂停录制")
            }

            mediaRecorder?.pause()
            freezeClockLocked()
            state = RecordingState.PAUSED
            writeActiveSidecarLocked(context.applicationContext, "paused")
            updateNotificationLocked(context.applicationContext, paused = true)
            buildStatusLocked(sampleAmplitude = false)
        }

        fun resumeRecording(context: Context): StatusSnapshot = synchronized(stateLock) {
            if (state != RecordingState.PAUSED || mediaRecorder == null) {
                throw IllegalStateException("当前未处于暂停状态，无法继续")
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
                throw UnsupportedOperationException("当前安卓版本低于 7.0，不支持继续录制")
            }

            mediaRecorder?.resume()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                reconfirmBuiltInMicForContextLocked(context.applicationContext, "resume")
            }
            segmentStartRealtimeMs = SystemClock.elapsedRealtime()
            state = RecordingState.RECORDING
            writeActiveSidecarLocked(context.applicationContext, "recording")
            updateNotificationLocked(context.applicationContext, paused = false)
            buildStatusLocked(sampleAmplitude = false)
        }

        fun getStatus(): StatusSnapshot = synchronized(stateLock) {
            buildStatusLocked(sampleAmplitude = true)
        }

        fun stopRecording(context: Context): StopSnapshot {
            val result: StopSnapshot
            val serviceToStop: ClassroomRecordingService?

            synchronized(stateLock) {
                val sid = activeSessionId
                    ?: throw IllegalStateException("当前没有正在进行的原生录音会话")
                val fileName = activeFileName ?: buildDefaultFileName(activeCreatedAt)
                val createdAt = activeCreatedAt
                val outputFile = activeOutputFile
                    ?: File(ensureRecordingsDir(context.applicationContext), "$sid.m4a")

                state = RecordingState.STOPPING
                val durationMs = finalizeActiveRecorderLocked(deleteFiles = false)
                val sizeBytes = if (outputFile.exists()) outputFile.length() else 0L

                writeMetadataSidecar(
                    dir = ensureRecordingsDir(context.applicationContext),
                    sessionId = sid,
                    fileName = fileName,
                    createdAt = createdAt,
                    updatedAt = System.currentTimeMillis(),
                    durationMs = durationMs,
                    sizeBytes = sizeBytes,
                    status = "stopped",
                )

                result = StopSnapshot(
                    sessionId = sid,
                    fileName = fileName,
                    mimeType = MIME_TYPE,
                    sizeBytes = sizeBytes,
                    durationMs = durationMs,
                    createdAt = createdAt,
                )

                resetActiveStateLocked(RecordingState.IDLE)
                serviceToStop = activeService
                activeService = null
            }

            serviceToStop?.stopForegroundAndSelf()
            return result
        }

        fun readRecordingChunk(
            context: Context,
            sessionId: String,
            offset: Long,
            length: Int,
        ): ChunkSnapshot {
            val safeId = validateSessionId(sessionId)
            require(offset >= 0L) { "分片读取偏移量不能为负数" }

            val dir = ensureRecordingsDir(context.applicationContext)
            val audioFile = resolveSafeFile(dir, "$safeId.m4a")
            if (!audioFile.exists() || !audioFile.isFile) {
                throw IllegalStateException("原生录音文件不存在或已被清理")
            }

            val totalBytes = audioFile.length()
            if (offset >= totalBytes) {
                return ChunkSnapshot(
                    sessionId = safeId,
                    offset = offset,
                    bytesRead = 0,
                    totalBytes = totalBytes,
                    eof = true,
                    data = "",
                )
            }

            val safeLength = length.coerceIn(1, MAX_CHUNK_READ_BYTES)
            val remaining = totalBytes - offset
            val toRead = min(safeLength.toLong(), remaining).toInt()
            val buffer = ByteArray(toRead)

            var totalRead = 0
            RandomAccessFile(audioFile, "r").use { raf ->
                raf.seek(offset)
                while (totalRead < toRead) {
                    val read = raf.read(buffer, totalRead, toRead - totalRead)
                    if (read <= 0) break
                    totalRead += read
                }
            }

            val encoded = if (totalRead > 0) {
                Base64.encodeToString(buffer, 0, totalRead, Base64.NO_WRAP)
            } else {
                ""
            }
            val eof = offset + totalRead >= totalBytes

            return ChunkSnapshot(
                sessionId = safeId,
                offset = offset,
                bytesRead = totalRead,
                totalBytes = totalBytes,
                eof = eof,
                data = encoded,
            )
        }

        fun discardRecording(context: Context, sessionId: String): Boolean {
            val safeId = validateSessionId(sessionId)
            var serviceToStop: ClassroomRecordingService? = null

            synchronized(stateLock) {
                if (activeSessionId == safeId) {
                    finalizeActiveRecorderLocked(deleteFiles = true)
                    resetActiveStateLocked(RecordingState.IDLE)
                    serviceToStop = activeService
                    activeService = null
                }
            }

            serviceToStop?.stopForegroundAndSelf()

            val dir = ensureRecordingsDir(context.applicationContext)
            val audioFile = resolveSafeFile(dir, "$safeId.m4a")
            val metaFile = resolveSafeFile(dir, "$safeId.json")

            val audioDeleted = if (audioFile.exists()) audioFile.delete() else false
            if (metaFile.exists()) {
                metaFile.delete()
            }
            return audioDeleted
        }

        fun getPendingRecordings(context: Context): List<PendingRecordingInfo> {
            val dir = ensureRecordingsDir(context.applicationContext)
            val activeId = synchronized(stateLock) {
                if (state == RecordingState.RECORDING || state == RecordingState.PAUSED) {
                    activeSessionId
                } else {
                    null
                }
            }

            val now = System.currentTimeMillis()
            val m4aFiles = dir.listFiles { file ->
                file.isFile && file.name.endsWith(".m4a", ignoreCase = true)
            } ?: return emptyList()

            val pending = ArrayList<PendingRecordingInfo>()
            for (file in m4aFiles) {
                val sid = file.name.removeSuffix(".m4a")
                if (!SESSION_ID_REGEX.matches(sid)) continue
                if (sid == activeId) continue

                val sizeBytes = file.length()
                if (sizeBytes <= 0L) {
                    if (now - file.lastModified() > STALE_EMPTY_AGE_MS) {
                        file.delete()
                        File(dir, "$sid.json").delete()
                    }
                    continue
                }

                val meta = readMetadataSidecar(dir, sid)
                val createdAt = meta?.optLong("createdAt", 0L)?.takeIf { it > 0L }
                    ?: file.lastModified()
                val updatedAt = maxOf(
                    file.lastModified(),
                    meta?.optLong("updatedAt", 0L) ?: 0L,
                )
                val fileName = meta?.optString("fileName", "")
                    ?.takeIf { it.isNotBlank() }
                    ?: buildDefaultFileName(createdAt)
                val recordedDuration = meta?.optLong("durationMs", 0L) ?: 0L
                val durationMs = if (recordedDuration > 0L) {
                    recordedDuration
                } else {
                    probeOrEstimateDurationMs(file, sizeBytes)
                }

                pending.add(
                    PendingRecordingInfo(
                        sessionId = sid,
                        fileName = fileName,
                        mimeType = MIME_TYPE,
                        sizeBytes = sizeBytes,
                        durationMs = durationMs,
                        createdAt = createdAt,
                        updatedAt = updatedAt,
                    ),
                )
            }

            pending.sortByDescending { it.updatedAt }
            return pending
        }

        private fun startRecorderLocked(
            service: ClassroomRecordingService,
            requestedSessionId: String?,
        ): StartOutcome {
            val appContext = service.applicationContext
            if (state == RecordingState.RECORDING || state == RecordingState.PAUSED) {
                val existingId = activeSessionId
                if (existingId != null) {
                    return StartOutcome(
                        success = true,
                        sessionId = existingId,
                        fileName = activeFileName ?: buildDefaultFileName(activeCreatedAt),
                        mimeType = MIME_TYPE,
                        createdAt = activeCreatedAt,
                        micRoute = activeMicRoute,
                        micLabel = activeMicLabel,
                    )
                }
            }

            val dir = ensureRecordingsDir(appContext)
            val createdAt = System.currentTimeMillis()
            val sid = sanitizeOrCreateSessionId(requestedSessionId, createdAt)
            val fileName = buildDefaultFileName(createdAt)
            val outputFile = resolveSafeFile(dir, "$sid.m4a")

            val audioManager = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            val preferredBuiltInMic = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && audioManager != null) {
                findBuiltInMicDevice(audioManager)
            } else {
                null
            }
            var resolvedMicRoute = MIC_ROUTE_DEFAULT
            var resolvedMicLabel = MIC_LABEL_DEFAULT

            val recorder = createMediaRecorder(appContext)
            try {
                // 始终使用标准 AudioSource.MIC，严禁 VOICE_COMMUNICATION / startBluetoothSco / MODE_IN_COMMUNICATION，
                // 避免触发蓝牙耳机切换 HFP/SCO 导致听音音质劣化。
                recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
                recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                recorder.setAudioChannels(AUDIO_CHANNELS)
                recorder.setAudioSamplingRate(AUDIO_SAMPLE_RATE)
                recorder.setAudioEncodingBitRate(AUDIO_BIT_RATE)
                recorder.setOutputFile(outputFile.absolutePath)
                recorder.setOnErrorListener { _, what, extra ->
                    Log.e(TAG, "MediaRecorder error what=$what extra=$extra")
                    synchronized(stateLock) {
                        lastErrorCode = "RECORDER_RUNTIME_ERROR"
                        lastErrorMessage = "原生录音硬件异常中断，已自动保存已录音频"
                        finalizeActiveRecorderLocked(deleteFiles = false)
                        state = RecordingState.ERROR
                    }
                    activeService?.stopForegroundAndSelf()
                }
                recorder.prepare()

                var micLocked = false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && preferredBuiltInMic != null) {
                    micLocked = tryApplyPreferredBuiltInMic(recorder, preferredBuiltInMic, "pre-start")
                }

                acquireWakeLockLocked(appContext)
                recorder.start()

                // 兼容个别 ROM 仅在 start() 后才接受 setPreferredDevice 的情况
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && preferredBuiltInMic != null && !micLocked) {
                    micLocked = tryApplyPreferredBuiltInMic(recorder, preferredBuiltInMic, "post-start")
                }

                if (micLocked) {
                    resolvedMicRoute = MIC_ROUTE_BUILTIN
                    resolvedMicLabel = MIC_LABEL_BUILTIN
                } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
                    Log.i(TAG, "Android API ${Build.VERSION.SDK_INT} < 28, falling back to default mic routing")
                } else {
                    Log.w(TAG, "Built-in mic lock not active (device=${preferredBuiltInMic != null}), falling back to default mic")
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to prepare/start MediaRecorder", e)
                unregisterAudioDeviceCallbackLocked()
                safeReleaseRecorder(recorder)
                releaseWakeLockLocked()
                if (outputFile.exists() && outputFile.length() == 0L) {
                    outputFile.delete()
                }
                resetActiveStateLocked(RecordingState.IDLE)

                val msg = e.message?.lowercase(Locale.ROOT) ?: ""
                val (code, humanMsg) = when {
                    e is SecurityException -> "PERMISSION_DENIED" to "未授予麦克风权限"
                    msg.contains("enospc") || msg.contains("no space") ->
                        "STORAGE_FULL" to "手机剩余存储空间不足"
                    msg.contains("busy") || msg.contains("start failed") || e is IllegalStateException ->
                        "MIC_BUSY" to "麦克风可能正被其他应用占用，请关闭通话/录音应用后重试"
                    else -> "RECORDER_START_FAILED" to "原生录音初始化失败，请重试"
                }
                return StartOutcome(
                    success = false,
                    errorCode = code,
                    errorMessage = humanMsg,
                )
            }

            mediaRecorder = recorder
            activeSessionId = sid
            activeFileName = fileName
            activeOutputFile = outputFile
            activeCreatedAt = createdAt
            accumulatedMs = 0L
            segmentStartRealtimeMs = SystemClock.elapsedRealtime()
            activeMicRoute = resolvedMicRoute
            activeMicLabel = resolvedMicLabel
            lastErrorCode = null
            lastErrorMessage = null
            state = RecordingState.RECORDING

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && audioManager != null) {
                registerAudioDeviceCallbackLocked(audioManager)
            }

            writeMetadataSidecar(
                dir = dir,
                sessionId = sid,
                fileName = fileName,
                createdAt = createdAt,
                updatedAt = createdAt,
                durationMs = 0L,
                sizeBytes = 0L,
                status = "recording",
            )

            return StartOutcome(
                success = true,
                sessionId = sid,
                fileName = fileName,
                mimeType = MIME_TYPE,
                createdAt = createdAt,
                micRoute = resolvedMicRoute,
                micLabel = resolvedMicLabel,
            )
        }

        @RequiresApi(Build.VERSION_CODES.P)
        private fun tryApplyPreferredBuiltInMic(
            recorder: MediaRecorder,
            builtInMic: AudioDeviceInfo,
            stage: String,
        ): Boolean {
            return try {
                val applied = recorder.setPreferredDevice(builtInMic)
                val address = try {
                    builtInMic.address
                } catch (ignored: Exception) {
                    ""
                }
                if (applied) {
                    Log.i(
                        TAG,
                        "[$stage] Locked MediaRecorder to TYPE_BUILTIN_MIC (id=${builtInMic.id}, address=$address)",
                    )
                } else {
                    Log.w(
                        TAG,
                        "[$stage] MediaRecorder.setPreferredDevice(TYPE_BUILTIN_MIC) returned false (id=${builtInMic.id}, address=$address)",
                    )
                }
                applied
            } catch (e: Exception) {
                Log.w(
                    TAG,
                    "[$stage] setPreferredDevice(TYPE_BUILTIN_MIC) failed safely: ${e.javaClass.simpleName}: ${e.message}",
                )
                false
            }
        }

        @RequiresApi(Build.VERSION_CODES.P)
        private fun registerAudioDeviceCallbackLocked(audioManager: AudioManager) {
            unregisterAudioDeviceCallbackLocked()
            val callback = object : AudioDeviceCallback() {
                override fun onAudioDevicesAdded(addedDevices: Array<AudioDeviceInfo>?) {
                    if (addedDevices.isNullOrEmpty()) return
                    synchronized(stateLock) {
                        reconfirmBuiltInMicLocked(audioManager, "device-added")
                    }
                }

                override fun onAudioDevicesRemoved(removedDevices: Array<AudioDeviceInfo>?) {
                    if (removedDevices.isNullOrEmpty()) return
                    synchronized(stateLock) {
                        reconfirmBuiltInMicLocked(audioManager, "device-removed")
                    }
                }
            }
            try {
                audioManager.registerAudioDeviceCallback(callback, Handler(Looper.getMainLooper()))
                audioDeviceCallback = callback
                audioCallbackManager = audioManager
            } catch (e: Exception) {
                Log.w(TAG, "Failed to register AudioDeviceCallback: ${e.message}")
            }
        }

        private fun unregisterAudioDeviceCallbackLocked() {
            val cb = audioDeviceCallback
            val am = audioCallbackManager
            audioDeviceCallback = null
            audioCallbackManager = null
            if (cb != null && am != null) {
                try {
                    am.unregisterAudioDeviceCallback(cb)
                } catch (e: Exception) {
                    Log.w(TAG, "unregisterAudioDeviceCallback warning: ${e.message}")
                }
            }
        }

        @RequiresApi(Build.VERSION_CODES.P)
        private fun reconfirmBuiltInMicForContextLocked(context: Context, reason: String) {
            val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            reconfirmBuiltInMicLocked(audioManager, reason)
        }

        @RequiresApi(Build.VERSION_CODES.P)
        private fun reconfirmBuiltInMicLocked(audioManager: AudioManager, reason: String) {
            if (state != RecordingState.RECORDING && state != RecordingState.PAUSED) return
            val recorder = mediaRecorder ?: return
            val builtInMic = findBuiltInMicDevice(audioManager)
            if (builtInMic == null) {
                Log.w(TAG, "[$reason] Built-in mic unavailable on device change; keeping route=$activeMicRoute")
                return
            }
            val applied = tryApplyPreferredBuiltInMic(recorder, builtInMic, reason)
            if (applied) {
                activeMicRoute = MIC_ROUTE_BUILTIN
                activeMicLabel = MIC_LABEL_BUILTIN
            } else {
                val stillBuiltIn = try {
                    recorder.routedDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_MIC
                } catch (ignored: Exception) {
                    false
                }
                if (!stillBuiltIn) {
                    activeMicRoute = MIC_ROUTE_DEFAULT
                    activeMicLabel = MIC_LABEL_DEFAULT
                }
            }
        }

        private fun finalizeActiveRecorderLocked(deleteFiles: Boolean): Long {
            unregisterAudioDeviceCallbackLocked()
            freezeClockLocked()
            val durationMs = accumulatedMs
            val recorder = mediaRecorder
            mediaRecorder = null

            if (recorder != null) {
                try {
                    recorder.stop()
                } catch (e: RuntimeException) {
                    // 短于单帧或硬件异常时 stop() 可能抛 RuntimeException，捕获防闪退
                    Log.w(TAG, "MediaRecorder.stop() runtime exception: ${e.message}")
                } finally {
                    safeReleaseRecorder(recorder)
                }
            }

            releaseWakeLockLocked()

            val file = activeOutputFile
            val sid = activeSessionId
            if (deleteFiles && file != null) {
                if (file.exists()) file.delete()
                if (sid != null) {
                    File(file.parentFile, "$sid.json").delete()
                }
            } else if (file != null && sid != null && file.exists() && file.length() > 0L) {
                file.parentFile?.let { dir ->
                    writeMetadataSidecar(
                        dir = dir,
                        sessionId = sid,
                        fileName = activeFileName ?: buildDefaultFileName(activeCreatedAt),
                        createdAt = activeCreatedAt,
                        updatedAt = System.currentTimeMillis(),
                        durationMs = durationMs,
                        sizeBytes = file.length(),
                        status = "stopped",
                    )
                }
            }

            return durationMs
        }

        private fun resetActiveStateLocked(nextState: RecordingState) {
            state = nextState
            activeSessionId = null
            activeFileName = null
            activeOutputFile = null
            activeCreatedAt = 0L
            accumulatedMs = 0L
            segmentStartRealtimeMs = 0L
            activeMicRoute = MIC_ROUTE_DEFAULT
            activeMicLabel = MIC_LABEL_DEFAULT
        }

        private fun freezeClockLocked() {
            if (segmentStartRealtimeMs > 0L) {
                val delta = (SystemClock.elapsedRealtime() - segmentStartRealtimeMs).coerceAtLeast(0L)
                accumulatedMs += delta
                segmentStartRealtimeMs = 0L
            }
        }

        private fun currentElapsedMsLocked(): Long {
            return if (state == RecordingState.RECORDING && segmentStartRealtimeMs > 0L) {
                accumulatedMs + (SystemClock.elapsedRealtime() - segmentStartRealtimeMs).coerceAtLeast(0L)
            } else {
                accumulatedMs
            }
        }

        private fun buildStatusLocked(sampleAmplitude: Boolean): StatusSnapshot {
            val bytes = activeOutputFile?.takeIf { it.exists() }?.length() ?: 0L
            val level = if (sampleAmplitude && state == RecordingState.RECORDING) {
                sampleNormalizedAmplitudeLocked()
            } else {
                0.0
            }
            return StatusSnapshot(
                state = state,
                sessionId = activeSessionId,
                elapsedMs = currentElapsedMsLocked(),
                bytesWritten = bytes,
                level = level,
                micRoute = activeMicRoute,
                micLabel = activeMicLabel,
                errorCode = lastErrorCode,
                errorMessage = lastErrorMessage,
            )
        }

        private fun sampleNormalizedAmplitudeLocked(): Double {
            val recorder = mediaRecorder ?: return 0.0
            return try {
                val amp = recorder.maxAmplitude
                if (amp <= 0) {
                    0.0
                } else {
                    val db = 20.0 * log10(amp.toDouble() / 32767.0)
                    ((db + 60.0) / 60.0).coerceIn(0.0, 1.0)
                }
            } catch (ignored: Exception) {
                0.0
            }
        }

        private fun acquireWakeLockLocked(context: Context) {
            releaseWakeLockLocked()
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            val wl = pm.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "aiTeacherAgent:ClassroomRecordingWakeLock",
            )
            wl.setReferenceCounted(false)
            wl.acquire(MAX_WAKE_LOCK_MS)
            wakeLock = wl
        }

        private fun releaseWakeLockLocked() {
            val wl = wakeLock
            wakeLock = null
            if (wl != null && wl.isHeld) {
                try {
                    wl.release()
                } catch (ignored: Exception) {
                    // 忽略 WakeLock 已释放异常
                }
            }
        }

        private fun updateNotificationLocked(context: Context, paused: Boolean) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            try {
                nm.notify(NOTIFICATION_ID, buildNotification(context, paused))
            } catch (ignored: Exception) {
                // 通知权限被关闭时安全忽略
            }
        }

        private fun writeActiveSidecarLocked(context: Context, statusText: String) {
            val sid = activeSessionId ?: return
            val dir = ensureRecordingsDir(context)
            val bytes = activeOutputFile?.takeIf { it.exists() }?.length() ?: 0L
            writeMetadataSidecar(
                dir = dir,
                sessionId = sid,
                fileName = activeFileName ?: buildDefaultFileName(activeCreatedAt),
                createdAt = activeCreatedAt,
                updatedAt = System.currentTimeMillis(),
                durationMs = currentElapsedMsLocked(),
                sizeBytes = bytes,
                status = statusText,
            )
        }

        private fun ensureNotificationChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            if (nm.getNotificationChannel(CHANNEL_ID) != null) return

            val channel = NotificationChannel(
                CHANNEL_ID,
                "课堂直录后台保活",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "保持课堂录音在锁屏或切换微信/其他应用时不被安卓系统中断"
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            nm.createNotificationChannel(channel)
        }

        private fun buildNotification(context: Context, paused: Boolean): Notification {
            val launchIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pendingIntent = PendingIntent.getActivity(
                context,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

            val title = if (paused) "课堂直录已暂停" else "课堂直录进行中"
            val text = if (paused) {
                "点击返回 AI 私教工作台继续录制或完成上传"
            } else {
                "课堂直录进行中 · 锁屏/切应用不断录"
            }

            return NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_mic)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setContentIntent(pendingIntent)
                .build()
        }

        private fun createMediaRecorder(context: Context): MediaRecorder {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(context)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
        }

        private fun safeReleaseRecorder(recorder: MediaRecorder) {
            try {
                recorder.reset()
            } catch (ignored: Exception) {
                // 忽略 reset 异常
            }
            try {
                recorder.release()
            } catch (ignored: Exception) {
                // 忽略 release 异常
            }
        }

        private fun ensureRecordingsDir(context: Context): File {
            val dir = File(context.filesDir, RECORDINGS_DIR)
            if (!dir.exists()) {
                dir.mkdirs()
            }
            return dir
        }

        private fun validateSessionId(raw: String): String {
            val trimmed = raw.trim()
            require(SESSION_ID_REGEX.matches(trimmed)) { "无效的录音会话标识" }
            return trimmed
        }

        private fun sanitizeOrCreateSessionId(requested: String?, createdAt: Long): String {
            val trimmed = requested?.trim()
            if (!trimmed.isNullOrEmpty() && SESSION_ID_REGEX.matches(trimmed)) {
                return trimmed
            }
            val shortRand = UUID.randomUUID().toString().replace("-", "").take(8)
            return "native-$createdAt-$shortRand"
        }

        private fun resolveSafeFile(dir: File, childName: String): File {
            val target = File(dir, childName)
            val dirCanonical = dir.canonicalPath
            val targetCanonical = target.canonicalPath
            require(targetCanonical.startsWith(dirCanonical + File.separator)) {
                "非法录音文件路径"
            }
            return target
        }

        private fun buildDefaultFileName(createdAt: Long): String {
            val sdf = SimpleDateFormat("yyyyMMdd-HHmm", Locale.US)
            return "课堂直录-${sdf.format(Date(createdAt))}.m4a"
        }

        private fun writeMetadataSidecar(
            dir: File,
            sessionId: String,
            fileName: String,
            createdAt: Long,
            updatedAt: Long,
            durationMs: Long,
            sizeBytes: Long,
            status: String,
        ) {
            try {
                val json = JSONObject().apply {
                    put("sessionId", sessionId)
                    put("fileName", fileName)
                    put("mimeType", MIME_TYPE)
                    put("createdAt", createdAt)
                    put("updatedAt", updatedAt)
                    put("durationMs", durationMs)
                    put("sizeBytes", sizeBytes)
                    put("status", status)
                }
                val target = resolveSafeFile(dir, "$sessionId.json")
                target.writeText(json.toString(), Charsets.UTF_8)
            } catch (e: Exception) {
                Log.w(TAG, "Failed to write metadata sidecar: ${e.message}")
            }
        }

        private fun readMetadataSidecar(dir: File, sessionId: String): JSONObject? {
            return try {
                val metaFile = resolveSafeFile(dir, "$sessionId.json")
                if (!metaFile.exists()) null else JSONObject(metaFile.readText(Charsets.UTF_8))
            } catch (ignored: Exception) {
                null
            }
        }

        private fun probeOrEstimateDurationMs(file: File, sizeBytes: Long): Long {
            val retriever = MediaMetadataRetriever()
            try {
                retriever.setDataSource(file.absolutePath)
                val durStr = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                val parsed = durStr?.toLongOrNull()
                if (parsed != null && parsed > 0L) {
                    return parsed
                }
            } catch (ignored: Exception) {
                // 异常中断未写 moov 时回退至码率估算
            } finally {
                try {
                    retriever.release()
                } catch (ignored: Exception) {
                    // 忽略释放异常
                }
            }
            return ((sizeBytes * 8000L) / AUDIO_BIT_RATE).coerceAtLeast(1000L)
        }
    }
}
