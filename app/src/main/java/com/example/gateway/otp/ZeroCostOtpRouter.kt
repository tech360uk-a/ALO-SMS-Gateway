package com.example.gateway.otp

import com.example.gateway.data.local.AloGatewayDatabase
import com.example.gateway.data.local.AuditSeverity
import com.example.gateway.data.local.AuditLogEntity
import com.example.gateway.data.local.SenderChannelEntity
import com.example.gateway.security.KeystoreCryptoManager
import com.example.gateway.sms.SmsDispatcher
import com.example.gateway.sms.SmsSegmentCalculator
import okhttp3.OkHttpClient
import java.security.SecureRandom
import java.util.UUID

data class ZeroCostOtpDispatchResult(
    val challengeId: String,
    val companyCode: String,
    val channelUsed: String, // WHATSAPP, ANDROID_SIM, GMAIL_SMTP
    val senderAddress: String,
    val deliveryNote: String,
    val fallbackTrail: List<String>,
    val expiresAt: Long
)

data class OtpVerifyResult(
    val verified: Boolean,
    val challengeId: String?,
    val companyCode: String?,
    val message: String
)

/**
 * Legacy sender-channel metadata and pure helpers.
 *
 * OTP dispatch and verification are deliberately disabled on Android. Use the
 * platform OtpDeliveryService and SmartDeliveryRouter, which enforce official
 * WhatsApp Cloud API configuration, consent, expiry, and fallback policy.
 */
