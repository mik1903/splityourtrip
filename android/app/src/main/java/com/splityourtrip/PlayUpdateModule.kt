package com.splityourtrip

import android.app.Activity
import android.content.Intent
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallState
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability

class PlayUpdateModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val appUpdateManager: AppUpdateManager = AppUpdateManagerFactory.create(reactContext)
    private var installStateListener: InstallStateUpdatedListener? = null
    private var pendingUpdatePromise: Promise? = null
    private val UPDATE_REQUEST_CODE = 4218

    private val activityEventListener: ActivityEventListener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode == UPDATE_REQUEST_CODE) {
                when (resultCode) {
                    Activity.RESULT_OK -> {
                        pendingUpdatePromise?.resolve("UPDATE_OK")
                    }
                    Activity.RESULT_CANCELED -> {
                        pendingUpdatePromise?.resolve("UPDATE_CANCELED")
                    }
                    else -> {
                        pendingUpdatePromise?.resolve("UPDATE_RESULT_$resultCode")
                    }
                }
                pendingUpdatePromise = null
            }
        }
    }

    init {
        reactContext.addActivityEventListener(activityEventListener)
    }

    override fun getName(): String {
        return "PlayUpdateModule"
    }

    override fun invalidate() {
        super.invalidate()
        installStateListener?.let {
            appUpdateManager.unregisterListener(it)
            installStateListener = null
        }
        reactContext.removeActivityEventListener(activityEventListener)
        pendingUpdatePromise?.reject("MODULE_INVALIDATED", "PlayUpdateModule was invalidated.")
        pendingUpdatePromise = null
    }

    private fun sendEvent(eventName: String, params: WritableMap?) {
        if (reactContext.hasActiveReactInstance()) {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(eventName, params)
        }
    }

    private fun registerInstallListener() {
        if (installStateListener != null) return

        installStateListener = InstallStateUpdatedListener { state: InstallState ->
            val params = Arguments.createMap()
            params.putInt("installStatus", state.installStatus())
            params.putDouble("bytesDownloaded", state.bytesDownloaded().toDouble())
            params.putDouble("totalBytesToDownload", state.totalBytesToDownload().toDouble())
            params.putInt("installErrorCode", state.installErrorCode())

            sendEvent("onPlayUpdateStateChanged", params)

            if (state.installStatus() == InstallStatus.DOWNLOADED) {
                sendEvent("onPlayUpdateDownloaded", params)
            }
        }
        appUpdateManager.registerListener(installStateListener!!)
    }

    @ReactMethod
    fun checkPlayUpdate(promise: Promise) {
        try {
            appUpdateManager.appUpdateInfo.addOnSuccessListener { info: AppUpdateInfo ->
                val map = Arguments.createMap()
                map.putInt("updateAvailability", info.updateAvailability())
                map.putInt("availableVersionCode", info.availableVersionCode())
                map.putBoolean("isFlexibleAllowed", info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE))
                map.putBoolean("isImmediateAllowed", info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE))
                map.putInt("installStatus", info.installStatus())
                
                val stalenessDays = info.clientVersionStalenessDays()
                if (stalenessDays != null) {
                    map.putInt("clientVersionStalenessDays", stalenessDays)
                }

                promise.resolve(map)
            }.addOnFailureListener { exception ->
                promise.reject("CHECK_UPDATE_FAILED", exception.message, exception)
            }
        } catch (e: Exception) {
            promise.reject("CHECK_UPDATE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun startPlayUpdate(isImmediate: Boolean, promise: Promise) {
        val currentAct = getCurrentActivity()
        if (currentAct == null) {
            promise.reject("NO_ACTIVITY", "Current activity is null")
            return
        }

        registerInstallListener()

        appUpdateManager.appUpdateInfo.addOnSuccessListener { info: AppUpdateInfo ->
            val availability = info.updateAvailability()
            if (
                availability != UpdateAvailability.UPDATE_AVAILABLE &&
                availability != UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
            ) {
                promise.reject("UPDATE_NOT_AVAILABLE", "No Google Play update is currently available.")
                return@addOnSuccessListener
            }

            val updateType = if (
                availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS || isImmediate
            ) {
                AppUpdateType.IMMEDIATE
            } else {
                AppUpdateType.FLEXIBLE
            }
            if (!info.isUpdateTypeAllowed(updateType)) {
                promise.reject(
                    "UPDATE_TYPE_NOT_ALLOWED",
                    "Update type " + (if (updateType == AppUpdateType.IMMEDIATE) "IMMEDIATE" else "FLEXIBLE") + " is not allowed."
                )
                return@addOnSuccessListener
            }

            try {
                pendingUpdatePromise?.reject("UPDATE_SUPERSEDED", "A new in-app update request started.")
                pendingUpdatePromise = promise
                val options = AppUpdateOptions.newBuilder(updateType).build()
                val started = appUpdateManager.startUpdateFlowForResult(
                    info,
                    currentAct,
                    options,
                    UPDATE_REQUEST_CODE
                )
                if (!started) {
                    pendingUpdatePromise = null
                    promise.reject("START_FLOW_FAILED", "Failed to start Play Store in-app update flow.")
                }
            } catch (e: Exception) {
                pendingUpdatePromise = null
                promise.reject("START_FLOW_ERROR", e.message, e)
            }
        }.addOnFailureListener { exception ->
            promise.reject("UPDATE_INFO_FAILED", exception.message, exception)
        }
    }

    @ReactMethod
    fun completePlayUpdate(promise: Promise) {
        try {
            appUpdateManager.completeUpdate().addOnSuccessListener {
                promise.resolve(true)
            }.addOnFailureListener { e ->
                promise.reject("COMPLETE_UPDATE_FAILED", e.message, e)
            }
        } catch (e: Exception) {
            promise.reject("COMPLETE_UPDATE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for React Native built-in NativeEventEmitter
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for React Native built-in NativeEventEmitter
    }
}
