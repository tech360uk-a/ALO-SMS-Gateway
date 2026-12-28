import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { DeliveryMessageType, MessageStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizePhone } from '../common/security';
import { AuditService } from '../audit/audit.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { classifyInboundSms } from '../common/consent';
import { redactOtpMessage, OTP_DELIVERY_PLACEHOLDER } from '../common/otp-privacy';
import { OtpPrivacyService } from '../common/otp-privacy.service';
import { SmartDeliveryRouter } from '../delivery/smart-delivery-router.service';

export interface CreateMessageInput {
  organizationId: string;
  to: string;
  body: string;
  kind?: 'SMS' | 'OTP';
  messageType?: DeliveryMessageType;
  idempotencyKey?: string | null;
  otpChallengeId?: string | null;
  otpCode?: string | null;
  preferredDeviceId?: string | null;
  campaignId?: string | null;
  contactId?: string | null;
  createdByApiKeyId?: string | null;
  actorUserId?: string | null;
  skipSuppressionCheck?: boolean;
  skipQuotaCheck?: boolean;
  whatsappTemplateComponents?: Array<Record<string, unknown>>;
}

const STATUS_RANK: Record<MessageStatus, number> = {
  ACCEPTED: 1,
  QUEUED: 0,
  ASSIGNED: 2,
  SENDING: 3,
  SENT: 4,
  DELIVERED: 5,
  UNKNOWN: 3,
  FAILED: 3,
};

const API_STATUS_MAP: Record<string, MessageStatus> = {
  queued: 'QUEUED',
  accepted: 'ACCEPTED',
  submitted: 'SENDING',
  in_flight: 'SENDING',
  assigned: 'ASSIGNED',
  sending: 'SENDING',
  sent: 'SENT',
  delivered: 'DELIVERED',
  failed: 'FAILED',
  unknown: 'UNKNOWN',
  rate_limited: 'QUEUED',
};

const TERMINAL: MessageStatus[] = ['DELIVERED', 'FAILED', 'UNKNOWN'];

