import { Module } from '@nestjs/common';
import { MessagesModule } from '../messages/messages.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import {
  AdminSmartDeliveryController,
  SmartDeliveryController,
  WhatsAppWebhookController,
} from './smart-delivery.controller';
import { WhatsAppEligibilityService } from './whatsapp-eligibility.service';
import { WhatsAppConsentService } from './whatsapp-consent.service';
import { WhatsAppDeliveryService } from './whatsapp-delivery.service';
import { OwnSimFallbackService } from './own-sim-fallback.service';
import { PaidSmsFallbackService } from './paid-sms-fallback.service';
import { DeliveryStatusReconciliationService } from './delivery-status-reconciliation.service';
import { ChannelCostTrackingService } from './channel-cost-tracking.service';
import { SmartDeliveryRouter } from './smart-delivery-router.service';
import { OtpDeliveryService } from './otp-delivery.service';

@Module({
  imports: [MessagesModule, WebhooksModule],
  controllers: [
    SmartDeliveryController,
    WhatsAppWebhookController,
    AdminSmartDeliveryController,
  ],
  providers: [
    WhatsAppEligibilityService,
    WhatsAppConsentService,
    WhatsAppDeliveryService,
    OwnSimFallbackService,
    PaidSmsFallbackService,
    DeliveryStatusReconciliationService,
    ChannelCostTrackingService,
    SmartDeliveryRouter,
    OtpDeliveryService,
  ],
  exports: [
    WhatsAppEligibilityService,
    WhatsAppConsentService,
    WhatsAppDeliveryService,
    OwnSimFallbackService,
    PaidSmsFallbackService,
    DeliveryStatusReconciliationService,
    ChannelCostTrackingService,
    SmartDeliveryRouter,
    OtpDeliveryService,
  ],
})
export class SmartDeliveryModule {}
