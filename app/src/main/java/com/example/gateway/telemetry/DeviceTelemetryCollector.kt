package com.example.gateway.telemetry

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import com.example.gateway.data.local.SimConfigDao
import com.example.gateway.data.local.SimConfigEntity
import com.example.gateway.data.remote.SimTelemetryDto
import com.example.gateway.sms.PermissionManager

data class LiveSimInfo(
    val subscriptionId: Int,
    val slotIndex: Int,
    val displayName: String,
    val carrierName: String,
    val countryIso: String,
    val mccMnc: String,
    val isRoaming: Boolean,
    val signalLevel: Int,
    val signalDbm: Int?,
    val operatorName: String = carrierName,
    val isEmbedded: Boolean = false,
    val networkType: String = "CELLULAR",
    val simStateLabel: String = "READY",
    val signalQualityLabel: String = SimInfoManager.classifySignalQuality(signalLevel, signalDbm)
)

data class DeviceTelemetrySnapshot(
    val batteryPercent: Int,
    val isCharging: Boolean,
    val networkType: String,
    val isOnline: Boolean,
    val hasSendSmsPermission: Boolean,
    val hasReceiveSmsPermission: Boolean,
    val hasReadPhoneStatePermission: Boolean,
    val hasNotificationsPermission: Boolean,
    val sims: List<LiveSimInfo>,
    val primarySignalDbm: Int?,
    val capturedAt: Long = System.currentTimeMillis(),
    val batteryStatusLabel: String = if (isCharging) "Charging" else "Discharging",
    val powerSource: String = if (isCharging) "AC / USB" else "Battery",
    val batteryTemperatureC: Float? = null,
    val batteryVoltageMv: Int? = null,
    val batteryHealthLabel: String = "Unknown"
)

private data class BatteryTelemetryReading(
    val percent: Int,
    val isCharging: Boolean,
    val statusLabel: String,
    val powerSource: String,
    val temperatureC: Float?,
    val voltageMv: Int?,
    val healthLabel: String
)

