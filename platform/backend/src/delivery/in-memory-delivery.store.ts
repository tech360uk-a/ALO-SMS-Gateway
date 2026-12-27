import {
  DeliveryAttemptStatus,
  DeliveryChannel,
  MessageStatus,
  SmartDeliveryStatus,
} from '@prisma/client';
import {
  ChannelStatusUpdate,
  CreateDeliveryRecordInput,
  DeliveryRecord,
  DeliveryStore,
  DuplicateDeliveryError,
} from './delivery.types';

function canUpdateAttempt(current: DeliveryAttemptStatus, next: DeliveryAttemptStatus): boolean {
  if (current === next) return true;
  if (current === DeliveryAttemptStatus.DELIVERED ||
      current === DeliveryAttemptStatus.FAILED ||
      current === DeliveryAttemptStatus.CANCELLED) return false;
  if (current === DeliveryAttemptStatus.UNKNOWN) return next === DeliveryAttemptStatus.DELIVERED;
  if (current === DeliveryAttemptStatus.ACCEPTED) return next !== DeliveryAttemptStatus.PENDING;
  return true;
}

const CLAIM_STATUSES = new Set<SmartDeliveryStatus>([
  SmartDeliveryStatus.PENDING,
  SmartDeliveryStatus.WHATSAPP_FAILED,
  SmartDeliveryStatus.WHATSAPP_UNKNOWN,
  SmartDeliveryStatus.UNKNOWN,
]);

/** Deterministic unit-test adapter. It is not registered as a Nest provider. */
export class InMemoryDeliveryStore implements DeliveryStore {
  private readonly rows = new Map<string, DeliveryRecord>();
  private sequence = 0;

  private id(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }

  private copy<T>(value: T): T {
    return structuredClone(value);
  }

  private get(id: string): DeliveryRecord | null {
    const row = this.rows.get(id);
    return row ? this.copy(row) : null;
  }

  private save(row: DeliveryRecord): void {
    row.updatedAt = new Date();
    this.rows.set(row.id, this.copy(row));
  }

  async findByIdempotency(organizationId: string, key: string): Promise<DeliveryRecord | null> {
    const row = [...this.rows.values()].find((item) =>
      item.organizationId === organizationId && item.idempotencyKey === key);
    return row ? this.copy(row) : null;
  }

  async findById(id: string): Promise<DeliveryRecord | null> {
    return this.get(id);
  }

  async create(input: CreateDeliveryRecordInput): Promise<DeliveryRecord> {
    if (input.idempotencyKey && await this.findByIdempotency(input.organizationId, input.idempotencyKey)) {
      throw new DuplicateDeliveryError();
    }
    if (input.otpChallengeId && [...this.rows.values()].some((item) =>
      item.organizationId === input.organizationId && item.otpChallengeId === input.otpChallengeId)) {
      throw new DuplicateDeliveryError();
    }
    const messageId = this.id('message');
    const deliveryId = this.id('delivery');
    const now = new Date();
    const initialMessageStatus = input.initialStatus === SmartDeliveryStatus.DELIVERED ? MessageStatus.DELIVERED :
      input.initialStatus === SmartDeliveryStatus.FAILED || input.initialStatus === SmartDeliveryStatus.CANCELLED ? MessageStatus.FAILED :
        input.initialChannel === DeliveryChannel.WHATSAPP || input.initialStatus === SmartDeliveryStatus.WHATSAPP_ACCEPTED ||
        input.initialStatus === SmartDeliveryStatus.PAID_SMS_SENT ? MessageStatus.SENDING : MessageStatus.QUEUED;
    const row: DeliveryRecord = {
      id: deliveryId,
      organizationId: input.organizationId,
      messageId,
      otpChallengeId: input.otpChallengeId ?? null,
      campaignId: input.campaignId ?? null,
      contactId: input.contactId ?? null,
      recipient: input.recipient,
      messageType: input.messageType,
      idempotencyKey: input.idempotencyKey ?? null,
      status: input.initialStatus,
      activeChannel: input.initialChannel,
      expiresAt: input.expiresAt ?? null,
      createdAt: now,
      updatedAt: now,
      message: {
        id: messageId,
        organizationId: input.organizationId,
        kind: input.message.kind,
        status: initialMessageStatus,
        to: input.message.to,
        body: input.message.body,
        segmentCount: input.message.segmentCount,
        deliveryChannel: input.initialChannel,
        deliveryBlocked: input.initialStatus === SmartDeliveryStatus.DELIVERED,
      },
      attempts: input.initialChannel ? [{
        id: this.id('attempt'),
        deliveryId,
        channel: input.initialChannel,
        status: DeliveryAttemptStatus.PENDING,
        attempt: 1,
        idempotencyKey: input.idempotencyKey ?? null,
        costCents: 0,
        createdAt: now,
        updatedAt: now,
      }] : [],
    };
    this.rows.set(deliveryId, this.copy(row));
    return this.copy(row);
  }

