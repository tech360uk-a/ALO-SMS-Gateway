import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { AppModule } from './app.module';
import {
  QUEUE_EMAIL_SEND,
  QUEUE_SMART_DELIVERY_FALLBACK,
  QUEUE_SMS_ASSIGN,
  QUEUE_WEBHOOK_DELIVERY,
} from './queues/queues.service';
import { QueuesService } from './queues/queues.service';
import { MessagesService } from './messages/messages.service';
import { WebhooksService } from './webhooks/webhooks.service';
import { EmailService } from './email/email.service';
import { CampaignsService } from './campaigns/campaigns.service';
import { DeliveryStatusReconciliationService } from './delivery/delivery-status-reconciliation.service';
import { SmartDeliveryRouter } from './delivery/smart-delivery-router.service';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Worker');
  const ctx = await NestFactory.createApplicationContext(AppModule, { logger });
  const messages = ctx.get(MessagesService);
  const webhooks = ctx.get(WebhooksService);
  const email = ctx.get(EmailService);
  const campaigns = ctx.get(CampaignsService);
  const deliveryReconciliation = ctx.get(DeliveryStatusReconciliationService);
  const deliveryRouter = ctx.get(SmartDeliveryRouter);

  const connection = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
    maxRetriesPerRequest: null,
  });

  const assignAttempts = new Map<string, number>();
  const assignWorker = new Worker(
    QUEUE_SMS_ASSIGN,
    async (job) => {
      const { messageId } = job.data as { messageId: string };
      const assigned = await messages.assignOne(messageId);
      if (!assigned) {
        const attempts = (assignAttempts.get(messageId) ?? 0) + 1;
        assignAttempts.set(messageId, attempts);
        if (attempts <= 20) {
          // No online device yet: retry in 30s via delayed re-enqueue.
          await ctx.get(QueuesService).enqueueAssignDelayed(messageId, 30_000);
        } else {
          assignAttempts.delete(messageId);
          logger.warn(`Message ${messageId} still unassigned after ${attempts} retries; left QUEUED`);
        }
      } else {
        assignAttempts.delete(messageId);
      }
    },
    { connection },
  );

  const webhookWorker = new Worker(
    QUEUE_WEBHOOK_DELIVERY,
    async (job) => {
      const { webhookId, eventType, payload, attempt } = job.data as {
        webhookId: string; eventType: string; payload: string; attempt: number;
      };
      await webhooks.deliverAttempt(webhookId, eventType, payload, attempt);
    },
    { connection },
  );

  const emailWorker = new Worker(
    QUEUE_EMAIL_SEND,
    async (job) => {
      const { emailMessageId } = job.data as { emailMessageId: string };
      await email.sendNow(emailMessageId);
    },
    { connection },
  );

  const smartFallbackWorker = new Worker(
    QUEUE_SMART_DELIVERY_FALLBACK,
    async (job) => {
      const { smartDeliveryId } = job.data as { smartDeliveryId: string };
      await smartRouter.processFallbackJob(smartDeliveryId, `worker-${process.pid}`);
    },
    { connection },
  );

  for (const [name, w] of Object.entries({ assignWorker, webhookWorker, emailWorker, smartFallbackWorker })) {
    w.on('failed', (job, err) => {
      logger.warn(`${name} job ${job?.id ?? '?'} failed: ${err.message}`);
    });
    w.on('error', (err) => logger.error(`${name} error: ${err.message}`));
  }

  // Campaign scheduler + completion tick every 30 seconds.
  const tick = async () => {
    try {
      await campaigns.tick();
      const due = await deliveryReconciliation.reconcileDue();
      for (const deliveryId of due) {
        await deliveryRouter.reconcileAndMaybeFallback(deliveryId).catch(() => undefined);
      }
    } catch (err) {
      logger.warn(`campaign tick failed: ${err instanceof Error ? err.message : 'unknown'}`);
    }
  };
  await tick();
  const interval = setInterval(() => void tick(), 30_000);

  const shutdown = async () => {
    logger.log('Shutting down worker…');
    clearInterval(interval);
    await Promise.allSettled([
      assignWorker.close(),
      webhookWorker.close(),
      emailWorker.close(),
      smartFallbackWorker.close(),
      connection.quit(),
      ctx.close(),
    ]);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
  logger.log('Worker started: sms-assign, webhook-delivery, email-send, smart-delivery-fallback, campaign tick (30s)');
}

void bootstrap();
