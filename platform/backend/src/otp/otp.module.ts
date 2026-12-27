import { Module } from '@nestjs/common';
import { OtpController, PublicOtpController } from './otp.controller';
import { OtpService } from './otp.service';
import { OtpDeliveryService } from './otp-delivery.service';
import { EmailModule } from '../email/email.module';
import { DeliveryModule } from '../delivery/delivery.module';

@Module({
  imports: [EmailModule, DeliveryModule],
  controllers: [OtpController, PublicOtpController],
  providers: [OtpService, OtpDeliveryService],
  exports: [OtpService, OtpDeliveryService],
})
export class OtpModule {}
