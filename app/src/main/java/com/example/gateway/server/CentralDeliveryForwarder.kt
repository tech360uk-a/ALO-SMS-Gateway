package com.example.gateway.server

import com.example.gateway.data.remote.AloGatewayApiService
import com.example.gateway.data.remote.AloNetworkClient
import com.example.gateway.data.remote.PublicApiResponse
import com.example.gateway.data.remote.SendOtpApiRequest
import com.example.gateway.data.remote.SendSmsApiRequest
import com.example.gateway.data.remote.VerifyOtpApiRequest
import com.example.gateway.security.EnrollmentStatus
import com.example.gateway.security.GatewayPreferencesStore
import kotlinx.coroutines.flow.first
import retrofit2.Response
import java.util.UUID

/** A central API response without collapsing HTTP failures into local success. */
data class CentralDeliveryResult(
    val httpStatus: Int,
    val body: PublicApiResponse,
) {
    val isAccepted: Boolean get() = httpStatus in 200..299 && body.ok != false
}

class CentralDeliveryException(message: String, val httpStatus: Int = 502) : Exception(message)

/**
 * Forwards device-local HTTP requests to the server-owned delivery state machine.
 *
 * There is deliberately no local SMS/OTP fallback here. A missing central
 * configuration, an inactive enrollment, or a network failure must not cause a
 * second dispatch through Android's SmsManager or the legacy OTP router.
 */
open class CentralDeliveryForwarder(
    private val prefsStore: GatewayPreferencesStore,
    private val networkClient: AloNetworkClient,
) {
    private data class Target(val baseUrl: String, val apiKey: String, val deviceId: String)

    private suspend fun target(expectedOrganizationId: String): Target {
        val config = prefsStore.configFlow.first()
        if (config.enrollmentStatus != EnrollmentStatus.ACTIVE) {
            throw CentralDeliveryException("Central delivery requires an active device enrollment", 503)
        }
        if (config.organizationId.isBlank() || config.organizationId != expectedOrganizationId) {
            throw CentralDeliveryException("Central delivery organization binding does not match", 403)
        }
        if (config.deviceId.isBlank()) {
            throw CentralDeliveryException("Central delivery device binding is missing", 503)
        }
        if (config.serverBaseUrl.isBlank()) {
            throw CentralDeliveryException("Configure the central ALO gateway URL first", 503)
        }
        val apiKey = prefsStore.getDecryptedPublicApiKey()
        if (apiKey.isBlank()) {
            throw CentralDeliveryException("Configure a central ALO API key first", 503)
        }
        // apiFor performs the HTTPS/host validation and snapshots this URL.
        return Target(config.serverBaseUrl, apiKey, config.deviceId)
    }

    private suspend fun execute(
        expectedOrganizationId: String,
        call: suspend (AloGatewayApiService, String, String) -> Response<PublicApiResponse>,
    ): CentralDeliveryResult {
        val target = target(expectedOrganizationId)
        return try {
            val response = call(networkClient.apiFor(target.baseUrl), "Bearer ${target.apiKey}", target.deviceId)
            val body = response.body() ?: PublicApiResponse(
                ok = false,
                error = "Central gateway returned HTTP ${response.code()} without a response body",
            )
            CentralDeliveryResult(response.code(), body)
        } catch (ex: CentralDeliveryException) {
            throw ex
        } catch (ex: Exception) {
            throw CentralDeliveryException(
                "Central delivery request failed: ${ex.message ?: ex.javaClass.simpleName}",
                502,
            )
        }
    }

    open suspend fun sendSms(
        expectedOrganizationId: String,
        to: String,
        message: String,
        idempotencyKey: String,
    ): CentralDeliveryResult = execute(expectedOrganizationId) { api, authorization, deviceId ->
        api.sendSmsViaPublicApi(
            bearerApiKey = authorization,
            requestId = idempotencyKey,
            body = SendSmsApiRequest(
                to = to,
                message = message,
                idempotencyKey = idempotencyKey,
                preferredDeviceId = deviceId,
            ),
        )
    }

    open suspend fun sendOtp(
        expectedOrganizationId: String,
        recipient: String,
        channel: String,
        idempotencyKey: String,
    ): CentralDeliveryResult = execute(expectedOrganizationId) { api, authorization, _ ->
        api.sendOtpViaPublicApi(
            bearerApiKey = authorization,
            requestId = idempotencyKey,
            body = SendOtpApiRequest(
                recipient = recipient,
                channel = channel,
                idempotencyKey = idempotencyKey,
            ),
        )
    }

    open suspend fun verifyOtp(
        expectedOrganizationId: String,
        recipient: String,
        code: String,
        channel: String,
    ): CentralDeliveryResult = execute(expectedOrganizationId) { api, authorization, _ ->
        api.verifyOtpViaPublicApi(
            bearerApiKey = authorization,
            requestId = UUID.randomUUID().toString(),
            body = VerifyOtpApiRequest(recipient = recipient, code = code, channel = channel),
        )
    }
}