@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly webhooks: WebhooksService,
    private readonly otpPrivacy: OtpPrivacyService,
    private readonly delivery: SmartDeliveryRouter,
  ) {}

  private async assertQuota(organizationId: string, kind: 'SMS' | 'OTP') {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      include: { plan: true },
    });
    if (!org) throw new NotFoundException('Organization not found');
    const quota = kind === 'OTP' ? null : (org.plan?.monthlySmsQuota ?? 1000);
    if (quota === null) return;
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const used = await this.prisma.message.count({
      where: { organizationId, kind: 'SMS', createdAt: { gte: monthStart } },
    });
    if (used >= quota) {
      throw new ForbiddenException('Monthly SMS quota exceeded for this plan');
    }
  }

  async isSuppressed(organizationId: string, phoneE164: string): Promise<boolean> {
    const row = await this.prisma.suppression.findUnique({
      where: { organizationId_recipient: { organizationId, recipient: phoneE164 } },
    });
    return !!row?.isActive;
  }

  async create(input: CreateMessageInput) {
    return this.delivery.route(input);
  }

  list(
    organizationId: string,
    filter: { status?: string; campaignId?: string; search?: string; take: number; skip: number },
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required: link an organization or pass x-organization-id header');
    }
    const where: Prisma.MessageWhereInput = { organizationId };
    if (filter.status) {
      const byApi = API_STATUS_MAP[filter.status.toLowerCase()];
      const upper = filter.status.toUpperCase();
      const byName = (Object.values(MessageStatus) as string[]).includes(upper)
        ? (upper as MessageStatus)
        : undefined;
      const mapped = byApi ?? byName;
      if (mapped) where.status = mapped;
    }
    if (filter.campaignId) where.campaignId = filter.campaignId;
    if (filter.search) {
      where.OR = [
        { to: { contains: filter.search } },
        { body: { contains: filter.search, mode: 'insensitive' } },
      ];
    }
    return this.prisma.message
      .findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: filter.take,
        skip: filter.skip,
        include: { device: { select: { id: true, name: true } }, campaign: { select: { id: true, name: true } } },
      })
      .then((rows) => rows.map((row) => redactOtpMessage(row)));
  }

  async getOne(organizationId: string, id: string) {
    const row = await this.prisma.message.findFirst({ where: { id, organizationId } });
    if (!row) throw new NotFoundException('Message not found');
    return redactOtpMessage(row);
  }

  /** Assign QUEUED messages to a polling device (called on device poll and by
   *  the worker). Campaign-paused/cancelled messages are excluded. */
  async assignToDevice(organizationId: string, deviceId: string, limit: number) {
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, organizationId, status: 'ACTIVE', organization: { isActive: true } },
      select: { id: true },
    });
    if (!device) throw new UnauthorizedException('Device is not active');
    const candidates = await this.prisma.message.findMany({
      where: {
        organizationId,
        status: 'QUEUED',
        assignedDeviceId: null,
        deliveryBlocked: false,
        AND: [
          { OR: [{ deliveryChannel: null }, { deliveryChannel: { in: ['OWN_SIM', 'PAID_SMS'] } }] },
          { OR: [
            { campaignId: null },
            { campaign: { status: { in: ['RUNNING', 'SCHEDULED'] } } },
          ] },
        ],
      },
      orderBy: [{ createdAt: 'asc' }],
      take: Math.min(Math.max(limit, 1), 50),
    });
    const assigned: string[] = [];
    for (const msg of candidates) {
      const updated = await this.prisma.message.updateMany({
        where: {
          id: msg.id,
          organizationId,
          status: 'QUEUED',
          assignedDeviceId: null,
          deliveryBlocked: false,
          AND: [
            { OR: [{ deliveryChannel: null }, { deliveryChannel: { in: ['OWN_SIM', 'PAID_SMS'] } }] },
            { OR: [
              { campaignId: null },
              { campaign: { status: { in: ['RUNNING', 'SCHEDULED'] } } },
            ] },
          ],
        },
        data: { status: 'ASSIGNED', assignedDeviceId: deviceId, assignedAt: new Date() },
      });
      if (updated.count === 1) assigned.push(msg.id);
    }
    if (assigned.length) {
      await this.webhooks.emit(organizationId, 'message.assigned', {
        deviceId, messageIds: assigned,
      });
    }
    return assigned.length;
  }

  /** Worker entry: try to place one message on any online ACTIVE device. */
  async assignOne(messageId: string): Promise<boolean> {
    const msg = await this.prisma.message.findUnique({ where: { id: messageId } });
    if (!msg || msg.status !== 'QUEUED' || msg.deliveryBlocked || msg.deliveryChannel === 'WHATSAPP') return false;
    if (msg.campaignId) {
      const campaign = await this.prisma.campaign.findUnique({ where: { id: msg.campaignId } });
      if (!campaign || !['RUNNING', 'SCHEDULED'].includes(campaign.status)) return false;
    }
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000);
    const devices = await this.prisma.device.findMany({
      where: {
        organizationId: msg.organizationId,
        status: 'ACTIVE',
        lastHeartbeatAt: { gte: fiveMinutesAgo },
      },
      orderBy: { lastHeartbeatAt: 'desc' },
      take: 5,
    });
    for (const dev of devices) {
      const updated = await this.prisma.message.updateMany({
        where: {
          id: msg.id,
          organizationId: msg.organizationId,
          status: 'QUEUED',
          assignedDeviceId: null,
          deliveryBlocked: false,
          AND: [
            { OR: [{ deliveryChannel: null }, { deliveryChannel: { in: ['OWN_SIM', 'PAID_SMS'] } }] },
            { OR: [
              { campaignId: null },
              { campaign: { status: { in: ['RUNNING', 'SCHEDULED'] } } },
            ] },
          ],
        },
        data: { status: 'ASSIGNED', assignedDeviceId: dev.id, assignedAt: new Date() },
      });
      if (updated.count === 1) {
        await this.webhooks.emit(msg.organizationId, 'message.assigned', {
          messageId: msg.id, deviceId: dev.id,
        });
        return true;
      }
    }
    return false;
  }

  /** Poll for a device: returns its ASSIGNED (and newly assigned) jobs. */
  async pollForDevice(organizationId: string, deviceId: string, limit: number) {
    await this.assignToDevice(organizationId, deviceId, limit);
    const jobs = await this.prisma.message.findMany({
      where: {
        organizationId,
        assignedDeviceId: deviceId,
        status: 'ASSIGNED',
        deliveryBlocked: false,
        AND: [
          { OR: [{ deliveryChannel: null }, { deliveryChannel: { in: ['OWN_SIM', 'PAID_SMS'] } }] },
          { OR: [
            { campaignId: null },
            { campaign: { status: { in: ['RUNNING', 'SCHEDULED'] } } },
          ] },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: Math.min(Math.max(limit, 1), 50),
    });
    if (jobs.length < Math.min(Math.max(limit, 1), 50)) {
      await this.prisma.message.updateMany({
        where: {
          organizationId,
          assignedDeviceId: deviceId,
          status: 'ASSIGNED',
          campaign: { status: { in: ['PAUSED', 'CANCELLED'] } },
        },
        data: { assignedDeviceId: null, assignedAt: null, status: 'QUEUED' },
      });
    }
    const polled = await Promise.all(jobs.map(async (m) => {
      // A poll is a one-time claim, not just a read. A second device/worker
      // cannot receive the same ASSIGNED row, and a WhatsApp cancellation
      // wins over any job that has not already been claimed.
      const claim = await this.prisma.message.updateMany({
        where: {
          id: m.id,
          organizationId,
          assignedDeviceId: deviceId,
          status: 'ASSIGNED',
          deliveryBlocked: false,
          OR: [{ deliveryChannel: null }, { deliveryChannel: { in: ['OWN_SIM', 'PAID_SMS'] } }],
        },
        data: { status: 'SENDING' },
      });
      if (claim.count !== 1) return null;
      const current = await this.prisma.message.findFirst({ where: { id: m.id, organizationId } });
      if (!current || current.deliveryBlocked || current.status !== 'SENDING') return null;

      const failClaim = async (errorCode: string) => {
        await this.prisma.message.updateMany({
          where: { id: current.id, status: 'SENDING', deliveryBlocked: false },
          data: {
            status: 'FAILED', failedAt: new Date(), deliveryBlocked: true,
            assignedDeviceId: null, assignedAt: null, errorCode,
          },
        });
      };
      if (current.campaignId) {
        const campaign = await this.prisma.campaign.findUnique({
          where: { id: current.campaignId }, select: { status: true },
        });
        if (!campaign || campaign.status === 'CANCELLED') {
          await failClaim('CAMPAIGN_NOT_ACTIVE');
          return null;
        }
        if (campaign.status === 'PAUSED') {
          await this.prisma.message.updateMany({
            where: { id: current.id, status: 'SENDING', deliveryBlocked: false },
            data: { status: 'QUEUED', assignedDeviceId: null, assignedAt: null },
          });
          return null;
        }
      }

      let deliveryBody = current.body;
      if (current.kind === 'OTP') {
        let challenge = await this.prisma.otpChallenge.findFirst({
          where: { messageId: current.id, organizationId },
          select: { id: true, status: true, expiresAt: true },
        });
        if (!challenge) {
          const smartDelivery = await this.prisma.smartDelivery.findFirst({
            where: { messageId: current.id, organizationId },
            select: { otpChallengeId: true },
          });
          if (smartDelivery?.otpChallengeId) {
            challenge = await this.prisma.otpChallenge.findFirst({
              where: { id: smartDelivery.otpChallengeId, organizationId },
              select: { id: true, status: true, expiresAt: true },
            });
          }
        }
        if (!challenge || challenge.status !== 'DISPATCHED' || challenge.expiresAt.getTime() <= Date.now()) {
          await failClaim('OTP_EXPIRED_OR_CONSUMED');
          return null;
        }
        let code: string | null = null;
        try {
          code = await this.otpPrivacy.codeForMessage(current.id);
        } catch {
          code = null;
        }
        if (!code) {
          await failClaim('OTP_PAYLOAD_UNAVAILABLE');
          return null;
        }
        deliveryBody = `Your verification code is ${code}. It expires in 10 minutes.`;
      }

      // Decryption and campaign/OTP checks are asynchronous. Recheck the row
      // immediately before handing the code to the device.
      const final = await this.prisma.message.findFirst({ where: { id: current.id, organizationId } });
      if (!final || final.deliveryBlocked || final.status !== 'SENDING') return null;
      let attemptId: string | undefined;
      if (current.deliveryChannel && current.deliveryChannel !== 'WHATSAPP') {
        try {
          const attempt = await this.prisma.deliveryAttempt.findFirst({
            where: {
              delivery: { messageId: current.id, organizationId },
              channel: current.deliveryChannel,
              status: { in: ['PENDING', 'ACCEPTED'] },
            },
            orderBy: { attempt: 'desc' },
            select: { id: true },
          });
          attemptId = attempt?.id;
        } catch {
          await failClaim('DELIVERY_ATTEMPT_LOOKUP_FAILED');
          return null;
        }
      }
      return {
        // Smart-delivery devices acknowledge the exact attempt. Legacy
        // messages without an attempt retain the original message-ID protocol.
        jobId: attemptId ?? current.id,
        messageId: current.id,
        attemptId,
        idempotencyKey: attemptId ?? current.idempotencyKey ?? undefined,
        to: current.to,
        message: deliveryBody,
        simSlot: undefined as number | undefined,
        subscriptionId: undefined as number | undefined,
        priority: 5,
        scheduledAt: current.createdAt.getTime(),
        maxRetries: 3,
        campaignId: current.campaignId ?? undefined,
      };
    }));
    return polled.filter((job) => job !== null);
  }

  /** Resolve both current smart-delivery attempt IDs and legacy message IDs. */
  private async resolveDeviceMessage(organizationId: string, jobId: string) {
    const attempt = await this.prisma.deliveryAttempt.findFirst({
      where: { id: jobId, delivery: { organizationId } },
      select: { id: true, delivery: { select: { messageId: true } } },
    });
    const messageId = attempt?.delivery.messageId ?? jobId;
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, organizationId },
    });
    return { message, attemptId: attempt?.id };
  }

  /** Return the current server state for a device's pre-dispatch recheck. */
  async getDeviceJobStatus(organizationId: string, deviceId: string, jobId: string) {
    const { message, attemptId: resolvedAttemptId } = await this.resolveDeviceMessage(organizationId, jobId);
    if (!message) throw new NotFoundException('Message not found');
    if (message.assignedDeviceId && message.assignedDeviceId !== deviceId) {
      throw new ForbiddenException('Message is assigned to another device');
    }
    let attemptId = resolvedAttemptId;
    if (!attemptId && (message.deliveryChannel === 'OWN_SIM' || message.deliveryChannel === 'PAID_SMS')) {
      // A pre-dispatch recheck must tell an older client which exact attempt
      // is current. Status reports still require that ID in the signed path.
      const latest = await this.prisma.deliveryAttempt.findFirst({
        where: {
          delivery: { messageId: message.id, organizationId },
          channel: message.deliveryChannel,
        },
        orderBy: { attempt: 'desc' },
        select: { id: true },
      });
      attemptId = latest?.id;
    }
    return {
      ok: true,
      jobId: attemptId ?? message.id,
      messageId: message.id,
      attemptId,
      status: message.status,
      deliveryBlocked: message.deliveryBlocked,
      deliveryChannel: message.deliveryChannel,
    };
  }

  /** Apply a device-reported status. Monotonic: never regresses a terminal or
   *  later-rank state (except FAILED/UNKNOWN may follow SENT). */
  async applyDeviceStatus(input: {
    organizationId: string;
    deviceId: string;
    jobId: string;
    attemptId?: string;
    statusApiValue: string;
    segmentCount?: number;
    errorCode?: string | null;
    errorMessage?: string | null;
  }) {
    const next = API_STATUS_MAP[input.statusApiValue.toLowerCase()];
    if (!next) throw new BadRequestException(`Unknown status: ${input.statusApiValue}`);
    const device = await this.prisma.device.findFirst({
      where: { id: input.deviceId, organizationId: input.organizationId, status: 'ACTIVE', organization: { isActive: true } },
      select: { id: true },
    });
    if (!device) throw new UnauthorizedException('Device is not active');
    const resolved = await this.resolveDeviceMessage(input.organizationId, input.jobId);
    const msg = resolved.message;
    if (input.attemptId && input.attemptId !== resolved.attemptId) {
      throw new ForbiddenException('Attempt ID does not match the signed job ID');
    }
    const attemptId = resolved.attemptId;
    if (!msg) throw new NotFoundException('Message not found');
    if (msg.deliveryBlocked) return msg;
    if (msg.deliveryChannel === 'OWN_SIM' || msg.deliveryChannel === 'PAID_SMS') {
      const latestAttempt = await this.prisma.deliveryAttempt.findFirst({
        where: {
          delivery: { messageId: msg.id, organizationId: input.organizationId },
          channel: msg.deliveryChannel,
        },
        orderBy: { attempt: 'desc' },
        select: { id: true, status: true },
      });
      if (latestAttempt) {
        // A legacy message-ID report is ambiguous once an attempt exists;
        // require the attempt ID returned by polling instead of guessing.
        if (!attemptId || attemptId !== latestAttempt.id ||
            latestAttempt.status === 'CANCELLED') return msg;
      }
      if (attemptId) {
        const exactAttempt = await this.prisma.deliveryAttempt.findFirst({
          where: {
            id: attemptId,
            delivery: { messageId: msg.id, organizationId: input.organizationId },
            channel: msg.deliveryChannel,
          },
          select: { id: true },
        });
        if (!exactAttempt) throw new ForbiddenException('Attempt does not belong to this message');
      }
    }
    if (!msg.assignedDeviceId && msg.campaignId) {
      const campaign = await this.prisma.campaign.findUnique({ where: { id: msg.campaignId }, select: { status: true } });
      if (!campaign || !['RUNNING', 'SCHEDULED'].includes(campaign.status)) {
        throw new ConflictException('Campaign is paused or cancelled');
      }
    }
    if (msg.assignedDeviceId && msg.assignedDeviceId !== input.deviceId) {
      // Status from a different device than assigned: still record if the
      // message is unassigned, else reject to avoid cross-device spoofing.
      throw new ForbiddenException('Message is assigned to another device');
    }
    const now = new Date();
    const data: Prisma.MessageUpdateInput = { status: next };
    if (next === 'SENDING' && !msg.submittedAt) data.submittedAt = now;
    if (next === 'SENT') data.sentAt = now;
    if (next === 'DELIVERED') data.deliveredAt = now;
    if (next === 'FAILED') {
      data.failedAt = now;
      data.errorCode = input.errorCode ?? 'SEND_FAILED';
      data.errorMessage = input.errorMessage ?? null;
    }
    if (next === 'UNKNOWN') {
      data.errorCode = input.errorCode ?? 'DELIVERY_UNKNOWN';
      if (input.errorMessage) data.errorMessage = input.errorMessage;
    }
    if (input.segmentCount) data.segmentCount = input.segmentCount;

    const regresses =
      TERMINAL.includes(msg.status) ||
      (STATUS_RANK[next] < STATUS_RANK[msg.status] &&
        !(msg.status === 'SENT' && (next === 'FAILED' || next === 'UNKNOWN')));
    if (regresses && msg.status !== next) {
      return msg; // idempotent no-op: stale report
    }
    const updateResult = await this.prisma.message.updateMany({
      where: {
        id: msg.id,
        organizationId: input.organizationId,
        deliveryBlocked: false,
        status: { not: 'DELIVERED' },
      },
      data,
    });
    if (updateResult.count !== 1) {
      return (await this.prisma.message.findFirst({ where: { id: msg.id, organizationId: input.organizationId } })) ?? msg;
    }
    const updated = await this.prisma.message.findFirst({ where: { id: msg.id, organizationId: input.organizationId } });
    if (!updated) return msg;
    if (msg.deliveryChannel === 'OWN_SIM' || msg.deliveryChannel === 'PAID_SMS') {
      await this.delivery.handleOwnSimStatus(msg.id, next, msg.deliveryChannel, attemptId).catch(() => null);
    }
    const eventMap: Partial<Record<MessageStatus, string>> = {
      SENDING: 'message.sending',
      SENT: 'message.sent',
      DELIVERED: 'message.delivered',
      UNKNOWN: 'message.unknown',
      FAILED: 'message.failed',
    };
    const event = eventMap[next];
    if (event) {
      await this.webhooks.emit(input.organizationId, event, {
        messageId: updated.id, to: updated.to, status: next,
        errorCode: updated.errorCode ?? undefined,
      });
    }
    return updated;
  }

  private async syncLinkedSmartDelivery(
    organizationId: string,
    smartDeliveryId: string,
    recipient: string,
    status: MessageStatus,
    now: Date,
    errorCode?: string | null,
    errorMessage?: string | null,
  ) {
    const sd = await this.prisma.smartDelivery.findFirst({
      where: { id: smartDeliveryId, organizationId },
    });
    if (!sd) return;
    if (sd.finalChannel === 'WHATSAPP' && (sd.status === 'DELIVERED' || sd.status === 'READ')) return;

    if (status === 'DELIVERED') {
      const policy = await this.prisma.channelPolicy.findUnique({ where: { organizationId } });
      const simCost = (policy?.simGatewayCostMicroUsd ?? 0) * Math.max(sd.segmentCount, 1);
      const paidCost = (policy?.paidSmsCostMicroUsd ?? 35000) * Math.max(sd.segmentCount, 1);
      const avoided = Math.max(0, paidCost - simCost);
      const transitioned = await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, finalChannel: { not: 'WHATSAPP' }, status: { notIn: ['DELIVERED', 'READ'] } },
        data: {
          currentChannel: 'SIM_GATEWAY',
          finalChannel: 'SIM_GATEWAY',
          status: 'DELIVERED',
          deliveredAt: now,
          completedAt: now,
          estimatedCostMicroUsd: simCost,
          avoidedSmsCostMicroUsd: avoided,
        },
      });
      if (transitioned.count > 0) {
        await this.prisma.deliveryAttempt.updateMany({
          where: { smartDeliveryId: sd.id, channel: 'SIM_GATEWAY' },
          data: { status: 'DELIVERED', deliveredAt: now, costMicroUsd: simCost },
        });
        await this.prisma.contact.updateMany({
          where: { organizationId, phone: recipient },
          data: { lastSuccessfulChannel: 'SIM_GATEWAY' },
        });
      }
    } else if (status === 'SENT') {
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, status: { notIn: ['DELIVERED', 'READ'] } },
        data: { currentChannel: 'SIM_GATEWAY', status: 'SENT', sentAt: now },
      });
    } else if (status === 'FAILED') {
      await this.prisma.deliveryAttempt.updateMany({
        where: { smartDeliveryId: sd.id, channel: 'SIM_GATEWAY', status: { notIn: ['DELIVERED', 'READ'] } },
        data: {
          status: 'FAILED',
          failedAt: now,
          errorCode: errorCode ?? 'SIM_GATEWAY_FAILED',
          errorMessage: errorMessage ?? null,
        },
      });
      await this.prisma.smartDelivery.updateMany({
        where: { id: sd.id, finalChannel: { not: 'WHATSAPP' }, status: { notIn: ['DELIVERED', 'READ'] } },
        data: {
          status: 'FAILED',
          failedAt: now,
          fallbackReason: errorCode ?? 'SIM_GATEWAY_FAILED',
          providerErrorCode: errorCode ?? 'SIM_GATEWAY_FAILED',
          providerErrorMessage: errorMessage ?? null,
        },
      });
    }
  }

  /** Record an inbound SMS from a device; classify and apply consent changes. */
  async recordInbound(input: {
    organizationId: string;
    deviceId: string;
    messageId: string;
    from: string;
    body: string;
    subscriptionId?: number | null;
    slotIndex?: number | null;
    receivedAt: number;
  }) {
    const existing = await this.prisma.inboundMessage.findUnique({
      where: { deviceId_messageId: { deviceId: input.deviceId, messageId: input.messageId } },
    });
    if (existing) return { inbound: existing, duplicate: true };

    const normalizedFrom = normalizePhone(input.from);
    if (!normalizedFrom) {
      throw new BadRequestException('Inbound sender phone number is invalid');
    }
    const from = normalizedFrom;
    const classification = classifyInboundSms(input.body);
    if (!input.messageId || input.messageId.length > 128) {
      throw new BadRequestException('A valid device message ID is required');
    }
    const receivedAt = new Date(input.receivedAt);
    if (Number.isNaN(receivedAt.getTime()) || Math.abs(receivedAt.getTime() - Date.now()) > 24 * 3600_000) {
      throw new BadRequestException('receivedAt is outside the accepted clock range');
    }
    const device = await this.prisma.device.findFirst({
      where: { id: input.deviceId, organizationId: input.organizationId, status: 'ACTIVE', organization: { isActive: true } },
      select: { id: true },
    });
    if (!device) throw new UnauthorizedException('Device is not active');
    const inbound = await this.prisma.inboundMessage.create({
      data: {
        organizationId: input.organizationId,
        deviceId: input.deviceId,
        messageId: input.messageId,
        from,
        body: input.body,
        subscriptionId: input.subscriptionId ?? null,
        slotIndex: input.slotIndex ?? null,
        receivedAt,
        classification,
      },
    });

    if (classification === 'OPT_OUT') {
      const phone = from;
      await this.prisma.suppression.upsert({
        where: { organizationId_recipient: { organizationId: input.organizationId, recipient: phone } },
        create: { organizationId: input.organizationId, recipient: phone, reason: 'STOP', source: 'INBOUND_SMS' },
        update: { isActive: true, reason: 'STOP', source: 'INBOUND_SMS' },
      });
      await this.prisma.contact.updateMany({
        where: { organizationId: input.organizationId, phone },
        data: { consentStatus: 'OPTED_OUT', marketingConsentStatus: 'OPTED_OUT', consentNote: 'STOP received via device' },
      });
      await this.prisma.recipientChannel.updateMany({
        where: { organizationId: input.organizationId, phone },
        data: { whatsappOptIn: false, marketingOptIn: false, smsFallbackAllowed: false },
      });
      await this.delivery.cancelRecipient(input.organizationId, phone, 'CONSENT_OPT_OUT');
      await this.audit.record({
        organizationId: input.organizationId, actorType: 'DEVICE',
        action: 'consent.opt_out', entityType: 'InboundMessage', entityId: inbound.id,
        detail: `from=${phone}`,
      });
    } else if (classification === 'OPT_IN') {
      const phone = from;
      await this.prisma.suppression.updateMany({
        where: { organizationId: input.organizationId, recipient: phone },
        data: { isActive: false },
      });
      await this.prisma.contact.updateMany({
        where: { organizationId: input.organizationId, phone },
        data: { consentStatus: 'OPTED_IN', consentNote: 'START received via device' },
      });
      // START restores only the SMS/suppression consent it proves. WhatsApp
      // and marketing opt-ins remain separate, explicit grants.
      await this.prisma.recipientChannel.updateMany({
        where: { organizationId: input.organizationId, phone },
        data: { smsFallbackAllowed: true },
      });
      await this.audit.record({
        organizationId: input.organizationId, actorType: 'DEVICE',
        action: 'consent.opt_in', entityType: 'InboundMessage', entityId: inbound.id,
        detail: `from=${phone}`,
      });
    }

    await this.webhooks.emit(input.organizationId, 'message.received', {
      messageId: inbound.id, from: inbound.from, classification,
    });
    return { inbound, duplicate: false };
  }

  listInbound(organizationId: string, take: number, skip: number) {
    return this.prisma.inboundMessage.findMany({
      where: { organizationId },
      orderBy: { receivedAt: 'desc' },
      take, skip,
      include: { device: { select: { id: true, name: true } } },
    });
  }

  async cancelQueued(
    organizationId: string,
    messageIds: string[],
    actorUserId: string | null,
  ): Promise<number> {
    const candidates = await this.prisma.message.findMany({
      where: {
        organizationId,
        id: { in: messageIds },
        deliveryBlocked: false,
        status: { in: ['QUEUED', 'ACCEPTED', 'ASSIGNED'] },
      },
      select: { id: true },
    });
    let count = 0;
    for (const candidate of candidates) {
      if (await this.delivery.cancelMessage(
        organizationId,
        candidate.id,
        'CANCELLED_BY_OPERATOR',
      )) count += 1;
    }
    await this.audit.record({
      organizationId, userId: actorUserId, actorType: 'USER',
      action: 'message.cancel', entityType: 'Message',
      detail: `count=${count}`,
    });
    return count;
  }

  async usage(organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required: link an organization or pass x-organization-id header');
    }
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      include: { plan: true },
    });
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const [smsMonth, emailMonth, otpMonth, whatsappMonth, apiRequests] = await Promise.all([
      this.prisma.message.count({ where: { organizationId, kind: 'SMS', createdAt: { gte: monthStart } } }),
      this.prisma.emailMessage.count({ where: { organizationId, createdAt: { gte: monthStart } } }),
      this.prisma.message.count({ where: { organizationId, kind: 'OTP', createdAt: { gte: monthStart } } }),
      this.prisma.deliveryAttempt.count({
        where: { channel: 'WHATSAPP', createdAt: { gte: monthStart }, delivery: { organizationId } },
      }),
      this.prisma.apiKey.aggregate({
        where: { organizationId },
        _sum: { requestCount: true },
      }),
    ]);
    const quota = org?.plan?.monthlySmsQuota ?? 1000;
    return {
      ok: true,
      smsCount: smsMonth,
      emailCount: emailMonth,
      whatsappCount: whatsappMonth,
      otpCount: otpMonth,
      apiRequests: apiRequests._sum.requestCount ?? 0,
      monthlyQuotaRemaining: Math.max(0, quota - smsMonth),
      monthlyQuota: quota,
      plan: org?.plan?.name ?? 'FREE',
      lowBatteryThreshold: org?.lowBatteryThreshold ?? 20,
    };
  }

  statsByStatus(organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required: link an organization or pass x-organization-id header');
    }
    return this.prisma.message.groupBy({
      by: ['status'],
      where: { organizationId },
      _count: { _all: true },
    });
  }
}
