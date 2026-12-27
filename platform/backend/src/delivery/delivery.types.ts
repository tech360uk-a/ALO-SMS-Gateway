import {
  DeliveryAttemptStatus,
  DeliveryChannel,
  DeliveryMessageType,
  MessageStatus,
  SmartDeliveryStatus,
} from '@prisma/client';

export interface DeliveryAttemptRecord {
  id: string;
  deliveryId: string;
  channel: DeliveryChannel;
  status: DeliveryAttemptStatus;
  provider?: string | null;
  providerMessageId?: string | null;
  attempt: number;
  idempotencyKey?: string | null;
  acceptedAt?: Date | null;
  deliveredAt?: Date | null;
  failedAt?: Date | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  costCents: number;
  fallbackReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeliveryMessageRecord {
  id: string;
  organizationId: string;
  kind: 'SMS' | 'OTP';
  status: MessageStatus;
  to: string;
  body: string;
  segmentCount: number;
  deliveryChannel?: DeliveryChannel | null;
  deliveryBlocked: boolean;
  assignedDeviceId?: string | null;
  assignedAt?: Date | null;
  deliveredAt?: Date | null;
  failedAt?: Date | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface DeliveryRecord {
  id: string;
  organizationId: string;
  messageId?: string | null;
  otpChallengeId?: string | null;
  campaignId?: string | null;
  contactId?: string | null;
  recipient: string;
  messageType: DeliveryMessageType;
  idempotencyKey?: string | null;
  status: SmartDeliveryStatus;
  activeChannel?: DeliveryChannel | null;
  fallbackReason?: string | null;
  expiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
  message?: DeliveryMessageRecord | null;
  attempts: DeliveryAttemptRecord[];
}

export interface CreateDeliveryRecordInput {
  organizationId: string;
  recipient: string;
  messageType: DeliveryMessageType;
  idempotencyKey?: string | null;
  otpChallengeId?: string | null;
  campaignId?: string | null;
  contactId?: string | null;
  expiresAt?: Date | null;
  initialChannel: DeliveryChannel | null;
  initialStatus: SmartDeliveryStatus;
  message: {
    to: string;
    body: string;
    kind: 'SMS' | 'OTP';
    segmentCount: number;
    createdByApiKeyId?: string | null;
  };
}

export interface ChannelStatusUpdate {
  attemptId?: string;
  providerMessageId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  costCents?: number;
  fallbackReason?: string | null;
}

export interface DeliveryPolicySnapshot {
  organizationId: string;
  whatsappEnabled: boolean;
  ownSimEnabled: boolean;
  paidSmsEnabled: boolean;
  smsFallbackAllowed: boolean;
  allowUnknownFallback: boolean;
  fallbackTimeoutSeconds: number;
  maxDeliveryAttempts: number;
  channelPriority: string;
  whatsappTemplateName?: string | null;
  whatsappTemplateLanguage: string;
  paidSmsUnitCostCents: number;
}

export interface ChannelSendResult {
  status: 'QUEUED' | 'ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN' | 'UNAVAILABLE';
  reason: string;
  providerMessageId?: string | null;
  costCents?: number;
}

export interface DeliveryStore {
  findByIdempotency(organizationId: string, key: string): Promise<DeliveryRecord | null>;
  findById(id: string): Promise<DeliveryRecord | null>;
  create(input: CreateDeliveryRecordInput): Promise<DeliveryRecord>;
  claimFallback(
    deliveryId: string,
    channel: DeliveryChannel,
    reason: string,
    allowUnknown?: boolean,
  ): Promise<DeliveryRecord | null>;
  releaseFallback(deliveryId: string, channel: DeliveryChannel, reason: string): Promise<DeliveryRecord | null>;
  markWhatsAppAccepted(
    deliveryId: string,
    providerMessageId: string,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null>;
  markWhatsAppFailed(
    deliveryId: string,
    reason: string,
    unknown?: boolean,
    providerMessageId?: string | null,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null>;
  markWhatsAppDelivered(
    deliveryId: string,
    providerMessageId?: string | null,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null>;
  recordChannelStatus(
    deliveryId: string,
    channel: DeliveryChannel,
    status: 'ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN',
    update?: ChannelStatusUpdate,
  ): Promise<DeliveryRecord | null>;
  failDelivery(deliveryId: string, reason: string): Promise<DeliveryRecord | null>;
  cancelPendingFallback(deliveryId: string): Promise<void>;
  cancelPending(deliveryId: string, reason: string, channel?: DeliveryChannel): Promise<DeliveryRecord | null>;
  list(organizationId: string, filter?: {
    campaignId?: string;
    recipient?: string;
    messageType?: DeliveryMessageType;
    channel?: DeliveryChannel;
    from?: Date;
    to?: Date;
  }): Promise<DeliveryRecord[]>;
}

export const DELIVERY_STORE = Symbol('DELIVERY_STORE');

export class DuplicateDeliveryError extends Error {
  constructor() {
    super('Delivery idempotency key already exists');
    this.name = 'DuplicateDeliveryError';
  }
}
