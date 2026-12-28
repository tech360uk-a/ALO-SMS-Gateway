import { Module } from '@nestjs/common';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { QueuesModule } from '../queues/queues.module';
import { DELIVERY_STORE } from './delivery.types';
import { PrismaDeliveryStore } from './prisma-delivery.store';
import { SmartDeliveryRouter } from './smart-delivery-router.service';
import { DeliveryPolicyService } from './delivery-policy.service';
import { WhatsAppConsentService } from './whatsapp-consent.service';
import { WhatsAppEligibilityService } from './whatsapp-eligibility.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';
import { WhatsAppIntegrationService } from './whatsapp-integration.service';
import { WhatsAppTemplateService } from './whatsapp-template.service';
import { OwnSimFallbackService } from './own-sim-fallback.service';
import {
  PAID_SMS_PROVIDER,
  PaidSmsFallbackService,
  UnconfiguredPaidSmsProvider,
} from './paid-sms-fallback.service';
import { DeliveryStatusReconciliationService } from './delivery-status-reconciliation.service';
import { ChannelCostTrackingService } from './channel-cost-tracking.service';
import { DeliveryAnalyticsService } from './delivery-analytics.service';
import { OtpDeliverySimulatorService } from './otp-delivery-simulator.service';
import {
  AdminDeliveryController,
  DeliveryController,
  WhatsAppWebhookController,
} from './delivery.controller';

@Module({
  imports: [WebhooksModule, QueuesModule],
  controllers: [DeliveryController, AdminDeliveryController, WhatsAppWebhookController],
  providers: [
    PrismaDeliveryStore,
    { provide: DELIVERY_STORE, useExisting: PrismaDeliveryStore },
    DeliveryPolicyService,
    WhatsAppConsentService,
    WhatsAppEligibilityService,
    WhatsAppDeliveryService,
    WhatsAppIntegrationService,
    WhatsAppTemplateService,
    OwnSimFallbackService,
    PaidSmsFallbackService,
    { provide: PAID_SMS_PROVIDER, useClass: UnconfiguredPaidSmsProvider },
    DeliveryStatusReconciliationService,
    ChannelCostTrackingService,
    DeliveryAnalyticsService,
    OtpDeliverySimulatorService,
    SmartDeliveryRouter,
  ],
  exports: [
    SmartDeliveryRouter,
    DeliveryPolicyService,
    DeliveryAnalyticsService,
    WhatsAppConsentService,
    WhatsAppEligibilityService,
    WhatsAppDeliveryService,
    WhatsAppIntegrationService,
    WhatsAppTemplateService,
    OtpDeliverySimulatorService,
    DeliveryStatusReconciliationService,
    DELIVERY_STORE,
  ],
})
export class DeliveryModule {}