class DeviceTelemetryCollector(
    private val context: Context,
    private val simConfigDao: SimConfigDao,
    private val permissionManager: PermissionManager = PermissionManager(context),
    private val simInfoManager: SimInfoManager = SimInfoManager(context, permissionManager)
) {
    fun hasPermission(permission: String): Boolean = permissionManager.hasPermission(permission)

    fun hasRequiredGatewayPermissions(): Boolean = permissionManager.canAccessCellularMessagingStack()

    suspend fun captureAndSyncSimConfigs(): DeviceTelemetrySnapshot {
        val battery = readBatteryState()
        val (networkType, isOnline) = readNetworkState()
        val permState = permissionManager.getPermissionState()
        val hasSendSms = permState.hasSendSms
        val hasReceiveSms = permState.hasReceiveSms
        val hasPhoneState = permState.hasReadPhoneState
        val hasNotif = permState.hasPostNotifications

        val sims = if (hasPhoneState) {
            simInfoManager.readActiveSims().map { sim ->
                LiveSimInfo(
                    subscriptionId = sim.subscriptionId,
                    slotIndex = sim.slotIndex,
                    displayName = sim.displayName,
                    carrierName = sim.carrierName,
                    countryIso = sim.countryIso,
                    mccMnc = sim.mccMnc,
                    isRoaming = sim.isRoaming,
                    signalLevel = sim.signalLevel,
                    signalDbm = sim.signalDbm,
                    operatorName = sim.operatorName,
                    isEmbedded = sim.isEmbedded,
                    networkType = sim.networkType,
                    simStateLabel = sim.simStateLabel,
                    signalQualityLabel = sim.signalQualityLabel
                )
            }
        } else {
            emptyList()
        }
        if (sims.isNotEmpty()) {
            val existing = simConfigDao.getAllSync().associateBy { it.subscriptionId }
            val merged = sims.map { sim ->
                val prev = existing[sim.subscriptionId]
                SimConfigEntity(
                    subscriptionId = sim.subscriptionId,
                    slotIndex = sim.slotIndex,
                    displayName = sim.displayName,
                    carrierName = sim.operatorName,
                    countryIso = sim.countryIso,
                    mccMnc = sim.mccMnc,
                    isEnabled = prev?.isEnabled ?: true,
                    perMinuteLimit = prev?.perMinuteLimit ?: 15,
                    sentToday = prev?.sentToday ?: 0,
                    failedToday = prev?.failedToday ?: 0,
                    lastUsedAt = prev?.lastUsedAt
                )
            }
            simConfigDao.upsertAll(merged)
        }

        return DeviceTelemetrySnapshot(
            batteryPercent = battery.percent,
            isCharging = battery.isCharging,
            networkType = networkType,
            isOnline = isOnline,
            hasSendSmsPermission = hasSendSms,
            hasReceiveSmsPermission = hasReceiveSms,
            hasReadPhoneStatePermission = hasPhoneState,
            hasNotificationsPermission = hasNotif,
            sims = sims,
            primarySignalDbm = sims.firstOrNull()?.signalDbm,
            batteryStatusLabel = battery.statusLabel,
            powerSource = battery.powerSource,
            batteryTemperatureC = battery.temperatureC,
            batteryVoltageMv = battery.voltageMv,
            batteryHealthLabel = battery.healthLabel
        )
    }

    fun toDtoList(snapshot: DeviceTelemetrySnapshot, simConfigs: List<SimConfigEntity>): List<SimTelemetryDto> {
        val configMap = simConfigs.associateBy { it.subscriptionId }
        return snapshot.sims.map { sim ->
            SimTelemetryDto(
                subscriptionId = sim.subscriptionId,
                slotIndex = sim.slotIndex,
                carrierName = sim.operatorName,
                countryIso = sim.countryIso,
                mccMnc = sim.mccMnc,
                isRoaming = sim.isRoaming,
                isEnabled = configMap[sim.subscriptionId]?.isEnabled ?: true,
                signalLevel = sim.signalLevel,
                signalDbm = sim.signalDbm
            )
        }
    }

    private fun readBatteryState(): BatteryTelemetryReading {
        val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            ?: return BatteryTelemetryReading(
                percent = 0,
                isCharging = false,
                statusLabel = "Unknown",
                powerSource = "Unknown",
                temperatureC = null,
                voltageMv = null,
                healthLabel = "Unknown"
            )
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100).coerceAtLeast(1)
        val percent = if (level >= 0) ((level * 100f) / scale).toInt().coerceIn(0, 100) else 0
        val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
            status == BatteryManager.BATTERY_STATUS_FULL
        val statusLabel = when (status) {
            BatteryManager.BATTERY_STATUS_CHARGING -> "Charging"
            BatteryManager.BATTERY_STATUS_FULL -> "Full"
            BatteryManager.BATTERY_STATUS_NOT_CHARGING -> "Not Charging"
            BatteryManager.BATTERY_STATUS_DISCHARGING -> "Discharging"
            else -> "Unknown"
        }
        val plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0)
        val powerSource = when {
            plugged and BatteryManager.BATTERY_PLUGGED_AC != 0 -> "AC Adapter"
            plugged and BatteryManager.BATTERY_PLUGGED_USB != 0 -> "USB"
            plugged and BatteryManager.BATTERY_PLUGGED_WIRELESS != 0 -> "Wireless"
            plugged and BatteryManager.BATTERY_PLUGGED_DOCK != 0 -> "Dock"
            else -> "Battery"
        }
        val rawTemp = intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1)
        val temperatureC = if (rawTemp > 0) rawTemp / 10f else null
        val rawVoltage = intent.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1)
        val voltageMv = if (rawVoltage > 0) rawVoltage else null
        val healthLabel = when (intent.getIntExtra(BatteryManager.EXTRA_HEALTH, BatteryManager.BATTERY_HEALTH_UNKNOWN)) {
            BatteryManager.BATTERY_HEALTH_GOOD -> "Good"
            BatteryManager.BATTERY_HEALTH_OVERHEAT -> "Overheat"
            BatteryManager.BATTERY_HEALTH_DEAD -> "Dead"
            BatteryManager.BATTERY_HEALTH_OVER_VOLTAGE -> "Over Voltage"
            BatteryManager.BATTERY_HEALTH_UNSPECIFIED_FAILURE -> "Failure"
            BatteryManager.BATTERY_HEALTH_COLD -> "Cold"
            else -> "Unknown"
        }
        return BatteryTelemetryReading(
            percent = percent,
            isCharging = charging,
            statusLabel = statusLabel,
            powerSource = powerSource,
            temperatureC = temperatureC,
            voltageMv = voltageMv,
            healthLabel = healthLabel
        )
    }

    private fun readNetworkState(): Pair<String, Boolean> {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return "UNKNOWN" to false
        val network = cm.activeNetwork ?: return "OFFLINE" to false
        val caps = cm.getNetworkCapabilities(network) ?: return "OFFLINE" to false
        val isValidated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        val type = when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "WIFI"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "CELLULAR"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ETHERNET"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "VPN"
            else -> "OTHER"
        }
        return type to isValidated
    }
}