class ZeroCostOtpRouter(
    private val database: AloGatewayDatabase,
    private val crypto: KeystoreCryptoManager,
    private val smsDispatcher: SmsDispatcher,
    private val httpClient: OkHttpClient
) {
    companion object {
        const val TYPE_WHATSAPP = "WHATSAPP"
        const val TYPE_ANDROID_SIM = "ANDROID_SIM"
        const val TYPE_GMAIL_SMTP = "GMAIL_SMTP"
        private const val DEFAULT_EXPIRY_MS = 5 * 60_000L
        // Issuance abuse limits (see dispatchFreeOtp): 30s per-recipient cooldown,
        // 5/hour per recipient, 100/hour per company — across all channels.
        private const val OTP_RECIPIENT_COOLDOWN_MS = 30_000L
        private const val OTP_RECIPIENT_HOURLY_MAX = 5
        private const val OTP_COMPANY_HOURLY_MAX = 100

        /**
         * Pure selection helper ordering active channels for a company/project (or "ALL" shared pool)
         * by waterfall stage and least-sent count so multiple numbers balance load evenly.
         */
        fun orderChannelsForCompany(
            channels: List<SenderChannelEntity>,
            companyCode: String,
            channelType: String
        ): List<SenderChannelEntity> {
            val cleanCompany = companyCode.trim().uppercase()
            val matching = channels.filter { ch ->
                ch.isActive && ch.supportsOtp && ch.isPrivateLocked &&
                    ch.channelType.equals(channelType, ignoreCase = true) &&
                    (ch.companyCode.equals(cleanCompany, ignoreCase = true) ||
                        ch.companyCode.equals("ALL", ignoreCase = true))
            }
            return matching.sortedWith(
                compareBy<SenderChannelEntity> { !it.companyCode.equals(cleanCompany, ignoreCase = true) }
                    .thenBy { it.priorityOrder }
                    .thenBy { it.sentCount }
            )
        }

        /** Redacted recipient label for audit logs — never a full phone/email. */
        fun maskRecipientForLog(phone: String, email: String): String {
            if (phone.isNotBlank()) {
                val digits = phone.filter { it.isDigit() }
                return "+•••${digits.takeLast(2)}"
            }
            val at = email.indexOf('@')
            return if (at > 0) "${email.first()}***${email.substring(at)}" else "***"
        }

        fun generateNumericOtp(length: Int = 6): String {
            val safeLen = length.coerceIn(4, 8)
            val random = SecureRandom()
            return buildString(safeLen) {
                repeat(safeLen) {
                    append(random.nextInt(10))
                }
            }
        }
    }

    suspend fun addSenderChannel(
        companyCode: String,
        label: String,
        channelType: String,
        addressOrPhone: String,
        simSubscriptionId: Int?,
        whatsappBridgeUrl: String,
        smtpHost: String,
        smtpPort: Int,
        smtpUsername: String,
        smtpPassword: String
    ): Result<SenderChannelEntity> {
        val cleanCompany = companyCode.trim().uppercase().ifBlank { "ALO_EDUCATION" }
        val cleanType = channelType.trim().uppercase()
        val cleanAddr = addressOrPhone.trim()

        when (cleanType) {
            TYPE_WHATSAPP -> {
                return Result.failure(IllegalArgumentException(
                    "WhatsApp is configured only through the server-side official Cloud API. Local bridge channels are disabled."
                ))
            }
            TYPE_ANDROID_SIM -> {
                if (cleanAddr.isNotBlank() && !SmsSegmentCalculator.isValidPhoneNumber(cleanAddr)) {
                    return Result.failure(IllegalArgumentException("Enter a valid SIM phone number in E.164 format."))
                }
            }
            TYPE_GMAIL_SMTP -> {
                val emailCheck = EmailSyntaxVerifier.inspect(cleanAddr)
                if (!emailCheck.isValidSyntax) {
                    return Result.failure(IllegalArgumentException(emailCheck.reason ?: "Invalid sender email address."))
                }
                if (smtpHost.isBlank()) {
                    return Result.failure(IllegalArgumentException("SMTP host is required (e.g. smtp.gmail.com)."))
                }
            }
            else -> return Result.failure(IllegalArgumentException("Unsupported channel type: $cleanType"))
        }

        val defaultPriority = when (cleanType) {
            TYPE_WHATSAPP -> 1
            TYPE_ANDROID_SIM -> 2
            else -> 3
        }
        val entity = SenderChannelEntity(
            id = "ch-${cleanType.lowercase()}-${UUID.randomUUID().toString().take(8)}",
            companyCode = cleanCompany,
            label = label.trim().ifBlank { "$cleanCompany $cleanType" },
            channelType = cleanType,
            addressOrPhone = cleanAddr.ifBlank { "Device SIM Slot" },
            simSubscriptionId = simSubscriptionId,
            whatsappBridgeUrl = "",
            smtpHost = smtpHost.trim(),
            smtpPort = smtpPort.coerceIn(25, 65535),
            smtpUsername = smtpUsername.trim().ifBlank { cleanAddr },
            encryptedSmtpSecret = if (smtpPassword.isNotBlank()) crypto.encrypt(smtpPassword.trim()) else "",
            priorityOrder = defaultPriority,
            isActive = true,
            supportsOtp = true,
            isPrivateLocked = true
        )
        database.senderChannelDao().upsert(entity)
        database.auditLogDao().insert(
            AuditLogEntity(
                category = "SENDER_CHANNEL",
                severity = AuditSeverity.INFO.name,
                title = "Added ${entity.channelType} sender for ${entity.companyCode}",
                detail = "${entity.label} (${entity.addressOrPhone}) saved with private lock."
            )
        )
        return Result.success(entity)
    }

    suspend fun dispatchFreeOtp(
        companyCode: String,
        recipientPhone: String,
        recipientEmail: String,
        preferWhatsApp: Boolean = true,
        otpLength: Int = 6,
        customBrandName: String = "",
        projectId: String = "",
        organizationId: String = ""
    ): Result<ZeroCostOtpDispatchResult> {
        return Result.failure(IllegalStateException(
            "Local OTP dispatch is disabled. Use the platform OTP endpoint so SmartDeliveryRouter enforces official WhatsApp, consent, expiry, and paid-SMS policy."
        ))
    }

    suspend fun verifyOtp(
        recipient: String, code: String, companyCode: String = "ALO_EDUCATION",
        projectId: String = "", organizationId: String = ""
    ): OtpVerifyResult {
        return OtpVerifyResult(
            false, null, null,
            "Local OTP verification is disabled. Use the platform OTP verification endpoint."
        )
    }


}