  async claimFallback(
    deliveryId: string,
    channel: DeliveryChannel,
    reason: string,
    allowUnknown = false,
  ): Promise<DeliveryRecord | null> {
    const row = this.rows.get(deliveryId);
    if (!row || row.activeChannel || !CLAIM_STATUSES.has(row.status) ||
        channel === DeliveryChannel.WHATSAPP || row.message?.deliveryBlocked) return null;
    const whatsapp = row.attempts.filter((attempt) => attempt.channel === DeliveryChannel.WHATSAPP);
    if (whatsapp.some((attempt) => attempt.status === DeliveryAttemptStatus.DELIVERED ||
      attempt.status === DeliveryAttemptStatus.PENDING || attempt.status === DeliveryAttemptStatus.ACCEPTED) ||
      row.status === SmartDeliveryStatus.WHATSAPP_ACCEPTED ||
      ((whatsapp.some((attempt) => attempt.status === DeliveryAttemptStatus.UNKNOWN) ||
        row.status === SmartDeliveryStatus.WHATSAPP_UNKNOWN) && !allowUnknown)) return null;
    row.activeChannel = channel;
    row.status = SmartDeliveryStatus.PENDING;
    row.fallbackReason = reason;
    const attempt = row.attempts.length + 1;
    row.attempts.push({
      id: this.id('attempt'), deliveryId, channel, status: DeliveryAttemptStatus.PENDING,
      attempt, idempotencyKey: `${deliveryId}:${channel}:${attempt}`, costCents: 0,
      fallbackReason: reason, createdAt: new Date(), updatedAt: new Date(),
    });
    if (row.message) {
      row.message.status = MessageStatus.QUEUED;
      row.message.deliveryChannel = channel;
      row.message.errorCode = null;
      row.message.errorMessage = null;
    }
    this.save(row);
    return this.get(deliveryId);
  }

  async releaseFallback(deliveryId: string, channel: DeliveryChannel, reason: string): Promise<DeliveryRecord | null> {
    const row = this.rows.get(deliveryId);
    if (!row) return null;
    const claimed = row.activeChannel === channel && row.status === SmartDeliveryStatus.PENDING;
    const failed = row.activeChannel === null && ([SmartDeliveryStatus.FAILED, SmartDeliveryStatus.UNKNOWN] as SmartDeliveryStatus[]).includes(row.status);
    if (!claimed && !failed) return this.get(deliveryId);
    row.activeChannel = null;
    row.status = SmartDeliveryStatus.WHATSAPP_FAILED;
    row.fallbackReason = reason;
    for (const attempt of row.attempts.filter((item) => item.channel === channel && item.status === DeliveryAttemptStatus.PENDING)) {
      attempt.status = DeliveryAttemptStatus.FAILED;
      attempt.errorCode = 'CHANNEL_UNAVAILABLE';
      attempt.errorMessage = reason;
      attempt.failedAt = new Date();
    }
    if (row.message?.deliveryChannel === channel) {
      row.message.status = MessageStatus.QUEUED;
      row.message.deliveryChannel = null;
      row.message.errorCode = null;
      row.message.errorMessage = null;
    }
    this.save(row);
    return this.get(deliveryId);
  }

