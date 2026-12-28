import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { CurrentUser, Roles } from '../common/auth';
import { AgentService } from './agent.service';

interface Actor {
  id: string;
  role: UserRole;
}

/**
 * Super Admin ONLY control plane for the Autonomous Agent & Self-Evolution Hub.
 * Intentionally declares NO @ApiKeyScopes — API keys are default-denied.
 */
@Controller('v1/admin/agent')
@Roles(UserRole.SUPER_ADMIN)
export class AgentController {
  constructor(private readonly agent: AgentService) {}

  @Get('overview')
  overview() {
    return this.agent.getOverview();
  }

  @Get('config')
  config() {
    return this.agent.getConfig();
  }

  @Patch('config')
  updateConfig(@CurrentUser() actor: Actor, @Body() body: Record<string, unknown>) {
    return this.agent.updateConfig(actor.id, body ?? {});
  }

  @Get('protocols')
  protocols() {
    return this.agent.getProtocols();
  }

  @Get('runs')
  listRuns(@Query('take') take?: string) {
    return this.agent.listRuns(Number(take ?? 20) || 20);
  }

  @Post('runs')
  runGoal(
    @CurrentUser() actor: Actor,
    @Body() body: { goal?: string; strategy?: string; organizationId?: string },
  ) {
    return this.agent.runGoal(actor.id, body ?? {});
  }

  @Get('proposals')
  listProposals(@Query('status') status?: string, @Query('take') take?: string) {
    return this.agent.listProposals(status, Number(take ?? 40) || 40);
  }

  @Post('proposals')
  createProposal(@CurrentUser() actor: Actor, @Body() body: Record<string, unknown>) {
    return this.agent.createManualProposal(actor.id, body ?? {});
  }

  @Post('proposals/:id/approve')
  approveProposal(@CurrentUser() actor: Actor, @Param('id') id: string) {
    return this.agent.approveProposal(actor.id, id);
  }

  @Post('proposals/:id/reject')
  rejectProposal(
    @CurrentUser() actor: Actor,
    @Param('id') id: string,
    @Body() body?: { reason?: string },
  ) {
    return this.agent.rejectProposal(actor.id, id, body?.reason);
  }

  @Post('proposals/:id/execute')
  executeProposal(@CurrentUser() actor: Actor, @Param('id') id: string) {
    return this.agent.executeProposal(actor.id, id);
  }

  @Get('memories')
  listMemories(@Query('q') query?: string, @Query('tier') tier?: string) {
    return this.agent.listMemories(query, tier);
  }

  @Post('memories')
  createMemory(@CurrentUser() actor: Actor, @Body() body: Record<string, unknown>) {
    return this.agent.createMemory(actor.id, body ?? {});
  }

  @Delete('memories/:id')
  deleteMemory(@CurrentUser() actor: Actor, @Param('id') id: string) {
    return this.agent.deleteMemory(actor.id, id);
  }

  @Get('skills')
  listSkills() {
    return this.agent.listSkills();
  }

  @Post('skills')
  createSkill(@CurrentUser() actor: Actor, @Body() body: Record<string, unknown>) {
    return this.agent.createSkill(actor.id, body ?? {});
  }

  @Post('skills/:id/approve')
  approveSkill(@CurrentUser() actor: Actor, @Param('id') id: string) {
    return this.agent.approveSkill(actor.id, id);
  }
}
