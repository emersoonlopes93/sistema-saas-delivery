import { Module } from '@nestjs/common';
import { TeamController } from './team.controller.js';
import { TeamMailerService } from './team-mailer.js';
import { TeamService } from './team.service.js';

@Module({
  controllers: [TeamController],
  providers: [TeamService, TeamMailerService],
  exports: [TeamService],
})
export class TeamModule {}

