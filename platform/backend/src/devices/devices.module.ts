import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { DevicesController, InternalDevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { AlertPreferencesController } from './alert-preferences.controller';
import { BatteryAlertService } from './battery-alert.service';

@Module({
  imports: [EmailModule, DeliveryModule],
  controllers: [DevicesController, InternalDevicesController, AlertPreferencesController],
  providers: [DevicesService, BatteryAlertService],
  exports: [DevicesService, BatteryAlertService],
})
export class DevicesModule {}