  async markWhatsAppAccepted(
    deliveryId: string,
    providerMessageId: string,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null> {
    const row = this.rows.get(deliveryId);
    if (!row || row.status === SmartDeliveryStatus.CANCELLED || row.status === SmartDeliveryStatus.DELIVERED) return this.get(deliveryId);
    const attempt = row.attempts.find((item) => item.channel === DeliveryChannel.WHATSAPP);
    if (attempt && attempt.status === DeliveryAttemptStatus.PENDING) {
      attempt.status = DeliveryAttemptStatus.ACCEPTED;
      attempt.provider = 'whatsapp_cloud_api';
      attempt.providerMessageId = providerMessageId;
      attempt.acceptedAt = new Date();
      attempt.costCents = costCents ?? attempt.costCents;
    }
    if (row.activeChannel === DeliveryChannel.WHATSAPP &&
        ([SmartDeliveryStatus.PENDING, SmartDeliveryStatus.WHATSAPP_UNKNOWN] as SmartDeliveryStatus[]).includes(row.status)) {
      row.status = SmartDeliveryStatus.WHATSAPP_ACCEPTED;
    }
    if (row.message?.deliveryChannel === DeliveryChannel.WHATSAPP && !row.message.deliveryBlocked) {
      row.message.status = MessageStatus.SENDING;
    }
    this.save(row);
    return this.get(deliveryId);
  }

  async markWhatsAppFailed(
    deliveryId: string,
    reason: string,
    unknown = false,
    providerMessageId?: string | null,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null> {
    const row = this.rows.get(deliveryId);
    if (!row || row.status === SmartDeliveryStatus.CANCELLED || row.status === SmartDeliveryStatus.DELIVERED) return this.get(deliveryId);
    for (const attempt of row.attempts.filter((item) => item.channel === DeliveryChannel.WHATSAPP)) {
      if (([DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED, DeliveryAttemptStatus.UNKNOWN] as DeliveryAttemptStatus[]).includes(attempt.status)) {
        attempt.status = unknown ? DeliveryAttemptStatus.UNKNOWN : DeliveryAttemptStatus.FAILED;
        attempt.errorCode = unknown ? 'DELIVERY_UNKNOWN' : 'WHATSAPP_DELIVERY_FAILED';
        attempt.errorMessage = reason;
        attempt.providerMessageId = providerMessageId ?? attempt.providerMessageId;
        attempt.costCents = costCents ?? attempt.costCents;
        attempt.failedAt = unknown ? null : new Date();
      }
    }
    if (row.activeChannel === DeliveryChannel.WHATSAPP &&
        ([SmartDeliveryStatus.PENDING, SmartDeliveryStatus.WHATSAPP_ACCEPTED, SmartDeliveryStatus.WHATSAPP_UNKNOWN] as SmartDeliveryStatus[]).includes(row.status)) {
      row.status = unknown ? SmartDeliveryStatus.WHATSAPP_UNKNOWN : SmartDeliveryStatus.WHATSAPP_FAILED;
      row.activeChannel = null;
      row.fallbackReason = reason;
    }
    this.save(row);
    return this.get(deliveryId);
  }

  async markWhatsAppDelivered(
    deliveryId: string,
    providerMessageId?: string | null,
    costCents?: number | null,
  ): Promise<DeliveryRecord | null> {
    const row = this.rows.get(deliveryId);
    if (!row || row.status === SmartDeliveryStatus.CANCELLED) return this.get(deliveryId);
    if (row.status === SmartDeliveryStatus.DELIVERED) return this.get(deliveryId);
    for (const attempt of row.attempts) {
      if (attempt.channel === DeliveryChannel.WHATSAPP &&
          attempt.status !== DeliveryAttemptStatus.DELIVERED &&
          attempt.status !== DeliveryAttemptStatus.CANCELLED) {
        attempt.status = DeliveryAttemptStatus.DELIVERED;
        attempt.providerMessageId = providerMessageId ?? attempt.providerMessageId;
        attempt.deliveredAt = new Date();
        attempt.costCents = costCents ?? attempt.costCents;
        attempt.errorCode = null;
        attempt.errorMessage = null;
      } else if (attempt.channel !== DeliveryChannel.WHATSAPP &&
          ([DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED] as DeliveryAttemptStatus[]).includes(attempt.status)) {
        attempt.status = DeliveryAttemptStatus.CANCELLED;
        attempt.errorCode = 'CANCELLED_WHATSAPP_DELIVERED';
      }
    }
    row.status = SmartDeliveryStatus.DELIVERED;
    row.activeChannel = DeliveryChannel.WHATSAPP;
    row.fallbackReason = null;
    if (row.message) {
      row.message.status = MessageStatus.DELIVERED;
      row.message.deliveredAt = new Date();
      row.message.deliveryChannel = DeliveryChannel.WHATSAPP;
      row.message.deliveryBlocked = true;
      row.message.assignedDeviceId = null;
      row.message.errorCode = null;
      row.message.errorMessage = null;
    }
    this.save(row);
    return this.get(deliveryId);
  }

  async recordChannelStatus(
    deliveryId: string,
    channel: DeliveryChannel,
    status: 'ACCEPTED' | 'DELIVERED' | 'FAILED' | 'UNKNOWN',
    update: ChannelStatusUpdate = {},
  ): Promise<DeliveryRecord | null> {
    if (channel === DeliveryChannel.WHATSAPP) {
      if (status === 'DELIVERED') return this.markWhatsAppDelivered(deliveryId, update.providerMessageId, update.costCents);
      if (status === 'ACCEPTED' && update.providerMessageId) return this.markWhatsAppAccepted(deliveryId, update.providerMessageId, update.costCents);
      return this.markWhatsAppFailed(deliveryId, update.errorMessage ?? 'WhatsApp delivery failed', status === 'UNKNOWN', update.providerMessageId, update.costCents);
    }
    const row = this.rows.get(deliveryId);
    if (!row || row.status === SmartDeliveryStatus.DELIVERED || row.status === SmartDeliveryStatus.CANCELLED) return this.get(deliveryId);
    const selectedAttempt = [...row.attempts].reverse().find((item) =>
      item.channel === channel && item.status !== DeliveryAttemptStatus.CANCELLED &&
      (!update.attemptId || item.id === update.attemptId));
    if (!selectedAttempt) return this.get(deliveryId);
    const nextAttemptStatus = status === 'ACCEPTED' ? DeliveryAttemptStatus.ACCEPTED :
      status === 'DELIVERED' ? DeliveryAttemptStatus.DELIVERED :
        status === 'UNKNOWN' ? DeliveryAttemptStatus.UNKNOWN : DeliveryAttemptStatus.FAILED;
    if (!canUpdateAttempt(selectedAttempt.status, nextAttemptStatus)) return this.get(deliveryId);
    for (const attempt of row.attempts.filter((item) => item.id === selectedAttempt.id)) {
      if (attempt.status === DeliveryAttemptStatus.CANCELLED) continue;
      attempt.status = status === 'ACCEPTED' ? DeliveryAttemptStatus.ACCEPTED :
        status === 'DELIVERED' ? DeliveryAttemptStatus.DELIVERED :
          status === 'UNKNOWN' ? DeliveryAttemptStatus.UNKNOWN : DeliveryAttemptStatus.FAILED;
      attempt.providerMessageId = update.providerMessageId ?? attempt.providerMessageId;
      attempt.errorCode = update.errorCode ?? (status === 'FAILED' ? 'CHANNEL_FAILED' : null);
      attempt.errorMessage = update.errorMessage ?? null;
      if (update.costCents !== undefined) attempt.costCents = update.costCents;
      attempt.acceptedAt = status === 'ACCEPTED' ? new Date() : attempt.acceptedAt;
      attempt.deliveredAt = status === 'DELIVERED' ? new Date() : attempt.deliveredAt;
      attempt.failedAt = status === 'FAILED' ? new Date() : attempt.failedAt;
    }
    if (status === 'DELIVERED') {
      row.status = SmartDeliveryStatus.DELIVERED;
      row.activeChannel = channel;
      if (row.message) {
        row.message.status = MessageStatus.DELIVERED;
        row.message.deliveredAt = new Date();
        row.message.deliveryChannel = channel;
        row.message.deliveryBlocked = true;
        row.message.assignedDeviceId = null;
      }
    } else if (status === 'ACCEPTED') {
      row.status = channel === DeliveryChannel.OWN_SIM ? SmartDeliveryStatus.OWN_SIM_QUEUED : SmartDeliveryStatus.PAID_SMS_SENT;
      if (row.message) {
        row.message.status = channel === DeliveryChannel.OWN_SIM ? MessageStatus.QUEUED : MessageStatus.SENDING;
        row.message.deliveryChannel = channel;
      }
    } else {
      row.status = status === 'UNKNOWN' ? SmartDeliveryStatus.UNKNOWN : SmartDeliveryStatus.FAILED;
      row.activeChannel = null;
      if (row.message) {
        row.message.status = status === 'UNKNOWN' ? MessageStatus.UNKNOWN : MessageStatus.FAILED;
        row.message.errorCode = update.errorCode ?? 'CHANNEL_FAILED';
        row.message.errorMessage = update.errorMessage ?? null;
      }
    }
    this.save(row);
    return this.get(deliveryId);
  }

  async failDelivery(deliveryId: string, reason: string): Promise<DeliveryRecord | null> {
    const row = this.rows.get(deliveryId);
    if (!row || row.status === SmartDeliveryStatus.DELIVERED) return this.get(deliveryId);
    if (row.status === SmartDeliveryStatus.WHATSAPP_UNKNOWN || row.message?.status === MessageStatus.UNKNOWN) {
      row.fallbackReason = reason;
      this.save(row);
      return this.get(deliveryId);
    }
    row.status = SmartDeliveryStatus.FAILED;
    row.activeChannel = null;
    row.fallbackReason = reason;
    if (row.message) {
      row.message.status = MessageStatus.FAILED;
      row.message.failedAt = new Date();
      row.message.deliveryBlocked = true;
      row.message.assignedDeviceId = null;
      row.message.errorCode = 'DELIVERY_FAILED';
      row.message.errorMessage = reason;
    }
    for (const attempt of row.attempts) {
      if (([DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED] as DeliveryAttemptStatus[]).includes(attempt.status)) {
        attempt.status = DeliveryAttemptStatus.CANCELLED;
      }
    }
    this.save(row);
    return this.get(deliveryId);
  }

  async cancelPendingFallback(deliveryId: string): Promise<void> {
    const row = this.rows.get(deliveryId);
    if (!row) return;
    for (const attempt of row.attempts) {
      if (attempt.channel !== DeliveryChannel.WHATSAPP &&
          ([DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED] as DeliveryAttemptStatus[]).includes(attempt.status)) {
        attempt.status = DeliveryAttemptStatus.CANCELLED;
        attempt.errorCode = 'CANCELLED_WHATSAPP_DELIVERED';
      }
    }
    this.save(row);
  }

  async cancelPending(deliveryId: string, reason: string, channel?: DeliveryChannel): Promise<DeliveryRecord | null> {
    const row = this.rows.get(deliveryId);
    if (!row || row.status === SmartDeliveryStatus.DELIVERED || row.status === SmartDeliveryStatus.CANCELLED ||
        row.message?.status === MessageStatus.DELIVERED) return this.get(deliveryId);
    if (channel && row.activeChannel !== channel && row.message?.deliveryChannel !== channel) return this.get(deliveryId);
    row.status = SmartDeliveryStatus.CANCELLED;
    row.activeChannel = null;
    row.fallbackReason = reason;
    for (const attempt of row.attempts) {
      if ((channel === undefined || attempt.channel === channel) &&
          ([DeliveryAttemptStatus.PENDING, DeliveryAttemptStatus.ACCEPTED] as DeliveryAttemptStatus[]).includes(attempt.status)) {
        attempt.status = DeliveryAttemptStatus.CANCELLED;
        attempt.errorCode = reason;
      }
    }
    if (row.message) {
      if (row.message.status !== MessageStatus.UNKNOWN) {
        row.message.status = MessageStatus.FAILED;
        row.message.failedAt = new Date();
      }
      row.message.deliveryBlocked = true;
      row.message.assignedDeviceId = null;
      row.message.errorCode = reason;
      row.message.errorMessage = reason;
    }
    this.save(row);
    return this.get(deliveryId);
  }

  async list(organizationId: string, filter: {
    campaignId?: string; recipient?: string; messageType?: DeliveryRecord['messageType'];
    channel?: DeliveryChannel; from?: Date; to?: Date;
  } = {}): Promise<DeliveryRecord[]> {
    return [...this.rows.values()]
      .filter((row) => row.organizationId === organizationId)
      .filter((row) => !filter.campaignId || row.campaignId === filter.campaignId)
      .filter((row) => !filter.recipient || row.recipient === filter.recipient)
      .filter((row) => !filter.messageType || row.messageType === filter.messageType)
      .filter((row) => !filter.channel || row.attempts.some((attempt) => attempt.channel === filter.channel))
      .filter((row) => !filter.from || row.createdAt >= filter.from)
      .filter((row) => !filter.to || row.createdAt <= filter.to)
      .map((row) => this.copy(row));
  }
}
