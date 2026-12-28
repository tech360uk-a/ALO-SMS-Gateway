import { Module } from '@nestjs/common';
import { DeliveryModule } from '../delivery/delivery.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { AgentController } from './agent.controller';
import { AgentLlmService } from './agent-llm.service';
import { AgentPlannerService } from './agent-planner.service';
import { AgentService } from './agent.service';

@Module({
  imports: [DeliveryModule, WebhooksModule],
  controllers: [AgentController],
  providers: [AgentLlmService, AgentPlannerService, AgentService],
  exports: [AgentService, AgentLlmService, AgentPlannerService],
})
export class AgentModule {}
